package imaging

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"
)

func TestOptimizePNGToWebPAndResize(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 1600, 800))
	for y := range 800 {
		for x := range 1600 {
			img.SetRGBA(x, y, color.RGBA{R: uint8(x % 255), G: uint8(y % 255), B: 128, A: 255})
		}
	}
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatal(err)
	}

	out, err := OptimizeToWebP(pngBuf.Bytes())
	if err != nil {
		t.Fatalf("OptimizeToWebP failed: %v", err)
	}
	if len(out) == 0 || len(out) > MaxSizeBytes {
		t.Fatalf("unexpected WebP size: %d bytes", len(out))
	}

	cfg, format, err := image.DecodeConfig(bytes.NewReader(out))
	if err != nil {
		t.Fatalf("DecodeConfig on output failed: %v", err)
	}
	if format != "webp" {
		t.Errorf("output format = %q, want webp", format)
	}
	if cfg.Width != 1200 || cfg.Height != 600 {
		t.Errorf("resized dimensions = %dx%d, want 1200x600", cfg.Width, cfg.Height)
	}

	// Small static WebP passthrough.
	passthrough, err := OptimizeToWebP(out)
	if err != nil {
		t.Fatalf("OptimizeToWebP passthrough failed: %v", err)
	}
	if !bytes.Equal(passthrough, out) {
		t.Error("expected small static WebP to pass through unchanged")
	}

	if _, err := OptimizeToWebP(nil); err == nil {
		t.Error("expected empty buffer to return error")
	}
}

func TestApplyOrientation(t *testing.T) {
	src := image.NewNRGBA(image.Rect(0, 0, 2, 3))
	src.Set(0, 0, color.NRGBA{R: 255, A: 255})

	for ori := 1; ori <= 8; ori++ {
		got := applyOrientation(src, ori)
		b := got.Bounds()
		if ori >= 5 && (b.Dx() != 3 || b.Dy() != 2) {
			t.Errorf("orientation %d: bounds = %dx%d, want 3x2", ori, b.Dx(), b.Dy())
		}
		if ori < 5 && (b.Dx() != 2 || b.Dy() != 3) {
			t.Errorf("orientation %d: bounds = %dx%d, want 2x3", ori, b.Dx(), b.Dy())
		}
	}
}
