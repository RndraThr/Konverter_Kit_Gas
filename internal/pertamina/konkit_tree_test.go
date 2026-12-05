package pertamina

import "testing"

const testUUID = "8c64be93-d4ca-40c5-b6c9-116d85bf5309"

func TestParseKonkitPath(t *testing.T) {
	valid := map[string]konkitNode{
		"":                            {},
		"r:" + testUUID:               {RegencyID: testUUID},
		"r:" + testUUID + "/kegiatan": {RegencyID: testUUID, Category: "kegiatan"},
		"r:" + testUUID + "/kegiatan/unloading_oli":              {RegencyID: testUUID, Category: "kegiatan", Activity: "unloading_oli"},
		"r:" + testUUID + "/distribusi/2026-12-01":               {RegencyID: testUUID, Category: "distribusi", Date: "2026-12-01"},
		"r:" + testUUID + "/distribusi/2026-12-01/s:" + testUUID: {RegencyID: testUUID, Category: "distribusi", Date: "2026-12-01", SlotID: testUUID},
		"r:" + testUUID + "/ba":                                  {RegencyID: testUUID, Category: "ba"},
		"r:" + testUUID + "/dokumen":                             {RegencyID: testUUID, Category: "dokumen"},
	}
	for path, want := range valid {
		got, err := parseKonkitPath(path)
		if err != nil || got != want {
			t.Errorf("parseKonkitPath(%q) = %+v, %v; want %+v", path, got, err, want)
		}
	}
	invalid := []string{
		"r:bukan-uuid", "x:" + testUUID, "r:" + testUUID + "/lain", "r:" + testUUID + "/kegiatan/tidak_ada",
		"r:" + testUUID + "/distribusi/31-12-2026", "r:" + testUUID + "/distribusi/2026-12-01/x:" + testUUID,
		"r:" + testUUID + "/ba/lebih", "r:" + testUUID + "/kegiatan/rakor/lebih",
	}
	for _, path := range invalid {
		if _, err := parseKonkitPath(path); err != ErrNodeInvalid {
			t.Errorf("parseKonkitPath(%q) err = %v, want ErrNodeInvalid", path, err)
		}
	}
}

func TestFolderNames(t *testing.T) {
	if got := slotFolderName(12, "Suparman"); got != "NB 12 - Suparman" {
		t.Fatalf("slotFolderName = %q", got)
	}
	if got := slotFolderName(7, " "); got != "NB 7" {
		t.Fatalf("slotFolderName without name = %q", got)
	}
	if got := folderSafe("A/B \\ C"); got != "A-B - C" {
		t.Fatalf("folderSafe = %q", got)
	}
	if got := dateFolderName("2026-11-20"); got != "20 November 2026" {
		t.Fatalf("dateFolderName = %q", got)
	}
}
