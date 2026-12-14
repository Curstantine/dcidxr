package imaging

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"strings"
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
	if len(out) == 0 || len(out) > maxSizeBytes {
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
	marker := color.NRGBA{R: 255, A: 255}
	src.SetNRGBA(0, 0, marker)

	cases := []struct {
		ori                  int
		wantW, wantH         int
		markerX, markerY     int
	}{
		{1, 2, 3, 0, 0},
		{2, 2, 3, 1, 0},
		{3, 2, 3, 1, 2},
		{4, 2, 3, 0, 2},
		{5, 3, 2, 0, 0},
		{6, 3, 2, 2, 0},
		{7, 3, 2, 2, 1},
		{8, 3, 2, 0, 1},
	}

	for _, tc := range cases {
		got := applyOrientation(src, tc.ori)
		b := got.Bounds()
		if b.Dx() != tc.wantW || b.Dy() != tc.wantH {
			t.Errorf("orientation %d: bounds = %dx%d, want %dx%d", tc.ori, b.Dx(), b.Dy(), tc.wantW, tc.wantH)
			continue
		}
		if c := got.At(b.Min.X+tc.markerX, b.Min.Y+tc.markerY); c != marker {
			t.Errorf("orientation %d: pixel at (%d,%d) = %v, want %v", tc.ori, tc.markerX, tc.markerY, c, marker)
		}
	}
}

func makeTestPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	for y := range 16 {
		for x := range 16 {
			img.SetRGBA(x, y, color.RGBA{R: uint8(x * 16), G: uint8(y * 16), B: 128, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestOptimizePNGWithBadAncillaryCRC(t *testing.T) {
	raw := makeTestPNG(t)

	// Splice an ancillary iCCP chunk with an intentionally wrong CRC right after IHDR (8 + 25 = 33).
	const ihdrEnd = 8 + 4 + 4 + 13 + 4
	payload := append([]byte("ICC PROFILE\x00\x00"), []byte("badprofile")...)
	var badChunk bytes.Buffer
	_ = binary.Write(&badChunk, binary.BigEndian, uint32(len(payload)))
	badChunk.WriteString("iCCP")
	badChunk.Write(payload)
	_ = binary.Write(&badChunk, binary.BigEndian, uint32(0xdeadbeef))

	corrupted := make([]byte, 0, len(raw)+badChunk.Len())
	corrupted = append(corrupted, raw[:ihdrEnd]...)
	corrupted = append(corrupted, badChunk.Bytes()...)
	corrupted = append(corrupted, raw[ihdrEnd:]...)

	if _, err := png.Decode(bytes.NewReader(corrupted)); err == nil || !strings.Contains(err.Error(), "invalid checksum") {
		t.Fatalf("expected png.Decode invalid checksum error, got %v", err)
	}

	out, err := OptimizeToWebP(corrupted)
	if err != nil {
		t.Fatalf("OptimizeToWebP failed on bad ancillary CRC PNG: %v", err)
	}
	if len(out) == 0 {
		t.Fatal("expected non-empty WebP output")
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(out))
	if err != nil {
		t.Fatalf("DecodeConfig on output failed: %v", err)
	}
	if format != "webp" || cfg.Width != 16 || cfg.Height != 16 {
		t.Fatalf("unexpected output: format=%q dims=%dx%d", format, cfg.Width, cfg.Height)
	}
}

func TestOptimizePNGWithBadCriticalCRCStillFails(t *testing.T) {
	raw := makeTestPNG(t)

	// Locate IDAT chunk and flip a bit in its stored CRC.
	pos := 8
	found := false
	for pos+12 <= len(raw) {
		chunkLen := int(binary.BigEndian.Uint32(raw[pos : pos+4]))
		chunkType := string(raw[pos+4 : pos+8])
		end := pos + 12 + chunkLen
		if chunkType == "IDAT" {
			raw[end-1] ^= 0xff
			found = true
			break
		}
		pos = end
	}
	if !found {
		t.Fatal("IDAT chunk not found")
	}

	if _, err := OptimizeToWebP(raw); err == nil {
		t.Fatal("expected OptimizeToWebP to fail on PNG with bad critical IDAT CRC")
	}
}

func makeMinimalCMYKJPEG(c0, c1, c2, c3 byte, includeAPP14 bool) []byte {
	var buf bytes.Buffer
	buf.Write([]byte{0xFF, 0xD8}) // SOI
	if includeAPP14 {
		buf.Write(adobeAPP14CMYK)
	}
	// DQT table 0 (64 ones)
	buf.Write([]byte{0xFF, 0xDB, 0x00, 0x43, 0x00})
	for range 64 {
		buf.WriteByte(0x01)
	}
	// SOF0 1x1, 4 components
	buf.Write([]byte{
		0xFF, 0xC0, 0x00, 0x14,
		0x08, 0x00, 0x01, 0x00, 0x01, 0x04,
		c0, 0x11, 0x00,
		c1, 0x11, 0x00,
		c2, 0x11, 0x00,
		c3, 0x11, 0x00,
	})
	// DHT DC table 0: 1 code of length 1 -> symbol 0
	buf.Write([]byte{
		0xFF, 0xC4, 0x00, 0x14, 0x00,
		0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0x00,
	})
	// DHT AC table 0: 1 code of length 1 -> symbol 0 (EOB)
	buf.Write([]byte{
		0xFF, 0xC4, 0x00, 0x14, 0x10,
		0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0x00,
	})
	// SOS: 4 components
	buf.Write([]byte{
		0xFF, 0xDA, 0x00, 0x0E, 0x04,
		c0, 0x00, c1, 0x00, c2, 0x00, c3, 0x00,
		0x00, 0x3F, 0x00,
	})
	buf.WriteByte(0x00)           // 4 blocks of DC=0 + AC=EOB
	buf.Write([]byte{0xFF, 0xD9}) // EOI
	return buf.Bytes()
}

func TestOptimizeCMYKJPEGWithoutAPP14(t *testing.T) {
	raw := makeMinimalCMYKJPEG('C', 'M', 'Y', 'K', false)

	if _, _, err := image.Decode(bytes.NewReader(raw)); err == nil || !strings.Contains(err.Error(), "4-component JPEG doesn't have Adobe APP14 metadata") {
		t.Fatalf("expected missing APP14 error from stdlib decode, got %v", err)
	}

	out, err := OptimizeToWebP(raw)
	if err != nil {
		t.Fatalf("OptimizeToWebP failed on CMYK JPEG without APP14: %v", err)
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(out))
	if err != nil {
		t.Fatalf("DecodeConfig on output failed: %v", err)
	}
	if format != "webp" || cfg.Width != 1 || cfg.Height != 1 {
		t.Fatalf("unexpected output: format=%q dims=%dx%d", format, cfg.Width, cfg.Height)
	}

	// Negative cases for injectAdobeAPP14CMYK.
	if _, ok := injectAdobeAPP14CMYK(makeMinimalCMYKJPEG('C', 'M', 'Y', 'K', true)); ok {
		t.Error("expected injectAdobeAPP14CMYK to return false when Adobe APP14 is already present")
	}
	if _, ok := injectAdobeAPP14CMYK(makeMinimalCMYKJPEG(1, 2, 3, 4, false)); ok {
		t.Error("expected injectAdobeAPP14CMYK to return false when component IDs are not CMYK")
	}
}
