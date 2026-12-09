package missing

import (
	"context"
	"errors"
	"fmt"
	"log"
	"runtime"
	"strings"
	"sync/atomic"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/db"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/Curstantine/dcidxr/crawler-go/internal/util"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	defaultSyncConcurrency = 8
	chunkSize              = 1000
	txChunkSize            = 25
)

type existingDiscographyRow struct {
	id           int32
	messageID    string
	messageIndex int
	circleName   string
	circleID     *int32
	notes        *string
}

type releaseSigItem struct {
	format      string
	formatLabel string
	content     string
	position    int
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

func Push(ctx context.Context, baseDir, inputArg, collectionsArg string, existingPool *pgxpool.Pool) error {
	inputPath := config.ResolvePath(baseDir, inputArg, "dist/missing/transformed.json")
	collectionsPath := config.ResolvePath(baseDir, collectionsArg, "dist/collections/transformed.json")

	input, err := util.ReadJSONFile[model.MissingTransformOutputPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Discographies == nil {
		return errors.New("invalid input JSON: expected top-level 'discographies' array")
	}
	entries := input.Discographies
	if len(entries) == 0 {
		log.Println("No missing discographies found. Nothing to push.")
		return nil
	}

	collections, hasCollections, err := util.ReadOptionalJSONFile[model.TransformOutputPayload](collectionsPath)
	if err != nil {
		return err
	}

	return db.WithPool(ctx, existingPool, func(pool *pgxpool.Pool) error {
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
				cName := g.Circle
				if cid := lookup.Resolve(&cName); cid != nil {
					circleIDByMessageID[*g.MissingMessageID] = *cid
				}
			}
		}

		countPerMessageID := make(map[string]int, len(entries))
		for _, e := range entries {
			countPerMessageID[e.MessageID]++
		}

		resolveCircleID := func(e model.MissingDiscographyEntry) *int32 {
			cName := e.CircleName
			if cid := lookup.Resolve(&cName); cid != nil {
				return cid
			}
			if countPerMessageID[e.MessageID] == 1 {
				for _, msgID := range e.MessageIDs {
					if cid, ok := circleIDByMessageID[msgID]; ok {
						v := cid
						return &v
					}
				}
			}
			return nil
		}

		rows, err := pool.Query(ctx, `
			SELECT id, message_id, message_index, circle_name, circle_id, notes
			FROM missing_discography
		`)
		if err != nil {
			return err
		}
		var existingRows []existingDiscographyRow
		existingByKey := make(map[string]existingDiscographyRow)
		for rows.Next() {
			var r existingDiscographyRow
			if err := rows.Scan(&r.id, &r.messageID, &r.messageIndex, &r.circleName, &r.circleID, &r.notes); err != nil {
				rows.Close()
				return err
			}
			existingRows = append(existingRows, r)
			existingByKey[db.EntryKey(r.messageID, r.messageIndex)] = r
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()

		incomingKeys := make(map[string]struct{}, len(entries))
		for _, e := range entries {
			incomingKeys[db.EntryKey(e.MessageID, e.MessageIndex)] = struct{}{}
		}

		staleRows := make([]db.StaleRow, len(existingRows))
		for i, r := range existingRows {
			_, keep := incomingKeys[db.EntryKey(r.messageID, r.messageIndex)]
			staleRows[i] = db.StaleRow{ID: r.id, MessageID: r.messageID, Keep: keep}
		}
		dCount, err := db.DeleteStaleNonManualRows(ctx, pool, "missing_discography", "id", staleRows, chunkSize)
		if err != nil {
			return err
		}

		type preparedEntry struct {
			entry           model.MissingDiscographyEntry
			resolvedCircle  *int32
			existingID      *int32
			releasesChanged bool
			search          db.WeightedSearchFields
		}

		entryChunks := util.ChunkSlice(entries, txChunkSize)
		syncConcurrency := config.ParsePositiveIntEnv("DB_SYNC_CONCURRENCY", defaultSyncConcurrency)
		var processed atomic.Int64

		type chunkStat struct {
			inserted int
			updated  int
		}

		stats, err := util.MapConcurrent(ctx, entryChunks, syncConcurrency, 3, nil, func(ctx context.Context, chunk []model.MissingDiscographyEntry, _ int) (chunkStat, error) {
			var existingIDs []int32
			for _, e := range chunk {
				if row, ok := existingByKey[db.EntryKey(e.MessageID, e.MessageIndex)]; ok {
					existingIDs = append(existingIDs, row.id)
				}
			}

			existingReleases := make(map[int32][]releaseSigItem)
			if len(existingIDs) > 0 {
				rRows, err := pool.Query(ctx, `
					SELECT discography_id, format::text, format_label, content, position
					FROM missing_release
					WHERE discography_id = ANY($1::int4[])
					ORDER BY position
				`, existingIDs)
				if err != nil {
					return chunkStat{}, err
				}
				for rRows.Next() {
					var discID int32
					var item releaseSigItem
					if err := rRows.Scan(&discID, &item.format, &item.formatLabel, &item.content, &item.position); err != nil {
						rRows.Close()
						return chunkStat{}, err
					}
					existingReleases[discID] = append(existingReleases[discID], item)
				}
				if err := rRows.Err(); err != nil {
					rRows.Close()
					return chunkStat{}, err
				}
				rRows.Close()
			}

			maybePlans, err := util.MapConcurrent(ctx, chunk, max(1, runtime.GOMAXPROCS(0)), 0, nil, func(_ context.Context, entry model.MissingDiscographyEntry, _ int) (*preparedEntry, error) {
				resolvedCircle := resolveCircleID(entry)
				existing, ok := existingByKey[db.EntryKey(entry.MessageID, entry.MessageIndex)]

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
						search:          search,
					}, nil
				}

				releasesChanged := entryReleasesSignature(entry.Releases) != buildReleasesSignature(existingReleases[existing.id])
				metaChanged := existing.circleName != entry.CircleName ||
					!util.Int32PtrEq(existing.circleID, resolvedCircle) ||
					!util.StrPtrEq(existing.notes, entry.Notes)

				if !releasesChanged && !metaChanged {
					return nil, nil
				}

				search, err := db.PrepareWeightedSearchVector([]string{entry.CircleName}, relContents, noteSlice)
				if err != nil {
					return nil, err
				}
				eid := existing.id
				return &preparedEntry{
					entry:           entry,
					resolvedCircle:  resolvedCircle,
					existingID:      &eid,
					releasesChanged: releasesChanged,
					search:          search,
				}, nil
			})
			if err != nil {
				return chunkStat{}, err
			}

			var plans []*preparedEntry
			for _, p := range maybePlans {
				if p != nil {
					plans = append(plans, p)
				}
			}
			if len(plans) == 0 {
				n := processed.Add(int64(len(chunk)))
				log.Printf("[%d/%d] Synchronized missing discographies", n, len(entries))
				return chunkStat{}, nil
			}

			var stat chunkStat
			err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
				for _, plan := range plans {
					var discID int32
					shouldReplaceReleases := false

					if plan.existingID == nil {
						insertSQL := fmt.Sprintf(`
							INSERT INTO missing_discography (circle_name, circle_id, message_id, message_index, notes, search_vector)
							VALUES ($1, $2, $3, $4, $5, %s)
							RETURNING id
						`, db.SearchVectorSQLExpr("$6", "$7", "$8", "$9", "$10", "$11"))
						if err := tx.QueryRow(ctx, insertSQL,
							plan.entry.CircleName,
							plan.resolvedCircle,
							plan.entry.MessageID,
							plan.entry.MessageIndex,
							plan.entry.Notes,
							plan.search.AText,
							plan.search.ARomaji,
							plan.search.BText,
							plan.search.BRomaji,
							plan.search.CText,
							plan.search.CRomaji,
						).Scan(&discID); err != nil {
							return err
						}
						stat.inserted++
						shouldReplaceReleases = len(plan.entry.Releases) > 0
					} else {
						discID = *plan.existingID
						stat.updated++
						updateSQL := fmt.Sprintf(`
							UPDATE missing_discography
							SET circle_name = $1,
								circle_id = $2,
								notes = $3,
								search_vector = %s
							WHERE id = $4
						`, db.SearchVectorSQLExpr("$5", "$6", "$7", "$8", "$9", "$10"))
						if _, err := tx.Exec(ctx, updateSQL,
							plan.entry.CircleName,
							plan.resolvedCircle,
							plan.entry.Notes,
							discID,
							plan.search.AText,
							plan.search.ARomaji,
							plan.search.BText,
							plan.search.BRomaji,
							plan.search.CText,
							plan.search.CRomaji,
						); err != nil {
							return err
						}
						if plan.releasesChanged {
							if _, err := tx.Exec(ctx, "DELETE FROM missing_release WHERE discography_id = $1", discID); err != nil {
								return err
							}
							shouldReplaceReleases = len(plan.entry.Releases) > 0
						}
					}

					if shouldReplaceReleases && len(plan.entry.Releases) > 0 {
						_, err := tx.CopyFrom(
							ctx,
							pgx.Identifier{"missing_release"},
							[]string{"discography_id", "format", "format_label", "content", "position"},
							pgx.CopyFromSlice(len(plan.entry.Releases), func(i int) ([]any, error) {
								r := plan.entry.Releases[i]
								return []any{discID, string(r.Format), r.FormatLabel, r.Content, int32(r.Position)}, nil
							}),
						)
						if err != nil {
							return err
						}
					}
				}
				return nil
			})
			if err != nil {
				return chunkStat{}, err
			}

			n := processed.Add(int64(len(chunk)))
			log.Printf("[%d/%d] Synchronized missing discographies", n, len(entries))
			return stat, nil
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
		log.Printf("Synchronized %d missing discographies (%d releases).\n  - insertions: %d\n  - updates: %d\n  - deletions: %d",
			len(entries), totalReleases, iCount, uCount, dCount)
		return nil
	})
}
