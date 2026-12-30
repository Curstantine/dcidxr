package db

import (
	"context"
	"log/slog"
	"slices"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PendingSyncClear identifies a pending_sync row to clear if no newer request arrived.
type PendingSyncClear struct {
	EntityID    int32
	RequestedAt time.Time
}

// DeletePendingSync removes pending_sync rows for entityType whose requested_at is <= the captured timestamp.
func DeletePendingSync(ctx context.Context, q Querier, entityType model.SyncEntityType, items []PendingSyncClear, chunkSize int) error {
	return execChunkedPairs(ctx, q, items, chunkSize, `
		DELETE FROM pending_sync AS p
		USING unnest($2::int4[], $3::timestamptz[]) AS v(entity_id, requested_at)
		WHERE p.entity_type = $1::sync_entity_type
		  AND p.entity_id = v.entity_id
		  AND p.requested_at <= v.requested_at
	`, func(item PendingSyncClear) (int32, time.Time) {
		return item.EntityID, item.RequestedAt
	}, string(entityType))
}

// DeletePendingSyncIDs deletes orphaned pending_sync rows for entityType by entity_id.
func DeletePendingSyncIDs(ctx context.Context, q Querier, entityType model.SyncEntityType, ids []int32, chunkSize int) error {
	if len(ids) == 0 {
		return nil
	}
	if chunkSize <= 0 {
		chunkSize = len(ids)
	}
	for chunk := range slices.Chunk(ids, chunkSize) {
		if _, err := q.Exec(ctx, `
			DELETE FROM pending_sync
			WHERE entity_type = $1::sync_entity_type
			  AND entity_id = ANY($2::int4[])
		`, string(entityType), chunk); err != nil {
			return err
		}
	}
	return nil
}

// CollectPendingSyncRows queries pending_sync joined rows, separates valid target rows
// from orphaned entity IDs (where scan returns ok=false), and deletes any orphaned rows.
func CollectPendingSyncRows[T any](
	ctx context.Context,
	q Querier,
	entityType model.SyncEntityType,
	query string,
	args []any,
	scan func(pgx.CollectableRow) (entityID int32, target T, ok bool, err error),
) ([]T, error) {
	rows, err := q.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var targets []T
	var orphanIDs []int32
	for rows.Next() {
		entityID, target, ok, err := scan(rows)
		if err != nil {
			return nil, err
		}
		if !ok {
			orphanIDs = append(orphanIDs, entityID)
			continue
		}
		targets = append(targets, target)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(orphanIDs) > 0 {
		slog.Info("cleaning up orphaned pending_sync rows", "entityType", string(entityType), "count", len(orphanIDs))
		if err := DeletePendingSyncIDs(ctx, q, entityType, orphanIDs, DefaultChunkSize); err != nil {
			return nil, err
		}
	}
	return targets, nil
}

func linkUnlinkedTable(
	ctx context.Context,
	pool *pgxpool.Pool,
	lookup *CircleLookup,
	table string,
	selectSQL string,
) (int, error) {
	type unlinkedRow struct {
		ID         int32
		CircleName string
	}

	unlinked, err := work.DoValue(ctx, BatchRetryOptions, func(ctx context.Context) ([]unlinkedRow, error) {
		rows, err := pool.Query(ctx, selectSQL)
		if err != nil {
			return nil, err
		}
		return pgx.CollectRows(rows, pgx.RowToStructByPos[unlinkedRow])
	})
	if err != nil {
		return 0, err
	}

	var updates []CircleLinkUpdate
	for _, r := range unlinked {
		if cid, ok := lookup.Resolve(r.CircleName); ok {
			updates = append(updates, CircleLinkUpdate{ID: r.ID, CircleID: cid})
		}
	}
	if len(updates) == 0 {
		return 0, nil
	}
	if err := work.Do(ctx, BatchRetryOptions, func(ctx context.Context) error {
		return BatchLinkCircleIDs(ctx, pool, table, "id", updates, DefaultChunkSize)
	}); err != nil {
		return 0, err
	}
	return len(updates), nil
}

// LinkUnlinkedCircleReferences resolves circle_id for any unlinked missing_discography
// and change_log rows using the full CircleLookup.
func LinkUnlinkedCircleReferences(ctx context.Context, pool *pgxpool.Pool) (int, int, error) {
	lookup, err := work.DoValue(ctx, BatchRetryOptions, func(ctx context.Context) (*CircleLookup, error) {
		return LoadCircleIDLookup(ctx, pool)
	})
	if err != nil {
		return 0, 0, err
	}

	missingCount, err := linkUnlinkedTable(ctx, pool, lookup, "missing_discography", `
		SELECT id, circle_name
		FROM missing_discography
		WHERE circle_id IS NULL
	`)
	if err != nil {
		return 0, 0, err
	}

	changeLogCount, err := linkUnlinkedTable(ctx, pool, lookup, "change_log", `
		SELECT id, circle_name
		FROM change_log
		WHERE circle_id IS NULL AND circle_name IS NOT NULL
	`)
	if err != nil {
		return 0, 0, err
	}

	return missingCount, changeLogCount, nil
}
