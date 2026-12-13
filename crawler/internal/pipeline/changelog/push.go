package changelog

import (
	"context"
	"encoding/json"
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

var bulkUpsertChangeLogSQL = fmt.Sprintf(`
	INSERT INTO change_log (
		message_id, message_index, collection_message_id, created_at,
		action, circle_name, circle_id, releases, previous_format, notes, modified_at, search_vector
	)
	SELECT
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
`, db.SearchVectorSQLExpr("v.a_text", "v.a_romaji", "v.b_text", "v.b_romaji", "v.c_text", "v.c_romaji"))

func marshalStringSliceJSON(items []string) (string, error) {
	if len(items) == 0 {
		return "[]", nil
	}
	b, err := json.Marshal(items)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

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
	aText := make([]string, n)
	aRomaji := make([]string, n)
	bText := make([]string, n)
	bRomaji := make([]string, n)
	cText := make([]string, n)
	cRomaji := make([]string, n)

	for i, p := range prepared {
		relJSON, err := marshalStringSliceJSON(p.entry.Releases)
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
		modifiedAts[i] = db.ParseModifiedAt(p.entry.ModifiedAt)
		aText[i] = p.search.AText
		aRomaji[i] = p.search.ARomaji
		bText[i] = p.search.BText
		bRomaji[i] = p.search.BRomaji
		cText[i] = p.search.CText
		cRomaji[i] = p.search.CRomaji
	}

	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SET LOCAL synchronous_commit = off"); err != nil {
			return err
		}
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
			aText,
			aRomaji,
			bText,
			bRomaji,
			cText,
			cRomaji,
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
