package pertamina

import "testing"

func TestPlanPlacementsPengiriman(t *testing.T) {
	layout, _ := LayoutFor(ReportPengiriman)
	// Row 6: a manual entry by someone else. Row 7: Konkit's earlier sync.
	// Row 8: empty. Row 9: a half-filled manual row without Kab/Kota.
	values := [][]any{
		{"Kab. Tanah Datar", nil, nil, nil, float64(46357), "ABC", float64(210)},
		{"Kab. Bireuen", nil, nil, nil, float64(46361), "SJ/001", float64(117)},
		{},
		{"", nil, nil, nil, nil, nil, nil, nil, nil, "catatan saja"},
	}
	rows := parseSheetRows(layout, values)
	if !rows[3].Used || rows[2].Used {
		t.Fatalf("used flags = %+v", rows)
	}
	inputs := []placementInput{
		{ID: "a", RegionKey: "KAB. BIREUEN", Document: "sj/001", DateSerial: 46361, LastRow: 7},
		{ID: "b", RegionKey: "KAB. BIREUEN", Document: "SJ/014", DateSerial: 46368},
		{ID: "c", RegionKey: "KAB. TANAH DATAR", Document: "abc", DateSerial: 46357},
		{ID: "d", RegionKey: "KAB. TANAH DATAR", Document: "SJ/020", DateSerial: 46370},
	}
	got, err := planPlacements(layout, rows, inputs)
	if err != nil {
		t.Fatal(err)
	}
	want := []placement{
		{ID: "a", Row: 7, Term: 1, Existing: true},
		{ID: "b", Row: 10, Term: 2},
		{ID: "c", Row: 6, Term: 1, Existing: true},
		{ID: "d", Row: 11, Term: 2},
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("placement %d = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestPlanPlacementsSosialisasiMatchesByDate(t *testing.T) {
	layout, _ := LayoutFor(ReportSosialisasi)
	rows := parseSheetRows(layout, [][]any{{"Kota Langsa", nil, nil, nil, float64(46362), float64(50)}})
	got, err := planPlacements(layout, rows, []placementInput{
		{ID: "x", RegionKey: "KOTA LANGSA", DateSerial: 46362, LastRow: 40},
		{ID: "y", RegionKey: "KOTA LANGSA", DateSerial: 46369},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got[0].Row != 6 || !got[0].Existing || got[0].Term != 1 || got[1].Row != 7 || got[1].Term != 2 {
		t.Fatalf("placements = %+v", got)
	}
}

func TestPlanPlacementsResyncKeepsEditedAndNumberlessRows(t *testing.T) {
	layout, _ := LayoutFor(ReportPengiriman)
	// Rows 6-8 were written by Konkit's previous sync: row 6 without a SJ number,
	// row 7 whose SJ was typed in Konkit afterwards, row 8 unchanged.
	rows := parseSheetRows(layout, [][]any{
		{"Kab. Blora", nil, nil, nil, float64(46361), "", float64(160)},
		{"Kab. Tegal", nil, nil, nil, float64(46362), "", float64(110)},
		{"Kab. Wonogiri", nil, nil, nil, float64(46349), "019/KSM-SJ/XI/2026", float64(320)},
	})
	got, err := planPlacements(layout, rows, []placementInput{
		{ID: "blora", RegionKey: "KAB. BLORA", DateSerial: 46361, LastRow: 6},
		{ID: "tegal", RegionKey: "KAB. TEGAL", Document: "032/KSM-SJ/XI/2026", DateSerial: 46362, LastRow: 7},
		{ID: "wonogiri", RegionKey: "KAB. WONOGIRI", Document: "019/KSM-SJ/XI/2026", DateSerial: 46349, LastRow: 8},
		{ID: "new", RegionKey: "KAB. BLORA", DateSerial: 46365},
		{ID: "stale", RegionKey: "KAB. KAMPAR", LastRow: 6},
	})
	if err != nil {
		t.Fatal(err)
	}
	want := []placement{
		{ID: "blora", Row: 6, Term: 1, Existing: true},
		{ID: "tegal", Row: 7, Term: 1, Existing: true},
		{ID: "wonogiri", Row: 8, Term: 1, Existing: true},
		{ID: "new", Row: 9, Term: 2},
		{ID: "stale", Row: 10, Term: 1},
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("placement %d = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestPlanPlacementsPendistribusianDaysShareBAST(t *testing.T) {
	layout, _ := LayoutFor(ReportPendistribusian)
	// Days 1-2 of one titik serah were typed into the sheet by hand, same BAST.
	rows := parseSheetRows(layout, [][]any{
		{"Kota Langsa", nil, nil, nil, float64(46357), "001/260/LNG", float64(56)},
		{"Kota Langsa", nil, nil, nil, float64(46358), "001/260/LNG", float64(103)},
	})
	got, err := planPlacements(layout, rows, []placementInput{
		{ID: "d2", RegionKey: "KOTA LANGSA", Document: "001/260/LNG", DateSerial: 46358},
		{ID: "d1", RegionKey: "KOTA LANGSA", Document: "001/260/LNG", DateSerial: 46357},
		{ID: "d3", RegionKey: "KOTA LANGSA", Document: "001/260/LNG", DateSerial: 46359},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got[0].Row != 7 || got[1].Row != 6 || got[2].Row != 8 || got[2].Existing || got[2].Term != 3 {
		t.Fatalf("placements = %+v", got)
	}
}

func TestPlanPlacementsFillsRowsThatOnlyNameTheKabKota(t *testing.T) {
	layout, _ := LayoutFor(ReportSosialisasi)
	// Row 6 only names Tanah Datar (typed in advance). Row 7 is a full manual entry.
	rows := parseSheetRows(layout, [][]any{
		{"Kab. Tanah Datar", "Sumatera Barat", float64(210), float64(1)},
		{"Kab. Banyumas", nil, nil, nil, float64(46361), float64(40)},
	})
	if !rows[0].Blank || rows[1].Blank || !rows[0].Used {
		t.Fatalf("rows = %+v", rows)
	}
	got, err := planPlacements(layout, rows, []placementInput{
		{ID: "td", RegionKey: "KAB. TANAH DATAR", DateSerial: 46353},
		{ID: "td2", RegionKey: "KAB. TANAH DATAR", DateSerial: 46360},
		{ID: "wng", RegionKey: "KAB. WONOGIRI", DateSerial: 46353},
	})
	if err != nil {
		t.Fatal(err)
	}
	want := []placement{
		{ID: "td", Row: 6, Term: 1, Existing: true},
		{ID: "td2", Row: 8, Term: 2},
		{ID: "wng", Row: 9, Term: 1},
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("placement %d = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestPlanPlacementsMovedRowAndFullSheet(t *testing.T) {
	layout, _ := LayoutFor(ReportPendistribusian)
	// The row synced earlier at row 6 was moved by someone to row 8.
	rows := parseSheetRows(layout, [][]any{
		{"Kab. Siak", nil, nil, nil, float64(46361), "BAST-9", float64(10)},
		{},
		{"Kab. Kampar", nil, nil, nil, float64(46361), "BAST-1", float64(20)},
	})
	got, err := planPlacements(layout, rows, []placementInput{{ID: "k", RegionKey: "KAB. KAMPAR", Document: "BAST-1", DateSerial: 46361, LastRow: 6}})
	if err != nil || got[0].Row != 8 || !got[0].Existing {
		t.Fatalf("moved row = %+v, %v", got, err)
	}

	full := make([][]any, lastDataRow-firstDataRow+1)
	for i := range full {
		full[i] = []any{"Kab. Siak", nil, nil, nil, float64(46361)}
	}
	if _, err := planPlacements(layout, parseSheetRows(layout, full), []placementInput{{ID: "n", RegionKey: "KAB. SIAK", Document: "NEW"}}); err != ErrSheetFull {
		t.Fatalf("full sheet err = %v", err)
	}
}
