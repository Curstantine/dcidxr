package collections

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	syncConcurrency   = 8
	chunkSize         = 1000
	circleTxChunkSize = 10
)

var updateCircleSQL = fmt.Sprintf(`
	UPDATE collection_circle
	SET mega_links = $1,
		status = $2::circle_status,
		status_text = $3,
		message_id = $4,
		modified_at = COALESCE($5, modified_at),
		search_vector = %s
	WHERE id = $6
`, db.SearchVectorSQLExpr("$7", "$8", "$9", "$10", "$11", "$12"))

type existingCircleRow struct {
	id         int32
	name       string
	megaLinks  []string
	status     model.CircleStatus
	statusText string
	messageID  *string
	modifiedAt *time.Time
}

type existingReleaseRow struct {
	id       int32
	name     string
	sizeMB   int32
	megaLink string
	circleID int32
}

type releaseInsertItem struct {
	name   string
	link   string
	sizeMB int32
	files  []model.ReleaseFile
}

type releaseUpdateItem struct {
	id     int32
	name   string
	sizeMB int32
}

type trackInsertItem struct {
	name      string
	circleID  int32
	releaseID int32
}

type preparedCirclePlan struct {
	circleID            int32
	circleName          string
	toDeleteIDs         []int32
	releasesToInsert    []releaseInsertItem
	releasesToUpdate    []releaseUpdateItem
	releaseIDsClearTrk  []int32
	tracksForUpdatedRel []trackInsertItem
	nextLinks           []string
	nextStatus          model.CircleStatus
	nextStatusText      string
	nextMessageID       *string
	nextModifiedAt      *time.Time
	metaChanged         bool
	modifiedAtOnly      bool
	search              db.WeightedSearchFields
}

type chunkStat struct {
	inserted int
	updated  int
	deleted  int
}

func normalizeStringPtr(s *string) *string {
	if s == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*s)
	if trimmed == "" {
		return nil
	}
	return new(trimmed)
}

func normalizeStr(s string) *string {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return nil
	}
	return new(trimmed)
}

func normalizeStatus(status *string) model.CircleStatus {
	if status == nil {
		return model.StatusIncomplete
	}
	switch *status {
	case "missing":
		return model.StatusMissing
	case "complete", "completed":
		return model.StatusComplete
	case "incomplete":
		return model.StatusIncomplete
	default:
		return model.StatusIncomplete
	}
}

func buildStatusText(group model.CrawledGroup, mapped model.CircleStatus) string {
	sourceStatus := normalizeStringPtr(group.Status)
	statusMeta := normalizeStringPtr(group.StatusMeta)

	var parts []string
	if sourceStatus != nil {
		parts = append(parts, *sourceStatus)
	}
	if statusMeta != nil {
		parts = append(parts, fmt.Sprintf("[%s]", *statusMeta))
	}
	if len(parts) > 0 {
		return strings.Join(parts, " - ")
	}

	switch mapped {
	case model.StatusComplete:
		return "Completed"
	case model.StatusMissing:
		return "Missing releases"
	default:
		return "Incomplete"
	}
}

func bytesToMB(sizeBytes int64) int32 {
	if sizeBytes <= 0 {
		return 0
	}
	const mib = 1024 * 1024
	mb := (sizeBytes + mib - 1) / mib
	return max(1, int32(mb))
}

func normalizeCircle(c model.CrawledGroup) (model.CrawledGroup, error) {
	namePtr := normalizeStr(c.Circle)
	if namePtr == nil {
		return model.CrawledGroup{}, errors.New("collections: invalid group: expected non-empty 'circle' name")
	}

	var links []string
	for _, raw := range c.Links {
		if norm := normalizeStr(raw); norm != nil {
			links = append(links, *norm)
		}
	}
	links = work.DedupeByKey(links, func(s string) string { return s })
	releases := work.DedupeByKey(c.Releases, func(r model.Release) string { return r.Link })

	errs := c.Errors
	if errs == nil {
		errs = []string{}
	}

	return model.CrawledGroup{
		GroupBase: model.GroupBase{
			Circle:           *namePtr,
			Links:            links,
			MessageID:        normalizeStringPtr(c.MessageID),
			MissingMessageID: normalizeStringPtr(c.MissingMessageID),
			Status:           normalizeStringPtr(c.Status),
			StatusMeta:       normalizeStringPtr(c.StatusMeta),
			ModifiedAt:       normalizeStringPtr(c.ModifiedAt),
		},
		Releases: releases,
		Errors:   errs,
	}, nil
}

func sameSortedStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	sa := slices.Clone(a)
	sb := slices.Clone(b)
	slices.Sort(sa)
	slices.Sort(sb)
	return slices.Equal(sa, sb)
}

func loadExistingCircles(ctx context.Context, pool *pgxpool.Pool, circles []model.CrawledGroup) (map[string]existingCircleRow, error) {
	existingByName := make(map[string]existingCircleRow, len(circles))
	names := make([]string, len(circles))
	for i, c := range circles {
		names[i] = c.Circle
	}

	for chunk := range slices.Chunk(names, chunkSize) {
		slog.Info("collecting circle data", "count", len(chunk))
		rows, err := pool.Query(ctx, `
			SELECT id, name, mega_links, status::text, status_text, message_id, modified_at
			FROM collection_circle
			WHERE name = ANY($1::text[])
		`, chunk)
		if err != nil {
			return nil, err
		}
		collected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (existingCircleRow, error) {
			var r existingCircleRow
			var st string
			err := row.Scan(&r.id, &r.name, &r.megaLinks, &st, &r.statusText, &r.messageID, &r.modifiedAt)
			r.status = model.CircleStatus(st)
			return r, err
		})
		if err != nil {
			return nil, err
		}
		for _, r := range collected {
			existingByName[r.name] = r
		}
	}
	return existingByName, nil
}

func insertMissingCircles(ctx context.Context, pool *pgxpool.Pool, circles []model.CrawledGroup, existingByName map[string]existingCircleRow) (map[string]struct{}, error) {
	var missing []model.CrawledGroup
	for _, c := range circles {
		if _, ok := existingByName[c.Circle]; !ok {
			missing = append(missing, c)
		}
	}
	slog.Info("inserting missing circles", "count", len(missing))

	newlyInserted := make(map[string]struct{}, len(missing))
	for chunk := range slices.Chunk(missing, chunkSize) {
		batch := &pgx.Batch{}
		for _, g := range chunk {
			st := normalizeStatus(g.Status)
			batch.Queue(`
				INSERT INTO collection_circle (name, mega_links, status, status_text, message_id)
				VALUES ($1, $2, $3::circle_status, $4, $5)
				RETURNING id, name, mega_links, status::text, status_text, message_id, modified_at
			`, g.Circle, g.Links, string(st), buildStatusText(g, st), g.MessageID)
		}
		br := pool.SendBatch(ctx, batch)
		for range chunk {
			var r existingCircleRow
			var st string
			if err := br.QueryRow().Scan(&r.id, &r.name, &r.megaLinks, &st, &r.statusText, &r.messageID, &r.modifiedAt); err != nil {
				_ = br.Close()
				return nil, err
			}
			r.status = model.CircleStatus(st)
			existingByName[r.name] = r
			newlyInserted[r.name] = struct{}{}
		}
		if err := br.Close(); err != nil {
			return nil, err
		}
	}
	return newlyInserted, nil
}

func loadChunkReleasesAndTracks(ctx context.Context, pool *pgxpool.Pool, circleIDs []int32) (map[int32][]existingReleaseRow, map[int32][]string, error) {
	relRows, err := pool.Query(ctx, `
		SELECT id, name, size_mb, mega_link, circle_id
		FROM collection_release
		WHERE circle_id = ANY($1::int4[])
	`, circleIDs)
	if err != nil {
		return nil, nil, err
	}
	collectedRels, err := pgx.CollectRows(relRows, pgx.RowToStructByPos[existingReleaseRow])
	if err != nil {
		return nil, nil, err
	}

	releasesByCircle := make(map[int32][]existingReleaseRow)
	existingReleaseIDs := make([]int32, 0, len(collectedRels))
	for _, r := range collectedRels {
		releasesByCircle[r.circleID] = append(releasesByCircle[r.circleID], r)
		existingReleaseIDs = append(existingReleaseIDs, r.id)
	}

	tracksByRelease := make(map[int32][]string)
	for idChunk := range slices.Chunk(existingReleaseIDs, chunkSize) {
		tRows, err := pool.Query(ctx, `
			SELECT release_id, name
			FROM collection_track
			WHERE release_id = ANY($1::int4[])
		`, idChunk)
		if err != nil {
			return nil, nil, err
		}
		type trackRow struct {
			ReleaseID int32
			Name      string
		}
		collectedTracks, err := pgx.CollectRows(tRows, pgx.RowToStructByPos[trackRow])
		if err != nil {
			return nil, nil, err
		}
		for _, t := range collectedTracks {
			tracksByRelease[t.ReleaseID] = append(tracksByRelease[t.ReleaseID], t.Name)
		}
	}
	return releasesByCircle, tracksByRelease, nil
}

func planCircleSync(
	group model.CrawledGroup,
	currentCircle existingCircleRow,
	existing []existingReleaseRow,
	tracksByRelease map[int32][]string,
	isNew bool,
) (*preparedCirclePlan, error) {
	id := currentCircle.id
	existingByLink := make(map[string]existingReleaseRow, len(existing))
	for _, r := range existing {
		existingByLink[r.megaLink] = r
	}
	incoming := make(map[string]struct{}, len(group.Releases))
	for _, r := range group.Releases {
		incoming[r.Link] = struct{}{}
	}

	var toDeleteIDs []int32
	for _, r := range existing {
		if _, ok := incoming[r.megaLink]; !ok {
			toDeleteIDs = append(toDeleteIDs, r.id)
		}
	}

	var releasesToInsert []releaseInsertItem
	var releasesToUpdate []releaseUpdateItem
	var releaseIDsClearTrk []int32
	var tracksForUpdatedRel []trackInsertItem

	for _, item := range group.Releases {
		sizeMB := bytesToMB(item.SizeBytes)
		current, ok := existingByLink[item.Link]
		if !ok {
			releasesToInsert = append(releasesToInsert, releaseInsertItem{
				name:   item.Name,
				link:   item.Link,
				sizeMB: sizeMB,
				files:  item.Files,
			})
			continue
		}

		relMetaChanged := current.name != item.Name || current.sizeMB != sizeMB
		prevTracks := tracksByRelease[current.id]
		nextTrackNames := make([]string, len(item.Files))
		for i, f := range item.Files {
			nextTrackNames[i] = f.Name
		}
		tracksChanged := !sameSortedStrings(prevTracks, nextTrackNames)

		if relMetaChanged {
			releasesToUpdate = append(releasesToUpdate, releaseUpdateItem{
				id:     current.id,
				name:   item.Name,
				sizeMB: sizeMB,
			})
		}
		if relMetaChanged || tracksChanged {
			releaseIDsClearTrk = append(releaseIDsClearTrk, current.id)
			for _, f := range item.Files {
				tracksForUpdatedRel = append(tracksForUpdatedRel, trackInsertItem{
					name:      f.Name,
					circleID:  id,
					releaseID: current.id,
				})
			}
		}
	}

	nextStatus := normalizeStatus(group.Status)
	nextStatusText := buildStatusText(group, nextStatus)
	metaChanged := currentCircle.status != nextStatus ||
		currentCircle.statusText != nextStatusText ||
		!work.PtrEqual(currentCircle.messageID, group.MessageID) ||
		!slices.Equal(currentCircle.megaLinks, group.Links)

	nextModAt := db.ParseModifiedAt(group.ModifiedAt)
	hasRelChanges := len(toDeleteIDs) > 0 || len(releasesToInsert) > 0 || len(releasesToUpdate) > 0 || len(releaseIDsClearTrk) > 0
	if !isNew && !metaChanged && !hasRelChanges {
		if db.NeedsModifiedAtUpdate(currentCircle.modifiedAt, nextModAt) {
			return &preparedCirclePlan{
				circleID:       id,
				circleName:     group.Circle,
				nextModifiedAt: nextModAt,
				modifiedAtOnly: true,
			}, nil
		}
		return nil, nil
	}

	releaseNames := make([]string, len(group.Releases))
	var trackNames []string
	for i, r := range group.Releases {
		releaseNames[i] = r.Name
		for _, f := range r.Files {
			trackNames = append(trackNames, f.Name)
		}
	}
	search, err := db.PrepareWeightedSearchVector([]string{group.Circle}, releaseNames, trackNames)
	if err != nil {
		return nil, err
	}

	return &preparedCirclePlan{
		circleID:            id,
		circleName:          group.Circle,
		toDeleteIDs:         toDeleteIDs,
		releasesToInsert:    releasesToInsert,
		releasesToUpdate:    releasesToUpdate,
		releaseIDsClearTrk:  releaseIDsClearTrk,
		tracksForUpdatedRel: tracksForUpdatedRel,
		nextLinks:           group.Links,
		nextStatus:          nextStatus,
		nextStatusText:      nextStatusText,
		nextMessageID:       group.MessageID,
		nextModifiedAt:      nextModAt,
		metaChanged:         metaChanged,
		search:              search,
	}, nil
}

func applyCirclePlans(ctx context.Context, pool *pgxpool.Pool, plans []*preparedCirclePlan, totalCircles int, processed *atomic.Int64) (chunkStat, error) {
	var stat chunkStat
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		for _, plan := range plans {
			if len(plan.toDeleteIDs) > 0 {
				stat.deleted += len(plan.toDeleteIDs)
				if err := db.DeleteByIDsInChunks(ctx, tx, "collection_release", "id", plan.toDeleteIDs, chunkSize); err != nil {
					return err
				}
			}

			if len(plan.releasesToUpdate) > 0 {
				stat.updated += len(plan.releasesToUpdate)
				uIDs := make([]int32, len(plan.releasesToUpdate))
				uNames := make([]string, len(plan.releasesToUpdate))
				uSizes := make([]int32, len(plan.releasesToUpdate))
				for i, u := range plan.releasesToUpdate {
					uIDs[i] = u.id
					uNames[i] = u.name
					uSizes[i] = u.sizeMB
				}
				if _, err := tx.Exec(ctx, `
					UPDATE collection_release AS r
					SET name = v.name, size_mb = v.size_mb
					FROM unnest($1::int4[], $2::text[], $3::int4[]) AS v(id, name, size_mb)
					WHERE r.id = v.id
				`, uIDs, uNames, uSizes); err != nil {
					return err
				}
			}

			if len(plan.releaseIDsClearTrk) > 0 {
				if err := db.DeleteByIDsInChunks(ctx, tx, "collection_track", "release_id", plan.releaseIDsClearTrk, chunkSize); err != nil {
					return err
				}
			}

			tracksToInsert := slices.Clone(plan.tracksForUpdatedRel)
			stat.inserted += len(plan.tracksForUpdatedRel)

			for rChunk := range slices.Chunk(plan.releasesToInsert, chunkSize) {
				cIDs := make([]int32, len(rChunk))
				rNames := make([]string, len(rChunk))
				rLinks := make([]string, len(rChunk))
				rSizes := make([]int32, len(rChunk))
				for i, r := range rChunk {
					cIDs[i] = plan.circleID
					rNames[i] = r.name
					rLinks[i] = r.link
					rSizes[i] = r.sizeMB
				}
				rows, err := tx.Query(ctx, `
					INSERT INTO collection_release (circle_id, name, mega_link, size_mb)
					SELECT * FROM unnest($1::int4[], $2::text[], $3::text[], $4::int4[])
					RETURNING id, mega_link
				`, cIDs, rNames, rLinks, rSizes)
				if err != nil {
					return err
				}
				type insertedRel struct {
					ID   int32
					Link string
				}
				inserted, err := pgx.CollectRows(rows, pgx.RowToStructByPos[insertedRel])
				if err != nil {
					return err
				}
				idMap := make(map[string]int32, len(inserted))
				for _, r := range inserted {
					idMap[r.Link] = r.ID
					stat.inserted++
				}

				for _, r := range rChunk {
					if rID, ok := idMap[r.link]; ok && len(r.files) > 0 {
						stat.inserted += len(r.files)
						for _, f := range r.files {
							tracksToInsert = append(tracksToInsert, trackInsertItem{
								name:      f.Name,
								circleID:  plan.circleID,
								releaseID: rID,
							})
						}
					}
				}
			}

			if len(tracksToInsert) > 0 {
				_, err := tx.CopyFrom(
					ctx,
					pgx.Identifier{"collection_track"},
					[]string{"name", "circle_id", "release_id"},
					pgx.CopyFromSlice(len(tracksToInsert), func(i int) ([]any, error) {
						t := tracksToInsert[i]
						return []any{t.name, t.circleID, t.releaseID}, nil
					}),
				)
				if err != nil {
					return err
				}
			}

			if plan.metaChanged {
				stat.updated++
			}

			if _, err := tx.Exec(ctx, updateCircleSQL,
				plan.nextLinks,
				string(plan.nextStatus),
				plan.nextStatusText,
				plan.nextMessageID,
				plan.nextModifiedAt,
				plan.circleID,
				plan.search.AText,
				plan.search.ARomaji,
				plan.search.BText,
				plan.search.BRomaji,
				plan.search.CText,
				plan.search.CRomaji,
			); err != nil {
				return err
			}

			n := processed.Add(1)
			slog.Info("synchronized circle", "progress", n, "total", totalCircles, "circle", plan.circleName)
		}
		return nil
	})
	return stat, err
}

func Push(ctx context.Context, cfg config.Config, inputArg string, existingPool *pgxpool.Pool) error {
	inputPath := cfg.ResolvePath(inputArg, "dist/collections/releases.json")
	input, err := jsonfile.Read[model.CrawlOutputPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Groups == nil {
		return errors.New("collections: invalid input JSON: expected top-level 'groups' array")
	}

	circles := make([]model.CrawledGroup, 0, len(input.Groups))
	for _, g := range input.Groups {
		norm, err := normalizeCircle(g)
		if err != nil {
			return err
		}
		circles = append(circles, norm)
	}
	if len(circles) == 0 {
		slog.Info("no groups found; nothing to push")
		return nil
	}

	return db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		existingByName, err := loadExistingCircles(ctx, pool, circles)
		if err != nil {
			return err
		}
		newlyInserted, err := insertMissingCircles(ctx, pool, circles, existingByName)
		if err != nil {
			return err
		}

		toSync := make([]model.CrawledGroup, 0, len(circles))
		skippedCount := 0
		for _, g := range circles {
			_, isNew := newlyInserted[g.Circle]
			if !isNew {
				if existing, ok := existingByName[g.Circle]; ok && db.ShouldSkipByModifiedAt(existing.modifiedAt, g.ModifiedAt, cfg.ForceFull) {
					skippedCount++
					continue
				}
			}
			toSync = append(toSync, g)
		}

		circleChunks := slices.Collect(slices.Chunk(toSync, circleTxChunkSize))
		var processed atomic.Int64
		var modAtUpdated atomic.Int64

		stats, err := work.Map(ctx, circleChunks, syncConcurrency, func(ctx context.Context, chunk []model.CrawledGroup) (chunkStat, error) {
			return work.DoValue(ctx, work.RetryOptions{
				MaxAttempts: 3,
				BaseDelay:   time.Second,
			}, func(ctx context.Context) (chunkStat, error) {
				chunkCircleIDs := make([]int32, len(chunk))
				for i, g := range chunk {
					row, ok := existingByName[g.Circle]
					if !ok {
						return chunkStat{}, fmt.Errorf("collections: couldn't find id for %s", g.Circle)
					}
					chunkCircleIDs[i] = row.id
				}

				releasesByCircle, tracksByRelease, err := loadChunkReleasesAndTracks(ctx, pool, chunkCircleIDs)
				if err != nil {
					return chunkStat{}, err
				}

				maybePlans, err := work.Map(ctx, chunk, max(1, runtime.GOMAXPROCS(0)), func(_ context.Context, group model.CrawledGroup) (*preparedCirclePlan, error) {
					currentCircle := existingByName[group.Circle]
					_, isNew := newlyInserted[group.Circle]
					plan, err := planCircleSync(group, currentCircle, releasesByCircle[currentCircle.id], tracksByRelease, isNew)
					if err != nil {
						return nil, err
					}
					if plan == nil {
						processed.Add(1)
					}
					return plan, nil
				})
				if err != nil {
					return chunkStat{}, err
				}

				var modAtOnly []db.ModifiedAtUpdate
				var plans []*preparedCirclePlan
				for _, p := range maybePlans {
					if p == nil {
						continue
					}
					if p.modifiedAtOnly {
						modAtOnly = append(modAtOnly, db.ModifiedAtUpdate{ID: p.circleID, ModifiedAt: *p.nextModifiedAt})
						continue
					}
					plans = append(plans, p)
				}
				if len(modAtOnly) > 0 {
					if err := db.BatchUpdateModifiedAt(ctx, pool, "collection_circle", "id", modAtOnly, chunkSize); err != nil {
						return chunkStat{}, err
					}
					modAtUpdated.Add(int64(len(modAtOnly)))
					processed.Add(int64(len(modAtOnly)))
				}
				if len(plans) == 0 {
					return chunkStat{}, nil
				}
				return applyCirclePlans(ctx, pool, plans, len(toSync), &processed)
			})
		})
		if err != nil {
			return err
		}

		var iCount, uCount, dCount int
		for _, s := range stats {
			iCount += s.inserted
			uCount += s.updated
			dCount += s.deleted
		}

		if err := db.UpdateServerMeta(ctx, pool, model.MetaLastIndexed); err != nil {
			return err
		}

		var relCount, errCount int
		for _, c := range circles {
			relCount += len(c.Releases)
			errCount += len(c.Errors)
		}
		slog.Info("synchronized collections",
			"circles", len(circles),
			"skipped", skippedCount,
			"modifiedAtUpdated", modAtUpdated.Load(),
			"releases", relCount,
			"errors", errCount,
			"insertions", iCount,
			"updates", uCount,
			"deletions", dCount,
		)
		return nil
	})
}
