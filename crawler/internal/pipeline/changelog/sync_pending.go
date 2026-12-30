package changelog

import (
	"context"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// SyncPendingOptions configures which change_log rows SyncPending targets.
// When ID is 0, all rows in pending_sync with entity_type='change_log' are synced.
type SyncPendingOptions struct {
	ID    int32
	Limit int
}

type pendingChangeLogRow struct {
	id             int32
	circleName     *string
	circleID       *int32
	releases       []string
	previousFormat *string
	notes          *string
	requestedAt    *time.Time
}

var updatePendingChangeLogSQL = fmt.Sprintf(`
	UPDATE change_log AS cl
	SET circle_id = COALESCE(cl.circle_id, v.circle_id),
	    search_vector = %s
	FROM unnest(
		$1::int4[],
		$2::int4[],
		$3::text[],
		$4::text[],
		$5::text[],
		$6::text[],
		$7::text[],
		$8::text[]
	) AS v(id, circle_id, a_text, a_romaji, b_text, b_romaji, c_text, c_romaji)
	WHERE cl.id = v.id
`, db.SearchVectorSQLExprPrefix("v"))

func prepareChangeLogSearchFields(circleName *string, releases []string, previousFormat, notes *string) (db.WeightedSearchFields, error) {
	return db.PrepareWeightedSearchVector(
		db.NonEmptyStrings(circleName),
		releases,
		db.NonEmptyStrings(previousFormat, notes),
	)
}

func loadPendingChangeLog(ctx context.Context, pool *pgxpool.Pool, opts SyncPendingOptions) ([]pendingChangeLogRow, error) {
	if opts.ID > 0 {
		rows, err := pool.Query(ctx, `
			SELECT cl.id, cl.circle_name, cl.circle_id, cl.releases, cl.previous_format, cl.notes, ps.requested_at
			FROM change_log cl
			LEFT JOIN pending_sync ps
			  ON ps.entity_type = 'change_log'::sync_entity_type
			 AND ps.entity_id = cl.id
			WHERE cl.id = $1
		`, opts.ID)
		if err != nil {
			return nil, err
		}
		collected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (pendingChangeLogRow, error) {
			var r pendingChangeLogRow
			err := row.Scan(&r.id, &r.circleName, &r.circleID, &r.releases, &r.previousFormat, &r.notes, &r.requestedAt)
			return r, err
		})
		if err != nil {
			return nil, err
		}
		if len(collected) == 0 {
			return nil, fmt.Errorf("changelog: entry id %d not found", opts.ID)
		}
		return collected, nil
	}

	query := `
		SELECT ps.entity_id, cl.id, cl.circle_name, cl.circle_id, cl.releases, cl.previous_format, cl.notes, ps.requested_at
		FROM pending_sync ps
		LEFT JOIN change_log cl ON cl.id = ps.entity_id
		WHERE ps.entity_type = 'change_log'::sync_entity_type
		ORDER BY ps.requested_at ASC, ps.entity_id ASC
	`
	var args []any
	if opts.Limit > 0 {
		query += ` LIMIT $1`
		args = []any{opts.Limit}
	}

	return db.CollectPendingSyncRows(ctx, pool, model.SyncEntityChangeLog, query, args, func(row pgx.CollectableRow) (int32, pendingChangeLogRow, bool, error) {
		var (
			entityID       int32
			rowID          *int32
			circleName     *string
			circleID       *int32
			releases       []string
			previousFormat *string
			notes          *string
			requestedAt    time.Time
		)
		if err := row.Scan(&entityID, &rowID, &circleName, &circleID, &releases, &previousFormat, &notes, &requestedAt); err != nil {
			return 0, pendingChangeLogRow{}, false, err
		}
		if rowID == nil {
			return entityID, pendingChangeLogRow{}, false, nil
		}
		reqAt := requestedAt
		return entityID, pendingChangeLogRow{
			id:             *rowID,
			circleName:     circleName,
			circleID:       circleID,
			releases:       releases,
			previousFormat: previousFormat,
			notes:          notes,
			requestedAt:    &reqAt,
		}, true, nil
	})
}

// SyncPending resolves missing circle links, rebuilds IPADIC search vectors, and clears
// pending_sync entries for pending (or explicitly targeted) change_log rows.
func SyncPending(ctx context.Context, cfg config.Config, opts SyncPendingOptions, existingPool *pgxpool.Pool) error {
	return db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		targets, err := loadPendingChangeLog(ctx, pool, opts)
		if err != nil {
			return err
		}
		if len(targets) == 0 {
			slog.Info("no pending change-log entries to sync")
			return nil
		}

		needsLookup := slices.ContainsFunc(targets, func(t pendingChangeLogRow) bool {
			return t.circleID == nil && t.circleName != nil
		})
		var lookup *db.CircleLookup
		if needsLookup {
			lookup, err = db.LoadCircleIDLookup(ctx, pool)
			if err != nil {
				return err
			}
		}

		type preparedRow struct {
			row      pendingChangeLogRow
			circleID *int32
			search   db.WeightedSearchFields
		}

		prepConcurrency := work.SubConcurrency(1)
		prepared, err := work.Map(ctx, targets, prepConcurrency, func(_ context.Context, t pendingChangeLogRow) (preparedRow, error) {
			cid := t.circleID
			if cid == nil && lookup != nil {
				cid = lookup.ResolvePtr(t.circleName)
			}
			search, err := prepareChangeLogSearchFields(t.circleName, t.releases, t.previousFormat, t.notes)
			if err != nil {
				return preparedRow{}, err
			}
			return preparedRow{
				row:      t,
				circleID: cid,
				search:   search,
			}, nil
		})
		if err != nil {
			return err
		}

		for chunk := range slices.Chunk(prepared, batchSize) {
			if err := work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
				return db.WithFastTx(ctx, pool, func(tx pgx.Tx) error {
					n := len(chunk)
					ids := make([]int32, n)
					circleIDs := make([]*int32, n)
					searchCols := db.NewWeightedSearchColumns(n)
					var clears []db.PendingSyncClear

					for i, p := range chunk {
						ids[i] = p.row.id
						circleIDs[i] = p.circleID
						searchCols.Set(i, p.search)
						if p.row.requestedAt != nil {
							clears = append(clears, db.PendingSyncClear{
								EntityID:    p.row.id,
								RequestedAt: *p.row.requestedAt,
							})
						}
					}

					if _, err := tx.Exec(ctx, updatePendingChangeLogSQL,
						ids, circleIDs,
						searchCols.AText, searchCols.ARomaji,
						searchCols.BText, searchCols.BRomaji,
						searchCols.CText, searchCols.CRomaji,
					); err != nil {
						return err
					}
					return db.DeletePendingSync(ctx, tx, model.SyncEntityChangeLog, clears, db.DefaultChunkSize)
				})
			}); err != nil {
				return err
			}
		}

		if err := db.UpdateServerMeta(ctx, pool, model.MetaLastChangeLogIndexed); err != nil {
			return err
		}

		slog.Info("targeted change-log sync complete", "targets", len(targets))
		return nil
	})
}
