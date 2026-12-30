package collections

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/r2"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
)

const (
	coverUploadConcurrency      = 32
	coverUploadProgressInterval = 100
)

func buildCoversByReleaseLink(
	groups []model.CrawledGroup,
	manifestImages map[string]model.DownloadedImageRecord,
	existingKeys map[string]struct{},
) (map[string][]string, int) {
	coversByReleaseLink := make(map[string][]string)
	indexedCount := 0

	for _, g := range groups {
		for _, rel := range g.Releases {
			if len(rel.Covers) == 0 {
				continue
			}
			var keys []string
			for _, c := range rel.Covers {
				rec, ok := manifestImages[coverTaskKey(c.FolderID, c.Handle)]
				if !ok || rec.Key == "" {
					continue
				}
				if _, present := existingKeys[rec.Key]; !present {
					continue
				}
				if !slices.Contains(keys, rec.Key) {
					keys = append(keys, rec.Key)
				}
			}
			if len(keys) > 0 {
				coversByReleaseLink[rel.Link] = keys
				indexedCount += len(keys)
			}
		}
	}

	return coversByReleaseLink, indexedCount
}

func UploadCovers(ctx context.Context, cfg config.Config, inputArg, outputArg, manifestPathOverride string) error {
	releasesPath := cfg.ResolvePath(inputArg, "dist/collections/releases.json")
	manifestPath := manifestPathOverride
	if manifestPath == "" {
		manifestPath = filepath.Join(filepath.Dir(releasesPath), "images-manifest.json")
	}
	outputPath := cfg.ResolvePath(outputArg, "dist/collections/images.json")
	manifestBaseDir := filepath.Dir(manifestPath)

	releasesPayload, err := jsonfile.Read[model.CrawlOutputPayload](releasesPath)
	if err != nil {
		return err
	}
	if releasesPayload.Groups == nil {
		return errors.New("collections: invalid releases JSON: expected top-level 'groups' array")
	}

	manifest, _, err := loadCoversManifest(manifestPath, false)
	if err != nil {
		return err
	}

	client, err := r2.NewClient(ctx, cfg.R2)
	if err != nil {
		return err
	}

	existingKeys, err := client.ListKeysByPrefix(ctx, r2.CoversPrefix)
	if err != nil {
		return err
	}
	slog.Info("listed existing R2 covers", "count", len(existingKeys), "prefix", r2.CoversPrefix, "bucket", client.Bucket)

	var uploadTasks []model.DownloadedImageRecord
	seenUploadKeys := make(map[string]struct{})
	skippedExisting := 0
	for _, rec := range manifest.Images {
		if rec.Key == "" {
			continue
		}
		if _, dup := seenUploadKeys[rec.Key]; dup {
			continue
		}
		seenUploadKeys[rec.Key] = struct{}{}
		if _, ok := existingKeys[rec.Key]; ok {
			skippedExisting++
		} else {
			uploadTasks = append(uploadTasks, rec)
		}
	}

	var keysMu sync.Mutex
	var uploadedCount, missingLocalCount, failedCount, processedCount atomic.Int64

	recordProgress := func() {
		n := processedCount.Add(1)
		if n%coverUploadProgressInterval == 0 {
			slog.Info("collection cover R2 upload progress",
				"progress", n,
				"total", len(uploadTasks),
				"uploaded", uploadedCount.Load(),
				"failed", failedCount.Load(),
			)
		}
	}

	err = work.ForEach(ctx, uploadTasks, coverUploadConcurrency, func(ctx context.Context, rec model.DownloadedImageRecord) error {
		fullLocalPath := filepath.Join(manifestBaseDir, filepath.FromSlash(rec.LocalPath))
		body, err := os.ReadFile(fullLocalPath)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				missingLocalCount.Add(1)
				slog.Warn("missing local collection cover file, skipping", "key", rec.Key, "path", fullLocalPath)
			} else {
				failedCount.Add(1)
				slog.Warn("failed reading local collection cover file", "key", rec.Key, "err", err)
			}
			recordProgress()
			return nil
		}

		if err := client.UploadObject(ctx, rec.Key, body, "image/webp"); err != nil {
			failedCount.Add(1)
			slog.Warn("collection cover R2 upload failed", "key", rec.Key, "err", err)
		} else {
			keysMu.Lock()
			existingKeys[rec.Key] = struct{}{}
			keysMu.Unlock()
			uploadedCount.Add(1)
		}

		recordProgress()
		return nil
	})
	if err != nil {
		return err
	}

	coversByReleaseLink, indexedCount := buildCoversByReleaseLink(releasesPayload.Groups, manifest.Images, existingKeys)

	outPayload := model.CollectionCoversIndexPayload{
		CoversByReleaseLink: coversByReleaseLink,
	}
	if err := jsonfile.Write(outputPath, outPayload); err != nil {
		return err
	}

	slog.Info("completed collection cover R2 upload",
		"uploaded", uploadedCount.Load(),
		"alreadyInR2", skippedExisting,
		"missingLocal", missingLocalCount.Load(),
		"failed", failedCount.Load(),
		"indexedCovers", indexedCount,
		"releasesWithCovers", len(coversByReleaseLink),
		"path", outputPath,
	)
	return nil
}
