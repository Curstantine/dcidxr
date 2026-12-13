package changelog

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"runtime"
	"slices"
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
	batchSize       = 500
	deleteChunkSize = 1000
)

var upsertChangeLogSQL = fmt.Sprintf(`
	INSERT INTO change_log (
		message_id, message_index, collection_message_id, created_at,
		action, circle_name, circle_id, releases, previous_format, notes, modified_at, search_vector
	) VALUES (
		$1, $2, $3, $4,
		$5::change_log_action, $6, $7, $8, $9, $10, $11, %s
	)
	ON CONFLICT (message_id, message_index) DO UPDATE SET
		collection_message_id = EXCLUDED.collection_message_id,
		created_at = EXCLUDED.created_at,
		action = EXCLUDED.action,
		circle_name = EXCLUDED.circle_name,
		circle_id = EXCLUDED.circle_id,
		releases = EXCLUDED.releases,
		previous_format = EXCLUDED.previous_format,
		notes = EXCLUDED.notes,
		modified_at = COALESCE(EXCLUDED.modified_at, change_log.modified_at),
		search_vector = EXCLUDED.search_vector
`, db.SearchVectorSQLExpr("$12", "$13", "$14", "$15", "$16", "$17"))

type existingChangeLogRow struct {
	id                  int32
	messageID           string
	messageIndex        int
	collectionMessageID *string
	createdAt           time.Time
	action              model.ChangeLogAction
	circleName          *string
	circleID            *int32
	releases            []string
	previousFormat      *string
	notes               *string
	modifiedAt          *time.Time
}

func loadExistingChangeLogRows(ctx context.Context, pool *pgxpool.Pool) ([]existingChangeLogRow, map[string]existingChangeLogRow, error) {
	rows, err := pool.Query(ctx, `
		SELECT id, message_id, message_index, collection_message_id, created_at,
		       action::text, circle_name, circle_id, releases, previous_format, notes, modified_at
		FROM change_log
	`)
	if err != nil {
		return nil, nil, err
	}
	existingRows, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (existingChangeLogRow, error) {
		var r existingChangeLogRow
		var act string
		err := row.Scan(
			&r.id, &r.messageID, &r.messageIndex, &r.collectionMessageID, &r.createdAt,
			&act, &r.circleName, &r.circleID, &r.releases, &r.previousFormat, &r.notes, &r.modifiedAt,
		)
		r.action = model.ChangeLogAction(act)
		return r, err
	})
	if err != nil {
		return nil, nil, err
	}

	existingByKey := make(map[string]existingChangeLogRow, len(existingRows))
	for _, r := range existingRows {
		existingByKey[db.EntryKey(r.messageID, r.messageIndex)] = r
	}
	return existingRows, existingByKey, nil
}

func diffChangeLogEntries(
	entries []model.ChangeLogEntryItem,
	existingByKey map[string]existingChangeLogRow,
	lookup *db.CircleLookup,
	forceFull bool,
) ([]model.ChangeLogEntryItem, []db.ModifiedAtUpdate, []db.CircleLinkUpdate, int) {
	var changed []model.ChangeLogEntryItem
	var modAtOnly []db.ModifiedAtUpdate
	var skippedLinks []db.CircleLinkUpdate
	skipped := 0

	for _, entry := range entries {
		existing, ok := existingByKey[db.EntryKey(entry.MessageID, entry.MessageIndex)]
		if ok && db.ShouldSkipByModifiedAt(existing.modifiedAt, entry.ModifiedAt, forceFull) {
			skipped++
			if existing.circleID == nil {
				if cid := lookup.ResolvePtr(existing.circleName); cid != nil {
					skippedLinks = append(skippedLinks, db.CircleLinkUpdate{ID: existing.id, CircleID: *cid})
				}
			}
			continue
		}
		if !ok {
			changed = append(changed, entry)
			continue
		}
		createdAt, _ := time.Parse(time.RFC3339Nano, entry.CreatedAt)
		resolvedCircleID := lookup.ResolvePtr(entry.CircleName)
		if !work.PtrEqual(existing.collectionMessageID, entry.CollectionMessageID) ||
			!existing.createdAt.Equal(createdAt) ||
			existing.action != entry.Action ||
			!work.PtrEqual(existing.circleName, entry.CircleName) ||
			!work.PtrEqual(existing.circleID, resolvedCircleID) ||
			!work.PtrEqual(existing.previousFormat, entry.PreviousFormat) ||
			!work.PtrEqual(existing.notes, entry.Notes) ||
			!slices.Equal(existing.releases, entry.Releases) {
			changed = append(changed, entry)
		} else if nextModAt := db.ParseModifiedAt(entry.ModifiedAt); db.NeedsModifiedAtUpdate(existing.modifiedAt, nextModAt) {
			modAtOnly = append(modAtOnly, db.ModifiedAtUpdate{ID: existing.id, ModifiedAt: *nextModAt})
		}
	}
	return changed, modAtOnly, skippedLinks, skipped
}

func syncChangeLogBatch(ctx context.Context, pool *pgxpool.Pool, batch []model.ChangeLogEntryItem, lookup *db.CircleLookup) error {
	type preparedRow struct {
		entry     model.ChangeLogEntryItem
		createdAt time.Time
		circleID  *int32
		search    db.WeightedSearchFields
	}

	prepared, err := work.Map(ctx, batch, max(1, runtime.GOMAXPROCS(0)), func(_ context.Context, e model.ChangeLogEntryItem) (preparedRow, error) {
		createdAt, err := time.Parse(time.RFC3339Nano, e.CreatedAt)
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
			entry:     e,
			createdAt: createdAt,
			circleID:  lookup.ResolvePtr(e.CircleName),
			search:    search,
		}, nil
	})
	if err != nil {
		return err
	}

	pgBatch := &pgx.Batch{}
	for _, p := range prepared {
		pgBatch.Queue(upsertChangeLogSQL,
			p.entry.MessageID,
			int32(p.entry.MessageIndex),
			p.entry.CollectionMessageID,
			p.createdAt,
			string(p.entry.Action),
			p.entry.CircleName,
			p.circleID,
			p.entry.Releases,
			p.entry.PreviousFormat,
			p.entry.Notes,
			db.ParseModifiedAt(p.entry.ModifiedAt),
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
			return err
		}
	}
	return br.Close()
}

func Push(ctx context.Context, cfg config.Config, inputArg string, existingPool *pgxpool.Pool) error {
	inputPath := cfg.ResolvePath(inputArg, "dist/change-log/transformed.json")
	input, err := jsonfile.Read[model.ChangeLogTransformOutputPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Entries == nil {
		return errors.New("changelog: invalid input JSON: expected top-level 'entries' array")
	}

	entries := work.DedupeByKey(input.Entries, func(e model.ChangeLogEntryItem) string {
		return db.EntryKey(e.MessageID, e.MessageIndex)
	})
	if len(entries) == 0 {
		slog.Info("no change-log entries found; nothing to push")
		return nil
	}

	return db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		lookup, err := db.LoadCircleIDLookup(ctx, pool)
		if err != nil {
			return err
		}

		existingRows, existingByKey, err := loadExistingChangeLogRows(ctx, pool)
		if err != nil {
			return err
		}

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

		changedEntries, modAtOnly, skippedLinks, skippedCount := diffChangeLogEntries(entries, existingByKey, lookup, cfg.ForceFull)
		if err := db.BatchLinkCircleIDs(ctx, pool, "change_log", "id", skippedLinks, deleteChunkSize); err != nil {
			return err
		}
		if err := db.BatchUpdateModifiedAt(ctx, pool, "change_log", "id", modAtOnly, deleteChunkSize); err != nil {
			return err
		}

		batches := slices.Collect(slices.Chunk(changedEntries, batchSize))
		var processed atomic.Int64

		err = work.ForEach(ctx, batches, syncConcurrency, func(ctx context.Context, batch []model.ChangeLogEntryItem) error {
			return work.Do(ctx, work.RetryOptions{
				MaxAttempts: 3,
				BaseDelay:   time.Second,
			}, func(ctx context.Context) error {
				if err := syncChangeLogBatch(ctx, pool, batch, lookup); err != nil {
					return err
				}
				n := processed.Add(int64(len(batch)))
				slog.Info("synchronized change-log entries", "progress", n, "total", len(changedEntries))
				return nil
			})
		})
		if err != nil {
			return err
		}

		if err := db.UpdateServerMeta(ctx, pool, model.MetaLastChangeLogIndexed); err != nil {
			return err
		}

		slog.Info("synchronized change-log complete",
			"entries", len(entries),
			"skipped", skippedCount,
			"modifiedAtUpdated", len(modAtOnly),
			"changed", len(changedEntries),
			"staleDeleted", deletedCount,
		)
		return nil
	})
}
