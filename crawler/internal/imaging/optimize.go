package imaging

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/gif"
	_ "image/jpeg"
	_ "image/png"
	"math"
	"strings"
	"time"

	"github.com/deepteams/webp"
	"github.com/deepteams/webp/animation"
	_ "github.com/gen2brain/avif"
	"github.com/rwcarlsen/goexif/exif"
	_ "golang.org/x/image/bmp"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/tiff"
)

const (
	maxDimension         = 1200
	maxSizeBytes         = 500 * 1024
	maxAnimatedSizeBytes = 2 * 1024 * 1024
	maxInputPixels       = 100_000_000
	maxAnimFrames        = 300
	maxAnimTotalPixels   = 120_000_000
)

func encodeStaticWebP(img image.Image, quality float32, method int) ([]byte, error) {
	var buf bytes.Buffer
	err := webp.Encode(&buf, img, &webp.EncoderOptions{
		Quality: quality,
		Method:  method,
	})
	if err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func encodeAnimatedWebP(frames []image.Image, delays []time.Duration, width, height int, quality float32, loopCount uint16) ([]byte, error) {
	var buf bytes.Buffer
	enc := animation.NewEncoder(&buf, width, height, &animation.EncodeOptions{
		Quality:   int(quality),
		LoopCount: int(loopCount),
	})
	for i, frame := range frames {
		d := 100 * time.Millisecond
		if i < len(delays) && delays[i] > 0 {
			d = delays[i]
		}
		if err := enc.AddFrame(frame, d); err != nil {
			_ = enc.Close()
			return nil, err
		}
	}
	if err := enc.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func OptimizeToWebP(raw []byte) ([]byte, error) {
	if len(raw) == 0 {
		return nil, errors.New("empty image buffer")
	}

	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil && bytes.HasPrefix(raw, pngSignature) && strings.Contains(err.Error(), "invalid checksum") {
		if sanitized, ok := stripBadCRCAncillaryPNGChunks(raw); ok {
			raw = sanitized
			cfg, format, err = image.DecodeConfig(bytes.NewReader(raw))
		}
	}
	if err != nil {
		return nil, fmt.Errorf("invalid image metadata: %w", err)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 {
		return nil, errors.New("invalid image dimensions")
	}
	if int64(cfg.Width)*int64(cfg.Height) > maxInputPixels {
		return nil, errors.New("input image exceeds pixel limit")
	}

	orientation := 1
	if format == "jpeg" || format == "tiff" {
		orientation = readExifOrientation(raw)
	}

	// Check animated GIF
	if format == "gif" {
		g, err := gif.DecodeAll(bytes.NewReader(raw))
		if err == nil && len(g.Image) > 1 {
			return optimizeAnimatedGIF(g)
		}
	}

	// Check animated WebP (fast RIFF VP8X animation flag check before decoding)
	if format == "webp" && isAnimatedWebP(raw) {
		if anim, err := animation.DecodeBytes(raw); err == nil && len(anim.Frames) > 1 {
			if len(anim.Frames) > maxAnimFrames {
				return nil, fmt.Errorf("animated WebP exceeds frame limit (%d > %d)", len(anim.Frames), maxAnimFrames)
			}
			if int64(cfg.Width)*int64(cfg.Height)*int64(len(anim.Frames)) > maxAnimTotalPixels {
				return nil, errors.New("animated WebP exceeds total pixel limit")
			}
			if dec, err := animation.NewAnimDecoder(anim); err == nil {
				frames, delays, err := decodeAnimatedWebP(dec, cfg.Width, cfg.Height)
				if err != nil {
					return nil, err
				}
				if len(frames) > 1 {
					return optimizeAnimatedFrames(frames, delays, clampLoopCount(anim.LoopCount))
				}
			}
		}
	}

	needsResize := cfg.Width > maxDimension || cfg.Height > maxDimension
	needsRotate := orientation != 1

	if format == "webp" && !needsResize && !needsRotate && len(raw) <= maxSizeBytes {
		return raw, nil
	}

	img, err := decodeImageWithRecovery(raw, format)
	if err != nil {
		return nil, fmt.Errorf("failed to decode %s image: %w", format, err)
	}

	maxW, maxH := maxDimension, maxDimension
	if orientation >= 5 && orientation <= 8 {
		maxW, maxH = maxH, maxW
	}
	img = resizeInside(img, maxW, maxH)

	if needsRotate {
		img = applyOrientation(img, orientation)
	}

	out, err := encodeStaticWebP(img, 82, 4)
	if err != nil {
		return nil, err
	}
	if len(out) > maxSizeBytes {
		out, err = encodeStaticWebP(img, 72, 4)
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

func clampLoopCount(n int) uint16 {
	if n <= 0 {
		return 0
	}
	if n > math.MaxUint16 {
		return math.MaxUint16
	}
	return uint16(n)
}

func isAnimatedWebP(raw []byte) bool {
	if len(raw) < 21 {
		return false
	}
	if string(raw[0:4]) != "RIFF" || string(raw[8:12]) != "WEBP" || string(raw[12:16]) != "VP8X" {
		return false
	}
	if binary.LittleEndian.Uint32(raw[16:20]) < 10 {
		return false
	}
	return raw[20]&0x02 != 0
}

func decodeAnimatedWebP(dec *animation.AnimDecoder, width, height int) ([]image.Image, []time.Duration, error) {
	var frames []image.Image
	var delays []time.Duration
	framePixels := int64(width) * int64(height)
	var totalPixels int64
	for dec.HasNext() {
		if len(frames) >= maxAnimFrames {
			return nil, nil, fmt.Errorf("animated WebP exceeds frame limit (%d)", maxAnimFrames)
		}
		totalPixels += framePixels
		if totalPixels > maxAnimTotalPixels {
			return nil, nil, errors.New("animated WebP exceeds total pixel limit")
		}
		frame, delay, err := dec.NextFrame()
		if err != nil {
			return nil, nil, err
		}
		snap := image.NewNRGBA(frame.Bounds())
		copy(snap.Pix, frame.Pix)
		frames = append(frames, snap)
		delays = append(delays, delay)
	}
	return frames, delays, nil
}

func gifBackgroundColor(g *gif.GIF, frame *image.Paletted) color.Color {
	pal, ok := g.Config.ColorModel.(color.Palette)
	if !ok || int(g.BackgroundIndex) >= len(pal) {
		return image.Transparent
	}
	bg := pal[g.BackgroundIndex]
	if _, _, _, a := bg.RGBA(); a == 0 {
		return image.Transparent
	}
	// If the frame's palette marks BackgroundIndex as transparent (GIF89a GCE),
	// clear to transparent rather than filling with an opaque global table entry.
	if int(g.BackgroundIndex) < len(frame.Palette) {
		if _, _, _, fa := frame.Palette[g.BackgroundIndex].RGBA(); fa == 0 {
			return image.Transparent
		}
	}
	return bg
}

func composeGIFFrames(g *gif.GIF) ([]image.Image, []time.Duration, error) {
	if len(g.Image) == 0 {
		return nil, nil, errors.New("empty animated GIF")
	}
	if len(g.Image) > maxAnimFrames {
		return nil, nil, fmt.Errorf("animated GIF exceeds frame limit (%d > %d)", len(g.Image), maxAnimFrames)
	}

	bounds := image.Rect(0, 0, g.Config.Width, g.Config.Height)
	if bounds.Empty() {
		bounds = g.Image[0].Bounds()
	}
	if int64(bounds.Dx())*int64(bounds.Dy())*int64(len(g.Image)) > maxAnimTotalPixels {
		return nil, nil, errors.New("animated GIF exceeds total pixel limit")
	}

	canvas := image.NewNRGBA(bounds)
	frames := make([]image.Image, 0, len(g.Image))
	delays := make([]time.Duration, 0, len(g.Image))

	for i, src := range g.Image {
		var disposal byte
		if i < len(g.Disposal) {
			disposal = g.Disposal[i]
		}

		var prev *image.NRGBA
		if disposal == gif.DisposalPrevious {
			prev = image.NewNRGBA(canvas.Bounds())
			copy(prev.Pix, canvas.Pix)
		}

		rect := src.Bounds().Intersect(canvas.Bounds())
		if !rect.Empty() {
			draw.Draw(canvas, rect, src, rect.Min, draw.Over)
		}
		snap := image.NewNRGBA(canvas.Bounds())
		copy(snap.Pix, canvas.Pix)
		frames = append(frames, snap)

		d := 100 * time.Millisecond
		if i < len(g.Delay) && g.Delay[i] > 0 {
			d = time.Duration(g.Delay[i]) * 10 * time.Millisecond
		}
		delays = append(delays, d)

		switch disposal {
		case gif.DisposalBackground:
			if !rect.Empty() {
				bg := gifBackgroundColor(g, src)
				draw.Draw(canvas, rect, image.NewUniform(bg), image.Point{}, draw.Src)
			}
		case gif.DisposalPrevious:
			copy(canvas.Pix, prev.Pix)
		}
	}

	return frames, delays, nil
}

func optimizeAnimatedGIF(g *gif.GIF) ([]byte, error) {
	frames, delays, err := composeGIFFrames(g)
	if err != nil {
		return nil, err
	}
	return optimizeAnimatedFrames(frames, delays, clampLoopCount(g.LoopCount))
}

func optimizeAnimatedFrames(frames []image.Image, delays []time.Duration, loopCount uint16) ([]byte, error) {
	for i, f := range frames {
		frames[i] = resizeInside(f, maxDimension, maxDimension)
	}
	b := frames[0].Bounds()
	out, err := encodeAnimatedWebP(frames, delays, b.Dx(), b.Dy(), 82, loopCount)
	if err == nil && len(out) <= maxAnimatedSizeBytes {
		return out, nil
	}
	out72, err72 := encodeAnimatedWebP(frames, delays, b.Dx(), b.Dy(), 72, loopCount)
	if err72 == nil && len(out72) <= maxAnimatedSizeBytes {
		return out72, nil
	}
	// Fallback to static first frame if animated WebP exceeds 2 MB
	return encodeStaticWebP(frames[0], 75, 4)
}

func resizeInside(img image.Image, maxW, maxH int) image.Image {
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w <= maxW && h <= maxH {
		return img
	}

	scale := min(float64(maxW)/float64(w), float64(maxH)/float64(h))
	newW := max(1, int(math.Round(float64(w)*scale)))
	newH := max(1, int(math.Round(float64(h)*scale)))

	dst := image.NewNRGBA(image.Rect(0, 0, newW, newH))
	draw.CatmullRom.Scale(dst, dst.Bounds(), img, b, draw.Over, nil)
	return dst
}

func readExifOrientation(raw []byte) int {
	x, err := exif.Decode(bytes.NewReader(raw))
	if err != nil {
		return 1
	}
	tag, err := x.Get(exif.Orientation)
	if err != nil {
		return 1
	}
	val, err := tag.Int(0)
	if err != nil || val < 1 || val > 8 {
		return 1
	}
	return val
}

func transformImage(img image.Image, dstW, dstH int, mapCoord func(x, y int) (int, int)) *image.NRGBA {
	b := img.Bounds()
	dst := image.NewNRGBA(image.Rect(0, 0, dstW, dstH))
	for y := range b.Dy() {
		for x := range b.Dx() {
			dx, dy := mapCoord(x, y)
			dst.Set(dx, dy, img.At(b.Min.X+x, b.Min.Y+y))
		}
	}
	return dst
}

func applyOrientation(img image.Image, orientation int) image.Image {
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	switch orientation {
	case 2: // flip horizontal
		return transformImage(img, w, h, func(x, y int) (int, int) { return w - 1 - x, y })
	case 3: // rotate 180
		return transformImage(img, w, h, func(x, y int) (int, int) { return w - 1 - x, h - 1 - y })
	case 4: // flip vertical
		return transformImage(img, w, h, func(x, y int) (int, int) { return x, h - 1 - y })
	case 5: // transpose
		return transformImage(img, h, w, func(x, y int) (int, int) { return y, x })
	case 6: // rotate 90 CW
		return transformImage(img, h, w, func(x, y int) (int, int) { return h - 1 - y, x })
	case 7: // transverse
		return transformImage(img, h, w, func(x, y int) (int, int) { return h - 1 - y, w - 1 - x })
	case 8: // rotate 270 CW
		return transformImage(img, h, w, func(x, y int) (int, int) { return y, w - 1 - x })
	default:
		return img
	}
}

var (
	pngSignature   = []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	adobeAPP14CMYK = []byte{
		0xFF, 0xEE, // APP14 marker
		0x00, 0x0E, // length = 14 (2-byte length + 12-byte payload)
		'A', 'd', 'o', 'b', 'e',
		0x00, 0x64, // version 100
		0x00, 0x00, // flags0
		0x00, 0x00, // flags1
		0x00, // transform = 0 (CMYK / Unknown)
	}
)

func decodeImageWithRecovery(raw []byte, format string) (image.Image, error) {
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err == nil {
		return img, nil
	}
	if format == "png" && strings.Contains(err.Error(), "invalid checksum") {
		if sanitized, ok := stripBadCRCAncillaryPNGChunks(raw); ok {
			if img2, _, err2 := image.Decode(bytes.NewReader(sanitized)); err2 == nil {
				return img2, nil
			}
		}
	}
	if format == "jpeg" && strings.Contains(err.Error(), "4-component JPEG doesn't have Adobe APP14 metadata") {
		if patched, ok := injectAdobeAPP14CMYK(raw); ok {
			if img2, _, err2 := image.Decode(bytes.NewReader(patched)); err2 == nil {
				return img2, nil
			}
		}
	}
	return nil, err
}

// stripBadCRCAncillaryPNGChunks drops ancillary PNG chunks (lowercase first byte) whose
// CRC-32 does not match, so Go's image/png can decode otherwise intact files (e.g. GIMP iCCP).
// Critical chunks with bad CRCs abort recovery and return ok=false.
func stripBadCRCAncillaryPNGChunks(raw []byte) ([]byte, bool) {
	if !bytes.HasPrefix(raw, pngSignature) {
		return nil, false
	}
	out := make([]byte, 0, len(raw))
	out = append(out, pngSignature...)

	pos := len(pngSignature)
	modified := false
	for pos+12 <= len(raw) {
		chunkLen := binary.BigEndian.Uint32(raw[pos : pos+4])
		chunkEnd := uint64(pos) + 12 + uint64(chunkLen)
		if chunkEnd > uint64(len(raw)) {
			return nil, false
		}
		end := int(chunkEnd)
		chunkType := raw[pos+4 : pos+8]
		storedCRC := binary.BigEndian.Uint32(raw[end-4 : end])
		calcCRC := crc32.ChecksumIEEE(raw[pos+4 : end-4])
		if storedCRC != calcCRC {
			if chunkType[0]&0x20 == 0 {
				return nil, false
			}
			modified = true
		} else {
			out = append(out, raw[pos:end]...)
		}
		pos = end
		if string(chunkType) == "IEND" {
			break
		}
	}
	if !modified {
		return nil, false
	}
	return out, true
}

// injectAdobeAPP14CMYK prepends a synthetic Adobe APP14 marker (transform=0) after SOI
// for 4-component JPEGs whose SOF components are explicitly labeled 'C','M','Y','K' and
// that lack an Adobe APP14 marker.
func injectAdobeAPP14CMYK(raw []byte) ([]byte, bool) {
	if len(raw) < 2 || raw[0] != 0xFF || raw[1] != 0xD8 {
		return nil, false
	}
	pos := 2
	isCMYK := false
	for pos < len(raw) {
		if raw[pos] != 0xFF {
			break
		}
		for pos < len(raw) && raw[pos] == 0xFF {
			pos++
		}
		if pos >= len(raw) {
			break
		}
		marker := raw[pos]
		pos++
		if marker == 0x00 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD8) {
			continue
		}
		if marker == 0xDA || marker == 0xD9 {
			break
		}
		if pos+2 > len(raw) {
			break
		}
		segLen := int(binary.BigEndian.Uint16(raw[pos : pos+2]))
		if segLen < 2 || pos+segLen > len(raw) {
			break
		}
		payload := raw[pos+2 : pos+segLen]
		if marker == 0xEE && len(payload) >= 12 && string(payload[:5]) == "Adobe" {
			return nil, false
		}
		if marker == 0xC0 || marker == 0xC1 || marker == 0xC2 {
			if len(payload) >= 6+4*3 && payload[5] == 4 &&
				payload[6] == 'C' && payload[9] == 'M' && payload[12] == 'Y' && payload[15] == 'K' {
				isCMYK = true
			}
		}
		pos += segLen
	}
	if !isCMYK {
		return nil, false
	}
	out := make([]byte, 0, len(raw)+len(adobeAPP14CMYK))
	out = append(out, raw[:2]...)
	out = append(out, adobeAPP14CMYK...)
	out = append(out, raw[2:]...)
	return out, true
}
