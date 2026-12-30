package syncpending

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/changelog"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/collections"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/missing"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/requests"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/sharing"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	EntityAll         = "all"
	EntityCollections = "collections"
	EntityMissing     = "missing"
	EntityChangeLog   = "change-log"
	EntitySharing     = "sharing"
	EntityMisc        = "misc"
	EntityOST         = "ost"
	EntityUpload      = "upload"
	EntityRequests    = "requests"
)

// Options configures a unified sync-pending run.
type Options struct {
	Entity string
	ID     int32
	Limit  int
}

// ValidateScope normalizes entity and validates (entity, id) combinations.
func ValidateScope(entity string, id int32) (string, error) {
	if id < 0 {
		return "", fmt.Errorf("invalid --id %d: must be >= 0", id)
	}
	norm := strings.ToLower(strings.TrimSpace(entity))
	if norm == "" {
		norm = EntityAll
	}
	switch norm {
	case EntityAll, EntityCollections, EntityMissing, EntityChangeLog, EntitySharing, EntityMisc, EntityOST, EntityUpload, EntityRequests:
	default:
		return "", fmt.Errorf("unknown --entity %q: expected one of all, collections, missing, change-log, sharing, misc, ost, upload, requests", entity)
	}
	if id > 0 && norm == EntityAll {
		return "", errors.New("--id requires a specific --entity (cannot be used with --entity all)")
	}
	return norm, nil
}

// Run executes pending synchronization for the requested scope:
// Phase 1 syncs collection_circle (so CircleLookup is fresh), then Phase 2 syncs
// missing_discography, change_log, shared_release, and upload_request concurrently without fail-fast.
func Run(ctx context.Context, cfg config.Config, opts Options, existingPool *pgxpool.Pool) error {
	scope, err := ValidateScope(opts.Entity, opts.ID)
	if err != nil {
		return err
	}

	return db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		var mu sync.Mutex
		var errs []error
		addErr := func(prefix string, err error) {
			if err == nil {
				return
			}
			mu.Lock()
			defer mu.Unlock()
			errs = append(errs, fmt.Errorf("%s: %w", prefix, err))
		}

		// Phase 1: Collections first so CircleLookup and cross-table circle_id links are fresh.
		if scope == EntityAll || scope == EntityCollections {
			if err := collections.SyncPending(ctx, cfg, collections.SyncPendingOptions{
				CircleID: opts.ID,
				Limit:    opts.Limit,
			}, pool); err != nil {
				if ctx.Err() != nil {
					return err
				}
				addErr("collections", err)
			}
		}

		// Phase 2: Downstream entities concurrently (non-fail-fast across entity types).
		var wg sync.WaitGroup

		if scope == EntityAll || scope == EntityMissing {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if err := missing.SyncPending(ctx, cfg, missing.SyncPendingOptions{
					ID:    opts.ID,
					Limit: opts.Limit,
				}, pool); err != nil {
					addErr("missing", err)
				}
			}()
		}

		if scope == EntityAll || scope == EntityChangeLog {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if err := changelog.SyncPending(ctx, cfg, changelog.SyncPendingOptions{
					ID:    opts.ID,
					Limit: opts.Limit,
				}, pool); err != nil {
					addErr("change-log", err)
				}
			}()
		}

		var shareChannels []model.ShareChannel
		switch scope {
		case EntityAll, EntitySharing:
			shareChannels = model.ShareChannels()
		case EntityMisc:
			shareChannels = []model.ShareChannel{model.ShareMisc}
		case EntityOST:
			shareChannels = []model.ShareChannel{model.ShareOST}
		case EntityUpload:
			shareChannels = []model.ShareChannel{model.ShareUpload}
		}

		if len(shareChannels) > 0 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				linkOpts := cfg.LinkCheck
				linkOpts.Force = cfg.ForceFull
				if err := sharing.SyncPending(ctx, cfg, shareChannels, sharing.SyncPendingOptions{
					ReleaseID: opts.ID,
					Limit:     opts.Limit,
				}, pool, linkOpts); err != nil {
					addErr("sharing", err)
				}
			}()
		}

		if scope == EntityAll || scope == EntityRequests {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if err := requests.SyncPending(ctx, cfg, requests.SyncPendingOptions{
					ID:    opts.ID,
					Limit: opts.Limit,
				}, pool); err != nil {
					addErr("requests", err)
				}
			}()
		}

		wg.Wait()
		return errors.Join(errs...)
	})
}
