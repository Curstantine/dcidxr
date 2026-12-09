package imaging

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/gif"
	_ "image/jpeg"
	_ "image/png"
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
	MaxDimension          = 1200
	MaxSizeBytes          = 500 * 1024
	MaxAnimatedSizeBytes  = 2 * 1024 * 1024
	SharpLimitInputPixels = 100_000_000
)

// WebPEncoder abstracts WebP encoding so pure-Go or libwebp backends can be swapped cleanly.
type WebPEncoder interface {
	EncodeStatic(img image.Image, quality float32, method int) ([]byte, error)
	EncodeAnimated(frames []image.Image, delays []time.Duration, width, height int, quality float32, loopCount uint16) ([]byte, error)
}

type pureGoWebPEncoder struct{}

func (pureGoWebPEncoder) EncodeStatic(img image.Image, quality float32, method int) ([]byte, error) {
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

func (pureGoWebPEncoder) EncodeAnimated(frames []image.Image, delays []time.Duration, width, height int, quality float32, loopCount uint16) ([]byte, error) {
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

var defaultEncoder WebPEncoder = pureGoWebPEncoder{}

func OptimizeToWebP(raw []byte) ([]byte, error) {
	return OptimizeToWebPWithEncoder(raw, defaultEncoder)
}

func OptimizeToWebPWithEncoder(raw []byte, enc WebPEncoder) ([]byte, error) {
	if len(raw) == 0 {
		return nil, errors.New("empty image buffer")
	}

	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("invalid image metadata: %w", err)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 {
		return nil, errors.New("invalid image dimensions")
	}
	if int64(cfg.Width)*int64(cfg.Height) > SharpLimitInputPixels {
		return nil, errors.New("input image exceeds pixel limit")
	}

	orientation := readExifOrientation(raw)
	isAnimated := false

	// Check animated GIF
	if format == "gif" {
		g, err := gif.DecodeAll(bytes.NewReader(raw))
		if err == nil && len(g.Image) > 1 {
			isAnimated = true
			return optimizeAnimatedGIF(g, enc)
		}
	}

	// Check animated WebP
	if format == "webp" {
		if anim, err := animation.DecodeBytes(raw); err == nil && len(anim.Frames) > 1 {
			if dec, err := animation.NewAnimDecoder(anim); err == nil {
				frames, delays, err := decodeAnimatedWebP(dec)
				if err == nil && len(frames) > 1 {
					return optimizeAnimatedFrames(frames, delays, uint16(anim.LoopCount), enc)
				}
			}
		}
	}

	needsResize := cfg.Width > MaxDimension || cfg.Height > MaxDimension
	needsRotate := orientation != 1

	if format == "webp" && !isAnimated && !needsResize && !needsRotate && len(raw) <= MaxSizeBytes {
		return raw, nil
	}

	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("failed to decode %s image: %w", format, err)
	}

	if needsRotate {
		img = applyOrientation(img, orientation)
	}

	img = resizeInside(img, MaxDimension, MaxDimension)

	out, err := enc.EncodeStatic(img, 82, 4)
	if err != nil {
		return nil, err
	}
	if len(out) > MaxSizeBytes {
		out, err = enc.EncodeStatic(img, 72, 4)
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

func decodeAnimatedWebP(dec *animation.AnimDecoder) ([]image.Image, []time.Duration, error) {
	var frames []image.Image
	var delays []time.Duration
	for dec.HasNext() {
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

func optimizeAnimatedGIF(g *gif.GIF, enc WebPEncoder) ([]byte, error) {
	bounds := g.Image[0].Bounds()
	canvas := image.NewNRGBA(image.Rect(0, 0, g.Config.Width, g.Config.Height))
	if canvas.Bounds().Empty() {
		canvas = image.NewNRGBA(bounds)
	}

	frames := make([]image.Image, 0, len(g.Image))
	delays := make([]time.Duration, 0, len(g.Image))

	for i, src := range g.Image {
		draw.Draw(canvas, src.Bounds(), src, src.Bounds().Min, draw.Over)
		snap := image.NewNRGBA(canvas.Bounds())
		copy(snap.Pix, canvas.Pix)
		frames = append(frames, snap)

		d := 100 * time.Millisecond
		if i < len(g.Delay) && g.Delay[i] > 0 {
			d = time.Duration(g.Delay[i]) * 10 * time.Millisecond
		}
		delays = append(delays, d)
	}

	loopCount := uint16(0)
	if g.LoopCount > 0 {
		loopCount = uint16(g.LoopCount)
	}
	return optimizeAnimatedFrames(frames, delays, loopCount, enc)
}

func optimizeAnimatedFrames(frames []image.Image, delays []time.Duration, loopCount uint16, enc WebPEncoder) ([]byte, error) {
	resized := make([]image.Image, len(frames))
	for i, f := range frames {
		resized[i] = resizeInside(f, MaxDimension, MaxDimension)
	}
	b := resized[0].Bounds()
	out, err := enc.EncodeAnimated(resized, delays, b.Dx(), b.Dy(), 82, loopCount)
	if err == nil && len(out) <= MaxSizeBytes {
		return out, nil
	}
	out72, err72 := enc.EncodeAnimated(resized, delays, b.Dx(), b.Dy(), 72, loopCount)
	if err72 == nil && len(out72) <= MaxAnimatedSizeBytes {
		return out72, nil
	}
	// Fallback to static first frame if animated WebP exceeds 2 MB
	return enc.EncodeStatic(resized[0], 75, 4)
}

func resizeInside(img image.Image, maxW, maxH int) image.Image {
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w <= maxW && h <= maxH {
		return img
	}

	scaleW := float64(maxW) / float64(w)
	scaleH := float64(maxH) / float64(h)
	scale := scaleW
	if scaleH < scale {
		scale = scaleH
	}
	newW := max(1, int(float64(w)*scale+0.5))
	newH := max(1, int(float64(h)*scale+0.5))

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

func applyOrientation(img image.Image, orientation int) image.Image {
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	switch orientation {
	case 2: // flip horizontal
		dst := image.NewNRGBA(image.Rect(0, 0, w, h))
		for y := range h {
			for x := range w {
				dst.Set(w-1-x, y, img.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	case 3: // rotate 180
		dst := image.NewNRGBA(image.Rect(0, 0, w, h))
		for y := range h {
			for x := range w {
				dst.Set(w-1-x, h-1-y, img.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	case 4: // flip vertical
		dst := image.NewNRGBA(image.Rect(0, 0, w, h))
		for y := range h {
			for x := range w {
				dst.Set(x, h-1-y, img.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	case 5: // transpose
		dst := image.NewNRGBA(image.Rect(0, 0, h, w))
		for y := range h {
			for x := range w {
				dst.Set(y, x, img.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	case 6: // rotate 90 CW
		dst := image.NewNRGBA(image.Rect(0, 0, h, w))
		for y := range h {
			for x := range w {
				dst.Set(h-1-y, x, img.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	case 7: // transverse
		dst := image.NewNRGBA(image.Rect(0, 0, h, w))
		for y := range h {
			for x := range w {
				dst.Set(h-1-y, w-1-x, img.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	case 8: // rotate 270 CW
		dst := image.NewNRGBA(image.Rect(0, 0, h, w))
		for y := range h {
			for x := range w {
				dst.Set(y, w-1-x, img.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	default:
		return img
	}
}
