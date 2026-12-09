package sharing

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/r2"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
)

const (
	uploadConcurrency      = 32
	maxUploadAttempts      = 3
	uploadProgressInterval = 100
)

func UploadImages(ctx context.Context, cfg config.Config, channel model.ShareChannel, inputArg, outputArg, manifestPathOverride string) error {
	transformedPath := cfg.ResolvePath(inputArg, fmt.Sprintf("dist/%s/transformed.json", channel))
	manifestPath := manifestPathOverride
	if manifestPath == "" {
		manifestPath = filepath.Join(filepath.Dir(transformedPath), "images-manifest.json")
	}
	outputPath := cfg.ResolvePath(outputArg, fmt.Sprintf("dist/%s/images.json", channel))
	manifestBaseDir := filepath.Dir(manifestPath)

	client, err := r2.NewClient(ctx, cfg.R2)
	if err != nil {
		return err
	}

	transformed, err := jsonfile.Read[model.SharingTransformOutputPayload](transformedPath)
	if err != nil {
		return err
	}
	if transformed.Releases == nil {
		return errors.New("sharing: invalid transformed JSON: expected top-level 'releases' array")
	}

	manifest, err := loadManifest(manifestPath, channel)
	if err != nil {
		return err
	}

	existingKeys, err := client.ListKeysByPrefix(ctx, string(channel)+"/")
	if err != nil {
		return err
	}
	slog.Info("listed existing R2 objects", "count", len(existingKeys), "channel", channel, "bucket", client.Bucket)

	var uploadTasks []model.DownloadedImageRecord
	skippedExisting := 0
	for _, rec := range manifest.Images {
		if _, ok := existingKeys[rec.Key]; ok {
			skippedExisting++
		} else {
			uploadTasks = append(uploadTasks, rec)
		}
	}

	var keysMu sync.Mutex
	var uploadedCount, missingLocalCount, failedCount, processedCount atomic.Int64

	err = work.ForEach(ctx, uploadTasks, uploadConcurrency, func(ctx context.Context, rec model.DownloadedImageRecord) error {
		fullLocalPath := filepath.Join(manifestBaseDir, filepath.FromSlash(rec.LocalPath))
		body, err := os.ReadFile(fullLocalPath)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				missingLocalCount.Add(1)
				slog.Warn("missing local image file, skipping", "key", rec.Key, "path", fullLocalPath)
			} else {
				failedCount.Add(1)
				slog.Warn("failed reading local image file", "key", rec.Key, "err", err)
			}
			processedCount.Add(1)
			return nil
		}

		err = work.Do(ctx, work.RetryOptions{
			MaxAttempts: maxUploadAttempts,
			BaseDelay:   750 * time.Millisecond,
		}, func(ctx context.Context) error {
			return client.UploadObject(ctx, rec.Key, body, "image/webp")
		})
		if err != nil {
			failedCount.Add(1)
			slog.Warn("R2 upload failed", "key", rec.Key, "err", err)
		} else {
			keysMu.Lock()
			existingKeys[rec.Key] = struct{}{}
			keysMu.Unlock()
			uploadedCount.Add(1)
		}

		n := processedCount.Add(1)
		if n%uploadProgressInterval == 0 {
			slog.Info("R2 upload progress",
				"progress", n,
				"total", len(uploadTasks),
				"uploaded", uploadedCount.Load(),
				"channel", channel,
				"failed", failedCount.Load(),
			)
		}
		return nil
	})
	if err != nil {
		return err
	}

	imagesByMessageID := make(map[string][]string)
	indexedImageCount := 0
	for _, rel := range transformed.Releases {
		if len(rel.Attachments) == 0 {
			continue
		}
		var keys []string
		for _, att := range rel.Attachments {
			k := r2.BuildImageKey(channel, rel.MessageID, att.ID)
			if _, ok := existingKeys[k]; ok {
				keys = append(keys, k)
			}
		}
		if len(keys) > 0 {
			imagesByMessageID[rel.MessageID] = keys
			indexedImageCount += len(keys)
		}
	}

	outPayload := model.SharingImagesIndexPayload{
		Channel:           channel,
		ImagesByMessageID: imagesByMessageID,
	}
	if err := jsonfile.Write(outputPath, outPayload); err != nil {
		return err
	}

	slog.Info("completed R2 upload",
		"channel", channel,
		"uploaded", uploadedCount.Load(),
		"alreadyInR2", skippedExisting,
		"missingLocal", missingLocalCount.Load(),
		"failed", failedCount.Load(),
		"indexedImages", indexedImageCount,
		"messages", len(imagesByMessageID),
		"path", outputPath,
	)
	return nil
}
