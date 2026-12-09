package sharing

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/Curstantine/dcidxr/crawler-go/internal/r2"
	"github.com/Curstantine/dcidxr/crawler-go/internal/util"
)

const (
	defaultUploadConcurrency = 32
	maxUploadAttempts        = 3
	uploadProgressInterval   = 100
)

func UploadImages(ctx context.Context, baseDir string, channel model.ShareChannel, inputArg, outputArg, manifestPathOverride string) error {
	transformedPath := config.ResolvePath(baseDir, inputArg, fmt.Sprintf("dist/%s/transformed.json", channel))
	manifestPath := manifestPathOverride
	if manifestPath == "" {
		manifestPath = filepath.Join(filepath.Dir(transformedPath), "images-manifest.json")
	}
	outputPath := config.ResolvePath(baseDir, outputArg, fmt.Sprintf("dist/%s/images.json", channel))
	manifestBaseDir := filepath.Dir(manifestPath)

	client, err := r2.NewClient(ctx)
	if err != nil {
		return err
	}

	transformed, err := util.ReadJSONFile[model.SharingTransformOutputPayload](transformedPath)
	if err != nil {
		return err
	}
	if transformed.Releases == nil {
		return errors.New("invalid transformed JSON: expected top-level 'releases' array")
	}

	manifest, err := loadManifest(manifestPath, channel)
	if err != nil {
		return err
	}

	existingKeys, err := client.ListKeysByPrefix(ctx, string(channel)+"/")
	if err != nil {
		return err
	}
	log.Printf("Found %d existing %s objects in R2 bucket %q.", len(existingKeys), channel, client.Bucket)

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
	concurrency := config.ParsePositiveIntEnv("IMAGE_UPLOAD_CONCURRENCY", defaultUploadConcurrency)

	_, err = util.MapConcurrent(ctx, uploadTasks, concurrency, 0, nil, func(ctx context.Context, rec model.DownloadedImageRecord, _ int) (struct{}, error) {
		fullLocalPath := filepath.Join(manifestBaseDir, filepath.FromSlash(rec.LocalPath))
		body, err := os.ReadFile(fullLocalPath)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				missingLocalCount.Add(1)
				log.Printf("[%s] Missing local file %s; skipping.", rec.Key, fullLocalPath)
			} else {
				failedCount.Add(1)
				log.Printf("[%s] Failed reading local file: %v", rec.Key, err)
			}
			processedCount.Add(1)
			return struct{}{}, nil
		}

		_, err = util.WithRetry(ctx, util.RetryOptions{
			MaxAttempts: maxUploadAttempts,
			BaseDelay:   750 * time.Millisecond,
		}, func(ctx context.Context) (struct{}, error) {
			return struct{}{}, client.UploadObject(ctx, rec.Key, body, "image/webp")
		})
		if err != nil {
			failedCount.Add(1)
			log.Printf("[%s] R2 upload failed: %v", rec.Key, err)
		} else {
			keysMu.Lock()
			existingKeys[rec.Key] = struct{}{}
			keysMu.Unlock()
			uploadedCount.Add(1)
		}

		n := processedCount.Add(1)
		if n%uploadProgressInterval == 0 {
			log.Printf("[%d/%d] Uploaded %d %s images to R2 (failed: %d)", n, len(uploadTasks), uploadedCount.Load(), channel, failedCount.Load())
		}
		return struct{}{}, nil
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
	if err := util.WriteJSONFile(outputPath, outPayload); err != nil {
		return err
	}

	log.Printf("Completed %s R2 upload: %d uploaded, %d already in R2, %d missing local, %d failed. Indexed %d images across %d messages to %s",
		channel, uploadedCount.Load(), skippedExisting, missingLocalCount.Load(), failedCount.Load(), indexedImageCount, len(imagesByMessageID), outputPath)
	return nil
}
