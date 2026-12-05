package pertamina

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestBuildRowRequestsPengiriman(t *testing.T) {
	layout, _ := LayoutFor(ReportPengiriman)
	requests := buildRowRequests(0, layout, 7, rowValues{
		RegionName: "Kab. Bireuen", Date: time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC), Document: "SJ/LPG-KNV/XII/001",
		Quantity: intPtr(117), Photo1Link: "https://drive.google.com/file/d/A/view", Photo2Link: "https://drive.google.com/drive/folders/B",
		Reporter: "Andi (Konsultan)",
	})
	if len(requests) != 2 {
		t.Fatalf("requests = %d", len(requests))
	}
	a := requests[0].UpdateCells
	if a.Range.StartRowIndex != 6 || a.Range.EndRowIndex != 7 || a.Range.StartColumnIndex != 0 || a.Range.EndColumnIndex != 1 {
		t.Fatalf("column A range = %+v", a.Range)
	}
	if *a.Rows[0].Values[0].UserEnteredValue.StringValue != "Kab. Bireuen" {
		t.Fatal("region name not written as text")
	}
	block := requests[1].UpdateCells
	if block.Range.StartColumnIndex != 4 || block.Range.EndColumnIndex != 11 {
		t.Fatalf("block range = %+v (want E..K = 4..11)", block.Range)
	}
	cells := block.Rows[0].Values
	if *cells[0].UserEnteredValue.NumberValue != 46361 {
		t.Fatalf("date serial = %v", *cells[0].UserEnteredValue.NumberValue)
	}
	if *cells[1].UserEnteredValue.StringValue != "SJ/LPG-KNV/XII/001" || *cells[2].UserEnteredValue.NumberValue != 117 {
		t.Fatal("document or quantity wrong")
	}
	if cells[3].TextFormatRuns[0].Format.Link.Uri != "https://drive.google.com/file/d/A/view" {
		t.Fatal("photo 1 is not a link")
	}
	if cells[5].UserEnteredValue != nil {
		t.Fatal("empty note must clear the cell")
	}
	if block.Fields != "userEnteredValue,textFormatRuns" {
		t.Fatalf("fields = %q", block.Fields)
	}
	// Sheet ID 0 (first tab) must still be sent to the API.
	encoded, _ := json.Marshal(a.Range)
	if !strings.Contains(string(encoded), `"sheetId":0`) {
		t.Fatalf("range JSON drops sheetId 0: %s", encoded)
	}
}

func TestBuildRowRequestsSosialisasiBlockEndsAtJ(t *testing.T) {
	layout, _ := LayoutFor(ReportSosialisasi)
	requests := buildRowRequests(5, layout, 6, rowValues{RegionName: "Kota Langsa", Date: time.Now(), Quantity: intPtr(50)})
	if got := requests[1].UpdateCells.Range.EndColumnIndex; got != 10 {
		t.Fatalf("sosialisasi block end = %d, want 10 (J)", got)
	}
	clear := buildClearRequests(5, layout, 6)
	if clear[1].UpdateCells.Rows != nil || clear[1].UpdateCells.Range.EndColumnIndex != 10 {
		t.Fatalf("clear request = %+v", clear[1].UpdateCells)
	}
}

func intPtr(value int) *int { return &value }
