package sharing

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/discord"
	"github.com/Curstantine/dcidxr/crawler/internal/linkcheck"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	linkFlushInterval   = 200
	linkLogInterval     = 100
	linkUpdateBatchSize = 500
	shutdownFlushGrace  = 10 * time.Second
	maxRateLimitRetries = 1
)

var linksCheckedMetaKeyByChannel = map[model.ShareChannel]model.ServerMetaKey{
	model.ShareMisc:   model.MetaLastMiscLinksChecked,
	model.ShareOST:    model.MetaLastOSTLinksChecked,
	model.ShareUpload: model.MetaLastUploadLinksChecked,
}

func channelNames(channels []model.ShareChannel) []string {
	names := make([]string, len(channels))
	for i, ch := range channels {
		names[i] = string(ch)
	}
	return names
}

func parseSharedLinkRow(
	id int32,
	ch string,
	createdAt time.Time,
	modifiedAt *time.Time,
	rawLinks, ls string,
	pendingRequestedAt *time.Time,
) (sharedLinkRow, error) {
	var links []model.SharedDownloadLinkEntry
	if rawLinks != "" {
		if err := json.Unmarshal([]byte(rawLinks), &links); err != nil {
			return sharedLinkRow{}, err
		}
	}
	if links == nil {
		links = []model.SharedDownloadLinkEntry{}
	}
	return sharedLinkRow{
		id:                 id,
		channel:            model.ShareChannel(ch),
		createdAt:          createdAt,
		modifiedAt:         modifiedAt,
		links:              links,
		expectedDLJSON:     rawLinks,
		linkStatus:         model.ShareLinkStatus(ls),
		pendingRequestedAt: pendingRequestedAt,
	}, nil
}

type sharedLinkRow struct {
	id                 int32
	channel            model.ShareChannel
	createdAt          time.Time
	modifiedAt         *time.Time
	links              []model.SharedDownloadLinkEntry
	expectedDLJSON     string
	linkStatus         model.ShareLinkStatus
	pendingRequestedAt *time.Time
}

func (r sharedLinkRow) latestActivity() time.Time {
	latest := r.createdAt.UTC()
	if r.modifiedAt != nil && !r.modifiedAt.IsZero() {
		mod := r.modifiedAt.UTC()
		if latest.IsZero() || mod.After(latest) {
			latest = mod
		}
	}
	return latest
}

type rowLinkRef struct {
	rowIdx  int
	linkIdx int
}

type urlCheckTask struct {
	url  string
	host string
}

type dirtyRowUpdate struct {
	rowIdx         int
	id             int32
	dlJSON         string
	expectedDLJSON string
	linkStatus     string
	clearBefore    *time.Time
}

type linkCheckPlanner struct {
	mu               sync.Mutex
	rows             []sharedLinkRow
	byURL            map[string][]rowLinkRef
	dirty            map[int]struct{}
	pendingURLsByRow []map[string]struct{}
	blockedFromClear []bool
	checkedChannels  map[model.ShareChannel]struct{}
	tasks            []urlCheckTask
	skipped          int
	expiredByAge     int
}

func (p *linkCheckPlanner) canClearPendingLocked(rIdx int) bool {
	return !p.blockedFromClear[rIdx] && len(p.pendingURLsByRow[rIdx]) == 0
}

func (p *linkCheckPlanner) hasCheckedChannel(ch model.ShareChannel) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	_, ok := p.checkedChannels[ch]
	return ok
}

func newerLinkEntry(a, b model.SharedDownloadLinkEntry) model.SharedDownloadLinkEntry {
	if a.Status == "" {
		return b
	}
	if b.Status == "" {
		return a
	}
	ta, oka := linkcheck.ParseCheckedAt(a.CheckedAt)
	tb, okb := linkcheck.ParseCheckedAt(b.CheckedAt)
	switch {
	case oka && !okb:
		return a
	case !oka && okb:
		return b
	case oka && okb:
		if tb.After(ta) {
			return b
		}
		return a
	default:
		return a
	}
}

func linkCheckMetadataEqual(a, b model.SharedDownloadLinkEntry) bool {
	return a.Status == b.Status &&
		work.PtrEqual(a.CheckedAt, b.CheckedAt) &&
		work.PtrEqual(a.Reason, b.Reason)
}

func buildLinkCheckPlanner(rows []sharedLinkRow, now time.Time, opts linkcheck.Options) *linkCheckPlanner {
	opts = opts.Normalized()
	p := &linkCheckPlanner{
		rows:             rows,
		byURL:            make(map[string][]rowLinkRef),
		dirty:            make(map[int]struct{}),
		pendingURLsByRow: make([]map[string]struct{}, len(rows)),
		blockedFromClear: make([]bool, len(rows)),
		checkedChannels:  make(map[model.ShareChannel]struct{}),
	}

	var orderedURLs []string
	bestByURL := make(map[string]model.SharedDownloadLinkEntry)
	latestActivityByURL := make(map[string]time.Time)

	for rIdx := range rows {
		rowActivity := rows[rIdx].latestActivity()
		for lIdx := range rows[rIdx].links {
			link := rows[rIdx].links[lIdx]
			if link.URL == "" {
				continue
			}
			if _, seen := p.byURL[link.URL]; !seen {
				orderedURLs = append(orderedURLs, link.URL)
				bestByURL[link.URL] = link
			} else {
				bestByURL[link.URL] = newerLinkEntry(bestByURL[link.URL], link)
			}
			if !rowActivity.IsZero() {
				if prev, ok := latestActivityByURL[link.URL]; !ok || rowActivity.After(prev) {
					latestActivityByURL[link.URL] = rowActivity
				}
			}
			p.byURL[link.URL] = append(p.byURL[link.URL], rowLinkRef{rowIdx: rIdx, linkIdx: lIdx})
		}
	}

	// Propagate fresher cached statuses and fix any stale aggregate link_status columns.
	for rIdx := range p.rows {
		rowChanged := false
		for lIdx := range p.rows[rIdx].links {
			cur := p.rows[rIdx].links[lIdx]
			if best, ok := bestByURL[cur.URL]; ok && best.Status != "" && !linkCheckMetadataEqual(cur, best) {
				p.rows[rIdx].links[lIdx].Status = best.Status
				p.rows[rIdx].links[lIdx].CheckedAt = best.CheckedAt
				p.rows[rIdx].links[lIdx].Reason = best.Reason
				rowChanged = true
			}
		}
		derived := model.DeriveReleaseLinkStatus(p.rows[rIdx].links)
		if p.rows[rIdx].linkStatus != derived {
			p.rows[rIdx].linkStatus = derived
			rowChanged = true
		}
		if rowChanged {
			p.dirty[rIdx] = struct{}{}
		}
	}

	candidateURLs := make([]string, 0, len(orderedURLs))
	for _, rawURL := range orderedURLs {
		best := bestByURL[rawURL]
		host := best.Host
		if host == "" {
			host = discord.Hostname(rawURL)
		}
		if expiredRes, expired := linkcheck.ExpiredByAgeResult(host, latestActivityByURL[rawURL], now); expired {
			_, hasCheckedAt := linkcheck.ParseCheckedAt(best.CheckedAt)
			if best.Status != model.LinkStatusDead || !hasCheckedAt || opts.Force || opts.RecheckDead {
				if best.Status == model.LinkStatusDead && best.Reason != nil && strings.TrimSpace(*best.Reason) != "" {
					expiredRes.Reason = *best.Reason
				}
				p.applyResult(rawURL, expiredRes)
				p.expiredByAge++
			} else {
				p.skipped++
			}
			continue
		}
		candidateURLs = append(candidateURLs, rawURL)
	}

	for _, rawURL := range candidateURLs {
		best := bestByURL[rawURL]
		if !linkcheck.ShouldCheck(best, now, opts) {
			p.skipped++
			continue
		}
		if opts.Limit > 0 && len(p.tasks) >= opts.Limit {
			for _, ref := range p.byURL[rawURL] {
				p.blockedFromClear[ref.rowIdx] = true
			}
			continue
		}
		host := best.Host
		if host == "" {
			host = discord.Hostname(rawURL)
		}
		p.tasks = append(p.tasks, urlCheckTask{url: rawURL, host: host})
		for _, ref := range p.byURL[rawURL] {
			if p.pendingURLsByRow[ref.rowIdx] == nil {
				p.pendingURLsByRow[ref.rowIdx] = make(map[string]struct{})
			}
			p.pendingURLsByRow[ref.rowIdx][rawURL] = struct{}{}
		}
	}

	for rIdx := range p.rows {
		if p.rows[rIdx].pendingRequestedAt != nil && p.canClearPendingLocked(rIdx) {
			p.dirty[rIdx] = struct{}{}
		}
	}

	return p
}

func (p *linkCheckPlanner) applyResult(rawURL string, res linkcheck.Result) {
	ts := res.CheckedAt.UTC().Format(time.RFC3339Nano)
	var reasonPtr *string
	if res.Reason != "" {
		reasonPtr = new(res.Reason)
	}

	p.mu.Lock()
	defer p.mu.Unlock()

	for _, ref := range p.byURL[rawURL] {
		row := &p.rows[ref.rowIdx]
		row.links[ref.linkIdx].Status = res.Status
		row.links[ref.linkIdx].CheckedAt = &ts
		row.links[ref.linkIdx].Reason = reasonPtr
		row.linkStatus = model.DeriveReleaseLinkStatus(row.links)
		delete(p.pendingURLsByRow[ref.rowIdx], rawURL)
		p.checkedChannels[row.channel] = struct{}{}
		p.dirty[ref.rowIdx] = struct{}{}
	}
}

func (p *linkCheckPlanner) drainDirtyUpdates() ([]int, []dirtyRowUpdate, error) {
	type dirtySnapshot struct {
		rowIdx         int
		id             int32
		links          []model.SharedDownloadLinkEntry
		expectedDLJSON string
		linkStatus     string
		clearBefore    *time.Time
	}

	p.mu.Lock()
	if len(p.dirty) == 0 {
		p.mu.Unlock()
		return nil, nil, nil
	}
	indices := make([]int, 0, len(p.dirty))
	for rIdx := range p.dirty {
		indices = append(indices, rIdx)
	}
	slices.Sort(indices)

	snapshots := make([]dirtySnapshot, 0, len(indices))
	for _, rIdx := range indices {
		row := p.rows[rIdx]
		var clearBefore *time.Time
		if row.pendingRequestedAt != nil && p.canClearPendingLocked(rIdx) {
			t := *row.pendingRequestedAt
			clearBefore = &t
		}
		snapshots = append(snapshots, dirtySnapshot{
			rowIdx:         rIdx,
			id:             row.id,
			links:          slices.Clone(row.links),
			expectedDLJSON: row.expectedDLJSON,
			linkStatus:     string(row.linkStatus),
			clearBefore:    clearBefore,
		})
		delete(p.dirty, rIdx)
	}
	p.mu.Unlock()

	updates := make([]dirtyRowUpdate, 0, len(snapshots))
	for _, s := range snapshots {
		rawLinks, err := json.Marshal(s.links)
		if err != nil {
			p.restoreDirty(indices)
			return nil, nil, err
		}
		updates = append(updates, dirtyRowUpdate{
			rowIdx:         s.rowIdx,
			id:             s.id,
			dlJSON:         string(rawLinks),
			expectedDLJSON: s.expectedDLJSON,
			linkStatus:     s.linkStatus,
			clearBefore:    s.clearBefore,
		})
	}
	return indices, updates, nil
}

func (p *linkCheckPlanner) confirmFlushed(updates []dirtyRowUpdate, updatedIDs map[int32]struct{}) {
	if len(updatedIDs) == 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, u := range updates {
		if _, ok := updatedIDs[u.id]; !ok {
			continue
		}
		p.rows[u.rowIdx].expectedDLJSON = u.dlJSON
		if u.clearBefore != nil {
			p.rows[u.rowIdx].pendingRequestedAt = nil
		}
	}
}

func (p *linkCheckPlanner) restoreDirty(indices []int) {
	if len(indices) == 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, rIdx := range indices {
		p.dirty[rIdx] = struct{}{}
	}
}

func collectSharedLinkRows(rows pgx.Rows) ([]sharedLinkRow, error) {
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (sharedLinkRow, error) {
		var (
			id         int32
			ch         string
			createdAt  time.Time
			modifiedAt *time.Time
			rawLinks   string
			ls         string
		)
		if err := row.Scan(&id, &ch, &createdAt, &modifiedAt, &rawLinks, &ls); err != nil {
			return sharedLinkRow{}, err
		}
		return parseSharedLinkRow(id, ch, createdAt, modifiedAt, rawLinks, ls, nil)
	})
}

func loadRowsForLinkCheck(ctx context.Context, pool *pgxpool.Pool, channels []model.ShareChannel) ([]sharedLinkRow, error) {
	rows, err := pool.Query(ctx, `
		SELECT id, channel::text, created_at, modified_at, download_links::text, link_status::text
		FROM shared_release
		WHERE channel = ANY($1::share_channel[])
		ORDER BY created_at DESC, id DESC
	`, channelNames(channels))
	if err != nil {
		return nil, err
	}

	return collectSharedLinkRows(rows)
}

func flushDirtyUpdates(ctx context.Context, pool *pgxpool.Pool, planner *linkCheckPlanner) (int, error) {
	indices, updates, err := planner.drainDirtyUpdates()
	if err != nil || len(updates) == 0 {
		return 0, err
	}

	totalUpdated := 0
	offset := 0
	for chunk := range slices.Chunk(updates, linkUpdateBatchSize) {
		ids := make([]int32, len(chunk))
		dlJSONs := make([]string, len(chunk))
		statuses := make([]string, len(chunk))
		expectedDLJSONs := make([]string, len(chunk))
		for i, u := range chunk {
			ids[i] = u.id
			dlJSONs[i] = u.dlJSON
			statuses[i] = u.linkStatus
			expectedDLJSONs[i] = u.expectedDLJSON
		}

		var updatedIDs map[int32]struct{}
		err := work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
			updatedIDs = nil
			return db.WithFastTx(ctx, pool, func(tx pgx.Tx) error {
				rows, execErr := tx.Query(ctx, `
					UPDATE shared_release AS t
					SET download_links = v.download_links::jsonb,
					    link_status = v.link_status::share_link_status
					FROM unnest($1::int4[], $2::text[], $3::text[], $4::text[])
					    AS v(id, download_links, link_status, expected_download_links)
					WHERE t.id = v.id
					  AND t.download_links = v.expected_download_links::jsonb
					RETURNING t.id
				`, ids, dlJSONs, statuses, expectedDLJSONs)
				if execErr != nil {
					return execErr
				}
				returnedIDs, scanErr := pgx.CollectRows(rows, pgx.RowTo[int32])
				if scanErr != nil {
					return scanErr
				}

				if len(returnedIDs) == 0 {
					return nil
				}
				updatedIDs = make(map[int32]struct{}, len(returnedIDs))
				for _, id := range returnedIDs {
					updatedIDs[id] = struct{}{}
				}
				var clears []db.PendingSyncClear
				for _, u := range chunk {
					if u.clearBefore == nil {
						continue
					}
					if _, ok := updatedIDs[u.id]; ok {
						clears = append(clears, db.PendingSyncClear{
							EntityID:    u.id,
							RequestedAt: *u.clearBefore,
						})
					}
				}
				return db.DeletePendingSync(ctx, tx, model.SyncEntitySharedRelease, clears, db.DefaultChunkSize)
			})
		})
		if err != nil {
			planner.restoreDirty(indices[offset:])
			return totalUpdated, err
		}

		planner.confirmFlushed(chunk, updatedIDs)

		if len(updatedIDs) < len(chunk) {
			slog.Warn("skipped concurrently modified releases during link status flush",
				"skipped", len(chunk)-len(updatedIDs),
				"updated", len(updatedIDs),
			)
		}

		totalUpdated += len(updatedIDs)
		offset += len(chunk)
	}

	return totalUpdated, nil
}

// CheckLinks probes unique download links across the requested sharing channels
// and persists per-link statuses and derived release link_status back to PostgreSQL.
func CheckLinks(
	ctx context.Context,
	cfg config.Config,
	channels []model.ShareChannel,
	existingPool *pgxpool.Pool,
	opts linkcheck.Options,
) error {
	if len(channels) == 0 {
		return nil
	}
	opts = opts.Normalized()

	return db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		rows, err := loadRowsForLinkCheck(ctx, pool, channels)
		if err != nil {
			return err
		}
		return runLinkCheck(ctx, pool, channels, rows, opts, true)
	})
}

func runLinkCheck(
	ctx context.Context,
	pool *pgxpool.Pool,
	channels []model.ShareChannel,
	rows []sharedLinkRow,
	opts linkcheck.Options,
	updateAllChannelMeta bool,
) error {
	planner := buildLinkCheckPlanner(rows, time.Now().UTC(), opts)
	totalTasks := len(planner.tasks)

	slog.Info("starting sharing link check",
		"channels", strings.Join(channelNames(channels), ","),
		"releases", len(rows),
		"uniqueURLs", len(planner.byURL),
		"toCheck", totalTasks,
		"expiredByAge", planner.expiredByAge,
		"skippedByTTL", planner.skipped,
		"recheckDead", opts.RecheckDead,
		"force", opts.Force,
	)

	var flushMu sync.Mutex
	var flushedRows atomic.Int64
	doFlush := func(flushCtx context.Context) error {
		flushMu.Lock()
		defer flushMu.Unlock()
		n, err := flushDirtyUpdates(flushCtx, pool, planner)
		if n > 0 {
			flushedRows.Add(int64(n))
		}
		return err
	}

	if totalTasks > 0 {
		checker := linkcheck.NewChecker(linkcheck.CheckerOptions{})
		limiter := linkcheck.NewHostLimiter()

		var processed, aliveCount, deadCount, unknownCount, breakerSkipped atomic.Int64
		var hostMu sync.Mutex
		hostCounts := make(map[string]map[model.LinkCheckStatus]int)

		recordHostStat := func(family string, status model.LinkCheckStatus) {
			hostMu.Lock()
			defer hostMu.Unlock()
			m, ok := hostCounts[family]
			if !ok {
				m = make(map[model.LinkCheckStatus]int)
				hostCounts[family] = m
			}
			m[status]++
		}

		runErr := work.ForEach(ctx, planner.tasks, opts.Concurrency, func(ctx context.Context, task urlCheckTask) error {
			var res linkcheck.Result
			var family string

			for attempt := 0; attempt <= maxRateLimitRetries; attempt++ {
				release, fam, err := limiter.Acquire(ctx, task.host)
				if err != nil {
					if errors.Is(err, linkcheck.ErrHostCircuitOpen) {
						breakerSkipped.Add(1)
						return nil
					}
					return err
				}
				family = fam

				res = checker.Check(ctx, task.url)
				release()

				cooldown, tripped := limiter.RecordOutcome(family, res.RateLimited, res.RetryAfter)
				if tripped {
					slog.Warn("host circuit breaker tripped due to rate limits; skipping URL and remaining host checks",
						"hostFamily", family,
						"lastReason", res.Reason,
						"retryAfter", res.RetryAfter,
					)
					breakerSkipped.Add(1)
					return nil
				}
				if res.RateLimited && attempt < maxRateLimitRetries {
					slog.Info("host rate-limited; waiting cooldown before retry",
						"hostFamily", family,
						"cooldown", cooldown.Round(time.Millisecond),
						"url", task.url,
					)
					continue
				}
				break
			}

			if ctx.Err() != nil {
				return ctx.Err()
			}

			planner.applyResult(task.url, res)
			recordHostStat(family, res.Status)

			switch res.Status {
			case model.LinkStatusAlive:
				aliveCount.Add(1)
			case model.LinkStatusDead:
				deadCount.Add(1)
			case model.LinkStatusUnknown:
				unknownCount.Add(1)
			}

			n := processed.Add(1)
			if n%linkLogInterval == 0 {
				slog.Info("link check progress",
					"progress", n,
					"total", totalTasks,
					"alive", aliveCount.Load(),
					"dead", deadCount.Load(),
					"unknown", unknownCount.Load(),
					"breakerSkipped", breakerSkipped.Load(),
				)
			}
			if n%linkFlushInterval == 0 {
				if err := doFlush(ctx); err != nil {
					slog.Warn("periodic link status flush failed", "err", err)
				}
			}
			return nil
		})

		// Always persist any completed checks, even on SIGINT/cancellation.
		flushCtx, cancelFlush := context.WithTimeout(context.WithoutCancel(ctx), shutdownFlushGrace)
		defer cancelFlush()
		if flushErr := doFlush(flushCtx); flushErr != nil {
			if runErr == nil {
				return flushErr
			}
			slog.Warn("final link status flush after interruption failed", "err", flushErr)
		}

		if runErr != nil {
			return runErr
		}

		slog.Info("link check host breakdown", "hosts", hostCounts)
		slog.Info("completed sharing link check",
			"checked", processed.Load(),
			"alive", aliveCount.Load(),
			"dead", deadCount.Load(),
			"unknown", unknownCount.Load(),
			"expiredByAge", planner.expiredByAge,
			"breakerSkipped", breakerSkipped.Load(),
			"rowsUpdated", flushedRows.Load(),
		)
	} else {
		if err := doFlush(ctx); err != nil {
			return err
		}
		slog.Info("no sharing links due for check",
			"expiredByAge", planner.expiredByAge,
			"rowsUpdated", flushedRows.Load(),
		)
	}

	for _, ch := range channels {
		if !updateAllChannelMeta && !planner.hasCheckedChannel(ch) {
			continue
		}
		metaKey, ok := linksCheckedMetaKeyByChannel[ch]
		if !ok {
			continue
		}
		if err := db.UpdateServerMeta(ctx, pool, metaKey); err != nil {
			return fmt.Errorf("update %s: %w", metaKey, err)
		}
	}

	return nil
}
