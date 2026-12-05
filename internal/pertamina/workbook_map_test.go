package pertamina

import "testing"

func hyperlink(id, label string) string {
	return `=HYPERLINK("https://drive.google.com/drive/folders/` + id + `","` + label + `")`
}

func TestBuildWorkbookMap(t *testing.T) {
	master := [][]any{
		{"Kab. Bireuen", "Aceh", "R1 Sumbagut", "Aceh", "SBM Aceh IV Gas", "Zona 1", float64(89), float64(115), float64(234)},
		{"Kota Langsa", "Aceh", "R1 Sumbagut", "Aceh", "SBM Aceh IV Gas", "Zona 1", float64(40), float64(128), float64(260)},
		{},
	}
	folders := [][]any{
		{"Folder utama dokumentasi:", "", hyperlink("ROOTFOLDER0000000001", "Dokumentasi Lapangan Zona 1")},
		{"", "", "", hyperlink("AFOLDER0000000000001", "A"), hyperlink("BFOLDER0000000000001", "B"), hyperlink("CFOLDER0000000000001", "C")},
		{"No", "Provinsi", "Kab/Kota", "Folder A. Pengiriman", "Folder B. Sosialisasi", "Folder C. Pendistribusian"},
		{float64(1), "Aceh", "Kab. Bireuen", hyperlink("BIREUENA000000000001", "A · Kab. Bireuen"), hyperlink("BIREUENB000000000001", "B"), hyperlink("BIREUENC000000000001", "C")},
		{float64(2), "Aceh", "Kota Langsa", hyperlink("LANGSAA0000000000001", "A · Kota Langsa")},
	}
	result, err := buildWorkbookMap(master, folders)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Regions) != 2 || result.RootFolderID != "ROOTFOLDER0000000001" {
		t.Fatalf("map = %+v", result)
	}
	if result.ActivityFolderIDs[ReportSosialisasi] != "BFOLDER0000000000001" {
		t.Fatalf("activity folders = %v", result.ActivityFolderIDs)
	}
	bireuen, ok := result.Region("KAB. BIREUEN")
	if !ok || bireuen.SheetName != "Kab. Bireuen" || bireuen.Target != 234 || bireuen.Province != "Aceh" {
		t.Fatalf("bireuen = %+v, %v", bireuen, ok)
	}
	if bireuen.FolderIDs[ReportPendistribusian] != "BIREUENC000000000001" {
		t.Fatalf("bireuen folders = %v", bireuen.FolderIDs)
	}
	langsa, _ := result.Region("kota langsa")
	if langsa.FolderIDs[ReportPengiriman] != "LANGSAA0000000000001" || langsa.FolderIDs[ReportSosialisasi] != "" {
		t.Fatalf("langsa folders = %v", langsa.FolderIDs)
	}
	if _, ok := result.Region("Kab. Kampar"); ok {
		t.Fatal("unknown region must not match")
	}
}

func TestBuildWorkbookMapNeedsRegions(t *testing.T) {
	if _, err := buildWorkbookMap(nil, nil); err != ErrWorkbookNoRegions {
		t.Fatalf("err = %v", err)
	}
}
