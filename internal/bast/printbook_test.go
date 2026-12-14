package bast

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"os"
	"path/filepath"
	"testing"

	"github.com/go-pdf/fpdf"
	pdfapi "github.com/pdfcpu/pdfcpu/pkg/api"
)

func TestRegencyTitleSpellsKabupatenOnce(t *testing.T) {
	for name, want := range map[string]string{"KAB. DELI SERDANG": "KABUPATEN DELI SERDANG", "Wonogiri": "KABUPATEN WONOGIRI", "Kota Langsa": "KOTA LANGSA"} {
		if got := regencyTitle(name); got != want {
			t.Errorf("regencyTitle(%q) = %q, want %q", name, got, want)
		}
	}
}

func TestPlanFollowsPrintOrderPerDate(t *testing.T) {
	sources := []printSource{
		{Order: printRakorda, Date: "2026-11-30"},
		{Order: printGas, Date: "2026-11-30"},
		{Order: printPemeriksaan, Date: "2026-12-01"},
		{Order: printPemeriksaan, Date: "2026-12-01"},
	}
	plan := planOf("Deli Serdang", sources)
	if len(plan.Days) != 2 || plan.Days[0].Items[0].Label != "Rakorda" || plan.Days[0].Items[1].Label != "BA Gas LPG" {
		t.Fatalf("plan = %+v", plan)
	}
	if got := plan.Days[1].Items; len(got) != 1 || got[0].Files != 2 {
		t.Fatalf("pemeriksaan forms not grouped: %+v", got)
	}
}

// scanPagePDF is a one-page PDF holding one large photo, like a scanner makes.
func scanPagePDF(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y += 7 {
		for x := 0; x < width; x++ {
			img.Set(x, y, color.RGBA{uint8(x), uint8(y), 90, 255})
		}
	}
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	pdf := fpdf.New("P", "mm", "A4", "")
	pdf.AddPage()
	pdf.RegisterImageOptionsReader("scan", fpdf.ImageOptions{ImageType: "JPG"}, &photo)
	pdf.ImageOptions("scan", 0, 0, 210, 297, false, fpdf.ImageOptions{ImageType: "JPG"}, 0, "")
	var out bytes.Buffer
	if err := pdf.Output(&out); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestPrintBookAddsCoversAndShrinksScans(t *testing.T) {
	dir := t.TempDir()
	scan := scanPagePDF(t, 2480, 3508)
	if picture := scannedPicture(scan); picture == nil {
		t.Fatal("scan page not recognised as one picture")
	}
	source := filepath.Join(dir, "sumber.pdf")
	if err := os.WriteFile(source, scan, 0o600); err != nil {
		t.Fatal(err)
	}
	book := newPrintBook(dir, DP3Context{RegencyName: "Deli Serdang", FiscalYear: 2026, ProgramType: "farmer"})
	book.regencyCover()
	book.dateCover("2026-11-30")
	book.baCover("BA Gas LPG", "2026-11-30", 13)
	if err := book.scannedPDF(source); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(dir, "cetak.pdf")
	if err := book.finish(out); err != nil {
		t.Fatal(err)
	}
	count, err := pdfapi.PageCountFile(out)
	if err != nil || count != 4 {
		t.Fatalf("pages = %d, %v; want 4", count, err)
	}
	info, _ := os.Stat(out)
	if info.Size() >= int64(len(scan))+200_000 {
		t.Fatalf("book is %d bytes, scan alone %d: scan not shrunk", info.Size(), len(scan))
	}
	if keep := os.Getenv("PRINTBOOK_OUT"); keep != "" {
		data, _ := os.ReadFile(out)
		_ = os.WriteFile(keep, data, 0o600)
	}
}

func TestPrintCoversOnlyHasNoContent(t *testing.T) {
	service := &PrintService{jobs: map[string]*PrintJob{}}
	ctxData := DP3Context{RegencyName: "Deli Serdang", FiscalYear: 2026, ProgramType: "farmer"}
	sources := []printSource{
		{Order: printRakorda, Date: "2026-11-30", StorageKey: "never-opened"},
		{Order: printGas, Date: "2026-11-30", StorageKey: "never-opened"},
		{Order: printGas, Date: "2026-12-01", StorageKey: "never-opened"},
	}
	for part, want := range map[string]int{PrintCovers: 1 + 2 + 3, PrintRegency: 1} {
		job := &PrintJob{part: part}
		used := sources
		if part == PrintRegency {
			used = nil
		}
		out, err := service.write(context.Background(), job, ctxData, AllDates, used)
		if err != nil {
			t.Fatalf("%s: %v", part, err)
		}
		count, err := pdfapi.PageCountFile(out)
		if err != nil || count != want {
			t.Fatalf("%s pages = %d, %v; want %d", part, count, err, want)
		}
		_ = os.RemoveAll(filepath.Dir(out))
	}
}
