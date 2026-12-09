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
}
