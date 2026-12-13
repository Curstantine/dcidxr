package missing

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
	syncConcurrency = 8
	chunkSize       = 1000
	txChunkSize     = 500
)

var (
	bulkInsertMissingDiscographiesSQL = fmt.Sprintf(`
		INSERT INTO missing_discography (circle_name, circle_id, message_id, message_index, notes, created_at, modified_at, search_vector)
		SELECT
			v.circle_name,
			v.circle_id,
			v.message_id,
			v.message_index,
			v.notes,
			COALESCE(v.created_at, now()),
			v.modified_at,
			%s
		FROM unnest(
			$1::text[],
			$2::int4[],
			$3::text[],
			$4::int4[],
			$5::text[],
			$6::timestamptz[],
			$7::timestamptz[],
			$8::text[],
			$9::text[],
			$10::text[],
			$11::text[],
			$12::text[],
			$13::text[]
		) AS v(circle_name, circle_id, message_id, message_index, notes, created_at, modified_at, a_text, a_romaji, b_text, b_romaji, c_text, c_romaji)
		RETURNING id, message_id, message_index
	`, db.SearchVectorSQLExpr("v.a_text", "v.a_romaji", "v.b_text", "v.b_romaji", "v.c_text", "v.c_romaji"))

	bulkUpdateMissingDiscographiesSQL = fmt.Sprintf(`
		UPDATE missing_discography AS m
		SET circle_name = v.circle_name,
			circle_id = v.circle_id,
			notes = v.notes,
			created_at = COALESCE(v.created_at, m.created_at),
			modified_at = COALESCE(v.modified_at, m.modified_at),
			search_vector = CASE WHEN v.update_sv THEN %s ELSE m.search_vector END
		FROM unnest(
			$1::int4[],
			$2::text[],
			$3::int4[],
			$4::text[],
			$5::timestamptz[],
			$6::timestamptz[],
			$7::bool[],
			$8::text[],
			$9::text[],
			$10::text[],
			$11::text[],
			$12::text[],
			$13::text[]
		) AS v(id, circle_name, circle_id, notes, created_at, modified_at, update_sv, a_text, a_romaji, b_text, b_romaji, c_text, c_romaji)
		WHERE m.id = v.id
	`, db.SearchVectorSQLExpr("v.a_text", "v.a_romaji", "v.b_text", "v.b_romaji", "v.c_text", "v.c_romaji"))
)

type existingDiscographyRow struct {
	ID           int32
	MessageID    string
	MessageIndex int
	CircleName   string
	CircleID     *int32
	Notes        *string
	CreatedAt    time.Time
	ModifiedAt   *time.Time
}

type releaseSigItem struct {
	format      string
	formatLabel string
	content     string
	position    int
}

type preparedEntry struct {
	entry           model.MissingDiscographyEntry
	resolvedCircle  *int32
	existingID      *int32
	releasesChanged bool
	searchChanged   bool
	createdAt       *time.Time
	modifiedAt      *time.Time
	modifiedAtOnly  bool
	createdAtOnly   bool
	search          db.WeightedSearchFields
}

type chunkStat struct {
	inserted int
	updated  int
}

func buildReleasesSignature(releases []releaseSigItem) string {
	var b strings.Builder
	for i, r := range releases {
		if i > 0 {
			b.WriteByte('\n')
		}
		fmt.Fprintf(&b, "%d\x00%s\x00%s\x00%s", r.position, r.format, r.formatLabel, r.content)
	}
	return b.String()
}

func entryReleasesSignature(releases []model.MissingReleaseEntry) string {
	items := make([]releaseSigItem, len(releases))
	for i, r := range releases {
		items[i] = releaseSigItem{
			format:      string(r.Format),
			formatLabel: r.FormatLabel,
			content:     r.Content,
			position:    r.Position,
		}
	}
	return buildReleasesSignature(items)
}

func loadExistingDiscographies(ctx context.Context, pool *pgxpool.Pool) ([]existingDiscographyRow, map[string]existingDiscographyRow, error) {
	rows, err := pool.Query(ctx, `
		SELECT id, message_id, message_index, circle_name, circle_id, notes, created_at, modified_at
		FROM missing_discography
	`)
	if err != nil {
		return nil, nil, err
	}
	existingRows, err := pgx.CollectRows(rows, pgx.RowToStructByPos[existingDiscographyRow])
	if err != nil {
		return nil, nil, err
	}
	existingByKey := make(map[string]existingDiscographyRow, len(existingRows))
	for _, r := range existingRows {
		existingByKey[db.EntryKey(r.MessageID, r.MessageIndex)] = r
	}
	return existingRows, existingByKey, nil
}

func loadExistingReleases(ctx context.Context, pool *pgxpool.Pool, existingIDs []int32) (map[int32][]releaseSigItem, error) {
	existingReleases := make(map[int32][]releaseSigItem)
	if len(existingIDs) == 0 {
		return existingReleases, nil
	}
	rRows, err := pool.Query(ctx, `
		SELECT discography_id, format::text, format_label, content, position
		FROM missing_release
		WHERE discography_id = ANY($1::int4[])
		ORDER BY position
	`, existingIDs)
	if err != nil {
		return nil, err
	}
	type relRow struct {
		DiscID int32
		Item   releaseSigItem
	}
	rows, err := pgx.CollectRows(rRows, func(row pgx.CollectableRow) (relRow, error) {
		var rr relRow
		err := row.Scan(&rr.DiscID, &rr.Item.format, &rr.Item.formatLabel, &rr.Item.content, &rr.Item.position)
		return rr, err
	})
	if err != nil {
		return nil, err
	}
	for _, rr := range rows {
		existingReleases[rr.DiscID] = append(existingReleases[rr.DiscID], rr.Item)
	}
	return existingReleases, nil
}

func applyDiscographyPlans(ctx context.Context, pool *pgxpool.Pool, plans []*preparedEntry) (chunkStat, error) {
	var stat chunkStat
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		stat = chunkStat{}
		if _, err := tx.Exec(ctx, "SET LOCAL synchronous_commit = off"); err != nil {
			return err
		}

		var newPlans []*preparedEntry
		var updatePlans []*preparedEntry
		for _, plan := range plans {
			if plan.existingID == nil {
				newPlans = append(newPlans, plan)
			} else {
				updatePlans = append(updatePlans, plan)
			}
		}

		type missingReleaseRow struct {
			discID      int32
			format      string
			formatLabel string
			content     string
			position    int32
		}
		var allReleasesToCopy []missingReleaseRow

		if len(newPlans) > 0 {
			n := len(newPlans)
			circleNames := make([]string, n)
			circleIDs := make([]*int32, n)
			messageIDs := make([]string, n)
			messageIndices := make([]int32, n)
			notes := make([]*string, n)
			createdAts := make([]*time.Time, n)
			modifiedAts := make([]*time.Time, n)
			aText := make([]string, n)
			aRomaji := make([]string, n)
			bText := make([]string, n)
			bRomaji := make([]string, n)
			cText := make([]string, n)
			cRomaji := make([]string, n)

			for i, p := range newPlans {
				circleNames[i] = p.entry.CircleName
				circleIDs[i] = p.resolvedCircle
				messageIDs[i] = p.entry.MessageID
				messageIndices[i] = int32(p.entry.MessageIndex)
				notes[i] = p.entry.Notes
				createdAts[i] = p.createdAt
				modifiedAts[i] = p.modifiedAt
				aText[i] = p.search.AText
				aRomaji[i] = p.search.ARomaji
				bText[i] = p.search.BText
				bRomaji[i] = p.search.BRomaji
				cText[i] = p.search.CText
				cRomaji[i] = p.search.CRomaji
			}

			rows, err := tx.Query(ctx, bulkInsertMissingDiscographiesSQL,
				circleNames, circleIDs, messageIDs, messageIndices, notes, createdAts, modifiedAts,
				aText, aRomaji, bText, bRomaji, cText, cRomaji,
			)
			if err != nil {
				return err
			}
			type insertedDisc struct {
				ID           int32
				MessageID    string
				MessageIndex int
			}
			inserted, err := pgx.CollectRows(rows, pgx.RowToStructByPos[insertedDisc])
			if err != nil {
				return err
			}
			idByKey := make(map[string]int32, len(inserted))
			for _, ins := range inserted {
				idByKey[db.EntryKey(ins.MessageID, ins.MessageIndex)] = ins.ID
			}
			for _, p := range newPlans {
				key := db.EntryKey(p.entry.MessageID, p.entry.MessageIndex)
				discID, ok := idByKey[key]
				if !ok {
					return fmt.Errorf("missing: missing inserted discography id for %q", key)
				}
				for _, r := range p.entry.Releases {
					allReleasesToCopy = append(allReleasesToCopy, missingReleaseRow{
						discID:      discID,
						format:      string(r.Format),
						formatLabel: r.FormatLabel,
						content:     r.Content,
						position:    int32(r.Position),
					})
				}
			}
			stat.inserted += n
		}

		if len(updatePlans) > 0 {
			n := len(updatePlans)
			ids := make([]int32, n)
			circleNames := make([]string, n)
			circleIDs := make([]*int32, n)
			notes := make([]*string, n)
			createdAts := make([]*time.Time, n)
			modifiedAts := make([]*time.Time, n)
			updateSV := make([]bool, n)
			aText := make([]string, n)
			aRomaji := make([]string, n)
			bText := make([]string, n)
			bRomaji := make([]string, n)
			cText := make([]string, n)
			cRomaji := make([]string, n)
			var clearReleaseDiscIDs []int32

			for i, p := range updatePlans {
				discID := *p.existingID
				ids[i] = discID
				circleNames[i] = p.entry.CircleName
				circleIDs[i] = p.resolvedCircle
				notes[i] = p.entry.Notes
				createdAts[i] = p.createdAt
				modifiedAts[i] = p.modifiedAt
				updateSV[i] = p.searchChanged
				aText[i] = p.search.AText
				aRomaji[i] = p.search.ARomaji
				bText[i] = p.search.BText
				bRomaji[i] = p.search.BRomaji
				cText[i] = p.search.CText
				cRomaji[i] = p.search.CRomaji

				if p.releasesChanged {
					clearReleaseDiscIDs = append(clearReleaseDiscIDs, discID)
					for _, r := range p.entry.Releases {
						allReleasesToCopy = append(allReleasesToCopy, missingReleaseRow{
							discID:      discID,
							format:      string(r.Format),
							formatLabel: r.FormatLabel,
							content:     r.Content,
							position:    int32(r.Position),
						})
					}
				}
			}

			if _, err := tx.Exec(ctx, bulkUpdateMissingDiscographiesSQL,
				ids, circleNames, circleIDs, notes, createdAts, modifiedAts, updateSV,
				aText, aRomaji, bText, bRomaji, cText, cRomaji,
			); err != nil {
				return err
			}
			stat.updated += n

			if len(clearReleaseDiscIDs) > 0 {
				if err := db.DeleteByIDsInChunks(ctx, tx, "missing_release", "discography_id", clearReleaseDiscIDs, chunkSize); err != nil {
					return err
				}
			}
		}

		if len(allReleasesToCopy) > 0 {
			_, err := tx.CopyFrom(
				ctx,
				pgx.Identifier{"missing_release"},
				[]string{"discography_id", "format", "format_label", "content", "position"},
				pgx.CopyFromSlice(len(allReleasesToCopy), func(i int) ([]any, error) {
					r := allReleasesToCopy[i]
					return []any{r.discID, r.format, r.formatLabel, r.content, r.position}, nil
				}),
			)
			if err != nil {
				return err
			}
		}

		return nil
	})
	return stat, err
}

func Push(ctx context.Context, cfg config.Config, inputArg, collectionsArg string, existingPool *pgxpool.Pool) error {
	inputPath := cfg.ResolvePath(inputArg, "dist/missing/transformed.json")
	collectionsPath := cfg.ResolvePath(collectionsArg, "dist/collections/transformed.json")

	input, err := jsonfile.Read[model.MissingTransformOutputPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Discographies == nil {
		return errors.New("missing: invalid input JSON: expected top-level 'discographies' array")
	}
	entries := input.Discographies
	if len(entries) == 0 {
		slog.Info("no missing discographies found; nothing to push")
		return nil
	}

	collections, hasCollections, err := jsonfile.ReadOptional[model.TransformOutputPayload](collectionsPath)
	if err != nil {
		return err
	}

	return db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		lookup, err := db.LoadCircleIDLookup(ctx, pool)
		if err != nil {
			return err
		}

		circleIDByMessageID := make(map[string]int32)
		if hasCollections {
			for _, g := range collections.Groups {
				if g.MissingMessageID == nil || *g.MissingMessageID == "" {
					continue
				}
				if cid, ok := lookup.Resolve(g.Circle); ok {
					circleIDByMessageID[*g.MissingMessageID] = cid
				}
			}
		}

		countPerMessageID := make(map[string]int, len(entries))
		for _, e := range entries {
			countPerMessageID[e.MessageID]++
		}

		resolveCircleID := func(e model.MissingDiscographyEntry) *int32 {
			if cid, ok := lookup.Resolve(e.CircleName); ok {
				return new(cid)
			}
			if countPerMessageID[e.MessageID] == 1 {
				for _, msgID := range e.MessageIDs {
					if cid, ok := circleIDByMessageID[msgID]; ok {
						return new(cid)
					}
				}
			}
			return nil
		}

		existingRows, existingByKey, err := loadExistingDiscographies(ctx, pool)
		if err != nil {
			return err
		}

		incomingKeys := make(map[string]struct{}, len(entries))
		for _, e := range entries {
			incomingKeys[db.EntryKey(e.MessageID, e.MessageIndex)] = struct{}{}
		}

		staleRows := make([]db.StaleRow, len(existingRows))
		for i, r := range existingRows {
			_, keep := incomingKeys[db.EntryKey(r.MessageID, r.MessageIndex)]
			staleRows[i] = db.StaleRow{ID: r.ID, MessageID: r.MessageID, Keep: keep}
		}
		dCount, err := db.DeleteStaleNonManualRows(ctx, pool, "missing_discography", "id", staleRows, chunkSize)
		if err != nil {
			return err
		}

		toSync := make([]model.MissingDiscographyEntry, 0, len(entries))
		var skippedLinks []db.CircleLinkUpdate
		var skippedCreatedAt []db.CreatedAtUpdate
		skippedCount := 0
		for _, e := range entries {
			if existing, ok := existingByKey[db.EntryKey(e.MessageID, e.MessageIndex)]; ok && db.ShouldSkipByModifiedAt(existing.ModifiedAt, e.ModifiedAt, cfg.ForceFull) {
				skippedCount++
				if existing.CircleID == nil {
					if cid := resolveCircleID(e); cid != nil {
						skippedLinks = append(skippedLinks, db.CircleLinkUpdate{ID: existing.ID, CircleID: *cid})
					}
				}
				if srcCreatedAt := db.ParseModifiedAt(e.CreatedAt); db.NeedsCreatedAtUpdate(existing.CreatedAt, srcCreatedAt) {
					skippedCreatedAt = append(skippedCreatedAt, db.CreatedAtUpdate{ID: existing.ID, CreatedAt: *srcCreatedAt})
				}
				continue
			}
			toSync = append(toSync, e)
		}
		if err := db.BatchLinkCircleIDs(ctx, pool, "missing_discography", "id", skippedLinks, chunkSize); err != nil {
			return err
		}
		if err := db.BatchUpdateCreatedAt(ctx, pool, "missing_discography", "id", skippedCreatedAt, chunkSize); err != nil {
			return err
		}

		entryChunks := slices.Collect(slices.Chunk(toSync, txChunkSize))
		var processed atomic.Int64
		var modAtUpdated atomic.Int64

		stats, err := work.Map(ctx, entryChunks, syncConcurrency, func(ctx context.Context, chunk []model.MissingDiscographyEntry) (chunkStat, error) {
			return work.DoValue(ctx, work.RetryOptions{
				MaxAttempts: 3,
				BaseDelay:   time.Second,
			}, func(ctx context.Context) (chunkStat, error) {
				var existingIDs []int32
				for _, e := range chunk {
					if row, ok := existingByKey[db.EntryKey(e.MessageID, e.MessageIndex)]; ok {
						existingIDs = append(existingIDs, row.ID)
					}
				}

				existingReleases, err := loadExistingReleases(ctx, pool, existingIDs)
				if err != nil {
					return chunkStat{}, err
				}

				maybePlans, err := work.Map(ctx, chunk, max(1, runtime.GOMAXPROCS(0)), func(_ context.Context, entry model.MissingDiscographyEntry) (*preparedEntry, error) {
					resolvedCircle := resolveCircleID(entry)
					existing, ok := existingByKey[db.EntryKey(entry.MessageID, entry.MessageIndex)]
					nextCreatedAt := db.ParseModifiedAt(entry.CreatedAt)
					nextModAt := db.ParseModifiedAt(entry.ModifiedAt)

					relContents := make([]string, len(entry.Releases))
					for i, r := range entry.Releases {
						relContents[i] = r.Content
					}
					var noteSlice []string
					if entry.Notes != nil && *entry.Notes != "" {
						noteSlice = []string{*entry.Notes}
					}

					if !ok {
						search, err := db.PrepareWeightedSearchVector([]string{entry.CircleName}, relContents, noteSlice)
						if err != nil {
							return nil, err
						}
						return &preparedEntry{
							entry:           entry,
							resolvedCircle:  resolvedCircle,
							releasesChanged: len(entry.Releases) > 0,
							searchChanged:   true,
							createdAt:       nextCreatedAt,
							modifiedAt:      nextModAt,
							search:          search,
						}, nil
					}

					releasesChanged := entryReleasesSignature(entry.Releases) != buildReleasesSignature(existingReleases[existing.ID])
					metaChanged := existing.CircleName != entry.CircleName ||
						!work.PtrEqual(existing.CircleID, resolvedCircle) ||
						!work.PtrEqual(existing.Notes, entry.Notes)

					if !releasesChanged && !metaChanged {
						needsMod := db.NeedsModifiedAtUpdate(existing.ModifiedAt, nextModAt)
						needsCreated := db.NeedsCreatedAtUpdate(existing.CreatedAt, nextCreatedAt)
						if needsMod || needsCreated {
							return &preparedEntry{
								entry:          entry,
								existingID:     new(existing.ID),
								createdAt:      nextCreatedAt,
								modifiedAt:     nextModAt,
								modifiedAtOnly: needsMod,
								createdAtOnly:  needsCreated,
							}, nil
						}
						return nil, nil
					}

					searchChanged := releasesChanged ||
						existing.CircleName != entry.CircleName ||
						!work.PtrEqual(existing.Notes, entry.Notes)
					var search db.WeightedSearchFields
					if searchChanged {
						var err error
						search, err = db.PrepareWeightedSearchVector([]string{entry.CircleName}, relContents, noteSlice)
						if err != nil {
							return nil, err
						}
					}
					return &preparedEntry{
						entry:           entry,
						resolvedCircle:  resolvedCircle,
						existingID:      new(existing.ID),
						releasesChanged: releasesChanged,
						searchChanged:   searchChanged,
						createdAt:       nextCreatedAt,
						modifiedAt:      nextModAt,
						search:          search,
					}, nil
				})
				if err != nil {
					return chunkStat{}, err
				}

				var modAtOnly []db.ModifiedAtUpdate
				var createdAtOnly []db.CreatedAtUpdate
				var plans []*preparedEntry
				for _, p := range maybePlans {
					if p == nil {
						continue
					}
					if p.modifiedAtOnly || p.createdAtOnly {
						if p.modifiedAtOnly && p.modifiedAt != nil {
							modAtOnly = append(modAtOnly, db.ModifiedAtUpdate{ID: *p.existingID, ModifiedAt: *p.modifiedAt})
						}
						if p.createdAtOnly && p.createdAt != nil {
							createdAtOnly = append(createdAtOnly, db.CreatedAtUpdate{ID: *p.existingID, CreatedAt: *p.createdAt})
						}
						continue
					}
					plans = append(plans, p)
				}
				if err := db.BatchUpdateModifiedAt(ctx, pool, "missing_discography", "id", modAtOnly, chunkSize); err != nil {
					return chunkStat{}, err
				}
				if err := db.BatchUpdateCreatedAt(ctx, pool, "missing_discography", "id", createdAtOnly, chunkSize); err != nil {
					return chunkStat{}, err
				}
				if len(modAtOnly) > 0 {
					modAtUpdated.Add(int64(len(modAtOnly)))
				}
				if len(plans) == 0 {
					n := processed.Add(int64(len(chunk)))
					slog.Info("synchronized missing discographies", "progress", n, "total", len(toSync))
					return chunkStat{}, nil
				}

				stat, err := applyDiscographyPlans(ctx, pool, plans)
				if err != nil {
					return chunkStat{}, err
				}

				n := processed.Add(int64(len(chunk)))
				slog.Info("synchronized missing discographies", "progress", n, "total", len(toSync))
				return stat, nil
			})
		})
		if err != nil {
			return err
		}

		var iCount, uCount int
		for _, s := range stats {
			iCount += s.inserted
			uCount += s.updated
		}

		if err := db.UpdateServerMeta(ctx, pool, model.MetaLastMissingIndexed); err != nil {
			return err
		}

		totalReleases := 0
		for _, e := range entries {
			totalReleases += len(e.Releases)
		}
		slog.Info("synchronized missing discographies complete",
			"discographies", len(entries),
			"skipped", skippedCount,
			"modifiedAtUpdated", modAtUpdated.Load(),
			"releases", totalReleases,
			"insertions", iCount,
			"updates", uCount,
			"deletions", dCount,
		)
		return nil
	})
}
