package collections

import (
	"cmp"
	"context"
	"encoding/json"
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
	syncConcurrency        = 8
	chunkSize              = 1000
	circleTxChunkSize      = 250
	chunkTrackBudget       = 15000
	releaseInsertChunkSize = 2000
)

var (
	bulkInsertCirclesSQL = fmt.Sprintf(`
		INSERT INTO collection_circle (name, mega_links, status, status_text, message_id, created_at, modified_at, search_vector)
		SELECT
			v.name,
			ARRAY(SELECT jsonb_array_elements_text(v.mega_links::jsonb)),
			v.status::circle_status,
			v.status_text,
			v.message_id,
			COALESCE(v.created_at, now()),
			v.modified_at,
			%s
		FROM unnest(
			$1::text[],
			$2::text[],
			$3::text[],
			$4::text[],
			$5::text[],
			$6::timestamptz[],
			$7::timestamptz[],
			$8::text[],
			$9::text[],
			$10::text[],
			$11::text[],
			$12::text[],
			$13::text[]
		) AS v(name, mega_links, status, status_text, message_id, created_at, modified_at, a_text, a_romaji, b_text, b_romaji, c_text, c_romaji)
		RETURNING id, name
	`, db.SearchVectorSQLExpr("v.a_text", "v.a_romaji", "v.b_text", "v.b_romaji", "v.c_text", "v.c_romaji"))

	bulkUpdateCirclesSQL = fmt.Sprintf(`
		UPDATE collection_circle AS c
		SET name = v.name,
			mega_links = ARRAY(SELECT jsonb_array_elements_text(v.mega_links::jsonb)),
			status = v.status::circle_status,
			status_text = v.status_text,
			message_id = v.message_id,
			created_at = COALESCE(v.created_at, c.created_at),
			modified_at = COALESCE(v.modified_at, c.modified_at),
			search_vector = CASE WHEN v.update_sv THEN %s ELSE c.search_vector END
		FROM unnest(
			$1::int4[],
			$2::text[],
			$3::text[],
			$4::text[],
			$5::text[],
			$6::text[],
			$7::timestamptz[],
			$8::timestamptz[],
			$9::bool[],
			$10::text[],
			$11::text[],
			$12::text[],
			$13::text[],
			$14::text[],
			$15::text[]
		) AS v(id, name, mega_links, status, status_text, message_id, created_at, modified_at, update_sv, a_text, a_romaji, b_text, b_romaji, c_text, c_romaji)
		WHERE c.id = v.id
	`, db.SearchVectorSQLExpr("v.a_text", "v.a_romaji", "v.b_text", "v.b_romaji", "v.c_text", "v.c_romaji"))
)

type existingCircleRow struct {
	id         int32
	name       string
	megaLinks  []string
	status     model.CircleStatus
	statusText string
	messageID  *string
	createdAt  time.Time
	modifiedAt *time.Time
}

type existingReleaseRow struct {
	ID       int32
	Name     string
	SizeMB   int32
	MegaLink string
	CircleID int32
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
	isNew               bool
	toDeleteIDs         []int32
	releasesToInsert    []releaseInsertItem
	releasesToUpdate    []releaseUpdateItem
	releaseIDsClearTrk  []int32
	tracksForUpdatedRel []trackInsertItem
	nextLinks           []string
	nextStatus          model.CircleStatus
	nextStatusText      string
	nextMessageID       *string
	nextCreatedAt       *time.Time
	nextModifiedAt      *time.Time
	metaChanged         bool
	searchChanged       bool
	modifiedAtOnly      bool
	createdAtOnly       bool
	search              db.WeightedSearchFields
}

type chunkStat struct {
	inserted     int
	updated      int
	deleted      int
	modAtUpdated int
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

func marshalStringArrayJSON(items []string) (string, error) {
	if len(items) == 0 {
		return "[]", nil
	}
	b, err := json.Marshal(items)
	if err != nil {
		return "", err
	}
	return string(b), nil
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
			CreatedAt:        normalizeStringPtr(c.CreatedAt),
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

func sharesAnyString(a, b []string) bool {
	if len(a) == 0 || len(b) == 0 {
		return false
	}
	set := make(map[string]struct{}, len(a))
	for _, s := range a {
		set[s] = struct{}{}
	}
	for _, s := range b {
		if _, ok := set[s]; ok {
			return true
		}
	}
	return false
}

func matchExistingCircles(circles []model.CrawledGroup, existingByName map[string]existingCircleRow) map[string]existingCircleRow {
	matched := make(map[string]existingCircleRow, len(circles))
	claimedIDs := make(map[int32]bool, len(circles))

	// Pass 1: exact name matches always claim their existing circle row first.
	for _, g := range circles {
		if row, ok := existingByName[g.Circle]; ok {
			matched[g.Circle] = row
			claimedIDs[row.id] = true
		}
	}

	// Pass 2: match newly qualified circles against unclaimed base-name rows
	// when confirmed by a shared MEGA link or Discord message ID.
	type renameCandidate struct {
		circle string
		row    existingCircleRow
		prio   int
	}
	candidatesByID := make(map[int32][]renameCandidate)
	var candidateOrder []int32

	for _, g := range circles {
		if _, ok := matched[g.Circle]; ok {
			continue
		}
		for _, base := range db.CircleBaseNames(g.Circle) {
			row, ok := existingByName[base]
			if !ok || claimedIDs[row.id] {
				continue
			}
			linkMatch := sharesAnyString(row.megaLinks, g.Links)
			msgMatch := row.messageID != nil && g.MessageID != nil && *row.messageID == *g.MessageID
			if !linkMatch && !msgMatch {
				continue
			}
			prio := 1
			if linkMatch {
				prio = 2
			}
			if _, exists := candidatesByID[row.id]; !exists {
				candidateOrder = append(candidateOrder, row.id)
			}
			candidatesByID[row.id] = append(candidatesByID[row.id], renameCandidate{
				circle: g.Circle,
				row:    row,
				prio:   prio,
			})
			break
		}
	}

	for _, rowID := range candidateOrder {
		cands := candidatesByID[rowID]
		best := cands[0]
		for _, c := range cands[1:] {
			if c.prio > best.prio {
				best = c
			}
		}
		matched[best.circle] = best.row
		claimedIDs[rowID] = true
	}

	return matched
}

func loadExistingCircles(ctx context.Context, pool *pgxpool.Pool) (map[string]existingCircleRow, error) {
	slog.Info("loading existing circles")
	rows, err := pool.Query(ctx, `
		SELECT id, name, mega_links, status::text, status_text, message_id, created_at, modified_at
		FROM collection_circle
	`)
	if err != nil {
		return nil, err
	}
	collected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (existingCircleRow, error) {
		var r existingCircleRow
		var st string
		err := row.Scan(&r.id, &r.name, &r.megaLinks, &st, &r.statusText, &r.messageID, &r.createdAt, &r.modifiedAt)
		r.status = model.CircleStatus(st)
		return r, err
	})
	if err != nil {
		return nil, err
	}

	existingByName := make(map[string]existingCircleRow, len(collected))
	for _, r := range collected {
		existingByName[r.name] = r
	}
	return existingByName, nil
}

func loadChunkReleasesAndTracks(ctx context.Context, pool *pgxpool.Pool, circleIDs []int32) (map[int32][]existingReleaseRow, map[int32][]string, error) {
	releasesByCircle := make(map[int32][]existingReleaseRow)
	tracksByRelease := make(map[int32][]string)
	if len(circleIDs) == 0 {
		return releasesByCircle, tracksByRelease, nil
	}

	batch := &pgx.Batch{}
	batch.Queue(`
		SELECT id, name, size_mb, mega_link, circle_id
		FROM collection_release
		WHERE circle_id = ANY($1::int4[])
	`, circleIDs)
	batch.Queue(`
		SELECT release_id, name
		FROM collection_track
		WHERE circle_id = ANY($1::int4[])
	`, circleIDs)

	br := pool.SendBatch(ctx, batch)
	defer br.Close()

	relRows, err := br.Query()
	if err != nil {
		return nil, nil, err
	}
	collectedRels, err := pgx.CollectRows(relRows, pgx.RowToStructByPos[existingReleaseRow])
	if err != nil {
		return nil, nil, err
	}
	for _, r := range collectedRels {
		releasesByCircle[r.CircleID] = append(releasesByCircle[r.CircleID], r)
	}

	tRows, err := br.Query()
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

	if err := br.Close(); err != nil {
		return nil, nil, err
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
		existingByLink[r.MegaLink] = r
	}
	incoming := make(map[string]struct{}, len(group.Releases))
	for _, r := range group.Releases {
		incoming[r.Link] = struct{}{}
	}

	var toDeleteIDs []int32
	for _, r := range existing {
		if _, ok := incoming[r.MegaLink]; !ok {
			toDeleteIDs = append(toDeleteIDs, r.ID)
		}
	}

	var releasesToInsert []releaseInsertItem
	var releasesToUpdate []releaseUpdateItem
	var releaseIDsClearTrk []int32
	var tracksForUpdatedRel []trackInsertItem
	relNameChanged := false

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

		relMetaChanged := current.Name != item.Name || current.SizeMB != sizeMB
		if current.Name != item.Name {
			relNameChanged = true
		}

		tracksChanged := false
		prevTracks := tracksByRelease[current.ID]
		if len(prevTracks) != len(item.Files) {
			tracksChanged = true
		} else if len(item.Files) > 0 {
			nextTrackNames := make([]string, len(item.Files))
			for i, f := range item.Files {
				nextTrackNames[i] = f.Name
			}
			tracksChanged = !sameSortedStrings(prevTracks, nextTrackNames)
		}

		if relMetaChanged {
			releasesToUpdate = append(releasesToUpdate, releaseUpdateItem{
				id:     current.ID,
				name:   item.Name,
				sizeMB: sizeMB,
			})
		}
		if tracksChanged {
			releaseIDsClearTrk = append(releaseIDsClearTrk, current.ID)
			for _, f := range item.Files {
				tracksForUpdatedRel = append(tracksForUpdatedRel, trackInsertItem{
					name:      f.Name,
					circleID:  id,
					releaseID: current.ID,
				})
			}
		}
	}

	nextStatus := normalizeStatus(group.Status)
	nextStatusText := buildStatusText(group, nextStatus)
	metaChanged := isNew ||
		currentCircle.name != group.Circle ||
		currentCircle.status != nextStatus ||
		currentCircle.statusText != nextStatusText ||
		!work.PtrEqual(currentCircle.messageID, group.MessageID) ||
		!slices.Equal(currentCircle.megaLinks, group.Links)

	nextCreatedAt := db.ParseModifiedAt(group.CreatedAt)
	nextModAt := db.ParseModifiedAt(group.ModifiedAt)
	hasRelChanges := len(toDeleteIDs) > 0 || len(releasesToInsert) > 0 || len(releasesToUpdate) > 0 || len(releaseIDsClearTrk) > 0
	if !isNew && !metaChanged && !hasRelChanges {
		needsMod := db.NeedsModifiedAtUpdate(currentCircle.modifiedAt, nextModAt)
		needsCreated := db.NeedsCreatedAtUpdate(currentCircle.createdAt, nextCreatedAt)
		if needsMod || needsCreated {
			return &preparedCirclePlan{
				circleID:       id,
				circleName:     group.Circle,
				nextCreatedAt:  nextCreatedAt,
				nextModifiedAt: nextModAt,
				modifiedAtOnly: needsMod,
				createdAtOnly:  needsCreated,
			}, nil
		}
		return nil, nil
	}

	searchChanged := isNew ||
		currentCircle.name != group.Circle ||
		len(toDeleteIDs) > 0 ||
		len(releasesToInsert) > 0 ||
		relNameChanged ||
		len(releaseIDsClearTrk) > 0

	var search db.WeightedSearchFields
	if searchChanged {
		releaseNames := make([]string, len(group.Releases))
		var trackNames []string
		for i, r := range group.Releases {
			releaseNames[i] = r.Name
			for _, f := range r.Files {
				trackNames = append(trackNames, f.Name)
			}
		}
		var err error
		search, err = db.PrepareWeightedSearchVector([]string{group.Circle}, releaseNames, trackNames)
		if err != nil {
			return nil, err
		}
	}

	return &preparedCirclePlan{
		circleID:            id,
		circleName:          group.Circle,
		isNew:               isNew,
		toDeleteIDs:         toDeleteIDs,
		releasesToInsert:    releasesToInsert,
		releasesToUpdate:    releasesToUpdate,
		releaseIDsClearTrk:  releaseIDsClearTrk,
		tracksForUpdatedRel: tracksForUpdatedRel,
		nextLinks:           group.Links,
		nextStatus:          nextStatus,
		nextStatusText:      nextStatusText,
		nextMessageID:       group.MessageID,
		nextCreatedAt:       nextCreatedAt,
		nextModifiedAt:      nextModAt,
		metaChanged:         metaChanged,
		searchChanged:       searchChanged,
		search:              search,
	}, nil
}

func applyCirclePlans(ctx context.Context, pool *pgxpool.Pool, plans []*preparedCirclePlan) (chunkStat, error) {
	var stat chunkStat
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		stat = chunkStat{}
		if _, err := tx.Exec(ctx, "SET LOCAL synchronous_commit = off"); err != nil {
			return err
		}

		circleIDs := make([]int32, len(plans))
		var newPlanIndices []int
		var existingPlanIndices []int
		for i, plan := range plans {
			if plan.isNew {
				newPlanIndices = append(newPlanIndices, i)
			} else {
				circleIDs[i] = plan.circleID
				existingPlanIndices = append(existingPlanIndices, i)
			}
		}

		// Step A: Bulk insert new circles with search_vector and modified_at in one statement.
		if len(newPlanIndices) > 0 {
			n := len(newPlanIndices)
			names := make([]string, n)
			linksJSON := make([]string, n)
			statuses := make([]string, n)
			statusTexts := make([]string, n)
			messageIDs := make([]*string, n)
			createdAts := make([]*time.Time, n)
			modifiedAts := make([]*time.Time, n)
			aText := make([]string, n)
			aRomaji := make([]string, n)
			bText := make([]string, n)
			bRomaji := make([]string, n)
			cText := make([]string, n)
			cRomaji := make([]string, n)

			for j, idx := range newPlanIndices {
				p := plans[idx]
				lj, err := marshalStringArrayJSON(p.nextLinks)
				if err != nil {
					return err
				}
				names[j] = p.circleName
				linksJSON[j] = lj
				statuses[j] = string(p.nextStatus)
				statusTexts[j] = p.nextStatusText
				messageIDs[j] = p.nextMessageID
				createdAts[j] = p.nextCreatedAt
				modifiedAts[j] = p.nextModifiedAt
				aText[j] = p.search.AText
				aRomaji[j] = p.search.ARomaji
				bText[j] = p.search.BText
				bRomaji[j] = p.search.BRomaji
				cText[j] = p.search.CText
				cRomaji[j] = p.search.CRomaji
			}

			rows, err := tx.Query(ctx, bulkInsertCirclesSQL,
				names, linksJSON, statuses, statusTexts, messageIDs, createdAts, modifiedAts,
				aText, aRomaji, bText, bRomaji, cText, cRomaji,
			)
			if err != nil {
				return err
			}
			type insertedCircle struct {
				ID   int32
				Name string
			}
			inserted, err := pgx.CollectRows(rows, pgx.RowToStructByPos[insertedCircle])
			if err != nil {
				return err
			}
			idByName := make(map[string]int32, len(inserted))
			for _, ic := range inserted {
				idByName[ic.Name] = ic.ID
			}
			for _, idx := range newPlanIndices {
				id, ok := idByName[plans[idx].circleName]
				if !ok {
					return fmt.Errorf("collections: missing inserted circle id for %q", plans[idx].circleName)
				}
				circleIDs[idx] = id
			}
			stat.inserted += n
		}

		// Step B: Bulk delete removed releases across all plans.
		var allDeleteReleaseIDs []int32
		for _, plan := range plans {
			allDeleteReleaseIDs = append(allDeleteReleaseIDs, plan.toDeleteIDs...)
		}
		if len(allDeleteReleaseIDs) > 0 {
			stat.deleted += len(allDeleteReleaseIDs)
			if err := db.DeleteByIDsInChunks(ctx, tx, "collection_release", "id", allDeleteReleaseIDs, chunkSize); err != nil {
				return err
			}
		}

		// Step C: Bulk update changed releases across all plans.
		var allReleasesToUpdate []releaseUpdateItem
		for _, plan := range plans {
			allReleasesToUpdate = append(allReleasesToUpdate, plan.releasesToUpdate...)
		}
		if len(allReleasesToUpdate) > 0 {
			stat.updated += len(allReleasesToUpdate)
			for uChunk := range slices.Chunk(allReleasesToUpdate, chunkSize) {
				uIDs := make([]int32, len(uChunk))
				uNames := make([]string, len(uChunk))
				uSizes := make([]int32, len(uChunk))
				for i, u := range uChunk {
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
		}

		// Step D: Bulk delete tracks for updated releases across all plans.
		var allClearTrackRelIDs []int32
		for _, plan := range plans {
			allClearTrackRelIDs = append(allClearTrackRelIDs, plan.releaseIDsClearTrk...)
		}
		if len(allClearTrackRelIDs) > 0 {
			if err := db.DeleteByIDsInChunks(ctx, tx, "collection_track", "release_id", allClearTrackRelIDs, chunkSize); err != nil {
				return err
			}
		}

		// Step E: Bulk insert new releases across all plans.
		type pendingReleaseInsert struct {
			circleID int32
			item     releaseInsertItem
		}
		var pendingReleases []pendingReleaseInsert
		var allTracksToInsert []trackInsertItem
		for i, plan := range plans {
			cid := circleIDs[i]
			for _, r := range plan.releasesToInsert {
				pendingReleases = append(pendingReleases, pendingReleaseInsert{circleID: cid, item: r})
			}
			allTracksToInsert = append(allTracksToInsert, plan.tracksForUpdatedRel...)
		}
		stat.inserted += len(allTracksToInsert)

		type releaseKey struct {
			circleID int32
			link     string
		}
		for rChunk := range slices.Chunk(pendingReleases, releaseInsertChunkSize) {
			cIDs := make([]int32, len(rChunk))
			rNames := make([]string, len(rChunk))
			rLinks := make([]string, len(rChunk))
			rSizes := make([]int32, len(rChunk))
			for i, pr := range rChunk {
				cIDs[i] = pr.circleID
				rNames[i] = pr.item.name
				rLinks[i] = pr.item.link
				rSizes[i] = pr.item.sizeMB
			}
			rows, err := tx.Query(ctx, `
				INSERT INTO collection_release (circle_id, name, mega_link, size_mb)
				SELECT * FROM unnest($1::int4[], $2::text[], $3::text[], $4::int4[])
				RETURNING id, circle_id, mega_link
			`, cIDs, rNames, rLinks, rSizes)
			if err != nil {
				return err
			}
			type insertedRel struct {
				ID       int32
				CircleID int32
				Link     string
			}
			inserted, err := pgx.CollectRows(rows, pgx.RowToStructByPos[insertedRel])
			if err != nil {
				return err
			}
			idMap := make(map[releaseKey]int32, len(inserted))
			for _, r := range inserted {
				idMap[releaseKey{circleID: r.CircleID, link: r.Link}] = r.ID
			}
			stat.inserted += len(inserted)

			for _, pr := range rChunk {
				rID, ok := idMap[releaseKey{circleID: pr.circleID, link: pr.item.link}]
				if !ok || len(pr.item.files) == 0 {
					continue
				}
				stat.inserted += len(pr.item.files)
				for _, f := range pr.item.files {
					allTracksToInsert = append(allTracksToInsert, trackInsertItem{
						name:      f.Name,
						circleID:  pr.circleID,
						releaseID: rID,
					})
				}
			}
		}

		// Step F: Single bulk CopyFrom for all tracks in the chunk.
		if len(allTracksToInsert) > 0 {
			_, err := tx.CopyFrom(
				ctx,
				pgx.Identifier{"collection_track"},
				[]string{"name", "circle_id", "release_id"},
				pgx.CopyFromSlice(len(allTracksToInsert), func(i int) ([]any, error) {
					t := allTracksToInsert[i]
					return []any{t.name, t.circleID, t.releaseID}, nil
				}),
			)
			if err != nil {
				return err
			}
		}

		// Step G: Bulk update existing circles in one statement.
		if len(existingPlanIndices) > 0 {
			n := len(existingPlanIndices)
			ids := make([]int32, n)
			names := make([]string, n)
			linksJSON := make([]string, n)
			statuses := make([]string, n)
			statusTexts := make([]string, n)
			messageIDs := make([]*string, n)
			createdAts := make([]*time.Time, n)
			modifiedAts := make([]*time.Time, n)
			updateSV := make([]bool, n)
			aText := make([]string, n)
			aRomaji := make([]string, n)
			bText := make([]string, n)
			bRomaji := make([]string, n)
			cText := make([]string, n)
			cRomaji := make([]string, n)

			for j, idx := range existingPlanIndices {
				p := plans[idx]
				if p.metaChanged {
					stat.updated++
				}
				lj, err := marshalStringArrayJSON(p.nextLinks)
				if err != nil {
					return err
				}
				ids[j] = circleIDs[idx]
				names[j] = p.circleName
				linksJSON[j] = lj
				statuses[j] = string(p.nextStatus)
				statusTexts[j] = p.nextStatusText
				messageIDs[j] = p.nextMessageID
				createdAts[j] = p.nextCreatedAt
				modifiedAts[j] = p.nextModifiedAt
				updateSV[j] = p.searchChanged
				aText[j] = p.search.AText
				aRomaji[j] = p.search.ARomaji
				bText[j] = p.search.BText
				bRomaji[j] = p.search.BRomaji
				cText[j] = p.search.CText
				cRomaji[j] = p.search.CRomaji
			}

			if _, err := tx.Exec(ctx, bulkUpdateCirclesSQL,
				ids, names, linksJSON, statuses, statusTexts, messageIDs, createdAts, modifiedAts, updateSV,
				aText, aRomaji, bText, bRomaji, cText, cRomaji,
			); err != nil {
				return err
			}
		}

		return nil
	})
	return stat, err
}

func groupWeight(g model.CrawledGroup) int {
	weight := len(g.Releases)
	for _, r := range g.Releases {
		weight += len(r.Files)
	}
	return weight
}

func buildWeightedChunks(groups []model.CrawledGroup, maxCircles, maxWeight int) [][]model.CrawledGroup {
	if len(groups) == 0 {
		return nil
	}
	if maxCircles <= 0 {
		maxCircles = len(groups)
	}
	if maxWeight <= 0 {
		maxWeight = 1
	}

	sorted := slices.Clone(groups)
	slices.SortFunc(sorted, func(a, b model.CrawledGroup) int {
		if c := cmp.Compare(groupWeight(b), groupWeight(a)); c != 0 {
			return c
		}
		return cmp.Compare(a.Circle, b.Circle)
	})

	var chunks [][]model.CrawledGroup
	var cur []model.CrawledGroup
	curWeight := 0

	for _, g := range sorted {
		w := groupWeight(g)
		if len(cur) > 0 && (len(cur) >= maxCircles || curWeight+w > maxWeight) {
			chunks = append(chunks, cur)
			cur = nil
			curWeight = 0
		}
		cur = append(cur, g)
		curWeight += w
	}
	if len(cur) > 0 {
		chunks = append(chunks, cur)
	}
	return chunks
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
		existingByName, err := loadExistingCircles(ctx, pool)
		if err != nil {
			return err
		}
		matchedExisting := matchExistingCircles(circles, existingByName)

		toSync := make([]model.CrawledGroup, 0, len(circles))
		var skippedCreatedAt []db.CreatedAtUpdate
		skippedCount := 0
		for _, g := range circles {
			if existing, ok := matchedExisting[g.Circle]; ok && existing.name == g.Circle && db.ShouldSkipByModifiedAt(existing.modifiedAt, g.ModifiedAt, cfg.ForceFull) {
				skippedCount++
				if srcCreatedAt := db.ParseModifiedAt(g.CreatedAt); db.NeedsCreatedAtUpdate(existing.createdAt, srcCreatedAt) {
					skippedCreatedAt = append(skippedCreatedAt, db.CreatedAtUpdate{ID: existing.id, CreatedAt: *srcCreatedAt})
				}
				continue
			}
			toSync = append(toSync, g)
		}
		if err := db.BatchUpdateCreatedAt(ctx, pool, "collection_circle", "id", skippedCreatedAt, chunkSize); err != nil {
			return err
		}

		circleChunks := buildWeightedChunks(toSync, circleTxChunkSize, chunkTrackBudget)
		activeWorkers := min(syncConcurrency, max(1, len(circleChunks)))
		planConcurrency := max(1, runtime.GOMAXPROCS(0)/activeWorkers)
		var processed atomic.Int64
		var modAtUpdated atomic.Int64

		stats, err := work.Map(ctx, circleChunks, syncConcurrency, func(ctx context.Context, chunk []model.CrawledGroup) (chunkStat, error) {
			stat, err := work.DoValue(ctx, work.RetryOptions{
				MaxAttempts: 3,
				BaseDelay:   time.Second,
			}, func(ctx context.Context) (chunkStat, error) {
				existingCircleIDs := make([]int32, 0, len(chunk))
				for _, g := range chunk {
					if row, ok := matchedExisting[g.Circle]; ok {
						existingCircleIDs = append(existingCircleIDs, row.id)
					}
				}

				releasesByCircle, tracksByRelease, err := loadChunkReleasesAndTracks(ctx, pool, existingCircleIDs)
				if err != nil {
					return chunkStat{}, err
				}

				maybePlans, err := work.Map(ctx, chunk, planConcurrency, func(_ context.Context, group model.CrawledGroup) (*preparedCirclePlan, error) {
					currentCircle, exists := matchedExisting[group.Circle]
					var existingRels []existingReleaseRow
					if exists {
						existingRels = releasesByCircle[currentCircle.id]
					}
					return planCircleSync(group, currentCircle, existingRels, tracksByRelease, !exists)
				})
				if err != nil {
					return chunkStat{}, err
				}

				var modAtOnly []db.ModifiedAtUpdate
				var createdAtOnly []db.CreatedAtUpdate
				var plans []*preparedCirclePlan
				for _, p := range maybePlans {
					if p == nil {
						continue
					}
					if p.modifiedAtOnly || p.createdAtOnly {
						if p.modifiedAtOnly && p.nextModifiedAt != nil {
							modAtOnly = append(modAtOnly, db.ModifiedAtUpdate{ID: p.circleID, ModifiedAt: *p.nextModifiedAt})
						}
						if p.createdAtOnly && p.nextCreatedAt != nil {
							createdAtOnly = append(createdAtOnly, db.CreatedAtUpdate{ID: p.circleID, CreatedAt: *p.nextCreatedAt})
						}
						continue
					}
					plans = append(plans, p)
				}
				if err := db.BatchUpdateModifiedAt(ctx, pool, "collection_circle", "id", modAtOnly, chunkSize); err != nil {
					return chunkStat{}, err
				}
				if err := db.BatchUpdateCreatedAt(ctx, pool, "collection_circle", "id", createdAtOnly, chunkSize); err != nil {
					return chunkStat{}, err
				}

				var stat chunkStat
				if len(plans) > 0 {
					stat, err = applyCirclePlans(ctx, pool, plans)
					if err != nil {
						return chunkStat{}, err
					}
				}
				stat.modAtUpdated = len(modAtOnly)
				return stat, nil
			})
			if err != nil {
				return chunkStat{}, err
			}

			if stat.modAtUpdated > 0 {
				modAtUpdated.Add(int64(stat.modAtUpdated))
			}
			n := processed.Add(int64(len(chunk)))
			slog.Info("synchronized collections chunk",
				"progress", n,
				"total", len(toSync),
				"circles", len(chunk),
				"inserted", stat.inserted,
				"updated", stat.updated,
				"deleted", stat.deleted,
			)
			return stat, nil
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
