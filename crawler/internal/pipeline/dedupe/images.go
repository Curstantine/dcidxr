package dedupe

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"sync/atomic"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/r2"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const dedupeConcurrency = 16

type Options struct {
	DryRun        bool
	DeleteOrphans bool
}

type Stats struct {
	LegacyKeys          int
	UniqueHashes        int
	DuplicatesCollapsed int
	BytesSaved          int64
	MissingInR2         int
	Failed              int
	UploadedNew         int
	DBRowsUpdated       int64
	OrphansDeleted      int
}

func remapImageKeys(images []string, mapping map[string]string) []string {
	if len(images) == 0 {
		return images
	}
	out := make([]string, 0, len(images))
	for _, key := range images {
		next := key
		if mapped, ok := mapping[key]; ok {
			next = mapped
		}
		if !slices.Contains(out, next) {
			out = append(out, next)
		}
	}
	return out
}

func loadReferencedLegacyKeys(ctx context.Context, q db.Querier) ([]string, error) {
	rows, err := q.Query(ctx, `
		SELECT DISTINCT key FROM (
			SELECT unnest(images) AS key FROM shared_release
			UNION
			SELECT unnest(images) AS key FROM shared_release_submission
			UNION
			SELECT unnest(images) AS key FROM upload_request
			UNION
			SELECT unnest(images) AS key FROM collection_release
		) t
		WHERE key <> '' AND key !~ '^covers/[0-9a-f]{2}/[0-9a-f]{64}\.webp$'
		ORDER BY key ASC
	`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

func loadStillReferencedKeys(ctx context.Context, q db.Querier, candidates []string) (map[string]struct{}, error) {
	referenced := make(map[string]struct{})
	if len(candidates) == 0 {
		return referenced, nil
	}
	for chunk := range slices.Chunk(candidates, db.DefaultChunkSize) {
		rows, err := q.Query(ctx, `
			SELECT DISTINCT key FROM (
				SELECT unnest(images) AS key FROM shared_release WHERE images && $1::text[]
				UNION
				SELECT unnest(images) AS key FROM shared_release_submission WHERE images && $1::text[]
				UNION
				SELECT unnest(images) AS key FROM upload_request WHERE images && $1::text[]
				UNION
				SELECT unnest(images) AS key FROM collection_release WHERE images && $1::text[]
			) t
			WHERE key = ANY($1::text[])
		`, chunk)
		if err != nil {
			return nil, err
		}
		keys, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return nil, err
		}
		for _, k := range keys {
			referenced[k] = struct{}{}
		}
	}
	return referenced, nil
}

func applyDBMappings(ctx context.Context, pool *pgxpool.Pool, mapping map[string]string) (int64, error) {
	if len(mapping) == 0 {
		return 0, nil
	}

	oldKeys := make([]string, 0, len(mapping))
	newKeys := make([]string, 0, len(mapping))
	for oldKey, newKey := range mapping {
		oldKeys = append(oldKeys, oldKey)
		newKeys = append(newKeys, newKey)
	}

	tables := []string{
		"shared_release",
		"shared_release_submission",
		"upload_request",
		"collection_release",
	}

	var totalUpdated int64
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			CREATE TEMP TABLE dedupe_image_map (
				old_key text PRIMARY KEY,
				new_key text NOT NULL
			) ON COMMIT DROP
		`); err != nil {
			return err
		}
		if _, err := tx.CopyFrom(
			ctx,
			pgx.Identifier{"dedupe_image_map"},
			[]string{"old_key", "new_key"},
			pgx.CopyFromSlice(len(oldKeys), func(i int) ([]any, error) {
				return []any{oldKeys[i], newKeys[i]}, nil
			}),
		); err != nil {
			return err
		}

		for _, tbl := range tables {
			query := fmt.Sprintf(`
				UPDATE %s t
				SET images = (
					SELECT COALESCE(ARRAY_AGG(mapped.new_key ORDER BY mapped.first_ord), ARRAY[]::text[])
					FROM (
						SELECT COALESCE(m.new_key, u.key) AS new_key, MIN(u.ord) AS first_ord
						FROM unnest(t.images) WITH ORDINALITY AS u(key, ord)
						LEFT JOIN dedupe_image_map m ON m.old_key = u.key
						GROUP BY COALESCE(m.new_key, u.key)
					) mapped
				)
				WHERE EXISTS (
					SELECT 1
					FROM unnest(t.images) AS k
					JOIN dedupe_image_map m ON m.old_key = k
				)
			`, pgx.Identifier{tbl}.Sanitize())

			tag, err := tx.Exec(ctx, query)
			if err != nil {
				return fmt.Errorf("update %s: %w", tbl, err)
			}
			totalUpdated += tag.RowsAffected()
			slog.Info("updated deduplicated image keys", "table", tbl, "rows", tag.RowsAffected())
		}
		return nil
	})
	return totalUpdated, err
}

func RunImages(ctx context.Context, cfg config.Config, opts Options, existingPool *pgxpool.Pool) (Stats, error) {
	var stats Stats

	client, err := r2.NewClient(ctx, cfg.R2)
	if err != nil {
		return stats, err
	}

	err = db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		legacyKeys, err := loadReferencedLegacyKeys(ctx, pool)
		if err != nil {
			return err
		}
		stats.LegacyKeys = len(legacyKeys)
		if len(legacyKeys) == 0 {
			slog.Info("no legacy non-content-addressed image keys found")
			return nil
		}

		existingCovers, err := client.ListKeysByPrefix(ctx, r2.CoversPrefix)
		if err != nil {
			return err
		}
		slog.Info("starting R2 image deduplication",
			"legacyKeys", len(legacyKeys),
			"existingCovers", len(existingCovers),
			"dryRun", opts.DryRun,
			"deleteOrphans", opts.DeleteOrphans,
		)

		var mu sync.Mutex
		mapping := make(map[string]string, len(legacyKeys))
		seenHashes := make(map[string]struct{})
		var processed, uploadedNew, missingInR2, failed, bytesSaved atomic.Int64

		err = work.ForEach(ctx, legacyKeys, dedupeConcurrency, func(wctx context.Context, oldKey string) error {
			body, contentType, getErr := client.GetObject(wctx, oldKey)
			if getErr != nil {
				if errors.Is(getErr, r2.ErrObjectNotFound) {
					missingInR2.Add(1)
					slog.Warn("legacy R2 object missing; skipping", "key", oldKey)
				} else {
					failed.Add(1)
					slog.Warn("failed fetching legacy R2 object", "key", oldKey, "err", getErr)
				}
				processed.Add(1)
				return nil
			}

			sha := r2.HashBytesSHA256(body)
			newKey := r2.BuildContentAddressedKey(sha)
			if contentType == "" {
				contentType = "image/webp"
			}

			mu.Lock()
			_, alreadySeenInRun := seenHashes[newKey]
			_, alreadyInR2 := existingCovers[newKey]
			seenHashes[newKey] = struct{}{}
			if !alreadyInR2 {
				existingCovers[newKey] = struct{}{}
			}
			mu.Unlock()

			needUpload := !alreadyInR2
			if needUpload && !opts.DryRun {
				if putErr := client.UploadObject(wctx, newKey, body, contentType); putErr != nil {
					mu.Lock()
					delete(existingCovers, newKey)
					mu.Unlock()
					failed.Add(1)
					slog.Warn("failed uploading content-addressed cover", "oldKey", oldKey, "newKey", newKey, "err", putErr)
					processed.Add(1)
					return nil
				}
				uploadedNew.Add(1)
			} else if needUpload {
				uploadedNew.Add(1)
			}

			if alreadySeenInRun || alreadyInR2 {
				bytesSaved.Add(int64(len(body)))
			}

			mu.Lock()
			mapping[oldKey] = newKey
			mu.Unlock()

			n := processed.Add(1)
			if n%100 == 0 {
				slog.Info("R2 deduplication progress", "progress", n, "total", len(legacyKeys), "uploadedNew", uploadedNew.Load(), "failed", failed.Load())
			}
			return nil
		})
		if err != nil {
			return err
		}

		stats.UniqueHashes = len(seenHashes)
		stats.DuplicatesCollapsed = len(mapping) - len(seenHashes)
		if stats.DuplicatesCollapsed < 0 {
			stats.DuplicatesCollapsed = 0
		}
		stats.BytesSaved = bytesSaved.Load()
		stats.MissingInR2 = int(missingInR2.Load())
		stats.Failed = int(failed.Load())
		stats.UploadedNew = int(uploadedNew.Load())

		if opts.DryRun {
			slog.Info("dry-run complete (no R2 uploads, DB updates, or deletions performed)",
				"legacyKeys", stats.LegacyKeys,
				"mapped", len(mapping),
				"uniqueHashes", stats.UniqueHashes,
				"duplicatesCollapsed", stats.DuplicatesCollapsed,
				"wouldUpload", stats.UploadedNew,
				"savedMB", fmt.Sprintf("%.2f", float64(stats.BytesSaved)/(1024*1024)),
				"missingInR2", stats.MissingInR2,
				"failed", stats.Failed,
			)
			return nil
		}

		updatedRows, err := applyDBMappings(ctx, pool, mapping)
		if err != nil {
			return err
		}
		stats.DBRowsUpdated = updatedRows

		if opts.DeleteOrphans && len(mapping) > 0 {
			oldList := make([]string, 0, len(mapping))
			for oldKey := range mapping {
				oldList = append(oldList, oldKey)
			}
			stillReferenced, err := loadStillReferencedKeys(ctx, pool, oldList)
			if err != nil {
				return err
			}
			var toDelete []string
			for _, oldKey := range oldList {
				if _, keep := stillReferenced[oldKey]; !keep {
					toDelete = append(toDelete, oldKey)
				}
			}
			if len(toDelete) > 0 {
				if err := client.DeleteObjects(ctx, toDelete); err != nil {
					return err
				}
				stats.OrphansDeleted = len(toDelete)
			}
		}

		slog.Info("R2 deduplication complete",
			"legacyKeys", stats.LegacyKeys,
			"mapped", len(mapping),
			"uniqueHashes", stats.UniqueHashes,
			"duplicatesCollapsed", stats.DuplicatesCollapsed,
			"uploadedNew", stats.UploadedNew,
			"savedMB", fmt.Sprintf("%.2f", float64(stats.BytesSaved)/(1024*1024)),
			"dbRowsUpdated", stats.DBRowsUpdated,
			"orphansDeleted", stats.OrphansDeleted,
			"missingInR2", stats.MissingInR2,
			"failed", stats.Failed,
		)
		return nil
	})

	return stats, err
}
