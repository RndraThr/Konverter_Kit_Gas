package bast

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"os"
	"path/filepath"
	"strings"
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

func TestPlanFollowsBookOrderWithPerDateBlock(t *testing.T) {
	sources := []printSource{
		{Order: printSupport, Date: "2026-11-29"},
		{Order: printServis, Date: "2026-12-01"},
		{Order: printTraining100, Date: "2026-11-30"},
		{Order: printDP3, Date: "2026-12-01"},
		{Order: printGas, Date: "2026-12-01"},
		{Order: printPerorangan, Date: "2026-11-30"},
		{Order: printRakorda, Date: "2026-11-30"},
		{Order: printDP3, Date: "2026-11-30"},
		{Order: printPemeriksaan, Date: "2026-12-01"},
		{Order: printPemeriksaan, Date: "2026-12-01"},
	}
	sortPrintSources(sources)
	var order []string
	for _, source := range sources {
		order = append(order, printOrder[source.Order]+" "+source.Date[8:])
	}
	want := "Rakorda 30,BA Gas LPG 01,BA Pemeriksaan Barang 01,BA Pemeriksaan Barang 01,Servis Berkala 01," +
		"DP3 30,BA Perorangan 30,Training 100% 30,DP3 01,Dokumen Pendukung 29"
	if got := strings.Join(order, ","); got != want {
		t.Fatalf("book order\n got %s\nwant %s", got, want)
	}
	plan := planOf("Deli Serdang", sources)
	var keys []string
	for _, section := range plan.Sections {
		keys = append(keys, section.Key)
	}
	if got := strings.Join(keys, ","); got != "rakorda,gas_lpg,pemeriksaan,servis_berkala,ba_per_tanggal,dokumen_pendukung" {
		t.Fatalf("sections = %s", got)
	}
	block := plan.Sections[4]
	if !block.PerDate || len(block.Days) != 2 || len(block.Days[0].Items) != 3 || block.Days[0].Items[0].Label != "DP3" || block.Days[0].Items[0].Number != 5 {
		t.Fatalf("per-date block = %+v", block)
	}
	if pemeriksaan := plan.Sections[2]; pemeriksaan.Files != 2 || pemeriksaan.Number != 3 {
		t.Fatalf("pemeriksaan = %+v", pemeriksaan)
	}
	if last := plan.Sections[5]; last.Label != "Dokumen Pendukung" || last.Number != 8 {
		t.Fatalf("dokumen pendukung not last: %+v", last)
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

// A digital page with one wide letterhead picture (Loading Order) keeps its
// text: it is no scan.
func TestScannedPictureLeavesDigitalPages(t *testing.T) {
	var logo bytes.Buffer
	if err := jpeg.Encode(&logo, image.NewRGBA(image.Rect(0, 0, 2505, 406)), nil); err != nil {
		t.Fatal(err)
	}
	for name, draw := range map[string]func(*fpdf.Fpdf){
		"text": func(pdf *fpdf.Fpdf) {
			pdf.SetFont("Helvetica", "", 10)
			pdf.Text(10, 80, "TABUNG + ISI LPG @3KG BAJA 120 PCS")
		},
		"lines": func(pdf *fpdf.Fpdf) { pdf.Rect(10, 80, 100, 20, "F") },
	} {
		pdf := fpdf.New("P", "mm", "A4", "")
		pdf.AddPage()
		pdf.RegisterImageOptionsReader("logo", fpdf.ImageOptions{ImageType: "JPG"}, bytes.NewReader(logo.Bytes()))
		pdf.ImageOptions("logo", 100, 6, 106, 17, false, fpdf.ImageOptions{ImageType: "JPG"}, 0, "")
		draw(pdf)
		var out bytes.Buffer
		if err := pdf.Output(&out); err != nil {
			t.Fatal(err)
		}
		if scannedPicture(out.Bytes()) != nil {
			t.Errorf("%s: digital page taken for a scan", name)
		}
	}
}

// A scan stored sideways with a page rotation is printed the way it shows.
func TestScannedPictureFollowsPageRotation(t *testing.T) {
	// Red top left corner on a landscape picture.
	img := image.NewRGBA(image.Rect(0, 0, 2340, 1654))
	for y := 0; y < 1654; y++ {
		for x := 0; x < 2340; x++ {
			c := color.RGBA{255, 255, 255, 255}
			if x < 600 && y < 600 {
				c = color.RGBA{255, 0, 0, 255}
			}
			img.SetRGBA(x, y, c)
		}
	}
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, img, nil); err != nil {
		t.Fatal(err)
	}
	pdf := fpdf.New("L", "mm", "A4", "")
	pdf.AddPage()
	pdf.RegisterImageOptionsReader("scan", fpdf.ImageOptions{ImageType: "JPG"}, &photo)
	pdf.ImageOptions("scan", 0, 0, 297, 210, false, fpdf.ImageOptions{ImageType: "JPG"}, 0, "")
	var plain bytes.Buffer
	if err := pdf.Output(&plain); err != nil {
		t.Fatal(err)
	}
	for rotate, want := range map[int]struct{ right, bottom, portrait bool }{
		90: {right: true, portrait: true}, 180: {right: true, bottom: true}, 270: {bottom: true, portrait: true},
	} {
		var turned bytes.Buffer
		if err := pdfapi.Rotate(bytes.NewReader(plain.Bytes()), &turned, rotate, nil, nil); err != nil {
			t.Fatal(err)
		}
		got, _, err := image.Decode(bytes.NewReader(scannedPicture(turned.Bytes())))
		if err != nil {
			t.Fatalf("%d: %v", rotate, err)
		}
		b := got.Bounds()
		if (b.Dy() > b.Dx()) != want.portrait {
			t.Errorf("%d: size %v", rotate, b)
		}
		x, y := 50, 50
		if want.right {
			x = b.Dx() - 50
		}
		if want.bottom {
			y = b.Dy() - 50
		}
		if r, g, _, _ := got.At(x, y).RGBA(); r < 0xC000 || g > 0x4000 {
			t.Errorf("%d: red corner not at %d,%d", rotate, x, y)
		}
	}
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
	book.baCover("DP3", sectionDates([]printSource{{Order: printDP3, Date: "2026-11-30"}, {Order: printDP3, Date: "2026-12-02"}}, printDP3), 5)
	book.dateCover("2026-11-30")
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

func TestPrintCoversFollowSections(t *testing.T) {
	service := &PrintService{jobs: map[string]*PrintJob{}}
	ctxData := DP3Context{RegencyName: "Deli Serdang", FiscalYear: 2026, ProgramType: "farmer"}
	sources := []printSource{
		{Order: printRakorda, Date: "2026-11-30", StorageKey: "never-opened"},
		{Order: printGas, Date: "2026-11-30", StorageKey: "never-opened"},
		{Order: printGas, Date: "2026-12-01", StorageKey: "never-opened"},
		{Order: printDP3, Date: "2026-11-30", StorageKey: "never-opened"},
		{Order: printRekap, Date: "2026-11-30", StorageKey: "never-opened"},
		{Order: printDP3, Date: "2026-12-01", StorageKey: "never-opened"},
	}
	numbers := sectionNumbers(sources)
	oneDate := sources[3:5]
	cases := []struct {
		name      string
		part      string
		selection printSelection
		used      []printSource
		want      int
	}{
		// kabupaten + Rakorda + Gas (one bundle) + date 30 (date, DP3, Rekap) + date 01 (date, DP3)
		{"whole", PrintCovers, printSelection{section: -1, numbers: numbers}, sources, 1 + 1 + 1 + 3 + 2},
		{"regency", PrintRegency, printSelection{section: -1, numbers: numbers}, nil, 1},
		{"one date", PrintCovers, printSelection{section: printDP3, date: "2026-11-30", numbers: numbers}, oneDate, 3},
		{"gas section", PrintCovers, printSelection{section: printGas, numbers: numbers}, sources[1:3], 1},
	}
	for _, c := range cases {
		job := &PrintJob{part: c.part}
		out, err := service.write(context.Background(), job, ctxData, c.selection, c.used)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		count, err := pdfapi.PageCountFile(out)
		if err != nil || count != c.want {
			t.Fatalf("%s pages = %d, %v; want %d", c.name, count, err, c.want)
		}
		_ = os.RemoveAll(filepath.Dir(out))
	}
}

func TestPrintCopyStampsEveryCover(t *testing.T) {
	dir := t.TempDir()
	for _, copy := range []bool{false, true} {
		book := newPrintBook(dir, DP3Context{RegencyName: "Deli Serdang", FiscalYear: 2026, ProgramType: "farmer"})
		book.copy = copy
		book.regencyCover()
		book.baCover("Rakorda", "", 1)
		book.dateCover("2026-11-30")
		want := 0
		if copy {
			want = 3
		}
		if book.stamped != want {
			t.Fatalf("copy=%v stamped %d covers, want %d", copy, book.stamped, want)
		}
		out := filepath.Join(dir, fmt.Sprintf("cetak-%v.pdf", copy))
		if err := book.finish(out); err != nil {
			t.Fatal(err)
		}
		if keep := os.Getenv("PRINTBOOK_COPY_OUT"); keep != "" && copy {
			data, _ := os.ReadFile(out)
			_ = os.WriteFile(keep, data, 0o600)
		}
	}
}
