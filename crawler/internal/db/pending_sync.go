package db

import (
	"context"
	"slices"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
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
	if len(items) == 0 {
		return nil
	}
	if chunkSize <= 0 {
		chunkSize = len(items)
	}
	for chunk := range slices.Chunk(items, chunkSize) {
		ids := make([]int32, len(chunk))
		times := make([]time.Time, len(chunk))
		for i, item := range chunk {
			ids[i] = item.EntityID
			times[i] = item.RequestedAt
		}
		if _, err := q.Exec(ctx, `
			DELETE FROM pending_sync AS p
			USING unnest($2::int4[], $3::timestamptz[]) AS v(entity_id, requested_at)
			WHERE p.entity_type = $1::sync_entity_type
			  AND p.entity_id = v.entity_id
			  AND p.requested_at <= v.requested_at
		`, string(entityType), ids, times); err != nil {
			return err
		}
	}
	return nil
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

// LinkUnlinkedCircleReferences resolves circle_id for any unlinked missing_discography
// and change_log rows using the full CircleLookup.
func LinkUnlinkedCircleReferences(ctx context.Context, pool *pgxpool.Pool) (int, int, error) {
	lookup, err := LoadCircleIDLookup(ctx, pool)
	if err != nil {
		return 0, 0, err
	}

	type unlinkedRow struct {
		ID         int32
		CircleName string
	}

	mRows, err := pool.Query(ctx, `
		SELECT id, circle_name
		FROM missing_discography
		WHERE circle_id IS NULL
	`)
	if err != nil {
		return 0, 0, err
	}
	unlinkedMissing, err := pgx.CollectRows(mRows, pgx.RowToStructByPos[unlinkedRow])
	if err != nil {
		return 0, 0, err
	}

	var missingUpdates []CircleLinkUpdate
	for _, r := range unlinkedMissing {
		if cid, ok := lookup.Resolve(r.CircleName); ok {
			missingUpdates = append(missingUpdates, CircleLinkUpdate{ID: r.ID, CircleID: cid})
		}
	}
	if err := BatchLinkCircleIDs(ctx, pool, "missing_discography", "id", missingUpdates, DefaultChunkSize); err != nil {
		return 0, 0, err
	}

	cRows, err := pool.Query(ctx, `
		SELECT id, circle_name
		FROM change_log
		WHERE circle_id IS NULL AND circle_name IS NOT NULL
	`)
	if err != nil {
		return 0, 0, err
	}
	unlinkedChangeLog, err := pgx.CollectRows(cRows, pgx.RowToStructByPos[unlinkedRow])
	if err != nil {
		return 0, 0, err
	}

	var changeLogUpdates []CircleLinkUpdate
	for _, r := range unlinkedChangeLog {
		if cid, ok := lookup.Resolve(r.CircleName); ok {
			changeLogUpdates = append(changeLogUpdates, CircleLinkUpdate{ID: r.ID, CircleID: cid})
		}
	}
	if err := BatchLinkCircleIDs(ctx, pool, "change_log", "id", changeLogUpdates, DefaultChunkSize); err != nil {
		return 0, 0, err
	}

	return len(missingUpdates), len(changeLogUpdates), nil
}
