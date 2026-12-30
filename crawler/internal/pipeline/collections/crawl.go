package collections

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/mega"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

const (
	megaConcurrency     = 32
	megaLoadMaxAttempts = 3
	megaRetryBaseDelay  = 750 * time.Millisecond
	megaRetryMaxDelay   = 5 * time.Second
)

func isRetryableMegaLoadError(err error) bool {
	if err == nil || errors.Is(err, mega.ErrHashcash) || errors.Is(err, context.Canceled) {
		return false
	}
	if apiErr, ok := errors.AsType[*mega.APIError](err); ok {
		switch apiErr.Code {
		case -15, -18, -19: // ESID, ETEMPUNAVAIL, ETOOMANYCONNECTIONS (EAGAIN/-3 is retried inside mega.apiRequest)
			return true
		default:
			return false
		}
	}
	if httpErr, ok := errors.AsType[*mega.HTTPError](err); ok {
		return httpErr.StatusCode >= http.StatusInternalServerError
	}
	if _, ok := errors.AsType[net.Error](err); ok {
		return true
	}
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, syscall.ECONNRESET)
}

func fetchReleasesFromLink(ctx context.Context, client *mega.Client, link string, maxCovers int) ([]model.Release, error) {
	attempts := 0
	root, err := work.DoValue(ctx, work.RetryOptions{
		MaxAttempts: megaLoadMaxAttempts,
		BaseDelay:   megaRetryBaseDelay,
		MaxDelay:    megaRetryMaxDelay,
		IsRetryable: isRetryableMegaLoadError,
		OnRetry: func(err error, nextAttempt int, delay time.Duration) {
			slog.Warn("retrying MEGA load", "attempt", nextAttempt, "maxAttempts", megaLoadMaxAttempts, "delay", delay.Round(time.Millisecond), "link", link, "err", err)
		},
	}, func(ctx context.Context) (*mega.Node, error) {
		attempts++
		return client.LoadPublicNode(ctx, link)
	})
	if err != nil {
		plural := "s"
		if attempts == 1 {
			plural = ""
		}
		return nil, fmt.Errorf("failed to load MEGA folder after %d attempt%s (%s): %w", attempts, plural, link, err)
	}

	return extractReleasesFromNodeWithMaxCovers(root, link, maxCovers), nil
}

type linkTask struct {
	groupIndex int
	circle     string
	link       string
}

type linkResult struct {
	groupIndex int
	releases   []model.Release
	errMsg     string
}

func loadCircleModifiedAt(ctx context.Context, pool *pgxpool.Pool, groups []model.GroupBase) (map[string]*time.Time, error) {
	result := make(map[string]*time.Time, len(groups))
	names := make([]string, len(groups))
	for i, g := range groups {
		names[i] = strings.TrimSpace(g.Circle)
	}

	for chunk := range slices.Chunk(names, 1000) {
		rows, err := pool.Query(ctx, `
			SELECT name, modified_at
			FROM collection_circle
			WHERE name = ANY($1::text[])
		`, chunk)
		if err != nil {
			return nil, err
		}
		type modRow struct {
			Name       string
			ModifiedAt *time.Time
		}
		collected, err := pgx.CollectRows(rows, pgx.RowToStructByPos[modRow])
		if err != nil {
			return nil, err
		}
		for _, r := range collected {
			result[r.Name] = r.ModifiedAt
		}
	}
	return result, nil
}

func Crawl(ctx context.Context, cfg config.Config, inputArg, outputArg string, existingPool *pgxpool.Pool) error {
	inputPath := cfg.ResolvePath(inputArg, "dist/collections/transformed.json")
	outputPath := cfg.ResolvePath(outputArg, "dist/collections/releases.json")

	input, err := jsonfile.Read[model.TransformOutputPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Groups == nil {
		return errors.New("collections: invalid input JSON: expected top-level 'groups' array")
	}

	var dbModifiedByCircle map[string]*time.Time
	var prevByCircle map[string]model.CrawledGroup
	if !cfg.ForceFull && (existingPool != nil || cfg.DatabaseURL != "") {
		if err := db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
			var loadErr error
			dbModifiedByCircle, loadErr = loadCircleModifiedAt(ctx, pool, input.Groups)
			return loadErr
		}); err != nil {
			return err
		}
		if prevPayload, ok, err := jsonfile.ReadOptional[model.CrawlOutputPayload](outputPath); err != nil {
			return err
		} else if ok {
			prevByCircle = make(map[string]model.CrawledGroup, len(prevPayload.Groups))
			for _, pg := range prevPayload.Groups {
				prevByCircle[strings.TrimSpace(pg.Circle)] = pg
			}
		}
	}

	skipped := make([]bool, len(input.Groups))
	skippedCount := 0
	var tasks []linkTask
	for idx, g := range input.Groups {
		circleKey := strings.TrimSpace(g.Circle)
		if dbModifiedByCircle != nil {
			if dbMod, exists := dbModifiedByCircle[circleKey]; exists && db.ShouldSkipByModifiedAt(dbMod, g.ModifiedAt, cfg.ForceFull) {
				if prev, hasPrev := prevByCircle[circleKey]; hasPrev && sameSortedStrings(prev.Links, g.Links) {
					skipped[idx] = true
					skippedCount++
					continue
				}
			}
		}
		for _, link := range g.Links {
			tasks = append(tasks, linkTask{
				groupIndex: idx,
				circle:     g.Circle,
				link:       link,
			})
		}
	}

	if skippedCount > 0 {
		slog.Info("skipping unchanged circles during MEGA crawl", "skipped", skippedCount, "toCrawl", len(input.Groups)-skippedCount)
	}

	totalLinks := len(tasks)
	type accum struct {
		releases []model.Release
		errors   []string
	}
	accums := make([]accum, len(input.Groups))

	if totalLinks > 0 {
		maxCovers := cfg.MaxCovers
		if maxCovers <= 0 {
			maxCovers = DefaultMaxCoversPerRelease
		}
		client := mega.NewClient()
		var processed atomic.Int64

		results, err := work.Map(ctx, tasks, megaConcurrency, func(ctx context.Context, task linkTask) (linkResult, error) {
			n := processed.Add(1)
			slog.Info("crawling MEGA link", "progress", n, "total", totalLinks, "circle", task.circle, "link", task.link)

			releases, err := fetchReleasesFromLink(ctx, client, task.link, maxCovers)
			if err != nil {
				return linkResult{
					groupIndex: task.groupIndex,
					errMsg:     fmt.Sprintf("%s: %v", task.link, err),
				}, nil
			}
			return linkResult{
				groupIndex: task.groupIndex,
				releases:   releases,
			}, nil
		})
		if err != nil {
			return err
		}

		for _, res := range results {
			a := &accums[res.groupIndex]
			a.releases = append(a.releases, res.releases...)
			if res.errMsg != "" {
				a.errors = append(a.errors, res.errMsg)
			}
		}
	}

	coll := collate.New(language.English)
	outputGroups := make([]model.CrawledGroup, 0, len(input.Groups))
	totalReleases := 0

	for i, g := range input.Groups {
		if skipped[i] {
			prev := prevByCircle[strings.TrimSpace(g.Circle)]
			prev.CreatedAt = g.CreatedAt
			prev.ModifiedAt = g.ModifiedAt
			outputGroups = append(outputGroups, prev)
			totalReleases += len(prev.Releases)
			continue
		}
		a := accums[i]
		deduped := work.DedupeByKey(a.releases, func(r model.Release) string {
			return fmt.Sprintf("%s::%s::%d", r.Name, r.Link, r.SizeBytes)
		})
		slices.SortFunc(deduped, func(x, y model.Release) int {
			return coll.CompareString(x.Name, y.Name)
		})
		errs := a.errors
		if errs == nil {
			errs = []string{}
		}
		if g.Links == nil {
			g.Links = []string{}
		}
		outputGroups = append(outputGroups, model.CrawledGroup{
			GroupBase: g,
			Releases:  deduped,
			Errors:    errs,
		})
		totalReleases += len(deduped)
	}

	if err := jsonfile.Write(outputPath, model.CrawlOutputPayload{Groups: outputGroups}); err != nil {
		return err
	}
	slog.Info("wrote crawled collections", "groups", len(outputGroups), "skipped", skippedCount, "megaLinks", totalLinks, "releases", totalReleases, "path", outputPath)
	return nil
}
