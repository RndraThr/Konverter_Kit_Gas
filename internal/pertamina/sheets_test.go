package pertamina

import (
	"context"
	"testing"

	"google.golang.org/api/sheets/v4"
)

type fakeSheets struct {
	title    string
	tabMap   map[string]int64
	values   map[string][][]any
	requests []*sheets.Request
}

func (f *fakeSheets) tabs(context.Context, string) (string, map[string]int64, error) {
	return f.title, f.tabMap, nil
}

func (f *fakeSheets) readValues(_ context.Context, _ string, valueRange string, _ bool) ([][]any, error) {
	return f.values[valueRange], nil
}

func (f *fakeSheets) batchUpdate(_ context.Context, _ string, requests []*sheets.Request) error {
	f.requests = append(f.requests, requests...)
	return nil
}

func TestVerifyWorkbook(t *testing.T) {
	api := &fakeSheets{
		title:  "Monitoring Zona 1",
		tabMap: map[string]int64{"Input_Pengiriman": 1, "Input_Sosialisasi": 2, "Input_Pendistribusian": 3, "Master_KabKota": 4},
		values: map[string][][]any{
			masterRange: {{"Kab. Siak", "Riau", "", "", "", "", float64(39), float64(83), float64(160)}},
			folderRange: {{"Folder utama dokumentasi:", "", hyperlink("ROOTFOLDER0000000001", "root")}},
		},
	}
	if _, err := verifyWorkbook(context.Background(), api, "id"); !IsTabsMissing(err) {
		t.Fatalf("expected missing Folder_Dokumentasi, got %v", err)
	}
	api.tabMap["Folder_Dokumentasi"] = 5
	result, err := verifyWorkbook(context.Background(), api, "id")
	if err != nil {
		t.Fatal(err)
	}
	if result.Title != "Monitoring Zona 1" || result.Map.RootFolderID != "ROOTFOLDER0000000001" || len(result.Map.Regions) != 1 {
		t.Fatalf("result = %+v", result)
	}
	if region, ok := result.Map.Region("KAB. SIAK"); !ok || region.Target != 160 {
		t.Fatalf("siak = %+v", region)
	}
}
