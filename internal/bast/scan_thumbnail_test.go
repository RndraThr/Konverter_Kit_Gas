package bast

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"io"
	"testing"

	pdfapi "github.com/pdfcpu/pdfcpu/pkg/api"
)

// scannedPage: a PDF page holding one scanned JPEG, as a scanner app makes it.
func scannedPage(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.Set(x, y, color.RGBA{uint8(x), uint8(y), 200, 255})
		}
	}
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, img, nil); err != nil {
		t.Fatal(err)
	}
	var pdf bytes.Buffer
	if err := pdfapi.ImportImages(nil, &pdf, []io.Reader{&photo}, nil, nil); err != nil {
		t.Fatal(err)
	}
	return pdf.Bytes()
}

func TestScanThumbnailIsASmallJPEGOfTheScannedImage(t *testing.T) {
	thumb := scanThumbnail(scannedPage(t, 1240, 1754))
	if thumb == nil {
		t.Fatal("no thumbnail")
	}
	img, format, err := image.Decode(bytes.NewReader(thumb))
	if err != nil || format != "jpeg" {
		t.Fatalf("format=%s err=%v", format, err)
	}
	if got := img.Bounds(); got.Dx() != scanThumbWidth || got.Dy() != 1754*scanThumbWidth/1240 {
		t.Fatalf("size %v", got)
	}
	if len(thumb) > 60<<10 {
		t.Fatalf("thumbnail %d bytes, want a small one", len(thumb))
	}
}

func TestScanThumbnailKeepsSmallImagesAndSkipsUnreadablePages(t *testing.T) {
	if img, _, err := image.Decode(bytes.NewReader(scanThumbnail(scannedPage(t, 200, 300)))); err != nil || img.Bounds().Dx() != 200 {
		t.Fatalf("small image: err=%v", err)
	}
	if scanThumbnail([]byte("not a pdf")) != nil {
		t.Fatal("thumbnail from a broken page")
	}
}

func TestScanThumbnailFollowsThePageRotation(t *testing.T) {
	var turned bytes.Buffer
	if err := pdfapi.Rotate(bytes.NewReader(scannedPage(t, 1754, 1240)), &turned, 90, nil, nil); err != nil {
		t.Fatal(err)
	}
	img, _, err := image.Decode(bytes.NewReader(scanThumbnail(turned.Bytes())))
	if err != nil {
		t.Fatal(err)
	}
	if got := img.Bounds(); got.Dx() != scanThumbWidth || got.Dy() <= got.Dx() {
		t.Fatalf("size %v, want an upright page", got)
	}
}
