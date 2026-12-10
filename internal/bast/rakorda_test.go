package bast

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/go-pdf/fpdf"
)

func TestBuildRakordaSnapshotValidatesInput(t *testing.T) {
	ctx := DP3Context{ScheduleID: "schedule-1", ProgramID: "program-1", ProgramType: "farmer", RegencyName: "Wajo", ProvinceName: "Sulawesi Selatan", ZoneName: "Zona 4", FiscalYear: 2026, HasActiveLogo: true}
	settings := ScheduleSettings{RakordaLocation: "Aula Kantor Bupati", RakordaRowCount: 45}

	snapshot, err := buildRakordaSnapshot(rakordaSpec, ctx, settings, nil, "2026-10-03", nil)
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.Location != "AULA KANTOR BUPATI" || snapshot.RowCount != 45 || snapshot.RegencyName != "WAJO" || snapshot.ZoneName != "ZONA 4" {
		t.Fatalf("snapshot=%+v", snapshot)
	}

	settings.RakordaRowCount = 4
	if _, err := buildRakordaSnapshot(rakordaSpec, ctx, settings, nil, "2026-10-03", nil); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("err=%v", err)
	}

	settings.RakordaRowCount = 45
	placeholderCtx := ctx
	placeholderCtx.ZonePlaceholder = true
	if _, err := buildRakordaSnapshot(rakordaSpec, placeholderCtx, settings, nil, "2026-10-03", nil); !errors.Is(err, ErrZoneNotConfigured) {
		t.Fatalf("err=%v", err)
	}
}

func TestBuildSosialisasiSnapshotUsesItsOwnSettingsAndSignatories(t *testing.T) {
	ctx := DP3Context{ScheduleID: "schedule-1", ProgramID: "program-1", ProgramType: "farmer", RegencyName: "Wajo", ProvinceName: "Sulawesi Selatan", ZoneName: "Zona 4", FiscalYear: 2026}
	settings := ScheduleSettings{
		RakordaLocation: "Aula Kantor Bupati", RakordaRowCount: 45,
		SosialisasiLocation: "balai desa tempe", SosialisasiRowCount: 51,
		AgricultureOfficeName: "ir. haryanto", AgricultureOfficeNIP: " 197203151998031004 ", PertaminaRepName: "rina",
	}
	snapshot, err := buildRakordaSnapshot(sosialisasiSpec, ctx, settings, nil, "2026-10-03", nil)
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.Location != "BALAI DESA TEMPE" || snapshot.RowCount != 51 {
		t.Fatalf("snapshot=%+v", snapshot)
	}
	if snapshot.Signatories.AgricultureOfficeName != "IR. HARYANTO" || snapshot.Signatories.AgricultureOfficeNIP != "197203151998031004" || snapshot.Signatories.PertaminaRepName != "RINA" {
		t.Fatalf("signatories=%+v", snapshot.Signatories)
	}

	// Lokasi boleh kosong untuk Sosialisasi maupun RAKORDA (dicetak kosong).
	settings.SosialisasiLocation = ""
	if blank, err := buildRakordaSnapshot(sosialisasiSpec, ctx, settings, nil, "2026-10-03", nil); err != nil || blank.Location != "" {
		t.Fatalf("blank sosialisasi location=%q err=%v", blank.Location, err)
	}
	settings.RakordaLocation = ""
	if blank, err := buildRakordaSnapshot(rakordaSpec, ctx, settings, nil, "2026-10-03", nil); err != nil || blank.Location != "" {
		t.Fatalf("blank rakorda location=%q err=%v", blank.Location, err)
	}
}

func TestRenderRakordaProducesNumberedMultiPageAttendanceSheet(t *testing.T) {
	snapshot := RakordaSnapshot{
		DocumentDate: "2026-10-03", Location: "AULA KANTOR BUPATI",
		RegencyName: "WAJO", ProvinceName: "SULAWESI SELATAN", ZoneName: "ZONA 4", FiscalYear: 2026,
		RowCount: 45, Logos: []LogoSnapshot{{AssetID: "logo-1", MimeType: "image/png", SortOrder: 1, MaxWidthMM: 35, MaxHeightMM: 14}},
	}
	rendered, err := RenderRakorda(snapshot, map[string][]byte{"logo-1": testPNG(t)})
	if err != nil {
		t.Fatal(err)
	}
	if rendered.PageCount != 2 {
		t.Fatalf("page_count=%d, want 2", rendered.PageCount)
	}
	if len(rendered.PDF) < 1000 || string(rendered.PDF[:4]) != "%PDF" {
		t.Fatalf("invalid PDF, len=%d", len(rendered.PDF))
	}
}

func TestRenderSosialisasiAddsContinuationAndSignaturePages(t *testing.T) {
	snapshot := RakordaSnapshot{
		DocumentDate: "2026-10-03", Location: "BALAI DESA TEMPE",
		RegencyName: "WAJO", ProvinceName: "SULAWESI SELATAN", ZoneName: "ZONA 4", FiscalYear: 2026,
		RowCount: 51, Logos: []LogoSnapshot{{AssetID: "logo-1", MimeType: "image/png", SortOrder: 1, MaxWidthMM: 35, MaxHeightMM: 14}},
		Signatories: closingSignatories{AgricultureOfficeName: "IR. HARYANTO", AgricultureOfficeNIP: "197203151998031004"},
	}
	rendered, err := RenderSosialisasi(snapshot, map[string][]byte{"logo-1": testPNG(t)})
	if err != nil {
		t.Fatal(err)
	}
	// 51 baris: halaman pertama memuat kop + awal tabel, sisa baris di halaman
	// lanjutan, lalu satu halaman tanda tangan, sama seperti dokumen referensi.
	if rendered.PageCount != 3 {
		t.Fatalf("page_count=%d, want 3", rendered.PageCount)
	}
	if string(rendered.PDF[:4]) != "%PDF" {
		t.Fatal("invalid PDF")
	}

	snapshot.RowCount = 4
	if _, err := RenderSosialisasi(snapshot, map[string][]byte{"logo-1": testPNG(t)}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("err=%v", err)
	}
}

func TestRenderTraining10PutsSignaturesOnTheirOwnLastPage(t *testing.T) {
	logos := []LogoSnapshot{{AssetID: "logo-1", MimeType: "image/png", SortOrder: 1, MaxWidthMM: 35, MaxHeightMM: 14}}
	pages := func(rows int) int {
		t.Helper()
		rendered, err := RenderTraining10(RakordaSnapshot{DocumentDate: "2026-10-03", Location: "BALAI DESA TEMPE", RegencyName: "WAJO", ProvinceName: "SULAWESI SELATAN", ZoneName: "ZONA 4", FiscalYear: 2026, RowCount: rows, Logos: logos}, map[string][]byte{"logo-1": testPNG(t)})
		if err != nil {
			t.Fatal(err)
		}
		return rendered.PageCount
	}
	// Tanda tangan selalu di halaman tersendiri: 10 baris = 1 halaman tabel + 1;
	// 51 baris (20 di halaman 1, 31 di halaman 2, seperti referensi) = 2 + 1.
	if got := pages(10); got != 2 {
		t.Fatalf("10 rows page_count=%d, want 2", got)
	}
	if got := pages(51); got != 3 {
		t.Fatalf("51 rows page_count=%d, want 3", got)
	}
}

func TestActivitySignatureTableMatchesMainTableWidthAndKeepsNIPAt95pt(t *testing.T) {
	pdf := fpdf.New("P", "mm", "A4", "")
	registerArial(pdf)
	layout := layoutActivitySignatures(pdf, closingSignatories{AgricultureOfficeName: "IR. HARYANTO, M.SI", AgricultureOfficeNIP: "197203151998031004"}, activitySignatureHeaders)
	total := 0.0
	for _, width := range layout.widths {
		if width != layout.widths[0] {
			t.Fatalf("columns differ: %v", layout.widths)
		}
		total += width
	}
	mainTable := 0.0
	for _, width := range activityColumnWidths {
		mainTable += width
	}
	if total != mainTable {
		t.Fatalf("signature table=%.1fmm, main table=%.1fmm", total, mainTable)
	}
	if layout.nipPt != activitySignatureNamePt {
		t.Fatalf("18-digit NIP shrank to %.1fpt, want %.1fpt", layout.nipPt, activitySignatureNamePt)
	}
}

func TestActivityNarrativeFollowsReference(t *testing.T) {
	cases := []struct {
		document activityDocument
		opening  string
		closing  string
	}{
		// Format terbaru dari lead (Ceremony dan Sosialisasi, Sosialisasi dan Training 10%).
		{sosialisasiDocument, "Pada Hari ini, Sabtu, Tanggal 3 Oktober Tahun 2026, Telah dilakukan Ceremony dan Sosialisasi ", "Patra Niaga Zona 4 (empat)"},
		{training10Document, "Pada Hari ini, Sabtu, Tanggal 3 Oktober Tahun 2026, Telah dilakukan Sosialisasi dan Training kepada 10% penerima ", "Patra Niaga Zona 4 (empat)"},
		{training100Document, "Pada Hari ini, Sabtu, Tanggal 3 Oktober 2026, Telah dilakukan Training kepada penerima ", "(Termasuk Pendistribusian Dan Pemasangan) Zona 4 (Empat)"},
	}
	for _, tc := range cases {
		segments := activityNarrative(tc.document, "2026-10-03", 2026, "ZONA 4")
		if len(segments) != 4 || segments[0].text != tc.opening || segments[0].style != "" {
			t.Fatalf("opening=%+v", segments)
		}
		// Uraian pengadaan sampai nama zona tebal; "Liquefied Petroleum Gas" tebal-miring.
		if segments[1].style != "B" || segments[2].text != "Liquefied Petroleum Gas" || segments[2].style != "BI" || segments[3].style != "B" {
			t.Fatalf("styles=%+v", segments)
		}
		if !strings.HasSuffix(segments[3].text, tc.closing) {
			t.Fatalf("closing=%q", segments[3].text)
		}
	}
	if strings.Join(sosialisasiDocument.title, " ") != "BERITA ACARA TELAH DILAKSANAKANNYA CEREMONY DAN SOSIALISASI" ||
		strings.Join(training10Document.title, " ") != "BERITA ACARA TELAH DILAKSANAKANNYA SOSIALISASI DAN TRAINING 10%" ||
		strings.Join(training100Document.title, " ") != "BERITA ACARA TELAH DILAKSANAKANNYA TRAINING" {
		t.Fatalf("titles=%q %q %q", sosialisasiDocument.title, training10Document.title, training100Document.title)
	}
}

func TestRenderTraining100ProducesAttendanceSheet(t *testing.T) {
	rendered, err := RenderTraining100(RakordaSnapshot{DocumentDate: "2026-10-03", Location: "BALAI DESA TEMPE", RegencyName: "WAJO", ProvinceName: "SULAWESI SELATAN", ZoneName: "ZONA 4", FiscalYear: 2026, RowCount: 51, Logos: []LogoSnapshot{{AssetID: "logo-1", MimeType: "image/png", SortOrder: 1}}}, map[string][]byte{"logo-1": testPNG(t)})
	if err != nil {
		t.Fatal(err)
	}
	if rendered.PageCount != 3 || string(rendered.PDF[:4]) != "%PDF" {
		t.Fatalf("page_count=%d", rendered.PageCount)
	}
}

func TestFormatRakordaUploadFilenameUsesDocumentIdentity(t *testing.T) {
	if got := formatRakordaUploadFilename(rakordaSpec.label, "Kabupaten Wajo", "2026-10-20", "image/png"); got != "DAFTAR HADIR RAKORDA - KABUPATEN WAJO - 20 OKTOBER 2026.png" {
		t.Fatalf("filename=%q", got)
	}
	if got := formatRakordaUploadFilename(sosialisasiSpec.label, "Kabupaten Wajo", "2026-10-20", "application/pdf"); got != "BA SOSIALISASI - KABUPATEN WAJO - 20 OKTOBER 2026.pdf" {
		t.Fatalf("filename=%q", got)
	}
	if got := formatRakordaUploadFilename(training10Spec.label, "Kabupaten Wajo", "2026-10-20", "image/jpeg"); got != "BA TRAINING 10% - KABUPATEN WAJO - 20 OKTOBER 2026.jpg" {
		t.Fatalf("filename=%q", got)
	}
	if got := formatRakordaUploadFilename(training100Spec.label, "Kabupaten Wajo", "2026-10-20", "image/jpeg"); got != "BA TRAINING 100% - KABUPATEN WAJO - 20 OKTOBER 2026.jpg" {
		t.Fatalf("filename=%q", got)
	}
}

func TestTrainingParticipantsFollowDistributionAndTakeFirstTenPercent(t *testing.T) {
	if tenPercentCount(100) != 10 || tenPercentCount(15) != 2 || tenPercentCount(3) != 1 || tenPercentCount(0) != 0 {
		t.Fatal("ten percent rounding changed")
	}
	all := make([]ActivityParticipant, 23)
	for i := range all {
		all[i] = ActivityParticipant{Name: fmt.Sprintf("Peserta %d", i+1), Occupation: "Petani", SignatureKey: fmt.Sprintf("slot-%d", i+1)}
	}
	ctx := DP3Context{ScheduleID: "s", ProgramID: "p", RegencyName: "Wajo", ProvinceName: "Sulawesi Selatan", ZoneName: "Zona 4", FiscalYear: 2026}
	settings := ScheduleSettings{Training10Location: "Balai Desa", Training100Location: "Balai Desa", Training10RowCount: 51, Training100RowCount: 51}
	ten, err := buildRakordaSnapshot(training10Spec, ctx, settings, nil, "2026-10-03", all)
	if err != nil {
		t.Fatal(err)
	}
	if ten.RowCount != 3 || ten.Participants[0].Name != "Peserta 1" || ten.Participants[2].Name != "Peserta 3" {
		t.Fatalf("10%% snapshot=%+v", ten)
	}
	full, err := buildRakordaSnapshot(training100Spec, ctx, settings, nil, "2026-10-03", all)
	if err != nil || full.RowCount != 23 {
		t.Fatalf("100%% rows=%d err=%v", full.RowCount, err)
	}
	if _, err := buildRakordaSnapshot(training100Spec, ctx, settings, nil, "2026-10-03", nil); !errors.Is(err, ErrAggregateNoRecipients) {
		t.Fatalf("no participants err=%v", err)
	}
	// Sosialisasi tetap lembar kosong walau ada data penerima.
	if blank, _ := buildRakordaSnapshot(sosialisasiSpec, ctx, ScheduleSettings{SosialisasiLocation: "Balai", SosialisasiRowCount: 51}, nil, "2026-10-03", all); blank.Participants != nil || blank.RowCount != 51 {
		t.Fatalf("sosialisasi=%+v", blank)
	}

	full.Logos = []LogoSnapshot{{AssetID: "logo-1", MimeType: "image/png", SortOrder: 1}}
	full.Participants[0].Address = strings.Repeat("Jalan Panjang Sekali ", 8)
	rendered, err := RenderTraining100(full, map[string][]byte{"logo-1": testPNG(t)})
	if err != nil {
		t.Fatal(err)
	}
	// Halaman pertama memuat 20 baris (seperti referensi), sisa 3 baris di
	// halaman kedua, lalu tanda tangan di halaman tersendiri.
	if rendered.PageCount != 3 {
		t.Fatalf("page_count=%d", rendered.PageCount)
	}
}

func TestZoneWithWordsSpellsTheZoneNumber(t *testing.T) {
	cases := map[string]string{
		"Zona 1":         "Zona 1 (Satu)",
		"Zona 11":        "Zona 11 (Sebelas)",
		"Zona 15":        "Zona 15 (Lima Belas)",
		"Zona 21":        "Zona 21 (Dua Puluh Satu)",
		"Zona 100":       "Zona 100 (Seratus)",
		"Zona Barat":     "Zona Barat",
		"  Zona 3  ":     "Zona 3 (Tiga)",
		"ZONA 2":         "ZONA 2 (Dua)",
		"Zona 2 (Dua) x": "Zona 2 (Dua) x",
	}
	for input, want := range cases {
		if got := zoneWithWords(input); got != want {
			t.Fatalf("zoneWithWords(%q)=%q, want %q", input, got, want)
		}
	}
	if got := segmentsText(rakordaNarrative("2026-10-03", 2026, "ZONA 4")); got != "Pada hari ini, Sabtu, tanggal 3 Oktober 2026, telah dilakukan Rapat Koordinasi (Rakor) Pengadaan Barang Penyediaan dan Pendistribusian Paket Perdana Liquefied Petroleum Gas (LPG) untuk Mesin Pompa Air bagi Petani Sasaran Tahun Anggaran 2026 di PT Pertamina Patra Niaga (Termasuk Pendistribusian dan Pemasangan) Zona 4 (Empat)." {
		t.Fatalf("rakorda narrative=%q", got)
	}
}

func TestTrainingLocationComesFromParticipantsHandoverLocation(t *testing.T) {
	ctx := DP3Context{RegencyName: "Wajo", ProvinceName: "Sulawesi Selatan", ZoneName: "Zona 1", FiscalYear: 2026}
	settings := ScheduleSettings{Training100Location: "Lokasi Cadangan"}
	participants := []ActivityParticipant{{Name: "A", HandoverLocation: "Balai Desa Tempe"}, {Name: "B", HandoverLocation: "Balai Desa Tempe"}, {Name: "C", HandoverLocation: "Lapangan"}}
	snapshot, err := buildRakordaSnapshot(training100Spec, ctx, settings, nil, "2026-10-03", participants)
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.Location != "BALAI DESA TEMPE, LAPANGAN" {
		t.Fatalf("location=%q", snapshot.Location)
	}
	snapshot, err = buildRakordaSnapshot(training100Spec, ctx, settings, nil, "2026-10-03", []ActivityParticipant{{Name: "A"}})
	if err != nil || snapshot.Location != "LOKASI CADANGAN" {
		t.Fatalf("fallback location=%q err=%v", snapshot.Location, err)
	}
}

func TestAttendanceSheetsRenderUpTo500Rows(t *testing.T) {
	logos := map[string][]byte{"logo-1": testPNG(t)}
	snapshot := RakordaSnapshot{
		DocumentDate: "2026-10-03", Location: "BALAI DESA TEMPE",
		RegencyName: "WAJO", ProvinceName: "SULAWESI SELATAN", ZoneName: "ZONA 4", FiscalYear: 2026,
		RowCount: 500, Logos: []LogoSnapshot{{AssetID: "logo-1", MimeType: "image/png", SortOrder: 1, MaxWidthMM: 35, MaxHeightMM: 14}},
		Signatories: closingSignatories{AgricultureOfficeName: "IR. HARYANTO", AgricultureOfficeNIP: "197203151998031004"},
	}
	for name, render := range map[string]func(RakordaSnapshot, map[string][]byte) (RenderedAggregate, error){
		"rakorda": RenderRakorda, "sosialisasi": RenderSosialisasi,
	} {
		rendered, err := render(snapshot, logos)
		if err != nil || rendered.PageCount < 10 {
			t.Fatalf("%s pages=%d err=%v", name, rendered.PageCount, err)
		}
	}
	snapshot.RowCount = 501
	if _, err := RenderRakorda(snapshot, logos); err == nil {
		t.Fatal("501 rows accepted")
	}
}

func TestManualTraining10PrintsBlankRowsBeforeDistribution(t *testing.T) {
	ctx := DP3Context{ScheduleID: "s", ProgramID: "p", RegencyName: "Wajo", ProvinceName: "Sulawesi Selatan", ZoneName: "Zona 4", FiscalYear: 2026}
	settings := ScheduleSettings{Training10Location: "Balai Desa", Training10RowCount: 51}
	spec := training10Spec
	spec.participants = participantsNone
	// No distribution yet: the manual sheet still prints with blank rows.
	snapshot, err := buildRakordaSnapshot(spec, ctx, settings, nil, "2026-11-20", nil)
	if err != nil || snapshot.RowCount != 51 || snapshot.Participants != nil || snapshot.Location != "BALAI DESA" {
		t.Fatalf("manual snapshot=%+v err=%v", snapshot, err)
	}
	snapshot.Logos = []LogoSnapshot{{AssetID: "logo-1", MimeType: "image/png", SortOrder: 1}}
	if _, err := RenderTraining10(snapshot, map[string][]byte{"logo-1": testPNG(t)}); err != nil {
		t.Fatal(err)
	}
}

func TestTrainingRecapTakesTenPercentOfAllFromTheLastDateFirst(t *testing.T) {
	day := func(date string, count, from int) []ActivityParticipant {
		items := make([]ActivityParticipant, count)
		for i := range items {
			items[i] = ActivityParticipant{Name: fmt.Sprintf("%s-%d", date, i+1), LocalDate: date, RowNumber: from + i}
		}
		return items
	}
	// 49 + 70 + 106 = 225 penerima -> 23 peserta, semua dari tanggal terakhir.
	all := append(append(day("2026-11-27", 49, 1), day("2026-11-28", 70, 50)...), day("2026-12-05", 106, 120)...)
	picked := selectRecapParticipants(all)
	if len(picked) != 23 || picked[0].Name != "2026-12-05-1" || picked[22].Name != "2026-12-05-23" {
		t.Fatalf("picked=%d first=%q last=%q", len(picked), picked[0].Name, picked[len(picked)-1].Name)
	}
	for i, participant := range picked {
		if participant.RowNumber != i+1 {
			t.Fatalf("row %d numbered %d", i, participant.RowNumber)
		}
	}

	// 40 + 30 + 5 = 75 -> 8: 5 dari tanggal terakhir, 3 teratas dari sebelumnya.
	all = append(append(day("2026-11-27", 40, 1), day("2026-11-28", 30, 41)...), day("2026-12-05", 5, 71)...)
	picked = selectRecapParticipants(all)
	names := make([]string, len(picked))
	for i, participant := range picked {
		names[i] = participant.Name
	}
	want := []string{"2026-12-05-1", "2026-12-05-2", "2026-12-05-3", "2026-12-05-4", "2026-12-05-5", "2026-11-28-1", "2026-11-28-2", "2026-11-28-3"}
	if strings.Join(names, ",") != strings.Join(want, ",") || picked[7].RowNumber != 8 {
		t.Fatalf("picked=%v", names)
	}
	if got := selectRecapParticipants(nil); len(got) != 0 {
		t.Fatalf("empty=%v", got)
	}
}

// The recap archive lists one date: the last distribution date, with the
// total of every distribution and its 10%.
func TestTraining10RecapDatesIsTheLastDateWithTheTotal(t *testing.T) {
	got := recapDates([]dailyRecapDateRow{
		{LocalDate: "2026-12-01", RecipientCount: 40, HandoverLocations: "BALAI A"},
		{LocalDate: "2026-12-03", RecipientCount: 25, HandoverLocations: "BALAI C"},
		{LocalDate: "2026-12-02", RecipientCount: 30, HandoverLocations: "BALAI B"},
	})
	if len(got) != 1 || got[0].LocalDate != "2026-12-03" || got[0].RecipientCount != 95 || got[0].ParticipantCount != 10 || got[0].HandoverLocation != "BALAI C" {
		t.Fatalf("recap dates=%+v", got)
	}
	if got := recapDates(nil); got == nil || len(got) != 0 {
		t.Fatalf("no distribution=%+v", got)
	}
	if training10RecapSpec.labelFor(false) != "BA TRAINING 10% REKAP" || training10Spec.labelFor(false) != "BA TRAINING 10%" || training10Spec.labelFor(true) != "BA TRAINING 10% REKAP" {
		t.Fatal("recap label")
	}
	if rakordaSignatureDocument(RakordaKindTraining10Recap) != "training-10" {
		t.Fatal("recap signatories follow Training 10%")
	}
}
