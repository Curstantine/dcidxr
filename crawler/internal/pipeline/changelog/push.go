package changelog

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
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

const batchSize = 500

var bulkUpsertChangeLogSQL = fmt.Sprintf(`
	INSERT INTO change_log (
		source, message_id, message_index, collection_message_id, created_at,
		action, circle_name, circle_id, releases, previous_format, notes, modified_at, search_vector
	)
	SELECT
		'discord'::entry_source,
		v.message_id,
		v.message_index,
		v.collection_message_id,
		v.created_at,
		v.action::change_log_action,
		v.circle_name,
		v.circle_id,
		ARRAY(SELECT jsonb_array_elements_text(v.releases::jsonb)),
		v.previous_format,
		v.notes,
		v.modified_at,
		%s
	FROM unnest(
		$1::text[],
		$2::int4[],
		$3::text[],
		$4::timestamptz[],
		$5::text[],
		$6::text[],
		$7::int4[],
		$8::text[],
		$9::text[],
		$10::text[],
		$11::timestamptz[],
		$12::text[],
		$13::text[],
		$14::text[],
		$15::text[],
		$16::text[],
		$17::text[]
	) AS v(
		message_id, message_index, collection_message_id, created_at,
		action, circle_name, circle_id, releases, previous_format, notes, modified_at,
		a_text, a_romaji, b_text, b_romaji, c_text, c_romaji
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
	WHERE change_log.source = 'discord'::entry_source
`, db.SearchVectorSQLExprPrefix("v"))

type existingChangeLogRow struct {
	id                  int32
	source              model.EntrySource
	messageID           *string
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
		SELECT id, source::text, message_id, message_index, collection_message_id, created_at,
		       action::text, circle_name, circle_id, releases, previous_format, notes, modified_at
		FROM change_log
	`)
	if err != nil {
		return nil, nil, err
	}
	existingRows, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (existingChangeLogRow, error) {
		var r existingChangeLogRow
		var src, act string
		err := row.Scan(
			&r.id, &src, &r.messageID, &r.messageIndex, &r.collectionMessageID, &r.createdAt,
			&act, &r.circleName, &r.circleID, &r.releases, &r.previousFormat, &r.notes, &r.modifiedAt,
		)
		r.source = model.EntrySource(src)
		r.action = model.ChangeLogAction(act)
		return r, err
	})
	if err != nil {
		return nil, nil, err
	}

	existingByKey := make(map[string]existingChangeLogRow, len(existingRows))
	for _, r := range existingRows {
		if r.messageID != nil {
			existingByKey[db.EntryKey(*r.messageID, r.messageIndex)] = r
		}
	}
	return existingRows, existingByKey, nil
}

type parsedChangeLogEntry struct {
	entry     model.ChangeLogEntryItem
	createdAt time.Time
}

func diffChangeLogEntries(
	entries []model.ChangeLogEntryItem,
	existingByKey map[string]existingChangeLogRow,
	lookup *db.CircleLookup,
	forceFull bool,
) ([]parsedChangeLogEntry, []db.TimestampUpdate, []db.CircleLinkUpdate, int, error) {
	var changed []parsedChangeLogEntry
	var modAtOnly []db.TimestampUpdate
	var skippedLinks []db.CircleLinkUpdate
	skipped := 0

	for _, entry := range entries {
		existing, ok := existingByKey[db.EntryKey(entry.MessageID, entry.MessageIndex)]
		if ok && existing.source != model.SourceDiscord {
			skipped++
			continue
		}
		if ok && db.ShouldSkipByModifiedAt(existing.modifiedAt, entry.ModifiedAt, forceFull) {
			skipped++
			if existing.circleID == nil {
				if cid := lookup.ResolvePtr(existing.circleName); cid != nil {
					skippedLinks = append(skippedLinks, db.CircleLinkUpdate{ID: existing.id, CircleID: *cid})
				}
			}
			continue
		}
		createdAt, err := time.Parse(time.RFC3339Nano, entry.CreatedAt)
		if err != nil {
			return nil, nil, nil, 0, fmt.Errorf("changelog: invalid createdAt %q for %s:%d: %w", entry.CreatedAt, entry.MessageID, entry.MessageIndex, err)
		}
		if !ok {
			changed = append(changed, parsedChangeLogEntry{entry: entry, createdAt: createdAt})
			continue
		}
		resolvedCircleID := lookup.ResolvePtr(entry.CircleName)
		if !work.PtrEqual(existing.collectionMessageID, entry.CollectionMessageID) ||
			!existing.createdAt.Truncate(time.Microsecond).Equal(createdAt.Truncate(time.Microsecond)) ||
			existing.action != entry.Action ||
			!work.PtrEqual(existing.circleName, entry.CircleName) ||
			!work.PtrEqual(existing.circleID, resolvedCircleID) ||
			!work.PtrEqual(existing.previousFormat, entry.PreviousFormat) ||
			!work.PtrEqual(existing.notes, entry.Notes) ||
			!slices.Equal(existing.releases, entry.Releases) {
			changed = append(changed, parsedChangeLogEntry{entry: entry, createdAt: createdAt})
		} else if nextModAt := db.ParseTimestamp(entry.ModifiedAt); db.NeedsModifiedAtUpdate(existing.modifiedAt, nextModAt) {
			modAtOnly = append(modAtOnly, db.TimestampUpdate{ID: existing.id, Time: *nextModAt})
		}
	}
	return changed, modAtOnly, skippedLinks, skipped, nil
}

func syncChangeLogBatch(ctx context.Context, pool *pgxpool.Pool, batch []parsedChangeLogEntry, lookup *db.CircleLookup, prepConcurrency int) error {
	type preparedRow struct {
		entry     model.ChangeLogEntryItem
		createdAt time.Time
		circleID  *int32
		search    db.WeightedSearchFields
	}

	prepared, err := work.Map(ctx, batch, prepConcurrency, func(_ context.Context, item parsedChangeLogEntry) (preparedRow, error) {
		e := item.entry
		search, err := db.PrepareWeightedSearchVector(
			db.NonEmptyStrings(e.CircleName),
			e.Releases,
			db.NonEmptyStrings(e.PreviousFormat, e.Notes),
		)
		if err != nil {
			return preparedRow{}, err
		}
		return preparedRow{
			entry:     e,
			createdAt: item.createdAt,
			circleID:  lookup.ResolvePtr(e.CircleName),
			search:    search,
		}, nil
	})
	if err != nil {
		return err
	}

	n := len(prepared)
	messageIDs := make([]string, n)
	messageIndices := make([]int32, n)
	collectionMessageIDs := make([]*string, n)
	createdAts := make([]time.Time, n)
	actions := make([]string, n)
	circleNames := make([]*string, n)
	circleIDs := make([]*int32, n)
	releasesJSONs := make([]string, n)
	previousFormats := make([]*string, n)
	notes := make([]*string, n)
	modifiedAts := make([]*time.Time, n)
	searchCols := db.NewWeightedSearchColumns(n)

	for i, p := range prepared {
		relJSON, err := db.MarshalStringArrayJSON(p.entry.Releases)
		if err != nil {
			return err
		}
		messageIDs[i] = p.entry.MessageID
		messageIndices[i] = int32(p.entry.MessageIndex)
		collectionMessageIDs[i] = p.entry.CollectionMessageID
		createdAts[i] = p.createdAt
		actions[i] = string(p.entry.Action)
		circleNames[i] = p.entry.CircleName
		circleIDs[i] = p.circleID
		releasesJSONs[i] = relJSON
		previousFormats[i] = p.entry.PreviousFormat
		notes[i] = p.entry.Notes
		modifiedAts[i] = db.ParseTimestamp(p.entry.ModifiedAt)
		searchCols.Set(i, p.search)
	}

	return db.WithFastTx(ctx, pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, bulkUpsertChangeLogSQL,
			messageIDs,
			messageIndices,
			collectionMessageIDs,
			createdAts,
			actions,
			circleNames,
			circleIDs,
			releasesJSONs,
			previousFormats,
			notes,
			modifiedAts,
			searchCols.AText,
			searchCols.ARomaji,
			searchCols.BText,
			searchCols.BRomaji,
			searchCols.CText,
			searchCols.CRomaji,
		)
		return err
	})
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

		deletedCount, err := db.DeleteStaleDiscord(ctx, pool, "change_log", "id", existingRows, incomingKeys, func(r existingChangeLogRow) (int32, model.EntrySource, string) {
			if r.messageID == nil {
				return r.id, r.source, ""
			}
			return r.id, r.source, db.EntryKey(*r.messageID, r.messageIndex)
		}, db.DefaultChunkSize)
		if err != nil {
			return err
		}

		changedEntries, modAtOnly, skippedLinks, skippedCount, err := diffChangeLogEntries(entries, existingByKey, lookup, cfg.ForceFull)
		if err != nil {
			return err
		}
		if err := work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
			return db.BatchLinkCircleIDs(ctx, pool, "change_log", "id", skippedLinks, db.DefaultChunkSize)
		}); err != nil {
			return err
		}
		if err := work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
			return db.BatchUpdateModifiedAt(ctx, pool, "change_log", "id", modAtOnly, db.DefaultChunkSize)
		}); err != nil {
			return err
		}

		batches := slices.Collect(slices.Chunk(changedEntries, batchSize))
		prepConcurrency := work.SubConcurrency(min(db.SyncConcurrency, max(1, len(batches))))
		var processed atomic.Int64

		err = work.ForEach(ctx, batches, db.SyncConcurrency, func(ctx context.Context, batch []parsedChangeLogEntry) error {
			return work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
				if err := syncChangeLogBatch(ctx, pool, batch, lookup, prepConcurrency); err != nil {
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
