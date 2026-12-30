package collections

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/imaging"
	"github.com/Curstantine/dcidxr/crawler/internal/mega"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/r2"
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

func selectReleasesForCoverSync(
	releases []model.Release,
	existing []existingReleaseRow,
	forceFull bool,
) (toFetch []model.Release, preservedByLink map[string][]string) {
	existingByLink := make(map[string]existingReleaseRow, len(existing))
	for _, r := range existing {
		existingByLink[r.MegaLink] = r
	}
	preservedByLink = make(map[string][]string, len(existing))

	for _, rel := range releases {
		prev, exists := existingByLink[rel.Link]
		if exists && len(prev.Images) > 0 && !forceFull {
			preservedByLink[rel.Link] = prev.Images
			continue
		}
		if exists && len(prev.Images) > 0 {
			preservedByLink[rel.Link] = prev.Images
		}
		if len(rel.Covers) > 0 {
			toFetch = append(toFetch, rel)
		}
	}
	return toFetch, preservedByLink
}

func buildSyncedCoversMap(
	toFetch []model.Release,
	preservedByLink map[string][]string,
	uploadedByTaskKey map[string]string,
) map[string][]string {
	out := make(map[string][]string, len(preservedByLink)+len(toFetch))
	for link, imgs := range preservedByLink {
		out[link] = imgs
	}
	for _, rel := range toFetch {
		var keys []string
		for _, c := range rel.Covers {
			key, ok := uploadedByTaskKey[coverTaskKey(c.FolderID, c.Handle)]
			if !ok || key == "" {
				continue
			}
			if !slices.Contains(keys, key) {
				keys = append(keys, key)
			}
		}
		if len(keys) > 0 {
			out[rel.Link] = keys
		}
	}
	return out
}

func syncCoversForPendingReleases(
	ctx context.Context,
	cfg config.Config,
	megaClient *mega.Client,
	releases []model.Release,
	existing []existingReleaseRow,
) (hasCoversIndex bool, coversByReleaseLink map[string][]string) {
	if cfg.SkipCovers || !cfg.R2.Configured() {
		return false, nil
	}

	toFetch, preservedByLink := selectReleasesForCoverSync(releases, existing, cfg.ForceFull)
	if len(toFetch) == 0 {
		return true, preservedByLink
	}

	r2Client, err := r2.NewClient(ctx, cfg.R2)
	if err != nil {
		slog.Warn("failed initializing R2 client for pending cover sync; preserving existing images", "err", err)
		return false, nil
	}

	var tasks []coverDownloadTask
	seenTasks := make(map[string]struct{})
	for _, rel := range toFetch {
		for _, c := range rel.Covers {
			tk := coverTaskKey(c.FolderID, c.Handle)
			if _, dup := seenTasks[tk]; dup {
				continue
			}
			seenTasks[tk] = struct{}{}
			tasks = append(tasks, coverDownloadTask{
				taskKey:   tk,
				candidate: c,
			})
		}
	}
	if len(tasks) == 0 {
		return true, preservedByLink
	}

	var (
		mu                sync.Mutex
		uploadedByTaskKey = make(map[string]string, len(tasks))
		knownR2Keys       = make(map[string]struct{})
		quotaHit          atomic.Bool
		uploadedCount     atomic.Int64
		reusedCount       atomic.Int64
		failedCount       atomic.Int64
	)

	dlCtx, cancelDL := context.WithCancel(ctx)
	defer cancelDL()

	_ = work.ForEach(dlCtx, tasks, coverDownloadConcurrency, func(wctx context.Context, t coverDownloadTask) error {
		if quotaHit.Load() || wctx.Err() != nil {
			return nil
		}

		rawKey, err := mega.DecodeBase64(t.candidate.Key)
		if err != nil {
			failedCount.Add(1)
			slog.Warn("pending cover sync: invalid cover key", "cover", t.taskKey, "err", err)
			return nil
		}

		rawBytes, err := megaClient.DownloadFolderFile(wctx, t.candidate.FolderID, t.candidate.Handle, rawKey, maxCoverDownloadBytes)
		if err != nil {
			if errors.Is(err, mega.ErrBandwidthQuota) || errors.Is(err, mega.ErrHashcash) {
				if quotaHit.CompareAndSwap(false, true) {
					slog.Warn("pending cover sync: stopping due to MEGA quota/challenge; preserving partial results", "err", err)
					cancelDL()
				}
				return nil
			}
			if wctx.Err() != nil {
				return nil
			}
			failedCount.Add(1)
			slog.Warn("pending cover sync: download failed", "cover", t.taskKey, "file", t.candidate.FileName, "err", err)
			return nil
		}

		optimized, err := imaging.OptimizeToWebP(rawBytes)
		if err != nil {
			failedCount.Add(1)
			slog.Warn("pending cover sync: optimize failed", "cover", t.taskKey, "file", t.candidate.FileName, "err", err)
			return nil
		}

		sha := r2.HashBytesSHA256(optimized)
		r2Key := r2.BuildContentAddressedKey(sha)

		mu.Lock()
		_, alreadyKnown := knownR2Keys[r2Key]
		mu.Unlock()

		if !alreadyKnown {
			exists, headErr := r2Client.HeadObjectExists(wctx, r2Key)
			if headErr != nil {
				failedCount.Add(1)
				slog.Warn("pending cover sync: R2 head failed", "key", r2Key, "err", headErr)
				return nil
			}
			if !exists {
				if putErr := r2Client.UploadObject(wctx, r2Key, optimized, "image/webp"); putErr != nil {
					failedCount.Add(1)
					slog.Warn("pending cover sync: R2 upload failed", "key", r2Key, "err", putErr)
					return nil
				}
				uploadedCount.Add(1)
			} else {
				reusedCount.Add(1)
			}
			mu.Lock()
			knownR2Keys[r2Key] = struct{}{}
			mu.Unlock()
		} else {
			reusedCount.Add(1)
		}

		mu.Lock()
		uploadedByTaskKey[t.taskKey] = r2Key
		mu.Unlock()
		return nil
	})

	slog.Info("synced covers for pending collections",
		"releases", len(toFetch),
		"candidates", len(tasks),
		"uploaded", uploadedCount.Load(),
		"reused", reusedCount.Load(),
		"failed", failedCount.Load(),
		"quotaStopped", quotaHit.Load(),
	)

	return true, buildSyncedCoversMap(toFetch, preservedByLink, uploadedByTaskKey)
}

type pendingCircleRow struct {
	id          int32
	name        string
	megaLinks   []string
	requestedAt *time.Time
}

var (
	updateCircleSearchVectorSQL = fmt.Sprintf(`
		UPDATE collection_circle AS c
		SET search_vector = %s
		FROM (VALUES ($2::text, $3::text, $4::text, $5::text, $6::text, $7::text))
		     AS v(a_text, a_romaji, b_text, b_romaji, c_text, c_romaji)
		WHERE c.id = $1
	`, db.SearchVectorSQLExprPrefix("v"))

	updateTargetedCircleSyncSQL = fmt.Sprintf(`
		UPDATE collection_circle AS c
		SET search_vector = %s,
		    modified_at = CASE WHEN $8 THEN now() ELSE c.modified_at END
		FROM (VALUES ($2::text, $3::text, $4::text, $5::text, $6::text, $7::text))
		     AS v(a_text, a_romaji, b_text, b_romaji, c_text, c_romaji)
		WHERE c.id = $1
	`, db.SearchVectorSQLExprPrefix("v"))
)

func prepareCrawledReleases(raw []model.Release) []model.Release {
	sorted := slices.Clone(raw)
	coll := collate.New(language.English)
	slices.SortFunc(sorted, func(x, y model.Release) int {
		return coll.CompareString(x.Name, y.Name)
	})
	return work.DedupeByKey(sorted, func(r model.Release) string { return r.Link })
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

	query := `
		SELECT ps.entity_id, c.id, c.name, c.mega_links, ps.requested_at
		FROM pending_sync ps
		LEFT JOIN collection_circle c ON c.id = ps.entity_id
		WHERE ps.entity_type = 'collection_circle'::sync_entity_type
		ORDER BY ps.requested_at ASC, ps.entity_id ASC
	`
	var args []any
	if opts.Limit > 0 {
		query += ` LIMIT $1`
		args = []any{opts.Limit}
	}

	return db.CollectPendingSyncRows(ctx, pool, model.SyncEntityCollectionCircle, query, args, func(row pgx.CollectableRow) (int32, pendingCircleRow, bool, error) {
		var (
			entityID    int32
			circleID    *int32
			name        *string
			megaLinks   []string
			requestedAt time.Time
		)
		if err := row.Scan(&entityID, &circleID, &name, &megaLinks, &requestedAt); err != nil {
			return 0, pendingCircleRow{}, false, err
		}
		if circleID == nil || name == nil {
			return entityID, pendingCircleRow{}, false, nil
		}
		reqAt := requestedAt
		return entityID, pendingCircleRow{
			id:          *circleID,
			name:        *name,
			megaLinks:   megaLinks,
			requestedAt: &reqAt,
		}, true, nil
	})
}

func prepareCircleSearchFromDB(circleName string, existingRels []existingReleaseRow, tracksByRelease map[int32][]string) (db.WeightedSearchFields, error) {
	releaseNames := make([]string, len(existingRels))
	var trackNames []string
	for i, r := range existingRels {
		releaseNames[i] = r.Name
		trackNames = append(trackNames, tracksByRelease[r.ID]...)
	}
	return db.PrepareWeightedSearchVector([]string{circleName}, releaseNames, trackNames)
}

func updateCircleSearchVectorFromDB(
	ctx context.Context,
	pool *pgxpool.Pool,
	circle pendingCircleRow,
	search db.WeightedSearchFields,
	clearPending bool,
) error {
	return work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
		return db.WithFastTx(ctx, pool, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, updateCircleSearchVectorSQL,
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
	pendingRels := make([]pendingReleaseInsert, len(diff.releasesToInsert))
	for i, item := range diff.releasesToInsert {
		pendingRels[i] = pendingReleaseInsert{circleID: target.id, item: item}
	}
	applyIn := releaseTrackApplyInput{
		deleteReleaseIDs:    diff.toDeleteIDs,
		releasesToUpdate:    diff.releasesToUpdate,
		clearTrackRelIDs:    diff.releaseIDsClearTrk,
		pendingReleases:     pendingRels,
		tracksForUpdatedRel: diff.tracksForUpdatedRel,
	}

	return work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
		return db.WithFastTx(ctx, pool, func(tx pgx.Tx) error {
			if _, err := applyReleaseAndTrackDiffs(ctx, tx, applyIn); err != nil {
				return err
			}

			// Preserve UI-edited metadata (name, mega_links, info_links, status, status_text, message_id, created_at).
			if _, err := tx.Exec(ctx, updateTargetedCircleSyncSQL,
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
			maxCovers := cfg.MaxCovers
			if maxCovers <= 0 {
				maxCovers = DefaultMaxCoversPerRelease
			}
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

				releases, err := fetchReleasesFromLink(ctx, client, task.link, maxCovers)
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
		prepConcurrency := work.SubConcurrency(1)

		// Precompute search vectors concurrently for circles with no MEGA links or failed crawls.
		type preparedDBSearch struct {
			idx    int
			search db.WeightedSearchFields
			err    error
		}
		prepareDBSearches := func(indices []int) ([]preparedDBSearch, error) {
			return work.Map(ctx, indices, prepConcurrency, func(_ context.Context, idx int) (preparedDBSearch, error) {
				a := &accums[idx]
				s, err := prepareCircleSearchFromDB(a.row.name, releasesByCircle[a.row.id], tracksByRelease)
				return preparedDBSearch{idx: idx, search: s, err: err}, nil
			})
		}

		// Index search_vector and clear pending_sync for circles with no MEGA links.
		noLinkPrepared, err := prepareDBSearches(noLinkIndices)
		if err != nil {
			return err
		}
		for _, p := range noLinkPrepared {
			a := &accums[p.idx]
			if p.err != nil {
				syncErrs = append(syncErrs, fmt.Errorf("circle %d (%s) index without MEGA links: %w", a.row.id, a.row.name, p.err))
				continue
			}
			if err := updateCircleSearchVectorFromDB(ctx, pool, a.row, p.search, true); err != nil {
				syncErrs = append(syncErrs, fmt.Errorf("circle %d (%s) index without MEGA links: %w", a.row.id, a.row.name, err))
				continue
			}
			indexedCount++
			slog.Info("indexed circle without MEGA links", "circleId", a.row.id, "circle", a.row.name)
		}

		// Preserve existing releases/tracks on MEGA crawl failure, still rebuild search_vector,
		// and clear pending_sync only for non-retryable failures.
		failedPrepared, err := prepareDBSearches(failedIndices)
		if err != nil {
			return err
		}
		for _, p := range failedPrepared {
			a := &accums[p.idx]
			retryable := classifyCircleLinkErrors(a.errs)
			joined := errors.Join(a.errs...)
			slog.Error("MEGA crawl failed for circle; preserving existing releases",
				"circleId", a.row.id,
				"circle", a.row.name,
				"retryable", retryable,
				"err", joined,
			)
			if p.err != nil {
				syncErrs = append(syncErrs, fmt.Errorf("circle %d (%s) search vector on crawl failure: %w", a.row.id, a.row.name, p.err))
			} else if svErr := updateCircleSearchVectorFromDB(ctx, pool, a.row, p.search, !retryable); svErr != nil {
				syncErrs = append(syncErrs, fmt.Errorf("circle %d (%s) search vector on crawl failure: %w", a.row.id, a.row.name, svErr))
			} else {
				indexedCount++
			}
			syncErrs = append(syncErrs, fmt.Errorf("circle %d (%s): %w", a.row.id, a.row.name, joined))
		}

		// Sync covers for newly added / coverless releases (or all when --force-full) if R2 is configured.
		var (
			hasCoversIndex      bool
			coversByReleaseLink map[string][]string
		)
		if len(succeededIndices) > 0 && !cfg.SkipCovers && cfg.R2.Configured() {
			var coverReleases []model.Release
			var coverExisting []existingReleaseRow
			for _, idx := range succeededIndices {
				a := &accums[idx]
				coverReleases = append(coverReleases, a.releases...)
				coverExisting = append(coverExisting, releasesByCircle[a.row.id]...)
			}
			hasCoversIndex, coversByReleaseLink = syncCoversForPendingReleases(
				ctx,
				cfg,
				mega.NewClient(),
				coverReleases,
				coverExisting,
			)
		}

		// Diff and tokenize succeeded circles concurrently before applying DB transactions.
		type preparedSucceeded struct {
			idx    int
			diff   releaseDiff
			search db.WeightedSearchFields
			err    error
		}
		succeededPrepared, err := work.Map(ctx, succeededIndices, prepConcurrency, func(_ context.Context, idx int) (preparedSucceeded, error) {
			a := &accums[idx]
			diff := diffReleasesAndTracks(a.row.id, a.releases, releasesByCircle[a.row.id], tracksByRelease, hasCoversIndex, coversByReleaseLink)
			releaseNames := make([]string, len(a.releases))
			var trackNames []string
			for i, r := range a.releases {
				releaseNames[i] = r.Name
				for _, f := range r.Files {
					trackNames = append(trackNames, f.Name)
				}
			}
			search, sErr := db.PrepareWeightedSearchVector([]string{a.row.name}, releaseNames, trackNames)
			return preparedSucceeded{idx: idx, diff: diff, search: search, err: sErr}, nil
		})
		if err != nil {
			return err
		}

		for _, p := range succeededPrepared {
			a := &accums[p.idx]
			if p.err != nil {
				syncErrs = append(syncErrs, fmt.Errorf("circle %d (%s) search vector: %w", a.row.id, a.row.name, p.err))
				continue
			}

			if err := applyTargetedCircleSync(ctx, pool, a.row, p.diff, p.search); err != nil {
				syncErrs = append(syncErrs, fmt.Errorf("circle %d (%s) db sync: %w", a.row.id, a.row.name, err))
				continue
			}

			crawledCount++
			indexedCount++
			if p.diff.hasChanges() {
				changedCount++
			}
			if ev, ok := collectCircleReleaseEvent(a.row.id, a.row.name, p.diff.releasesToInsert, p.diff.toDeleteNames); ok {
				releaseEvents = append(releaseEvents, ev)
			}
			slog.Info("synced targeted circle",
				"circleId", a.row.id,
				"circle", a.row.name,
				"releases", len(a.releases),
				"inserted", len(p.diff.releasesToInsert),
				"updated", len(p.diff.releasesToUpdate),
				"deleted", len(p.diff.toDeleteIDs),
				"tracksCleared", len(p.diff.releaseIDsClearTrk),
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
				slog.Warn("failed to update last crawled meta", "err", err)
				syncErrs = append(syncErrs, fmt.Errorf("update meta %s: %w", model.MetaLastCrawled, err))
			}
		}
		if indexedCount > 0 {
			if err := db.UpdateServerMeta(ctx, pool, model.MetaLastIndexed); err != nil {
				slog.Warn("failed to update last indexed meta", "err", err)
				syncErrs = append(syncErrs, fmt.Errorf("update meta %s: %w", model.MetaLastIndexed, err))
			}
		}

		notifiedCount := notifyCircleReleaseEvents(ctx, cfg, pool, releaseEvents, "targeted collection")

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
