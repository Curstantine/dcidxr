package sharing

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestLoadManifestMissingAndChannelMismatch(t *testing.T) {
	dir := t.TempDir()
	missingPath := filepath.Join(dir, "missing-manifest.json")

	// allowMissing=true returns an empty initialized manifest.
	m, existed, err := loadManifest(missingPath, model.ShareMisc, true)
	if err != nil {
		t.Fatalf("allowMissing=true error: %v", err)
	}
	if existed || m.Channel != model.ShareMisc || m.Images == nil || m.Errors == nil {
		t.Errorf("unexpected empty manifest: existed=%v m=%+v", existed, m)
	}

	// allowMissing=false fails when the manifest file does not exist.
	if _, _, err := loadManifest(missingPath, model.ShareMisc, false); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("allowMissing=false err = %v, want os.ErrNotExist", err)
	}

	// UploadImages fails cleanly on missing manifest instead of writing empty images.json.
	transformedPath := filepath.Join(dir, "transformed.json")
	outPath := filepath.Join(dir, "images.json")
	if err := jsonfile.Write(transformedPath, model.SharingTransformOutputPayload{
		Channel:  model.ShareMisc,
		Releases: []model.SharedReleaseEntry{},
	}); err != nil {
		t.Fatal(err)
	}
	if err := UploadImages(t.Context(), config.Config{}, model.ShareMisc, transformedPath, outPath, missingPath); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("UploadImages missing manifest err = %v, want os.ErrNotExist", err)
	}
	if _, err := os.Stat(outPath); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("expected no images.json written on missing manifest, stat err = %v", err)
	}

	// Mismatched channel is rejected.
	mismatchPath := filepath.Join(dir, "ost-manifest.json")
	if err := jsonfile.Write(mismatchPath, model.SharingImageManifestPayload{
		Channel: model.ShareOST,
		Images:  map[string]model.DownloadedImageRecord{},
		Errors:  map[string]model.ImageDownloadErrorRecord{},
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := loadManifest(mismatchPath, model.ShareMisc, false); err == nil {
		t.Errorf("expected channel mismatch error, got nil")
	}
	if err := UploadImages(t.Context(), config.Config{}, model.ShareMisc, transformedPath, outPath, mismatchPath); err == nil {
		t.Errorf("expected UploadImages channel mismatch error, got nil")
	}
}

func TestDownloadAttachmentBufferSizeCap(t *testing.T) {
	var hits atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
		chunk := make([]byte, 64<<10)
		written := 0
		for written <= maxAttachmentBytes {
			n, err := w.Write(chunk)
			if err != nil {
				return
			}
			written += n
		}
	}))
	defer srv.Close()

	_, err := downloadAttachmentBuffer(t.Context(), srv.Client(), srv.URL)
	if !errors.Is(err, errAttachmentTooLarge) {
		t.Fatalf("err = %v, want errAttachmentTooLarge", err)
	}
	if got := hits.Load(); got != 1 {
		t.Errorf("server hits = %d, want 1 (oversized attachment should not retry)", got)
	}
}

func TestDownloadAttachmentBuffer503RetryAfter(t *testing.T) {
	var hits atomic.Int64
	var secondAt atomic.Int64
	var firstAt atomic.Int64

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := hits.Add(1)
		if n == 1 {
			firstAt.Store(time.Now().UnixNano())
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("service busy"))
			return
		}
		secondAt.Store(time.Now().UnixNano())
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	}))
	defer srv.Close()

	data, err := downloadAttachmentBuffer(t.Context(), srv.Client(), srv.URL)
	if err != nil {
		t.Fatalf("downloadAttachmentBuffer error: %v", err)
	}
	if string(data) != "ok" {
		t.Errorf("body = %q, want %q", string(data), "ok")
	}
	if hits.Load() != 2 {
		t.Errorf("hits = %d, want 2", hits.Load())
	}
	elapsed := time.Duration(secondAt.Load() - firstAt.Load())
	if elapsed < 900*time.Millisecond {
		t.Errorf("retry elapsed = %v, expected Retry-After >= ~1s", elapsed)
	}
}
