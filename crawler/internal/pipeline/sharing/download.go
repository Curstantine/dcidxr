package sharing

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"math"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strconv"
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
	downloadTimeout       = 120 * time.Second
	maxDownloadAttempts   = 3
	manifestFlushInterval = 100
)

type httpDownloadError struct {
	Status     int
	Message    string
	RetryAfter time.Duration
}

func (e *httpDownloadError) Error() string {
	return e.Message
}

func parseRetryAfterHeader(raw string) time.Duration {
	if raw == "" {
		return 2 * time.Second
	}
	if sec, err := strconv.ParseFloat(raw, 64); err == nil && sec >= 0 {
		d := time.Duration(math.Ceil(sec*1000)) * time.Millisecond
		return min(30*time.Second, max(time.Second, d))
	}
	if ts, err := http.ParseTime(raw); err == nil {
		diff := time.Until(ts)
		return min(30*time.Second, max(time.Second, diff))
	}
	return 2 * time.Second
}

func downloadAttachmentBuffer(ctx context.Context, client *http.Client, rawURL string) ([]byte, error) {
	return work.DoValue(ctx, work.RetryOptions{
		MaxAttempts: maxDownloadAttempts,
		BaseDelay:   750 * time.Millisecond,
		IsRetryable: func(err error) bool {
			if he, ok := errors.AsType[*httpDownloadError](err); ok {
				return he.Status == http.StatusTooManyRequests || he.Status >= http.StatusInternalServerError
			}
			return true
		},
		OnRetry: func(err error, _ int, _ time.Duration) {
			if he, ok := errors.AsType[*httpDownloadError](err); ok && he.RetryAfter > 0 {
				_ = work.Sleep(ctx, he.RetryAfter)
			}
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
			return io.ReadAll(resp.Body)
		}

		if resp.StatusCode == http.StatusTooManyRequests {
			return nil, &httpDownloadError{
				Status:     http.StatusTooManyRequests,
				Message:    "HTTP 429 Too Many Requests",
				RetryAfter: parseRetryAfterHeader(resp.Header.Get("retry-after")),
			}
		}
		return nil, &httpDownloadError{
			Status:  resp.StatusCode,
			Message: fmt.Sprintf("HTTP %d %s", resp.StatusCode, resp.Status),
		}
	})
}

func loadManifest(manifestPath string, channel model.ShareChannel) (model.SharingImageManifestPayload, error) {
	parsed, ok, err := jsonfile.ReadOptional[model.SharingImageManifestPayload](manifestPath)
	if err != nil {
		return model.SharingImageManifestPayload{}, err
	}
	if !ok {
		return model.SharingImageManifestPayload{
			Channel: channel,
			Images:  make(map[string]model.DownloadedImageRecord),
			Errors:  make(map[string]model.ImageDownloadErrorRecord),
		}, nil
	}
	if parsed.Images == nil {
		parsed.Images = make(map[string]model.DownloadedImageRecord)
	}
	if parsed.Errors == nil {
		parsed.Errors = make(map[string]model.ImageDownloadErrorRecord)
	}
	parsed.Channel = channel
	return parsed, nil
}

type downloadTask struct {
	key        string
	messageID  string
	attachment model.SharedAttachmentSource
	relPath    string
	fullPath   string
}

type downloadedPayload struct {
	task downloadTask
	raw  []byte
}

func DownloadImages(ctx context.Context, cfg config.Config, channel model.ShareChannel, inputArg, outputArg string) (string, error) {
	inputPath := cfg.ResolvePath(inputArg, fmt.Sprintf("dist/%s/transformed.json", channel))
	manifestPath := cfg.ResolvePath(outputArg, fmt.Sprintf("dist/%s/images-manifest.json", channel))
	manifestBaseDir := filepath.Dir(manifestPath)

	input, err := jsonfile.Read[model.SharingTransformOutputPayload](inputPath)
	if err != nil {
		return "", err
	}
	if input.Releases == nil {
		return "", errors.New("sharing: invalid input JSON: expected top-level 'releases' array")
	}

	manifest, err := loadManifest(manifestPath, channel)
	if err != nil {
		return "", err
	}

	var tasks []downloadTask
	seenKeys := make(map[string]struct{})
	for _, rel := range input.Releases {
		for _, att := range rel.Attachments {
			key := r2.BuildImageKey(channel, rel.MessageID, att.ID)
			if _, ok := seenKeys[key]; ok {
				continue
			}
			seenKeys[key] = struct{}{}
			shard := "00"
			if len(rel.MessageID) >= 2 {
				shard = rel.MessageID[len(rel.MessageID)-2:]
			} else if len(rel.MessageID) > 0 {
				shard = rel.MessageID
			}
			relPath := path.Join("images", shard, fmt.Sprintf("%s_%s.webp", rel.MessageID, att.ID))
			fullPath := filepath.Join(manifestBaseDir, filepath.FromSlash(relPath))
			tasks = append(tasks, downloadTask{
				key:        key,
				messageID:  rel.MessageID,
				attachment: att,
				relPath:    relPath,
				fullPath:   fullPath,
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
		if !force && !manifestDirty.Load() {
			return
		}
		flushMu.Lock()
		defer flushMu.Unlock()
		manifestDirty.Store(false)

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
		}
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
		manifest.Errors[t.key] = model.ImageDownloadErrorRecord{
			Key:          t.key,
			MessageID:    t.messageID,
			AttachmentID: t.attachment.ID,
			URL:          t.attachment.URL,
			Reason:       err.Error(),
			Status:       statusPtr,
		}
		manifestMu.Unlock()
		manifestDirty.Store(true)
		failedCount.Add(1)
		slog.Warn("image download failed", "key", t.key, "err", err)
	}

	// Filter existing disk files first; feed missing ones into a 2-stage download -> optimize pipeline.
	var toDownload []downloadTask
	for _, t := range tasks {
		if info, err := os.Stat(t.fullPath); err == nil && !info.IsDir() && info.Size() > 0 {
			manifestMu.Lock()
			if _, ok := manifest.Images[t.key]; !ok {
				manifest.Images[t.key] = model.DownloadedImageRecord{
					Key:               t.key,
					MessageID:         t.messageID,
					AttachmentID:      t.attachment.ID,
					LocalPath:         t.relPath,
					SizeBytes:         info.Size(),
					OriginalSizeBytes: t.attachment.FileSizeBytes,
				}
				delete(manifest.Errors, t.key)
				manifestDirty.Store(true)
			}
			manifestMu.Unlock()
			skippedCount.Add(1)
			recordProgress()
		} else {
			toDownload = append(toDownload, t)
		}
	}

	if len(toDownload) > 0 {
		optConcurrency := max(1, runtime.GOMAXPROCS(0))

		transport := http.DefaultTransport.(*http.Transport).Clone()
		transport.MaxIdleConns = 128
		transport.MaxIdleConnsPerHost = 32
		transport.IdleConnTimeout = 90 * time.Second
		transport.ForceAttemptHTTP2 = true
		httpClient := &http.Client{Transport: transport}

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
					optimized, err := imaging.OptimizeToWebP(item.raw)
					if err != nil {
						recordError(item.task, err)
						recordProgress()
						continue
					}
					if err := jsonfile.WriteBytesAtomic(item.task.fullPath, optimized); err != nil {
						recordError(item.task, err)
						recordProgress()
						continue
					}

					origSize := item.task.attachment.FileSizeBytes
					if origSize == 0 {
						origSize = int64(len(item.raw))
					}

					manifestMu.Lock()
					manifest.Images[item.task.key] = model.DownloadedImageRecord{
						Key:               item.task.key,
						MessageID:         item.task.messageID,
						AttachmentID:      item.task.attachment.ID,
						LocalPath:         item.task.relPath,
						SizeBytes:         int64(len(optimized)),
						OriginalSizeBytes: origSize,
					}
					delete(manifest.Errors, item.task.key)
					manifestMu.Unlock()
					manifestDirty.Store(true)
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
