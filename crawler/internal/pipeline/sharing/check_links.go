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

type sharedLinkRow struct {
	id         int32
	channel    model.ShareChannel
	createdAt  time.Time
	modifiedAt *time.Time
	links      []model.SharedDownloadLinkEntry
	linkStatus model.ShareLinkStatus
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
	id         int32
	dlJSON     string
	linkStatus string
}

type linkCheckPlanner struct {
	mu           sync.Mutex
	rows         []sharedLinkRow
	byURL        map[string][]rowLinkRef
	dirty        map[int]struct{}
	tasks        []urlCheckTask
	skipped      int
	expiredByAge int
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
		rows:  rows,
		byURL: make(map[string][]rowLinkRef),
		dirty: make(map[int]struct{}),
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
		host := best.Host
		if host == "" {
			host = discord.Hostname(rawURL)
		}
		p.tasks = append(p.tasks, urlCheckTask{url: rawURL, host: host})
		if opts.Limit > 0 && len(p.tasks) >= opts.Limit {
			break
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
		p.dirty[ref.rowIdx] = struct{}{}
	}
}

func (p *linkCheckPlanner) drainDirtyUpdates() ([]int, []dirtyRowUpdate, error) {
	p.mu.Lock()
	defer p.mu.Unlock()

	if len(p.dirty) == 0 {
		return nil, nil, nil
	}
	indices := make([]int, 0, len(p.dirty))
	for rIdx := range p.dirty {
		indices = append(indices, rIdx)
	}
	slices.Sort(indices)

	updates := make([]dirtyRowUpdate, 0, len(indices))
	for _, rIdx := range indices {
		row := p.rows[rIdx]
		rawLinks, err := json.Marshal(row.links)
		if err != nil {
			return nil, nil, err
		}
		updates = append(updates, dirtyRowUpdate{
			id:         row.id,
			dlJSON:     string(rawLinks),
			linkStatus: string(row.linkStatus),
		})
	}
	for _, rIdx := range indices {
		delete(p.dirty, rIdx)
	}
	return indices, updates, nil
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

func loadRowsForLinkCheck(ctx context.Context, pool *pgxpool.Pool, channels []model.ShareChannel) ([]sharedLinkRow, error) {
	chNames := make([]string, len(channels))
	for i, ch := range channels {
		chNames[i] = string(ch)
	}

	rows, err := pool.Query(ctx, `
		SELECT id, channel::text, created_at, modified_at, download_links, link_status::text
		FROM shared_release
		WHERE channel = ANY($1::share_channel[])
		ORDER BY created_at DESC, id DESC
	`, chNames)
	if err != nil {
		return nil, err
	}

	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (sharedLinkRow, error) {
		var r sharedLinkRow
		var ch, ls string
		err := row.Scan(&r.id, &ch, &r.createdAt, &r.modifiedAt, &r.links, &ls)
		r.channel = model.ShareChannel(ch)
		r.linkStatus = model.ShareLinkStatus(ls)
		if r.links == nil {
			r.links = []model.SharedDownloadLinkEntry{}
		}
		return r, err
	})
}

func flushDirtyUpdates(ctx context.Context, pool *pgxpool.Pool, planner *linkCheckPlanner) (int, error) {
	indices, updates, err := planner.drainDirtyUpdates()
	if err != nil || len(updates) == 0 {
		return 0, err
	}

	for chunk := range slices.Chunk(updates, linkUpdateBatchSize) {
		ids := make([]int32, len(chunk))
		dlJSONs := make([]string, len(chunk))
		statuses := make([]string, len(chunk))
		for i, u := range chunk {
			ids[i] = u.id
			dlJSONs[i] = u.dlJSON
			statuses[i] = u.linkStatus
		}

		err := work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
			return db.WithFastTx(ctx, pool, func(tx pgx.Tx) error {
				_, execErr := tx.Exec(ctx, `
					UPDATE shared_release AS t
					SET download_links = v.download_links::jsonb,
					    link_status = v.link_status::share_link_status
					FROM unnest($1::int4[], $2::text[], $3::text[]) AS v(id, download_links, link_status)
					WHERE t.id = v.id
				`, ids, dlJSONs, statuses)
				return execErr
			})
		})
		if err != nil {
			planner.restoreDirty(indices)
			return 0, err
		}
	}

	return len(updates), nil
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

		planner := buildLinkCheckPlanner(rows, time.Now().UTC(), opts)
		totalTasks := len(planner.tasks)

		chLabels := make([]string, len(channels))
		for i, ch := range channels {
			chLabels[i] = string(ch)
		}

		slog.Info("starting sharing link check",
			"channels", strings.Join(chLabels, ","),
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
			metaKey, ok := linksCheckedMetaKeyByChannel[ch]
			if !ok {
				continue
			}
			if err := db.UpdateServerMeta(ctx, pool, metaKey); err != nil {
				return fmt.Errorf("update %s: %w", metaKey, err)
			}
		}

		return nil
	})
}
