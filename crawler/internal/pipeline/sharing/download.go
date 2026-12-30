package sharing

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/imaging"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/r2"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
)

const (
	downloadConcurrency   = 16
	statConcurrency       = 32
	downloadTimeout       = 120 * time.Second
	maxDownloadAttempts   = 3
	manifestFlushInterval = 100
	maxAttachmentBytes    = 50 << 20
	maxErrorDrainBytes    = 32 << 10
)

var errAttachmentTooLarge = errors.New("attachment exceeds maximum allowed size")

type httpDownloadError struct {
	Status     int
	Message    string
	RetryAfter time.Duration
}

func (e *httpDownloadError) Error() string {
	return e.Message
}

func parseRetryAfterHeader(raw string) time.Duration {
	if d, ok := work.ParseRetryAfterHeader(raw); ok {
		return min(30*time.Second, max(time.Second, d))
	}
	return 2 * time.Second
}

func downloadAttachmentBuffer(ctx context.Context, client *http.Client, rawURL string) ([]byte, error) {
	return work.DoValue(ctx, work.RetryOptions{
		MaxAttempts: maxDownloadAttempts,
		BaseDelay:   750 * time.Millisecond,
		IsRetryable: func(err error) bool {
			if errors.Is(err, errAttachmentTooLarge) {
				return false
			}
			if he, ok := errors.AsType[*httpDownloadError](err); ok {
				return he.Status == http.StatusTooManyRequests || he.Status >= http.StatusInternalServerError
			}
			return true
		},
		RetryDelay: func(err error, defaultDelay time.Duration) time.Duration {
			if he, ok := errors.AsType[*httpDownloadError](err); ok && he.RetryAfter > 0 {
				return he.RetryAfter
			}
			return defaultDelay
		},
	}, func(ctx context.Context) ([]byte, error) {
		reqCtx, cancel := context.WithTimeout(ctx, downloadTimeout)
		defer cancel()

		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, rawURL, nil)
		if err != nil {
			return nil, err
		}
		resp, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()

		if resp.StatusCode >= http.StatusOK && resp.StatusCode < http.StatusMultipleChoices {
			data, err := io.ReadAll(io.LimitReader(resp.Body, maxAttachmentBytes+1))
			if err != nil {
				return nil, err
			}
			if int64(len(data)) > maxAttachmentBytes {
				return nil, fmt.Errorf("%w (%d bytes limit)", errAttachmentTooLarge, maxAttachmentBytes)
			}
			return data, nil
		}

		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxErrorDrainBytes))

		if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusServiceUnavailable {
			var retryAfter time.Duration
			if raw := resp.Header.Get("retry-after"); raw != "" {
				retryAfter = parseRetryAfterHeader(raw)
			} else if resp.StatusCode == http.StatusTooManyRequests {
				retryAfter = 2 * time.Second
			}
			return nil, &httpDownloadError{
				Status:     resp.StatusCode,
				Message:    fmt.Sprintf("HTTP %d %s", resp.StatusCode, resp.Status),
				RetryAfter: retryAfter,
			}
		}
		return nil, &httpDownloadError{
			Status:  resp.StatusCode,
			Message: fmt.Sprintf("HTTP %d %s", resp.StatusCode, resp.Status),
		}
	})
}

func loadManifest(manifestPath string, channel model.ShareChannel, allowMissing bool) (model.SharingImageManifestPayload, bool, error) {
	var (
		parsed model.SharingImageManifestPayload
		ok     bool
		err    error
	)
	if allowMissing {
		parsed, ok, err = jsonfile.ReadOptional[model.SharingImageManifestPayload](manifestPath)
	} else {
		parsed, err = jsonfile.Read[model.SharingImageManifestPayload](manifestPath)
		ok = err == nil
	}
	if err != nil {
		return model.SharingImageManifestPayload{}, false, err
	}
	if !ok {
		return model.SharingImageManifestPayload{
			Channel: channel,
			Images:  make(map[string]model.DownloadedImageRecord),
			Errors:  make(map[string]model.ImageDownloadErrorRecord),
		}, false, nil
	}
	if parsed.Channel != "" && parsed.Channel != channel {
		return model.SharingImageManifestPayload{}, false, fmt.Errorf("sharing: manifest %s channel mismatch: got %q, want %q", manifestPath, parsed.Channel, channel)
	}
	if parsed.Images == nil {
		parsed.Images = make(map[string]model.DownloadedImageRecord)
	}
	if parsed.Errors == nil {
		parsed.Errors = make(map[string]model.ImageDownloadErrorRecord)
	}
	parsed.Channel = channel
	return parsed, true, nil
}

type downloadTask struct {
	manifestKey string
	messageID   string
	attachment  model.SharedAttachmentSource
	relPath     string
	fullPath    string
}

type downloadedPayload struct {
	task downloadTask
	raw  []byte
}

func sharedCoversCacheDir(manifestBaseDir string) string {
	return filepath.Join(filepath.Dir(manifestBaseDir), "covers")
}

func localCoverRelPath(sha256Hex string) string {
	prefix := "00"
	if len(sha256Hex) >= 2 {
		prefix = sha256Hex[:2]
	}
	return path.Join("..", "covers", prefix, sha256Hex+".webp")
}

func DownloadImages(ctx context.Context, cfg config.Config, channel model.ShareChannel, inputArg, outputArg string) (string, error) {
	inputPath := cfg.ResolvePath(inputArg, fmt.Sprintf("dist/%s/transformed.json", channel))
	manifestPath := cfg.ResolvePath(outputArg, fmt.Sprintf("dist/%s/images-manifest.json", channel))
	manifestBaseDir := filepath.Dir(manifestPath)
	cacheDir := sharedCoversCacheDir(manifestBaseDir)

	input, err := jsonfile.Read[model.SharingTransformOutputPayload](inputPath)
	if err != nil {
		return "", err
	}
	if input.Releases == nil {
		return "", errors.New("sharing: invalid input JSON: expected top-level 'releases' array")
	}

	manifest, manifestExisted, err := loadManifest(manifestPath, channel, true)
	if err != nil {
		return "", err
	}

	var tasks []downloadTask
	seenKeys := make(map[string]struct{})
	for _, rel := range input.Releases {
		for _, att := range rel.Attachments {
			manifestKey := r2.BuildImageKey(channel, rel.MessageID, att.ID)
			if _, ok := seenKeys[manifestKey]; ok {
				continue
			}
			seenKeys[manifestKey] = struct{}{}
			shard := "00"
			if len(rel.MessageID) >= 2 {
				shard = rel.MessageID[len(rel.MessageID)-2:]
			} else if len(rel.MessageID) > 0 {
				shard = rel.MessageID
			}
			relPath := path.Join("images", shard, fmt.Sprintf("%s_%s.webp", rel.MessageID, att.ID))
			fullPath := filepath.Join(manifestBaseDir, filepath.FromSlash(relPath))
			tasks = append(tasks, downloadTask{
				manifestKey: manifestKey,
				messageID:   rel.MessageID,
				attachment:  att,
				relPath:     relPath,
				fullPath:    fullPath,
			})
		}
	}

	if len(tasks) == 0 {
		slog.Info("no image attachments found", "channel", channel)
		if err := jsonfile.Write(manifestPath, manifest); err != nil {
			return "", err
		}
		return manifestPath, nil
	}

	var manifestMu sync.Mutex
	var flushMu sync.Mutex
	var manifestDirty atomic.Bool
	var processedCount, downloadedCount, skippedCount, failedCount atomic.Int64

	flushManifest := func(force bool) {
		if !manifestDirty.Load() && (!force || manifestExisted) {
			return
		}
		flushMu.Lock()
		defer flushMu.Unlock()
		if !manifestDirty.Swap(false) && (!force || manifestExisted) {
			return
		}

		manifestMu.Lock()
		// Shallow-copy maps under lock so encoding doesn't race with concurrent writers.
		snap := model.SharingImageManifestPayload{
			Channel: manifest.Channel,
			Images:  maps.Clone(manifest.Images),
			Errors:  maps.Clone(manifest.Errors),
		}
		manifestMu.Unlock()

		if err := jsonfile.Write(manifestPath, snap); err != nil {
			manifestDirty.Store(true)
			slog.Warn("manifest flush failed", "err", err)
			return
		}
		manifestExisted = true
	}

	recordImage := func(manifestKey string, rec model.DownloadedImageRecord) {
		manifestMu.Lock()
		manifest.Images[manifestKey] = rec
		delete(manifest.Errors, manifestKey)
		manifestMu.Unlock()
		manifestDirty.Store(true)
	}

	writeToCache := func(data []byte) (sha, r2Key, relPath string, err error) {
		sha = r2.HashBytesSHA256(data)
		r2Key = r2.BuildContentAddressedKey(sha)
		relPath = localCoverRelPath(sha)
		cacheFullPath := filepath.Join(cacheDir, sha[:2], sha+".webp")
		if info, statErr := os.Stat(cacheFullPath); statErr != nil || info.IsDir() || info.Size() == 0 {
			if err := jsonfile.WriteBytesAtomic(cacheFullPath, data); err != nil {
				return "", "", "", err
			}
		}
		return sha, r2Key, relPath, nil
	}

	recordProgress := func() {
		n := processedCount.Add(1)
		if n%manifestFlushInterval == 0 {
			slog.Info("image download progress",
				"progress", n,
				"total", len(tasks),
				"channel", channel,
				"downloaded", downloadedCount.Load(),
				"skipped", skippedCount.Load(),
				"failed", failedCount.Load(),
			)
			flushManifest(false)
		}
	}

	recordError := func(t downloadTask, err error) {
		var statusPtr *int
		if he, ok := errors.AsType[*httpDownloadError](err); ok {
			statusPtr = new(he.Status)
		}
		manifestMu.Lock()
		manifest.Errors[t.manifestKey] = model.ImageDownloadErrorRecord{
			Key:          t.manifestKey,
			MessageID:    t.messageID,
			AttachmentID: t.attachment.ID,
			URL:          t.attachment.URL,
			Reason:       err.Error(),
			Status:       statusPtr,
		}
		manifestMu.Unlock()
		manifestDirty.Store(true)
		failedCount.Add(1)
		slog.Warn("image download failed", "key", t.manifestKey, "err", err)
	}

	// Filter existing manifest entries / legacy local files in parallel first; feed missing ones into download -> optimize.
	type statResult struct {
		task        downloadTask
		existingRec model.DownloadedImageRecord
		hasCA       bool
		legacyBytes bool
	}
	stats, err := work.Map(ctx, tasks, statConcurrency, func(_ context.Context, t downloadTask) (statResult, error) {
		manifestMu.Lock()
		rec, exists := manifest.Images[t.manifestKey]
		manifestMu.Unlock()

		if exists && r2.IsContentAddressedKey(rec.Key) && rec.SHA256 != "" && rec.LocalPath != "" {
			caPath := filepath.Join(manifestBaseDir, filepath.FromSlash(rec.LocalPath))
			if info, err := os.Stat(caPath); err == nil && !info.IsDir() && info.Size() > 0 {
				return statResult{task: t, existingRec: rec, hasCA: true}, nil
			}
		}
		if info, err := os.Stat(t.fullPath); err == nil && !info.IsDir() && info.Size() > 0 {
			return statResult{task: t, existingRec: rec, legacyBytes: true}, nil
		}
		return statResult{task: t}, nil
	})
	if err != nil {
		return "", err
	}

	var toDownload []downloadTask
	var toHashLegacy []downloadTask
	for _, sr := range stats {
		if sr.hasCA {
			skippedCount.Add(1)
			recordProgress()
		} else if sr.legacyBytes {
			toHashLegacy = append(toHashLegacy, sr.task)
		} else {
			toDownload = append(toDownload, sr.task)
		}
	}

	if len(toHashLegacy) > 0 {
		optConcurrency := max(1, runtime.GOMAXPROCS(0))
		if err := work.ForEach(ctx, toHashLegacy, optConcurrency, func(_ context.Context, t downloadTask) error {
			data, readErr := os.ReadFile(t.fullPath)
			if readErr != nil {
				recordError(t, readErr)
				recordProgress()
				return nil
			}
			sha, r2Key, relPath, cacheErr := writeToCache(data)
			if cacheErr != nil {
				recordError(t, cacheErr)
				recordProgress()
				return nil
			}
			recordImage(t.manifestKey, model.DownloadedImageRecord{
				Key:               r2Key,
				SHA256:            sha,
				MessageID:         t.messageID,
				AttachmentID:      t.attachment.ID,
				LocalPath:         relPath,
				SizeBytes:         int64(len(data)),
				OriginalSizeBytes: t.attachment.FileSizeBytes,
			})
			skippedCount.Add(1)
			recordProgress()
			return nil
		}); err != nil {
			return "", err
		}
	}

	if len(toDownload) > 0 {
		optConcurrency := max(1, runtime.GOMAXPROCS(0))
		httpClient := work.NewHTTPClient(0, 128, 32)

		taskCh := make(chan downloadTask, downloadConcurrency*2)
		optCh := make(chan downloadedPayload, optConcurrency*2)

		var dlWg sync.WaitGroup
		dlWorkers := min(downloadConcurrency, len(toDownload))
		for range dlWorkers {
			dlWg.Go(func() {
				for t := range taskCh {
					if ctx.Err() != nil {
						return
					}
					raw, err := downloadAttachmentBuffer(ctx, httpClient, t.attachment.URL)
					if err != nil {
						if ctx.Err() == nil {
							recordError(t, err)
							recordProgress()
						}
						continue
					}
					select {
					case optCh <- downloadedPayload{task: t, raw: raw}:
					case <-ctx.Done():
						return
					}
				}
			})
		}

		var optWg sync.WaitGroup
		optWorkers := min(optConcurrency, len(toDownload))
		for range optWorkers {
			optWg.Go(func() {
				for item := range optCh {
					if ctx.Err() != nil {
						return
					}
					optimized, err := imaging.OptimizeToWebP(item.raw)
					if err != nil {
						recordError(item.task, err)
						recordProgress()
						continue
					}
					sha, r2Key, relPath, cacheErr := writeToCache(optimized)
					if cacheErr != nil {
						recordError(item.task, cacheErr)
						recordProgress()
						continue
					}

					origSize := item.task.attachment.FileSizeBytes
					if origSize == 0 {
						origSize = int64(len(item.raw))
					}

					recordImage(item.task.manifestKey, model.DownloadedImageRecord{
						Key:               r2Key,
						SHA256:            sha,
						MessageID:         item.task.messageID,
						AttachmentID:      item.task.attachment.ID,
						LocalPath:         relPath,
						SizeBytes:         int64(len(optimized)),
						OriginalSizeBytes: origSize,
					})
					downloadedCount.Add(1)
					recordProgress()
				}
			})
		}

		go func() {
			defer close(taskCh)
			for _, t := range toDownload {
				select {
				case taskCh <- t:
				case <-ctx.Done():
					return
				}
			}
		}()

		dlWg.Wait()
		close(optCh)
		optWg.Wait()
	}

	flushManifest(true)

	var totalDiskBytes, totalOrigBytes int64
	for _, rec := range manifest.Images {
		totalDiskBytes += rec.SizeBytes
		totalOrigBytes += rec.OriginalSizeBytes
	}

	slog.Info("completed image download",
		"channel", channel,
		"downloaded", downloadedCount.Load(),
		"skipped", skippedCount.Load(),
		"failed", failedCount.Load(),
		"totalLocal", len(manifest.Images),
		"optimizedMB", fmt.Sprintf("%.1f", float64(totalDiskBytes)/(1024*1024)),
		"originalMB", fmt.Sprintf("%.1f", float64(totalOrigBytes)/(1024*1024)),
	)

	return manifestPath, nil
}
