package pertamina

import (
	"testing"
	"time"
)

func TestNormalizeRegionName(t *testing.T) {
	cases := map[string]string{
		"KAB. BIREUEN":           "KAB. BIREUEN",
		"Kab. Bireuen":           "KAB. BIREUEN",
		"  Kab.  Tanah   Datar ": "KAB. TANAH DATAR",
		"Kabupaten Kampar":       "KAB. KAMPAR",
		"Kab Siak":               "KAB. SIAK",
		"Kab.Siak":               "KAB. SIAK",
		"Kota Padang Panjang":    "KOTA PADANG PANJANG",
		"KOTA LANGSA":            "KOTA LANGSA",
	}
	for input, want := range cases {
		if got := NormalizeRegionName(input); got != want {
			t.Errorf("NormalizeRegionName(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestDateSerial(t *testing.T) {
	date := time.Date(2026, time.December, 5, 15, 4, 0, 0, time.FixedZone("WIB", 7*3600))
	// 2026-12-05 is serial 46361 in Google Sheets / Excel.
	if got := DateSerial(date); got != 46361 {
		t.Fatalf("DateSerial = %v, want 46361", got)
	}
	back := DateFromSerial(46361)
	if back.Format("2006-01-02") != "2026-12-05" {
		t.Fatalf("DateFromSerial = %v", back)
	}
}

func TestParseDriveFolderID(t *testing.T) {
	cases := map[string]string{
		`=HYPERLINK("https://drive.google.com/drive/folders/1EpA7e4F6YVwuh_1JfE4b3OGzmiyJ0jsn","A. Pengiriman · Kab. Bireuen")`: "1EpA7e4F6YVwuh_1JfE4b3OGzmiyJ0jsn",
		"https://drive.google.com/drive/u/0/folders/1O9HlkTvEbTCFqZBe5EhH6bDZrr9VQpld?usp=sharing":                              "1O9HlkTvEbTCFqZBe5EhH6bDZrr9VQpld",
		"https://drive.google.com/open?id=1O9HlkTvEbTCFqZBe5EhH6bDZrr9VQpld":                                                    "1O9HlkTvEbTCFqZBe5EhH6bDZrr9VQpld",
		"1O9HlkTvEbTCFqZBe5EhH6bDZrr9VQpld": "1O9HlkTvEbTCFqZBe5EhH6bDZrr9VQpld",
		"A. Pengiriman":                     "",
		"":                                  "",
	}
	for input, want := range cases {
		if got := ParseDriveFolderID(input); got != want {
			t.Errorf("ParseDriveFolderID(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestParseSpreadsheetID(t *testing.T) {
	url := "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit#gid=0"
	if got := ParseSpreadsheetID(url); got != "1AbCdEfGhIjKlMnOpQrStUvWxYz012345" {
		t.Fatalf("ParseSpreadsheetID(url) = %q", got)
	}
	if got := ParseSpreadsheetID("bukan link"); got != "" {
		t.Fatalf("ParseSpreadsheetID(text) = %q", got)
	}
}

func TestFileBaseName(t *testing.T) {
	date := time.Date(2026, time.December, 5, 0, 0, 0, 0, time.UTC)
	cases := map[string]string{
		"Kab. Bireuen":        "Bireuen_SuratJalan_T1_2026-12-05",
		"Kab. Tanah Datar":    "TanahDatar_SuratJalan_T1_2026-12-05",
		"Kota Padang Panjang": "KotaPadangPanjang_SuratJalan_T1_2026-12-05",
	}
	for region, want := range cases {
		if got := FileBaseName(region, "SuratJalan", 1, date); got != want {
			t.Errorf("FileBaseName(%q) = %q, want %q", region, got, want)
		}
	}
}

func TestLayouts(t *testing.T) {
	pengiriman, _ := LayoutFor(ReportPengiriman)
	if pengiriman.blockEndColumn() != "K" {
		t.Fatalf("pengiriman block ends at %s, want K", pengiriman.blockEndColumn())
	}
	if col, _ := pengiriman.columnOf(fieldPhoto2); col != "I" {
		t.Fatalf("pengiriman photo 2 column = %s, want I", col)
	}
	sosialisasi, _ := LayoutFor(ReportSosialisasi)
	if sosialisasi.blockEndColumn() != "J" {
		t.Fatalf("sosialisasi block ends at %s, want J", sosialisasi.blockEndColumn())
	}
	if col, _ := sosialisasi.columnOf(fieldQuantity); col != "F" {
		t.Fatalf("sosialisasi quantity column = %s, want F", col)
	}
	if _, ok := sosialisasi.columnOf(fieldDocument); ok {
		t.Fatal("sosialisasi has no document number column")
	}
	distribusi, _ := LayoutFor(ReportPendistribusian)
	if col, _ := distribusi.columnOf(fieldDocument); col != "F" {
		t.Fatalf("pendistribusian BAST column = %s, want F", col)
	}
}

func TestSortRows(t *testing.T) {
	rows := []ReportRow{{ID: "a", RegencyName: "KAB. TEGAL", EventDate: "2026-11-25"}, {ID: "b", RegencyName: "KAB. BLORA", EventDate: "2026-12-01"}, {ID: "c", RegencyName: "KAB. BLORA", EventDate: "2026-11-20"}}
	sortRows(rows, "")
	if rows[0].ID != "c" || rows[1].ID != "a" || rows[2].ID != "b" {
		t.Fatalf("by date = %v", rows)
	}
	sortRows(rows, "regency")
	if rows[0].ID != "c" || rows[1].ID != "b" || rows[2].ID != "a" {
		t.Fatalf("by regency = %v", rows)
	}
}
