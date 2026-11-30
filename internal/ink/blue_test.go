package ink

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"
)

func encode(t *testing.T, pixels ...color.NRGBA) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, len(pixels), 1))
	for x, p := range pixels {
		img.SetNRGBA(x, 0, p)
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestBlue(t *testing.T) {
	pad := color.NRGBA{30, 91, 216, 255}
	in := encode(t,
		color.NRGBA{0, 0, 0, 255}, color.NRGBA{20, 30, 90, 255}, color.NRGBA{0, 0, 0, 90}, color.NRGBA{60, 60, 60, 255},
		color.NRGBA{255, 255, 255, 255}, color.NRGBA{0, 0, 0, 0}, pad, color.NRGBA{200, 200, 200, 255})
	before := bytes.Clone(in)
	out, err := png.Decode(bytes.NewReader(Blue(in)))
	if err != nil {
		t.Fatal(err)
	}
	at := func(x int) color.NRGBA { return color.NRGBAModel.Convert(out.At(x, 0)).(color.NRGBA) }
	want := map[int]color.NRGBA{0: pad, 1: pad, 2: {30, 91, 216, 90}, 3: pad, 4: {255, 255, 255, 255}, 5: {}, 6: pad}
	for x, c := range want {
		if at(x) != c {
			t.Errorf("pixel %d: %v, want %v", x, at(x), c)
		}
	}
	// A soft edge stays light, only bluish.
	if c := at(7); c.B <= c.R || c.R < 120 {
		t.Errorf("edge: %v", c)
	}
	if !bytes.Equal(in, before) {
		t.Error("the stored image was changed")
	}
	// Blue already, and not a PNG: as it is.
	blue := encode(t, pad, color.NRGBA{0, 0, 0, 0})
	if !bytes.Equal(Blue(blue), blue) || string(Blue([]byte("x"))) != "x" {
		t.Error("changed what needs no change")
	}
}
