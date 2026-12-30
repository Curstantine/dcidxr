package collections

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"path"
	"path/filepath"
	"sync"
	"sync/atomic"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/imaging"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/mega"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/r2"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
)

const (
	coverDownloadConcurrency   = 4
	coverManifestFlushInterval = 50
)

func loadCoversManifest(manifestPath string, allowMissing bool) (model.CollectionCoversManifestPayload, bool, error) {
	var (
		parsed model.CollectionCoversManifestPayload
		ok     bool
		err    error
	)
	if allowMissing {
		parsed, ok, err = jsonfile.ReadOptional[model.CollectionCoversManifestPayload](manifestPath)
	} else {
		parsed, err = jsonfile.Read[model.CollectionCoversManifestPayload](manifestPath)
		ok = err == nil
	}
	if err != nil {
		return model.CollectionCoversManifestPayload{}, false, err
	}
	if !ok {
		return model.CollectionCoversManifestPayload{
			Images: make(map[string]model.DownloadedImageRecord),
			Errors: make(map[string]model.ImageDownloadErrorRecord),
		}, false, nil
	}
	if parsed.Images == nil {
		parsed.Images = make(map[string]model.DownloadedImageRecord)
	}
	if parsed.Errors == nil {
		parsed.Errors = make(map[string]model.ImageDownloadErrorRecord)
	}
	return parsed, true, nil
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

type coverDownloadTask struct {
	taskKey   string
	candidate model.CoverCandidate
}

func DownloadCovers(ctx context.Context, cfg config.Config, inputArg, outputArg string) (string, error) {
	inputPath := cfg.ResolvePath(inputArg, "dist/collections/releases.json")
	manifestPath := cfg.ResolvePath(outputArg, "dist/collections/covers-manifest.json")
	manifestBaseDir := filepath.Dir(manifestPath)
	cacheDir := sharedCoversCacheDir(manifestBaseDir)

	input, err := jsonfile.Read[model.CrawlOutputPayload](inputPath)
	if err != nil {
		return "", err
	}
	if input.Groups == nil {
		return "", errors.New("collections: invalid input JSON: expected top-level 'groups' array")
	}

	manifest, manifestExisted, err := loadCoversManifest(manifestPath, true)
	if err != nil {
		return "", err
	}

	var tasks []coverDownloadTask
	seen := make(map[string]struct{})
	for _, g := range input.Groups {
		for _, rel := range g.Releases {
			for _, c := range rel.Covers {
				tk := coverTaskKey(c.FolderID, c.Handle)
				if _, dup := seen[tk]; dup {
					continue
				}
				seen[tk] = struct{}{}
				tasks = append(tasks, coverDownloadTask{
					taskKey:   tk,
					candidate: c,
				})
			}
		}
	}

	if len(tasks) == 0 {
		slog.Info("no collection cover candidates found")
		if err := jsonfile.Write(manifestPath, manifest); err != nil {
			return "", err
		}
		return manifestPath, nil
	}

	var manifestMu sync.Mutex
	var flushMu sync.Mutex
	var manifestDirty atomic.Bool
	var quotaHit atomic.Bool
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
		snap := model.CollectionCoversManifestPayload{
			Images: maps.Clone(manifest.Images),
			Errors: maps.Clone(manifest.Errors),
		}
		manifestMu.Unlock()

		if err := jsonfile.Write(manifestPath, snap); err != nil {
			manifestDirty.Store(true)
			slog.Warn("collections covers manifest flush failed", "err", err)
			return
		}
		manifestExisted = true
	}

	recordProgress := func() {
		n := processedCount.Add(1)
		if n%coverManifestFlushInterval == 0 {
			slog.Info("collection cover download progress",
				"progress", n,
				"total", len(tasks),
				"downloaded", downloadedCount.Load(),
				"skipped", skippedCount.Load(),
				"failed", failedCount.Load(),
			)
			flushManifest(false)
		}
	}

	var toDownload []coverDownloadTask
	for _, t := range tasks {
		rec, exists := manifest.Images[t.taskKey]
		if exists && r2.IsContentAddressedKey(rec.Key) && rec.LocalPath != "" {
			fullPath := filepath.Join(manifestBaseDir, filepath.FromSlash(rec.LocalPath))
			if info, statErr := os.Stat(fullPath); statErr == nil && !info.IsDir() && info.Size() > 0 {
				skippedCount.Add(1)
				recordProgress()
				continue
			}
		}
		toDownload = append(toDownload, t)
	}

	if len(toDownload) > 0 {
		client := mega.NewClient()
		dlCtx, cancelDL := context.WithCancel(ctx)
		defer cancelDL()

		err = work.ForEach(dlCtx, toDownload, coverDownloadConcurrency, func(wctx context.Context, t coverDownloadTask) error {
			if quotaHit.Load() || wctx.Err() != nil {
				return nil
			}

			rawKey, err := mega.DecodeBase64(t.candidate.Key)
			if err != nil {
				manifestMu.Lock()
				manifest.Errors[t.taskKey] = model.ImageDownloadErrorRecord{
					Key:          t.taskKey,
					MessageID:    t.candidate.FolderID,
					AttachmentID: t.candidate.Handle,
					Reason:       fmt.Sprintf("invalid cover key: %v", err),
				}
				manifestMu.Unlock()
				manifestDirty.Store(true)
				failedCount.Add(1)
				recordProgress()
				return nil
			}

			rawBytes, err := client.DownloadFolderFile(wctx, t.candidate.FolderID, t.candidate.Handle, rawKey, maxCoverDownloadBytes)
			if err != nil {
				if errors.Is(err, mega.ErrBandwidthQuota) || errors.Is(err, mega.ErrHashcash) {
					if quotaHit.CompareAndSwap(false, true) {
						slog.Warn("stopping collection cover downloads due to MEGA quota/challenge; progress saved", "err", err)
						cancelDL()
					}
					return nil
				}
				if wctx.Err() != nil {
					return nil
				}
				manifestMu.Lock()
				manifest.Errors[t.taskKey] = model.ImageDownloadErrorRecord{
					Key:          t.taskKey,
					MessageID:    t.candidate.FolderID,
					AttachmentID: t.candidate.Handle,
					Reason:       err.Error(),
				}
				manifestMu.Unlock()
				manifestDirty.Store(true)
				failedCount.Add(1)
				slog.Warn("collection cover download failed", "cover", t.taskKey, "file", t.candidate.FileName, "err", err)
				recordProgress()
				return nil
			}

			optimized, err := imaging.OptimizeToWebP(rawBytes)
			if err != nil {
				manifestMu.Lock()
				manifest.Errors[t.taskKey] = model.ImageDownloadErrorRecord{
					Key:          t.taskKey,
					MessageID:    t.candidate.FolderID,
					AttachmentID: t.candidate.Handle,
					Reason:       fmt.Sprintf("optimize failed: %v", err),
				}
				manifestMu.Unlock()
				manifestDirty.Store(true)
				failedCount.Add(1)
				recordProgress()
				return nil
			}

			sha := r2.HashBytesSHA256(optimized)
			r2Key := r2.BuildContentAddressedKey(sha)
			relPath := localCoverRelPath(sha)
			fullPath := filepath.Join(cacheDir, sha[:2], sha+".webp")

			if info, statErr := os.Stat(fullPath); statErr != nil || info.IsDir() || info.Size() == 0 {
				if writeErr := jsonfile.WriteBytesAtomic(fullPath, optimized); writeErr != nil {
					manifestMu.Lock()
					manifest.Errors[t.taskKey] = model.ImageDownloadErrorRecord{
						Key:          t.taskKey,
						MessageID:    t.candidate.FolderID,
						AttachmentID: t.candidate.Handle,
						Reason:       writeErr.Error(),
					}
					manifestMu.Unlock()
					manifestDirty.Store(true)
					failedCount.Add(1)
					recordProgress()
					return nil
				}
			}

			origSize := t.candidate.SizeBytes
			if origSize == 0 {
				origSize = int64(len(rawBytes))
			}

			manifestMu.Lock()
			manifest.Images[t.taskKey] = model.DownloadedImageRecord{
				Key:               r2Key,
				SHA256:            sha,
				MessageID:         t.candidate.FolderID,
				AttachmentID:      t.candidate.Handle,
				LocalPath:         relPath,
				SizeBytes:         int64(len(optimized)),
				OriginalSizeBytes: origSize,
			}
			delete(manifest.Errors, t.taskKey)
			manifestMu.Unlock()
			manifestDirty.Store(true)
			downloadedCount.Add(1)
			recordProgress()
			return nil
		})
		if err != nil && !quotaHit.Load() {
			return "", err
		}
	}

	flushManifest(true)

	uniqueHashes := make(map[string]struct{}, len(manifest.Images))
	for _, rec := range manifest.Images {
		if rec.Key != "" {
			uniqueHashes[rec.Key] = struct{}{}
		}
	}

	slog.Info("completed collection cover download",
		"candidates", len(tasks),
		"downloaded", downloadedCount.Load(),
		"skipped", skippedCount.Load(),
		"failed", failedCount.Load(),
		"quotaStopped", quotaHit.Load(),
		"uniqueCovers", len(uniqueHashes),
		"totalRecords", len(manifest.Images),
	)

	return manifestPath, nil
}
