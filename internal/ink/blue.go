// Package ink shows every signature in blue. The stored images are never
// changed: they are recoloured when a document is drawn or an image is served.
package ink

import (
	"bytes"
	"crypto/sha256"
	"image"
	"image/color"
	"image/png"
	"sync"
)

// The ink of the signature pads (#1e5bd8).
const inkR, inkG, inkB = 30, 91, 216

// Darkness up to here is plain ink; from here to white it fades (the soft
// edges of a scanned signature).
const fadeFrom = 0.35

const maxCached = 2000

var (
	mu    sync.Mutex
	cache = map[[sha256.Size]byte][]byte{}
)

// Blue returns the signature PNG with its strokes in blue ink: shape, size and
// transparency stay. What is blue already, or cannot be read, comes back as it
// is.
func Blue(data []byte) []byte {
	key := sha256.Sum256(data)
	mu.Lock()
	done, ok := cache[key]
	mu.Unlock()
	if ok {
		return done
	}
	out := recolour(data)
	mu.Lock()
	if len(cache) >= maxCached {
		clear(cache)
	}
	cache[key] = out
	mu.Unlock()
	return out
}

func recolour(data []byte) []byte {
	src, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return data
	}
	b := src.Bounds()
	dst := image.NewNRGBA(b)
	changed := false
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			c := color.NRGBAModel.Convert(src.At(x, y)).(color.NRGBA)
			next := c
			if c.A > 0 {
				next = inked(c)
			}
			changed = changed || next != c
			dst.SetNRGBA(x, y, next)
		}
	}
	if !changed {
		return data
	}
	var buf bytes.Buffer
	if png.Encode(&buf, dst) != nil {
		return data
	}
	return buf.Bytes()
}

func inked(c color.NRGBA) color.NRGBA {
	light := (0.299*float64(c.R) + 0.587*float64(c.G) + 0.114*float64(c.B)) / 255
	// Blue ink already, whatever its shade near the pad's.
	if near(c.R, inkR) && near(c.G, inkG) && near(c.B, inkB) {
		return c
	}
	fade := min(max((light-fadeFrom)/(1-fadeFrom), 0), 1)
	mix := func(v float64) uint8 { return uint8(v + (255-v)*fade + 0.5) }
	return color.NRGBA{R: mix(inkR), G: mix(inkG), B: mix(inkB), A: c.A}
}

func near(a uint8, b int) bool {
	d := int(a) - b
	return d > -12 && d < 12
}
