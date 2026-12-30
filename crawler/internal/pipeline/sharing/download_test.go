package sharing

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/png"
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
	"github.com/Curstantine/dcidxr/crawler/internal/r2"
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

func TestDownloadImagesDeduplicatesIdenticalContent(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	for y := range 8 {
		for x := range 8 {
			img.SetRGBA(x, y, color.RGBA{R: 100, G: uint8(x * 20), B: uint8(y * 20), A: 255})
		}
	}
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatal(err)
	}
	pngBytes := pngBuf.Bytes()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(pngBytes)
	}))
	defer srv.Close()

	baseDir := t.TempDir()
	chDir := filepath.Join(baseDir, "dist", "misc")
	transformedPath := filepath.Join(chDir, "transformed.json")
	manifestPath := filepath.Join(chDir, "images-manifest.json")

	if err := jsonfile.Write(transformedPath, model.SharingTransformOutputPayload{
		Channel: model.ShareMisc,
		Releases: []model.SharedReleaseEntry{
			{
				MessageID: "1001",
				Attachments: []model.SharedAttachmentSource{
					{ID: "att1", URL: srv.URL + "/a.png", FileName: "a.png", FileSizeBytes: int64(len(pngBytes))},
				},
			},
			{
				MessageID: "1002",
				Attachments: []model.SharedAttachmentSource{
					{ID: "att2", URL: srv.URL + "/b.png", FileName: "b.png", FileSizeBytes: int64(len(pngBytes))},
				},
			},
		},
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := DownloadImages(t.Context(), config.Config{BaseDir: baseDir}, model.ShareMisc, transformedPath, manifestPath); err != nil {
		t.Fatalf("DownloadImages failed: %v", err)
	}

	manifest, _, err := loadManifest(manifestPath, model.ShareMisc, false)
	if err != nil {
		t.Fatal(err)
	}

	r1 := manifest.Images[r2.BuildImageKey(model.ShareMisc, "1001", "att1")]
	r2Rec := manifest.Images[r2.BuildImageKey(model.ShareMisc, "1002", "att2")]
	if !r2.IsContentAddressedKey(r1.Key) {
		t.Fatalf("expected content-addressed key, got %q", r1.Key)
	}
	if r1.Key != r2Rec.Key || r1.SHA256 != r2Rec.SHA256 || r1.LocalPath != r2Rec.LocalPath {
		t.Fatalf("expected identical attachments to deduplicate: %+v vs %+v", r1, r2Rec)
	}
	fullCachePath := filepath.Join(chDir, filepath.FromSlash(r1.LocalPath))
	if _, err := os.Stat(fullCachePath); err != nil {
		t.Fatalf("expected cached file at %s: %v", fullCachePath, err)
	}
}
