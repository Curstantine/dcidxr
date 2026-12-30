package requests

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

const batchSize = 200

// SyncPendingOptions configures which upload_request rows SyncPending targets.
// When ID is 0, all rows in pending_sync with entity_type='upload_request' are synced.
type SyncPendingOptions struct {
	ID    int32
	Limit int
}

type pendingRequestRow struct {
	id          int32
	title       string
	artist      *string
	event       *string
	catalog     *string
	genre       *string
	notes       *string
	requestedAt *time.Time
}

var updatePendingRequestSearchVectorSQL = fmt.Sprintf(`
	UPDATE upload_request AS r
	SET search_vector = %s
	FROM unnest(
		$1::int4[],
		$2::text[],
		$3::text[],
		$4::text[],
		$5::text[],
		$6::text[],
		$7::text[],
		$8::text[],
		$9::text[]
	) AS v(id, a_text, a_romaji, b_text, b_romaji, c_text, c_romaji, d_text, d_romaji)
	WHERE r.id = v.id
`, db.SearchVectorSQLExprPrefix4("v"))

func loadPendingRequestRows(
	ctx context.Context,
	pool *pgxpool.Pool,
	opts SyncPendingOptions,
) ([]pendingRequestRow, error) {
	if opts.ID > 0 {
		rows, err := pool.Query(ctx, `
			SELECT r.id, r.title, r.artist, r.event, r.catalog, r.genre, r.notes, ps.requested_at
			FROM upload_request r
			LEFT JOIN pending_sync ps
			  ON ps.entity_type = 'upload_request'::sync_entity_type
			 AND ps.entity_id = r.id
			WHERE r.id = $1
		`, opts.ID)
		if err != nil {
			return nil, err
		}
		collected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (pendingRequestRow, error) {
			var r pendingRequestRow
			err := row.Scan(&r.id, &r.title, &r.artist, &r.event, &r.catalog, &r.genre, &r.notes, &r.requestedAt)
			return r, err
		})
		if err != nil {
			return nil, err
		}
		if len(collected) == 0 {
			return nil, fmt.Errorf("requests: upload request id %d not found", opts.ID)
		}
		return collected, nil
	}

	query := `
		SELECT ps.entity_id, r.id, r.title, r.artist, r.event, r.catalog, r.genre, r.notes, ps.requested_at
		FROM pending_sync ps
		LEFT JOIN upload_request r ON r.id = ps.entity_id
		WHERE ps.entity_type = 'upload_request'::sync_entity_type
		ORDER BY ps.requested_at ASC, ps.entity_id ASC
	`
	var args []any
	if opts.Limit > 0 {
		query += ` LIMIT $1`
		args = []any{opts.Limit}
	}

	return db.CollectPendingSyncRows(ctx, pool, model.SyncEntityUploadRequest, query, args, func(row pgx.CollectableRow) (int32, pendingRequestRow, bool, error) {
		var (
			entityID    int32
			rowID       *int32
			title       *string
			artist      *string
			event       *string
			catalog     *string
			genre       *string
			notes       *string
			requestedAt time.Time
		)
		if err := row.Scan(&entityID, &rowID, &title, &artist, &event, &catalog, &genre, &notes, &requestedAt); err != nil {
			return 0, pendingRequestRow{}, false, err
		}
		if rowID == nil || title == nil {
			return entityID, pendingRequestRow{}, false, nil
		}
		reqAt := requestedAt
		return entityID, pendingRequestRow{
			id:          *rowID,
			title:       *title,
			artist:      artist,
			event:       event,
			catalog:     catalog,
			genre:       genre,
			notes:       notes,
			requestedAt: &reqAt,
		}, true, nil
	})
}

// SyncPending rebuilds IPADIC 4-weight search vectors for pending (or explicitly targeted)
// upload_request rows and clears pending_sync on completion.
func SyncPending(
	ctx context.Context,
	cfg config.Config,
	opts SyncPendingOptions,
	existingPool *pgxpool.Pool,
) error {
	return db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		targets, err := loadPendingRequestRows(ctx, pool, opts)
		if err != nil {
			return err
		}
		if len(targets) == 0 {
			slog.Info("no pending upload requests to sync")
			return nil
		}

		type preparedSearch struct {
			id          int32
			requestedAt *time.Time
			search      db.WeightedSearchFields
		}

		prepConcurrency := work.SubConcurrency(1)
		prepared, err := work.Map(ctx, targets, prepConcurrency, func(_ context.Context, t pendingRequestRow) (preparedSearch, error) {
			search, err := db.PrepareReleaseSearchVector(t.title, t.artist, t.event, t.catalog, t.genre, t.notes)
			if err != nil {
				return preparedSearch{}, err
			}
			return preparedSearch{
				id:          t.id,
				requestedAt: t.requestedAt,
				search:      search,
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
					searchCols := db.NewWeightedSearchColumns(n)
					var clears []db.PendingSyncClear
					for i, p := range chunk {
						ids[i] = p.id
						searchCols.Set(i, p.search)
						if p.requestedAt != nil {
							clears = append(clears, db.PendingSyncClear{
								EntityID:    p.id,
								RequestedAt: *p.requestedAt,
							})
						}
					}

					if _, err := tx.Exec(ctx, updatePendingRequestSearchVectorSQL,
						ids,
						searchCols.AText, searchCols.ARomaji,
						searchCols.BText, searchCols.BRomaji,
						searchCols.CText, searchCols.CRomaji,
						searchCols.DText, searchCols.DRomaji,
					); err != nil {
						return err
					}
					return db.DeletePendingSync(ctx, tx, model.SyncEntityUploadRequest, clears, db.DefaultChunkSize)
				})
			}); err != nil {
				return err
			}
		}

		slog.Info("indexed pending upload request search vectors", "targets", len(targets))
		return nil
	})
}
