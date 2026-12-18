package missing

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

// SyncPendingOptions configures which missing_discography rows SyncPending targets.
// When ID is 0, all rows in pending_sync with entity_type='missing_discography' are synced.
type SyncPendingOptions struct {
	ID    int32
	Limit int
}

type pendingMissingRow struct {
	id          int32
	circleName  string
	circleID    *int32
	notes       *string
	requestedAt *time.Time
}

var updatePendingMissingSQL = fmt.Sprintf(`
	UPDATE missing_discography AS m
	SET circle_id = COALESCE(m.circle_id, v.circle_id),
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
	WHERE m.id = v.id
`, db.SearchVectorSQLExprPrefix("v"))

func prepareMissingSearchFields(circleName string, releases []releaseSigItem, notes *string) (db.WeightedSearchFields, error) {
	relContents := make([]string, len(releases))
	for i, r := range releases {
		relContents[i] = r.content
	}
	var noteSlice []string
	if notes != nil && *notes != "" {
		noteSlice = []string{*notes}
	}
	return db.PrepareWeightedSearchVector([]string{circleName}, relContents, noteSlice)
}

func loadPendingMissing(ctx context.Context, pool *pgxpool.Pool, opts SyncPendingOptions) ([]pendingMissingRow, error) {
	if opts.ID > 0 {
		rows, err := pool.Query(ctx, `
			SELECT m.id, m.circle_name, m.circle_id, m.notes, ps.requested_at
			FROM missing_discography m
			LEFT JOIN pending_sync ps
			  ON ps.entity_type = 'missing_discography'::sync_entity_type
			 AND ps.entity_id = m.id
			WHERE m.id = $1
		`, opts.ID)
		if err != nil {
			return nil, err
		}
		collected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (pendingMissingRow, error) {
			var r pendingMissingRow
			err := row.Scan(&r.id, &r.circleName, &r.circleID, &r.notes, &r.requestedAt)
			return r, err
		})
		if err != nil {
			return nil, err
		}
		if len(collected) == 0 {
			return nil, fmt.Errorf("missing: discography id %d not found", opts.ID)
		}
		return collected, nil
	}

	var (
		rows pgx.Rows
		err  error
	)
	if opts.Limit > 0 {
		rows, err = pool.Query(ctx, `
			SELECT ps.entity_id, m.id, m.circle_name, m.circle_id, m.notes, ps.requested_at
			FROM pending_sync ps
			LEFT JOIN missing_discography m ON m.id = ps.entity_id
			WHERE ps.entity_type = 'missing_discography'::sync_entity_type
			ORDER BY ps.requested_at ASC, ps.entity_id ASC
			LIMIT $1
		`, opts.Limit)
	} else {
		rows, err = pool.Query(ctx, `
			SELECT ps.entity_id, m.id, m.circle_name, m.circle_id, m.notes, ps.requested_at
			FROM pending_sync ps
			LEFT JOIN missing_discography m ON m.id = ps.entity_id
			WHERE ps.entity_type = 'missing_discography'::sync_entity_type
			ORDER BY ps.requested_at ASC, ps.entity_id ASC
		`)
	}
	if err != nil {
		return nil, err
	}

	type joinedRow struct {
		entityID    int32
		rowID       *int32
		circleName  *string
		circleID    *int32
		notes       *string
		requestedAt time.Time
	}
	joined, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (joinedRow, error) {
		var r joinedRow
		err := row.Scan(&r.entityID, &r.rowID, &r.circleName, &r.circleID, &r.notes, &r.requestedAt)
		return r, err
	})
	if err != nil {
		return nil, err
	}

	var targets []pendingMissingRow
	var orphanIDs []int32
	for _, j := range joined {
		if j.rowID == nil || j.circleName == nil {
			orphanIDs = append(orphanIDs, j.entityID)
			continue
		}
		reqAt := j.requestedAt
		targets = append(targets, pendingMissingRow{
			id:          *j.rowID,
			circleName:  *j.circleName,
			circleID:    j.circleID,
			notes:       j.notes,
			requestedAt: &reqAt,
		})
	}
	if len(orphanIDs) > 0 {
		slog.Info("cleaning up orphaned pending_sync missing_discography rows", "count", len(orphanIDs))
		if err := db.DeletePendingSyncIDs(ctx, pool, model.SyncEntityMissingDiscography, orphanIDs, db.DefaultChunkSize); err != nil {
			return nil, err
		}
	}
	return targets, nil
}

// SyncPending resolves missing circle links, rebuilds IPADIC search vectors, and clears
// pending_sync entries for pending (or explicitly targeted) missing_discography rows.
func SyncPending(ctx context.Context, cfg config.Config, opts SyncPendingOptions, existingPool *pgxpool.Pool) error {
	return db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		targets, err := loadPendingMissing(ctx, pool, opts)
		if err != nil {
			return err
		}
		if len(targets) == 0 {
			slog.Info("no pending missing discographies to sync")
			return nil
		}

		needsLookup := slices.ContainsFunc(targets, func(t pendingMissingRow) bool {
			return t.circleID == nil
		})
		var lookup *db.CircleLookup
		if needsLookup {
			lookup, err = db.LoadCircleIDLookup(ctx, pool)
			if err != nil {
				return err
			}
		}

		targetIDs := make([]int32, len(targets))
		for i, t := range targets {
			targetIDs[i] = t.id
		}
		releasesByDiscID, err := loadExistingReleases(ctx, pool, targetIDs)
		if err != nil {
			return err
		}

		type preparedRow struct {
			row      pendingMissingRow
			circleID *int32
			search   db.WeightedSearchFields
		}

		prepConcurrency := work.SubConcurrency(1)
		prepared, err := work.Map(ctx, targets, prepConcurrency, func(_ context.Context, t pendingMissingRow) (preparedRow, error) {
			cid := t.circleID
			if cid == nil && lookup != nil {
				if resolved, ok := lookup.Resolve(t.circleName); ok {
					cid = new(resolved)
				}
			}
			search, err := prepareMissingSearchFields(t.circleName, releasesByDiscID[t.id], t.notes)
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

		for chunk := range slices.Chunk(prepared, txChunkSize) {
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

					if _, err := tx.Exec(ctx, updatePendingMissingSQL,
						ids, circleIDs,
						searchCols.AText, searchCols.ARomaji,
						searchCols.BText, searchCols.BRomaji,
						searchCols.CText, searchCols.CRomaji,
					); err != nil {
						return err
					}
					return db.DeletePendingSync(ctx, tx, model.SyncEntityMissingDiscography, clears, db.DefaultChunkSize)
				})
			}); err != nil {
				return err
			}
		}

		if err := db.UpdateServerMeta(ctx, pool, model.MetaLastMissingIndexed); err != nil {
			return err
		}

		slog.Info("targeted missing discography sync complete", "targets", len(targets))
		return nil
	})
}
