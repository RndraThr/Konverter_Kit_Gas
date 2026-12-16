package bast

import (
	"bytes"
	"image"
	"image/jpeg"
	_ "image/png" // gambar halaman hasil pindai boleh PNG
	"io"

	pdfapi "github.com/pdfcpu/pdfcpu/pkg/api"
	"golang.org/x/image/draw"
)

// scanThumbWidth: lebar thumbnail pindaian (cukup untuk kartu penerima,
// sekitar 20-40 KB per halaman).
const scanThumbWidth = 360

// scanThumbnail membuat JPG kecil satu halaman pindaian dari gambar terbesar
// di halaman itu (hasil pindai biasanya satu gambar per halaman). Nil bila
// halaman tidak berisi gambar yang bisa dibaca: browser menggambar
// halamannya sendiri.
func scanThumbnail(pagePDF []byte) []byte {
	pages, err := pdfapi.ExtractImagesRaw(bytes.NewReader(pagePDF), nil, nil)
	if err != nil {
		return nil
	}
	var best []byte
	area := 0
	for _, images := range pages {
		for _, img := range images {
			if img.IsImgMask || img.Reader == nil {
				continue
			}
			data, err := io.ReadAll(img)
			if err != nil || len(data) == 0 {
				continue
			}
			// Raw extraction leaves Width/Height empty: the image header says.
			config, _, err := image.DecodeConfig(bytes.NewReader(data))
			if err != nil || config.Width*config.Height <= area {
				continue
			}
			best, area = data, config.Width*config.Height
		}
	}
	if best == nil {
		return nil
	}
	// A scanner often stores the picture sideways and turns the page.
	if rotate := pageRotation(pagePDF); rotate != 0 {
		if best = turnedJPEG(best, rotate); best == nil {
			return nil
		}
	}
	return shrinkJPEG(best, scanThumbWidth)
}

// pageRotation: the clockwise turn (0, 90, 180, 270) a one-page PDF is shown
// with; 0 when it cannot be read.
func pageRotation(pagePDF []byte) int {
	ctx, err := pdfapi.ReadAndValidate(bytes.NewReader(pagePDF), nil)
	if err != nil {
		return 0
	}
	_, _, inherited, err := ctx.PageDict(1, false)
	if err != nil || inherited == nil {
		return 0
	}
	return ((inherited.Rotate % 360) + 360) % 360
}

// shrinkJPEG mengecilkan gambar (JPG/PNG) ke lebar width, tinggi mengikuti.
func shrinkJPEG(data []byte, width int) []byte {
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil
	}
	bounds := src.Bounds()
	if bounds.Dx() <= 0 || bounds.Dy() <= 0 {
		return nil
	}
	if bounds.Dx() < width {
		width = bounds.Dx()
	}
	height := max(1, bounds.Dy()*width/bounds.Dx())
	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.ApproxBiLinear.Scale(dst, dst.Bounds(), src, bounds, draw.Src, nil)
	var out bytes.Buffer
	if err := jpeg.Encode(&out, dst, &jpeg.Options{Quality: 72}); err != nil {
		return nil
	}
	return out.Bytes()
}
