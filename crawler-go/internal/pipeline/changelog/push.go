package changelog

import (
	"context"
	"errors"
	"fmt"
	"log"
	"runtime"
	"sync/atomic"
	"time"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/db"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/Curstantine/dcidxr/crawler-go/internal/util"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	defaultSyncConcurrency = 8
	batchSize              = 500
	deleteChunkSize        = 1000
)

type existingChangeLogRow struct {
	id                  int32
	messageID           string
	messageIndex        int
	collectionMessageID *string
	postedAt            time.Time
	action              model.ChangeLogAction
	circleName          *string
	circleID            *int32
	releases            []string
	previousFormat      *string
	notes               *string
}

func Push(ctx context.Context, baseDir, inputArg string, existingPool *pgxpool.Pool) error {
	inputPath := config.ResolvePath(baseDir, inputArg, "dist/change-log/transformed.json")
	input, err := util.ReadJSONFile[model.ChangeLogTransformOutputPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Entries == nil {
		return errors.New("invalid input JSON: expected top-level 'entries' array")
	}

	entries := util.DedupeByKey(input.Entries, func(e model.ChangeLogEntryItem) string {
		return db.EntryKey(e.MessageID, e.MessageIndex)
	})
	if len(entries) == 0 {
		log.Println("No change-log entries found. Nothing to push.")
		return nil
	}

	return db.WithPool(ctx, existingPool, func(pool *pgxpool.Pool) error {
		lookup, err := db.LoadCircleIDLookup(ctx, pool)
		if err != nil {
			return err
		}

		rows, err := pool.Query(ctx, `
			SELECT id, message_id, message_index, collection_message_id, posted_at,
			       action::text, circle_name, circle_id, releases, previous_format, notes
			FROM change_log
		`)
		if err != nil {
			return err
		}

		var existingRows []existingChangeLogRow
		existingByKey := make(map[string]existingChangeLogRow)
		for rows.Next() {
			var r existingChangeLogRow
			var act string
			if err := rows.Scan(
				&r.id, &r.messageID, &r.messageIndex, &r.collectionMessageID, &r.postedAt,
				&act, &r.circleName, &r.circleID, &r.releases, &r.previousFormat, &r.notes,
			); err != nil {
				rows.Close()
				return err
			}
			r.action = model.ChangeLogAction(act)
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
		deletedCount, err := db.DeleteStaleNonManualRows(ctx, pool, "change_log", "id", staleRows, deleteChunkSize)
		if err != nil {
			return err
		}

		var changedEntries []model.ChangeLogEntryItem
		for _, entry := range entries {
			existing, ok := existingByKey[db.EntryKey(entry.MessageID, entry.MessageIndex)]
			if !ok {
				changedEntries = append(changedEntries, entry)
				continue
			}
			postedAt, _ := time.Parse(time.RFC3339Nano, entry.PostedAt)
			resolvedCircleID := lookup.Resolve(entry.CircleName)
			if !util.StrPtrEq(existing.collectionMessageID, entry.CollectionMessageID) ||
				!existing.postedAt.Equal(postedAt) ||
				existing.action != entry.Action ||
				!util.StrPtrEq(existing.circleName, entry.CircleName) ||
				!util.Int32PtrEq(existing.circleID, resolvedCircleID) ||
				!util.StrPtrEq(existing.previousFormat, entry.PreviousFormat) ||
				!util.StrPtrEq(existing.notes, entry.Notes) ||
				!util.StringSlicesEqual(existing.releases, entry.Releases) {
				changedEntries = append(changedEntries, entry)
			}
		}

		batches := util.ChunkSlice(changedEntries, batchSize)
		syncConcurrency := config.ParsePositiveIntEnv("DB_SYNC_CONCURRENCY", defaultSyncConcurrency)
		var processed atomic.Int64

		_, err = util.MapConcurrent(ctx, batches, syncConcurrency, 3, nil, func(ctx context.Context, batch []model.ChangeLogEntryItem, _ int) (struct{}, error) {
			type preparedRow struct {
				entry    model.ChangeLogEntryItem
				postedAt time.Time
				circleID *int32
				search   db.WeightedSearchFields
			}
			prepared, err := util.MapConcurrent(ctx, batch, max(1, runtime.GOMAXPROCS(0)), 0, nil, func(_ context.Context, e model.ChangeLogEntryItem, _ int) (preparedRow, error) {
				postedAt, err := time.Parse(time.RFC3339Nano, e.PostedAt)
				if err != nil {
					return preparedRow{}, err
				}
				var a []string
				if e.CircleName != nil {
					a = []string{*e.CircleName}
				}
				var c []string
				if e.PreviousFormat != nil {
					c = append(c, *e.PreviousFormat)
				}
				if e.Notes != nil {
					c = append(c, *e.Notes)
				}
				search, err := db.PrepareWeightedSearchVector(a, e.Releases, c)
				if err != nil {
					return preparedRow{}, err
				}
				return preparedRow{
					entry:    e,
					postedAt: postedAt,
					circleID: lookup.Resolve(e.CircleName),
					search:   search,
				}, nil
			})
			if err != nil {
				return struct{}{}, err
			}

			pgBatch := &pgx.Batch{}
			upsertSQL := fmt.Sprintf(`
				INSERT INTO change_log (
					message_id, message_index, collection_message_id, posted_at,
					action, circle_name, circle_id, releases, previous_format, notes, search_vector
				) VALUES (
					$1, $2, $3, $4,
					$5::change_log_action, $6, $7, $8, $9, $10, %s
				)
				ON CONFLICT (message_id, message_index) DO UPDATE SET
					collection_message_id = EXCLUDED.collection_message_id,
					posted_at = EXCLUDED.posted_at,
					action = EXCLUDED.action,
					circle_name = EXCLUDED.circle_name,
					circle_id = EXCLUDED.circle_id,
					releases = EXCLUDED.releases,
					previous_format = EXCLUDED.previous_format,
					notes = EXCLUDED.notes,
					search_vector = EXCLUDED.search_vector
			`, db.SearchVectorSQLExpr("$11", "$12", "$13", "$14", "$15", "$16"))

			for _, p := range prepared {
				pgBatch.Queue(upsertSQL,
					p.entry.MessageID,
					int32(p.entry.MessageIndex),
					p.entry.CollectionMessageID,
					p.postedAt,
					string(p.entry.Action),
					p.entry.CircleName,
					p.circleID,
					p.entry.Releases,
					p.entry.PreviousFormat,
					p.entry.Notes,
					p.search.AText,
					p.search.ARomaji,
					p.search.BText,
					p.search.BRomaji,
					p.search.CText,
					p.search.CRomaji,
				)
			}

			br := pool.SendBatch(ctx, pgBatch)
			for range prepared {
				if _, err := br.Exec(); err != nil {
					_ = br.Close()
					return struct{}{}, err
				}
			}
			if err := br.Close(); err != nil {
				return struct{}{}, err
			}

			n := processed.Add(int64(len(batch)))
			log.Printf("[%d/%d] Synchronized change-log entries", n, len(changedEntries))
			return struct{}{}, nil
		})
		if err != nil {
			return err
		}

		if err := db.UpdateServerMeta(ctx, pool, model.MetaLastChangeLogIndex); err != nil {
			return err
		}

		log.Printf("Synchronized %d change-log entries (%d changed, %d stale deleted).",
			len(entries), len(changedEntries), deletedCount)
		return nil
	})
}
