package imaging

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"math"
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

func TestComposeGIFFramesDisposal(t *testing.T) {
	red := color.RGBA{R: 255, A: 255}
	green := color.RGBA{G: 255, A: 255}
	blue := color.RGBA{B: 255, A: 255}
	pal := color.Palette{blue, red, green}

	// Frame 0: fills (0,0)-(4,4) with red, DisposalBackground (restores to blue from BackgroundIndex=0).
	f0 := image.NewPaletted(image.Rect(0, 0, 4, 4), pal)
	for y := range 4 {
		for x := range 4 {
			f0.SetColorIndex(x, y, 1)
		}
	}
	// Frame 1: draws green at (0,0)-(2,2), DisposalPrevious (restores back to blue canvas).
	f1 := image.NewPaletted(image.Rect(0, 0, 2, 2), pal)
	for y := range 2 {
		for x := range 2 {
			f1.SetColorIndex(x, y, 2)
		}
	}
	// Frame 2: draws red at (3,3)-(4,4).
	f2 := image.NewPaletted(image.Rect(3, 3, 4, 4), pal)
	f2.SetColorIndex(3, 3, 1)

	g := &gif.GIF{
		Config:          image.Config{Width: 4, Height: 4, ColorModel: pal},
		BackgroundIndex: 0,
		Image:           []*image.Paletted{f0, f1, f2},
		Delay:           []int{5, 5, 5},
		Disposal:        []byte{gif.DisposalBackground, gif.DisposalPrevious, gif.DisposalNone},
	}

	frames, _, err := composeGIFFrames(g)
	if err != nil {
		t.Fatalf("composeGIFFrames error: %v", err)
	}
	if len(frames) != 3 {
		t.Fatalf("got %d frames, want 3", len(frames))
	}
	// Frame 1: (0,0) green, (3,3) restored to blue background.
	if got := color.NRGBAModel.Convert(frames[1].At(0, 0)); got != (color.NRGBA{G: 255, A: 255}) {
		t.Errorf("frame 1 (0,0) = %v, want green", got)
	}
	if got := color.NRGBAModel.Convert(frames[1].At(3, 3)); got != (color.NRGBA{B: 255, A: 255}) {
		t.Errorf("frame 1 (3,3) = %v, want blue background", got)
	}
	// Frame 2: (0,0) restored to blue (from DisposalPrevious on frame 1), (3,3) red.
	if got := color.NRGBAModel.Convert(frames[2].At(0, 0)); got != (color.NRGBA{B: 255, A: 255}) {
		t.Errorf("frame 2 (0,0) = %v, want blue after DisposalPrevious", got)
	}
	if got := color.NRGBAModel.Convert(frames[2].At(3, 3)); got != (color.NRGBA{R: 255, A: 255}) {
		t.Errorf("frame 2 (3,3) = %v, want red", got)
	}

	// Transparent GCE palette entry at BackgroundIndex should clear to transparent, not opaque global color.
	transPal := color.Palette{color.RGBA{R: 0, G: 0, B: 0, A: 0}, red}
	tf0 := image.NewPaletted(image.Rect(0, 0, 2, 2), transPal)
	tf0.SetColorIndex(0, 0, 1)
	tf1 := image.NewPaletted(image.Rect(1, 1, 2, 2), transPal)
	tf1.SetColorIndex(1, 1, 1)
	tg := &gif.GIF{
		Config:          image.Config{Width: 2, Height: 2, ColorModel: pal},
		BackgroundIndex: 0,
		Image:           []*image.Paletted{tf0, tf1},
		Disposal:        []byte{gif.DisposalBackground, gif.DisposalNone},
	}
	tframes, _, err := composeGIFFrames(tg)
	if err != nil {
		t.Fatalf("composeGIFFrames(transparent) error: %v", err)
	}
	if _, _, _, a := tframes[1].At(0, 0).RGBA(); a != 0 {
		t.Errorf("transparent GIF frame 1 (0,0) alpha = %d, want 0", a)
	}
}

func TestComposeGIFFramesLimits(t *testing.T) {
	pal := color.Palette{color.Black}
	tooMany := make([]*image.Paletted, maxAnimFrames+1)
	for i := range tooMany {
		tooMany[i] = image.NewPaletted(image.Rect(0, 0, 1, 1), pal)
	}
	if _, _, err := composeGIFFrames(&gif.GIF{
		Config: image.Config{Width: 1, Height: 1, ColorModel: pal},
		Image:  tooMany,
	}); err == nil {
		t.Error("expected frame count limit error")
	}

	hugeFrame := image.NewPaletted(image.Rect(0, 0, 1000, 1000), pal)
	tooBig := make([]*image.Paletted, 121)
	for i := range tooBig {
		tooBig[i] = hugeFrame
	}
	if _, _, err := composeGIFFrames(&gif.GIF{
		Config: image.Config{Width: 1000, Height: 1000, ColorModel: pal},
		Image:  tooBig,
	}); err == nil {
		t.Error("expected total pixel limit error")
	}
}

func TestClampLoopCountAndIsAnimatedWebP(t *testing.T) {
	if got := clampLoopCount(-5); got != 0 {
		t.Errorf("clampLoopCount(-5) = %d, want 0", got)
	}
	if got := clampLoopCount(3); got != 3 {
		t.Errorf("clampLoopCount(3) = %d, want 3", got)
	}
	if got := clampLoopCount(math.MaxUint16 + 10); got != math.MaxUint16 {
		t.Errorf("clampLoopCount(overflow) = %d, want %d", got, math.MaxUint16)
	}

	makeVP8X := func(flags byte) []byte {
		b := make([]byte, 30)
		copy(b[0:4], "RIFF")
		copy(b[8:12], "WEBP")
		copy(b[12:16], "VP8X")
		binary.LittleEndian.PutUint32(b[16:20], 10)
		b[20] = flags
		return b
	}
	if isAnimatedWebP(makeVP8X(0x00)) {
		t.Error("expected static VP8X to return false")
	}
	if !isAnimatedWebP(makeVP8X(0x02)) {
		t.Error("expected animated VP8X to return true")
	}
	if isAnimatedWebP([]byte("RIFF\x00\x00\x00\x00WEBP")) {
		t.Error("expected short WebP to return false")
	}
}

func TestOptimizeResizeBeforeRotate(t *testing.T) {
	// Create a 1600x800 JPEG and inject a minimal EXIF Orientation=6 (rotate 90 CW).
	src := image.NewRGBA(image.Rect(0, 0, 1600, 800))
	for y := range 800 {
		for x := range 1600 {
			src.SetRGBA(x, y, color.RGBA{R: uint8(x % 255), G: uint8(y % 255), B: 64, A: 255})
		}
	}
	var jpgBuf bytes.Buffer
	if err := jpeg.Encode(&jpgBuf, src, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatal(err)
	}
	raw := jpgBuf.Bytes()

	// Build minimal APP1 Exif segment with little-endian TIFF header + Orientation=6 tag.
	var tiff bytes.Buffer
	tiff.WriteString("Exif\x00\x00")
	tiff.Write([]byte{'I', 'I', 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00}) // LE TIFF, IFD0 at offset 8
	tiff.Write([]byte{0x01, 0x00})                                     // 1 entry
	tiff.Write([]byte{0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00})
	tiff.Write([]byte{0x00, 0x00, 0x00, 0x00}) // next IFD = 0

	var app1 bytes.Buffer
	app1.Write([]byte{0xFF, 0xE1})
	_ = binary.Write(&app1, binary.BigEndian, uint16(tiff.Len()+2))
	app1.Write(tiff.Bytes())

	withExif := make([]byte, 0, len(raw)+app1.Len())
	withExif = append(withExif, raw[:2]...)
	withExif = append(withExif, app1.Bytes()...)
	withExif = append(withExif, raw[2:]...)

	if ori := readExifOrientation(withExif); ori != 6 {
		t.Fatalf("readExifOrientation = %d, want 6", ori)
	}

	out, err := OptimizeToWebP(withExif)
	if err != nil {
		t.Fatalf("OptimizeToWebP failed: %v", err)
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(out))
	if err != nil {
		t.Fatalf("DecodeConfig failed: %v", err)
	}
	if format != "webp" || cfg.Width != 600 || cfg.Height != 1200 {
		t.Fatalf("got %s %dx%d, want webp 600x1200", format, cfg.Width, cfg.Height)
	}
}
