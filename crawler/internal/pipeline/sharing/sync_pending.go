package sharing

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/linkcheck"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// SyncPendingOptions configures which shared_release rows SyncPending targets.
// When ReleaseID is 0, all rows in pending_sync with entity_type='shared_release' in the selected channels are synced.
type SyncPendingOptions struct {
	ReleaseID int32
	Limit     int
}

type pendingSharedRow struct {
	linkRow sharedLinkRow
	title   string
	artist  *string
	event   *string
	catalog *string
	genre   *string
	notes   *string
}

var updatePendingSharedSearchVectorSQL = fmt.Sprintf(`
	UPDATE shared_release AS s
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
	WHERE s.id = v.id
`, db.SearchVectorSQLExprPrefix4("v"))

func prepareSharedSearchFields(title string, artist, event, catalog, genre, notes *string) (db.WeightedSearchFields, error) {
	var artistSlice []string
	if artist != nil && *artist != "" {
		artistSlice = []string{*artist}
	}
	var eventSlice []string
	if event != nil && *event != "" {
		eventSlice = []string{*event}
	}
	var extra []string
	for _, p := range []*string{catalog, genre, notes} {
		if p != nil && *p != "" {
			extra = append(extra, *p)
		}
	}
	return db.PrepareWeightedSearchVector4([]string{title}, artistSlice, eventSlice, extra)
}

func loadPendingSharedRows(
	ctx context.Context,
	pool *pgxpool.Pool,
	channels []model.ShareChannel,
	opts SyncPendingOptions,
) ([]pendingSharedRow, error) {
	chNames := make([]string, len(channels))
	for i, ch := range channels {
		chNames[i] = string(ch)
	}

	if opts.ReleaseID > 0 {
		rows, err := pool.Query(ctx, `
			SELECT s.id, s.channel::text, s.title, s.artist, s.event, s.catalog, s.genre, s.notes,
			       s.created_at, s.modified_at, s.download_links::text, s.link_status::text, ps.requested_at
			FROM shared_release s
			LEFT JOIN pending_sync ps
			  ON ps.entity_type = 'shared_release'::sync_entity_type
			 AND ps.entity_id = s.id
			WHERE s.id = $1 AND s.channel = ANY($2::share_channel[])
		`, opts.ReleaseID, chNames)
		if err != nil {
			return nil, err
		}
		collected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (pendingSharedRow, error) {
			var r pendingSharedRow
			var ch, rawLinks, ls string
			if err := row.Scan(
				&r.linkRow.id, &ch, &r.title, &r.artist, &r.event, &r.catalog, &r.genre, &r.notes,
				&r.linkRow.createdAt, &r.linkRow.modifiedAt, &rawLinks, &ls, &r.linkRow.pendingRequestedAt,
			); err != nil {
				return r, err
			}
			r.linkRow.channel = model.ShareChannel(ch)
			r.linkRow.linkStatus = model.ShareLinkStatus(ls)
			r.linkRow.expectedDLJSON = rawLinks
			if rawLinks != "" {
				if err := json.Unmarshal([]byte(rawLinks), &r.linkRow.links); err != nil {
					return r, err
				}
			}
			if r.linkRow.links == nil {
				r.linkRow.links = []model.SharedDownloadLinkEntry{}
			}
			return r, nil
		})
		if err != nil {
			return nil, err
		}
		if len(collected) == 0 {
			return nil, fmt.Errorf("sharing: release id %d not found", opts.ReleaseID)
		}
		return collected, nil
	}

	var (
		rows pgx.Rows
		err  error
	)
	if opts.Limit > 0 {
		rows, err = pool.Query(ctx, `
			SELECT ps.entity_id, s.id, s.channel::text, s.title, s.artist, s.event, s.catalog, s.genre, s.notes,
			       s.created_at, s.modified_at, s.download_links::text, s.link_status::text, ps.requested_at
			FROM pending_sync ps
			LEFT JOIN shared_release s ON s.id = ps.entity_id
			WHERE ps.entity_type = 'shared_release'::sync_entity_type
			  AND (s.id IS NULL OR s.channel = ANY($1::share_channel[]))
			ORDER BY ps.requested_at ASC, ps.entity_id ASC
			LIMIT $2
		`, chNames, opts.Limit)
	} else {
		rows, err = pool.Query(ctx, `
			SELECT ps.entity_id, s.id, s.channel::text, s.title, s.artist, s.event, s.catalog, s.genre, s.notes,
			       s.created_at, s.modified_at, s.download_links::text, s.link_status::text, ps.requested_at
			FROM pending_sync ps
			LEFT JOIN shared_release s ON s.id = ps.entity_id
			WHERE ps.entity_type = 'shared_release'::sync_entity_type
			  AND (s.id IS NULL OR s.channel = ANY($1::share_channel[]))
			ORDER BY ps.requested_at ASC, ps.entity_id ASC
		`, chNames)
	}
	if err != nil {
		return nil, err
	}

	type joinedRow struct {
		entityID    int32
		rowID       *int32
		ch          *string
		title       *string
		artist      *string
		event       *string
		catalog     *string
		genre       *string
		notes       *string
		createdAt   *time.Time
		modifiedAt  *time.Time
		rawLinks    *string
		ls          *string
		requestedAt time.Time
	}
	joined, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (joinedRow, error) {
		var r joinedRow
		err := row.Scan(
			&r.entityID, &r.rowID, &r.ch, &r.title, &r.artist, &r.event, &r.catalog, &r.genre, &r.notes,
			&r.createdAt, &r.modifiedAt, &r.rawLinks, &r.ls, &r.requestedAt,
		)
		return r, err
	})
	if err != nil {
		return nil, err
	}

	var targets []pendingSharedRow
	var orphanIDs []int32
	for _, j := range joined {
		if j.rowID == nil || j.ch == nil || j.title == nil || j.createdAt == nil || j.rawLinks == nil || j.ls == nil {
			orphanIDs = append(orphanIDs, j.entityID)
			continue
		}
		var links []model.SharedDownloadLinkEntry
		if *j.rawLinks != "" {
			if err := json.Unmarshal([]byte(*j.rawLinks), &links); err != nil {
				return nil, err
			}
		}
		if links == nil {
			links = []model.SharedDownloadLinkEntry{}
		}
		reqAt := j.requestedAt
		targets = append(targets, pendingSharedRow{
			linkRow: sharedLinkRow{
				id:                 *j.rowID,
				channel:            model.ShareChannel(*j.ch),
				createdAt:          *j.createdAt,
				modifiedAt:         j.modifiedAt,
				links:              links,
				expectedDLJSON:     *j.rawLinks,
				linkStatus:         model.ShareLinkStatus(*j.ls),
				pendingRequestedAt: &reqAt,
			},
			title:   *j.title,
			artist:  j.artist,
			event:   j.event,
			catalog: j.catalog,
			genre:   j.genre,
			notes:   j.notes,
		})
	}
	if len(orphanIDs) > 0 {
		slog.Info("cleaning up orphaned pending_sync shared_release rows", "count", len(orphanIDs))
		if err := db.DeletePendingSyncIDs(ctx, pool, model.SyncEntitySharedRelease, orphanIDs, db.DefaultChunkSize); err != nil {
			return nil, err
		}
	}
	return targets, nil
}

// SyncPending rebuilds IPADIC 4-weight search vectors and runs incremental link checking
// for pending (or explicitly targeted) shared_release rows, clearing pending_sync on completion.
func SyncPending(
	ctx context.Context,
	cfg config.Config,
	channels []model.ShareChannel,
	pendingOpts SyncPendingOptions,
	existingPool *pgxpool.Pool,
	linkOpts linkcheck.Options,
) error {
	if len(channels) == 0 {
		return nil
	}
	linkOpts = linkOpts.Normalized()

	return db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		targets, err := loadPendingSharedRows(ctx, pool, channels, pendingOpts)
		if err != nil {
			return err
		}
		if len(targets) == 0 {
			slog.Info("no pending sharing releases to sync")
			return nil
		}

		// Step A: Rebuild 4-weight IPADIC search vectors.
		type preparedSearch struct {
			id          int32
			channel     model.ShareChannel
			requestedAt *time.Time
			search      db.WeightedSearchFields
		}

		prepConcurrency := work.SubConcurrency(1)
		prepared, err := work.Map(ctx, targets, prepConcurrency, func(_ context.Context, t pendingSharedRow) (preparedSearch, error) {
			search, err := prepareSharedSearchFields(t.title, t.artist, t.event, t.catalog, t.genre, t.notes)
			if err != nil {
				return preparedSearch{}, err
			}
			return preparedSearch{
				id:          t.linkRow.id,
				channel:     t.linkRow.channel,
				requestedAt: t.linkRow.pendingRequestedAt,
				search:      search,
			}, nil
		})
		if err != nil {
			return err
		}

		indexedChannels := make(map[model.ShareChannel]struct{})
		for _, p := range prepared {
			indexedChannels[p.channel] = struct{}{}
		}

		for chunk := range slices.Chunk(prepared, pushBatchSize) {
			if err := work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
				return db.WithFastTx(ctx, pool, func(tx pgx.Tx) error {
					n := len(chunk)
					ids := make([]int32, n)
					searchCols := db.NewWeightedSearchColumns(n)
					var clears []db.PendingSyncClear
					for i, p := range chunk {
						ids[i] = p.id
						searchCols.Set(i, p.search)
						if cfg.SkipLinkCheck && p.requestedAt != nil {
							clears = append(clears, db.PendingSyncClear{
								EntityID:    p.id,
								RequestedAt: *p.requestedAt,
							})
						}
					}

					if _, err := tx.Exec(ctx, updatePendingSharedSearchVectorSQL,
						ids,
						searchCols.AText, searchCols.ARomaji,
						searchCols.BText, searchCols.BRomaji,
						searchCols.CText, searchCols.CRomaji,
						searchCols.DText, searchCols.DRomaji,
					); err != nil {
						return err
					}
					if cfg.SkipLinkCheck {
						return db.DeletePendingSync(ctx, tx, model.SyncEntitySharedRelease, clears, db.DefaultChunkSize)
					}
					return nil
				})
			}); err != nil {
				return err
			}
		}

		for _, ch := range channels {
			if _, ok := indexedChannels[ch]; !ok {
				continue
			}
			if metaKey, ok := metaKeyByChannel[ch]; ok {
				if err := db.UpdateServerMeta(ctx, pool, metaKey); err != nil {
					return fmt.Errorf("update %s: %w", metaKey, err)
				}
			}
		}

		slog.Info("indexed pending sharing search vectors", "targets", len(targets))

		if cfg.SkipLinkCheck {
			slog.Info("skipping sharing link check (--skip-link-check)")
			return nil
		}

		// Step B: Run link checking and clear pending_sync for completed rows.
		linkRows := make([]sharedLinkRow, len(targets))
		for i, t := range targets {
			linkRows[i] = t.linkRow
		}
		return runLinkCheck(ctx, pool, channels, linkRows, linkOpts, false)
	})
}
