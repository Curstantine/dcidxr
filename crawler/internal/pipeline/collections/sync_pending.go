package collections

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
	"github.com/Curstantine/dcidxr/crawler/internal/mega"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

// SyncPendingOptions configures which circles SyncPending targets.
// When CircleID is 0, all circles in pending_sync with entity_type='collection_circle' are synced.
type SyncPendingOptions struct {
	CircleID int32
	Limit    int
}

type pendingCircleRow struct {
	id          int32
	name        string
	megaLinks   []string
	requestedAt *time.Time
}

func normalizeMegaLinks(raw []string) []string {
	var cleaned []string
	for _, s := range raw {
		if norm := normalizeStr(s); norm != nil {
			cleaned = append(cleaned, *norm)
		}
	}
	return work.DedupeByKey(cleaned, func(s string) string { return s })
}

func prepareCrawledReleases(raw []model.Release) []model.Release {
	deduped := work.DedupeByKey(raw, func(r model.Release) string {
		return fmt.Sprintf("%s::%s::%d", r.Name, r.Link, r.SizeBytes)
	})
	coll := collate.New(language.English)
	slices.SortFunc(deduped, func(x, y model.Release) int {
		return coll.CompareString(x.Name, y.Name)
	})
	return work.DedupeByKey(deduped, func(r model.Release) string { return r.Link })
}

func classifyCircleLinkErrors(errs []error) (hasRetryable bool) {
	return slices.ContainsFunc(errs, isRetryableMegaLoadError)
}

func loadPendingCircles(ctx context.Context, pool *pgxpool.Pool, opts SyncPendingOptions) ([]pendingCircleRow, error) {
	if opts.CircleID > 0 {
		rows, err := pool.Query(ctx, `
			SELECT c.id, c.name, c.mega_links, ps.requested_at
			FROM collection_circle c
			LEFT JOIN pending_sync ps
			  ON ps.entity_type = 'collection_circle'::sync_entity_type
			 AND ps.entity_id = c.id
			WHERE c.id = $1
		`, opts.CircleID)
		if err != nil {
			return nil, err
		}
		collected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (pendingCircleRow, error) {
			var r pendingCircleRow
			err := row.Scan(&r.id, &r.name, &r.megaLinks, &r.requestedAt)
			return r, err
		})
		if err != nil {
			return nil, err
		}
		if len(collected) == 0 {
			return nil, fmt.Errorf("collections: circle id %d not found", opts.CircleID)
		}
		return collected, nil
	}

	var (
		rows pgx.Rows
		err  error
	)
	if opts.Limit > 0 {
		rows, err = pool.Query(ctx, `
			SELECT ps.entity_id, c.id, c.name, c.mega_links, ps.requested_at
			FROM pending_sync ps
			LEFT JOIN collection_circle c ON c.id = ps.entity_id
			WHERE ps.entity_type = 'collection_circle'::sync_entity_type
			ORDER BY ps.requested_at ASC, ps.entity_id ASC
			LIMIT $1
		`, opts.Limit)
	} else {
		rows, err = pool.Query(ctx, `
			SELECT ps.entity_id, c.id, c.name, c.mega_links, ps.requested_at
			FROM pending_sync ps
			LEFT JOIN collection_circle c ON c.id = ps.entity_id
			WHERE ps.entity_type = 'collection_circle'::sync_entity_type
			ORDER BY ps.requested_at ASC, ps.entity_id ASC
		`)
	}
	if err != nil {
		return nil, err
	}

	type joinedRow struct {
		entityID    int32
		circleID    *int32
		name        *string
		megaLinks   []string
		requestedAt time.Time
	}
	joined, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (joinedRow, error) {
		var r joinedRow
		err := row.Scan(&r.entityID, &r.circleID, &r.name, &r.megaLinks, &r.requestedAt)
		return r, err
	})
	if err != nil {
		return nil, err
	}

	var targets []pendingCircleRow
	var orphanIDs []int32
	for _, j := range joined {
		if j.circleID == nil || j.name == nil {
			orphanIDs = append(orphanIDs, j.entityID)
			continue
		}
		reqAt := j.requestedAt
		targets = append(targets, pendingCircleRow{
			id:          *j.circleID,
			name:        *j.name,
			megaLinks:   j.megaLinks,
			requestedAt: &reqAt,
		})
	}
	if len(orphanIDs) > 0 {
		slog.Info("cleaning up orphaned pending_sync collection_circle rows", "count", len(orphanIDs))
		if err := db.DeletePendingSyncIDs(ctx, pool, model.SyncEntityCollectionCircle, orphanIDs, db.DefaultChunkSize); err != nil {
			return nil, err
		}
	}
	return targets, nil
}

func updateCircleSearchVectorFromDB(
	ctx context.Context,
	pool *pgxpool.Pool,
	circle pendingCircleRow,
	existingRels []existingReleaseRow,
	tracksByRelease map[int32][]string,
	clearPending bool,
) error {
	releaseNames := make([]string, len(existingRels))
	var trackNames []string
	for i, r := range existingRels {
		releaseNames[i] = r.Name
		trackNames = append(trackNames, tracksByRelease[r.ID]...)
	}
	search, err := db.PrepareWeightedSearchVector([]string{circle.name}, releaseNames, trackNames)
	if err != nil {
		return err
	}

	return work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
		return db.WithFastTx(ctx, pool, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `
				UPDATE collection_circle
				SET search_vector = setweight(to_tsvector('simple', $2), 'A') ||
				                    setweight(to_tsvector('simple', $3), 'A') ||
				                    setweight(to_tsvector('simple', $4), 'B') ||
				                    setweight(to_tsvector('simple', $5), 'B') ||
				                    setweight(to_tsvector('simple', $6), 'C') ||
				                    setweight(to_tsvector('simple', $7), 'C')
				WHERE id = $1
			`,
				circle.id,
				search.AText,
				search.ARomaji,
				search.BText,
				search.BRomaji,
				search.CText,
				search.CRomaji,
			); err != nil {
				return err
			}
			if clearPending && circle.requestedAt != nil {
				return db.DeletePendingSync(ctx, tx, model.SyncEntityCollectionCircle, []db.PendingSyncClear{
					{EntityID: circle.id, RequestedAt: *circle.requestedAt},
				}, 1)
			}
			return nil
		})
	})
}

func applyTargetedCircleSync(
	ctx context.Context,
	pool *pgxpool.Pool,
	target pendingCircleRow,
	diff releaseDiff,
	search db.WeightedSearchFields,
) error {
	hasRelChanges := diff.hasChanges()
	return work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
		return db.WithFastTx(ctx, pool, func(tx pgx.Tx) error {
			if len(diff.toDeleteIDs) > 0 {
				if err := db.DeleteByIDsInChunks(ctx, tx, "collection_release", "id", diff.toDeleteIDs, db.DefaultChunkSize); err != nil {
					return err
				}
			}

			if len(diff.releasesToUpdate) > 0 {
				for uChunk := range slices.Chunk(diff.releasesToUpdate, db.DefaultChunkSize) {
					uIDs := make([]int32, len(uChunk))
					uNames := make([]string, len(uChunk))
					for i, u := range uChunk {
						uIDs[i] = u.id
						uNames[i] = u.name
					}
					if _, err := tx.Exec(ctx, `
						UPDATE collection_release AS r
						SET name = v.name
						FROM unnest($1::int4[], $2::text[]) AS v(id, name)
						WHERE r.id = v.id
					`, uIDs, uNames); err != nil {
						return err
					}
				}
			}

			if len(diff.releaseIDsClearTrk) > 0 {
				if err := db.DeleteByIDsInChunks(ctx, tx, "collection_track", "release_id", diff.releaseIDsClearTrk, db.DefaultChunkSize); err != nil {
					return err
				}
			}

			allTracksToInsert := slices.Clone(diff.tracksForUpdatedRel)
			for rChunk := range slices.Chunk(diff.releasesToInsert, releaseInsertChunkSize) {
				cIDs := make([]int32, len(rChunk))
				rNames := make([]string, len(rChunk))
				rLinks := make([]string, len(rChunk))
				for i, item := range rChunk {
					cIDs[i] = target.id
					rNames[i] = item.name
					rLinks[i] = item.link
				}
				rows, err := tx.Query(ctx, `
					INSERT INTO collection_release (circle_id, name, mega_link)
					SELECT * FROM unnest($1::int4[], $2::text[], $3::text[])
					RETURNING id, mega_link
				`, cIDs, rNames, rLinks)
				if err != nil {
					return err
				}
				type insertedRel struct {
					ID   int32
					Link string
				}
				inserted, err := pgx.CollectRows(rows, pgx.RowToStructByPos[insertedRel])
				if err != nil {
					return err
				}
				idByLink := make(map[string]int32, len(inserted))
				for _, r := range inserted {
					idByLink[r.Link] = r.ID
				}
				for _, item := range rChunk {
					rID, ok := idByLink[item.link]
					if !ok || len(item.files) == 0 {
						continue
					}
					for _, f := range item.files {
						allTracksToInsert = append(allTracksToInsert, trackInsertItem{
							name:      f.Name,
							circleID:  target.id,
							releaseID: rID,
						})
					}
				}
			}

			if len(allTracksToInsert) > 0 {
				if _, err := tx.CopyFrom(
					ctx,
					pgx.Identifier{"collection_track"},
					[]string{"name", "circle_id", "release_id"},
					pgx.CopyFromSlice(len(allTracksToInsert), func(i int) ([]any, error) {
						t := allTracksToInsert[i]
						return []any{t.name, t.circleID, t.releaseID}, nil
					}),
				); err != nil {
					return err
				}
			}

			// Preserve UI-edited metadata (name, mega_links, info_links, status, status_text, message_id, created_at).
			if _, err := tx.Exec(ctx, `
				UPDATE collection_circle
				SET search_vector = setweight(to_tsvector('simple', $2), 'A') ||
				                    setweight(to_tsvector('simple', $3), 'A') ||
				                    setweight(to_tsvector('simple', $4), 'B') ||
				                    setweight(to_tsvector('simple', $5), 'B') ||
				                    setweight(to_tsvector('simple', $6), 'C') ||
				                    setweight(to_tsvector('simple', $7), 'C'),
				    modified_at = CASE WHEN $8 THEN now() ELSE modified_at END
				WHERE id = $1
			`,
				target.id,
				search.AText,
				search.ARomaji,
				search.BText,
				search.BRomaji,
				search.CText,
				search.CRomaji,
				hasRelChanges,
			); err != nil {
				return err
			}

			if target.requestedAt != nil {
				return db.DeletePendingSync(ctx, tx, model.SyncEntityCollectionCircle, []db.PendingSyncClear{
					{EntityID: target.id, RequestedAt: *target.requestedAt},
				}, 1)
			}
			return nil
		})
	})
}

// SyncPending crawls MEGA links for pending (or explicitly targeted) collection_circle rows,
// diffs releases and tracks, rebuilds IPADIC search vectors, links unlinked references, and clears
// pending_sync entries without overwriting UI-managed circle metadata.
func SyncPending(ctx context.Context, cfg config.Config, opts SyncPendingOptions, existingPool *pgxpool.Pool) error {
	return db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		targets, err := loadPendingCircles(ctx, pool, opts)
		if err != nil {
			return err
		}
		if len(targets) == 0 {
			slog.Info("no pending circles to sync")
			return nil
		}

		type targetAccum struct {
			row      pendingCircleRow
			links    []string
			releases []model.Release
			errs     []error
		}
		accums := make([]targetAccum, len(targets))
		var tasks []linkTask
		var noLinkIndices []int
		var noLinkIDs []int32

		for idx, t := range targets {
			links := normalizeMegaLinks(t.megaLinks)
			accums[idx] = targetAccum{row: t, links: links}
			if len(links) == 0 {
				noLinkIndices = append(noLinkIndices, idx)
				noLinkIDs = append(noLinkIDs, t.id)
				continue
			}
			for _, link := range links {
				tasks = append(tasks, linkTask{
					groupIndex: idx,
					circle:     t.name,
					link:       link,
				})
			}
		}

		if len(tasks) > 0 {
			client := mega.NewClient()
			totalLinks := len(tasks)
			var processed atomic.Int64

			type targetedLinkResult struct {
				groupIndex int
				link       string
				releases   []model.Release
				err        error
			}

			results, err := work.Map(ctx, tasks, megaConcurrency, func(ctx context.Context, task linkTask) (targetedLinkResult, error) {
				n := processed.Add(1)
				slog.Info("crawling targeted MEGA link", "progress", n, "total", totalLinks, "circle", task.circle, "link", task.link)

				releases, err := fetchReleasesFromLink(ctx, client, task.link)
				return targetedLinkResult{
					groupIndex: task.groupIndex,
					link:       task.link,
					releases:   releases,
					err:        err,
				}, nil
			})
			if err != nil {
				return err
			}

			for _, res := range results {
				a := &accums[res.groupIndex]
				if res.err != nil {
					a.errs = append(a.errs, fmt.Errorf("%s: %w", res.link, res.err))
					continue
				}
				a.releases = append(a.releases, res.releases...)
			}
		}

		var succeededIndices []int
		var failedIndices []int
		var dbLoadIDs []int32
		dbLoadIDs = append(dbLoadIDs, noLinkIDs...)
		var syncErrs []error

		for idx := range accums {
			a := &accums[idx]
			if len(a.links) == 0 {
				continue
			}
			if len(a.errs) > 0 {
				failedIndices = append(failedIndices, idx)
				dbLoadIDs = append(dbLoadIDs, a.row.id)
				continue
			}
			a.releases = prepareCrawledReleases(a.releases)
			succeededIndices = append(succeededIndices, idx)
			dbLoadIDs = append(dbLoadIDs, a.row.id)
		}

		var releasesByCircle map[int32][]existingReleaseRow
		var tracksByRelease map[int32][]string
		if len(dbLoadIDs) > 0 {
			releasesByCircle, tracksByRelease, err = loadChunkReleasesAndTracks(ctx, pool, dbLoadIDs)
			if err != nil {
				return err
			}
		}

		indexedCount := 0
		crawledCount := 0
		changedCount := 0
		var releaseEvents []db.CircleReleaseEvent

		// Index search_vector and clear pending_sync for circles with no MEGA links.
		for _, idx := range noLinkIndices {
			a := &accums[idx]
			if err := updateCircleSearchVectorFromDB(ctx, pool, a.row, releasesByCircle[a.row.id], tracksByRelease, true); err != nil {
				syncErrs = append(syncErrs, fmt.Errorf("circle %d (%s) index without MEGA links: %w", a.row.id, a.row.name, err))
				continue
			}
			indexedCount++
			slog.Info("indexed circle without MEGA links", "circleId", a.row.id, "circle", a.row.name)
		}

		// Preserve existing releases/tracks on MEGA crawl failure, still rebuild search_vector,
		// and clear pending_sync only for non-retryable failures.
		for _, idx := range failedIndices {
			a := &accums[idx]
			retryable := classifyCircleLinkErrors(a.errs)
			joined := errors.Join(a.errs...)
			slog.Error("MEGA crawl failed for circle; preserving existing releases",
				"circleId", a.row.id,
				"circle", a.row.name,
				"retryable", retryable,
				"err", joined,
			)
			if svErr := updateCircleSearchVectorFromDB(ctx, pool, a.row, releasesByCircle[a.row.id], tracksByRelease, !retryable); svErr != nil {
				syncErrs = append(syncErrs, fmt.Errorf("circle %d (%s) search vector on crawl failure: %w", a.row.id, a.row.name, svErr))
			} else {
				indexedCount++
			}
			syncErrs = append(syncErrs, fmt.Errorf("circle %d (%s): %w", a.row.id, a.row.name, joined))
		}

		for _, idx := range succeededIndices {
			a := &accums[idx]
			diff := diffReleasesAndTracks(a.row.id, a.releases, releasesByCircle[a.row.id], tracksByRelease)

			releaseNames := make([]string, len(a.releases))
			var trackNames []string
			for i, r := range a.releases {
				releaseNames[i] = r.Name
				for _, f := range r.Files {
					trackNames = append(trackNames, f.Name)
				}
			}

			search, err := db.PrepareWeightedSearchVector([]string{a.row.name}, releaseNames, trackNames)
			if err != nil {
				syncErrs = append(syncErrs, fmt.Errorf("circle %d (%s) search vector: %w", a.row.id, a.row.name, err))
				continue
			}

			if err := applyTargetedCircleSync(ctx, pool, a.row, diff, search); err != nil {
				syncErrs = append(syncErrs, fmt.Errorf("circle %d (%s) db sync: %w", a.row.id, a.row.name, err))
				continue
			}

			crawledCount++
			indexedCount++
			if diff.hasChanges() {
				changedCount++
			}
			if len(diff.releasesToInsert) > 0 {
				insertedNames := make([]string, len(diff.releasesToInsert))
				for i, r := range diff.releasesToInsert {
					insertedNames[i] = r.name
				}
				if added := db.FilterTrulyNewReleases(insertedNames, diff.toDeleteNames); len(added) > 0 {
					releaseEvents = append(releaseEvents, db.CircleReleaseEvent{
						CircleID:      a.row.id,
						CircleName:    a.row.name,
						AddedReleases: added,
					})
				}
			}
			slog.Info("synced targeted circle",
				"circleId", a.row.id,
				"circle", a.row.name,
				"releases", len(a.releases),
				"inserted", len(diff.releasesToInsert),
				"updated", len(diff.releasesToUpdate),
				"deleted", len(diff.toDeleteIDs),
				"tracksCleared", len(diff.releaseIDsClearTrk),
			)
		}

		if indexedCount > 0 || crawledCount > 0 {
			mLinked, cLinked, linkErr := db.LinkUnlinkedCircleReferences(ctx, pool)
			if linkErr != nil {
				syncErrs = append(syncErrs, fmt.Errorf("link unlinked circle references: %w", linkErr))
			} else if mLinked > 0 || cLinked > 0 {
				slog.Info("linked unlinked circle references", "missing", mLinked, "changeLog", cLinked)
			}
		}

		if crawledCount > 0 {
			if err := db.UpdateServerMeta(ctx, pool, model.MetaLastCrawled); err != nil {
				return err
			}
		}
		if indexedCount > 0 {
			if err := db.UpdateServerMeta(ctx, pool, model.MetaLastIndexed); err != nil {
				return err
			}
		}

		var notifiedCount int64
		if !cfg.SkipNotifications && len(releaseEvents) > 0 {
			insertedNotifs, notifErr := db.InsertCircleReleaseNotifications(ctx, pool, releaseEvents)
			if notifErr != nil {
				slog.Error("failed to insert targeted collection release notifications", "events", len(releaseEvents), "err", notifErr)
			} else {
				notifiedCount = insertedNotifs
				if insertedNotifs > 0 {
					if dispatchErr := db.DispatchNotifications(ctx, cfg, nil); dispatchErr != nil {
						slog.Error("failed to dispatch targeted push notifications", "notifications", insertedNotifs, "err", dispatchErr)
					}
				}
			}
		}

		slog.Info("targeted collection sync complete",
			"targets", len(targets),
			"crawled", crawledCount,
			"indexed", indexedCount,
			"changed", changedCount,
			"withoutLinks", len(noLinkIndices),
			"failed", len(failedIndices),
			"notifications", notifiedCount,
		)

		return errors.Join(syncErrs...)
	})
}
