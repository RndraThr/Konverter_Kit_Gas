package bast

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"testing"
)

type inlineCase struct {
	key    string
	sizes  []int
	render func(t *testing.T, size int, inline bool, marks SignatureMarks) RenderedAggregate
}

func inlineCases(t *testing.T) []inlineCase {
	logos := map[string][]byte{"logo-1": testPNG(t)}
	activity := func(render func(RakordaSnapshot, map[string][]byte) (RenderedAggregate, error)) func(*testing.T, int, bool, SignatureMarks) RenderedAggregate {
		return func(t *testing.T, size int, inline bool, marks SignatureMarks) RenderedAggregate {
			snapshot := sampleActivitySnapshot()
			snapshot.RowCount, snapshot.Signatories.Inline, snapshot.SignatureMarks = size, inline, marks
			return mustRender(t)(render(snapshot, logos))
		}
	}
	return []inlineCase{
		{"rekap-harian", span(1, 60), func(t *testing.T, size int, inline bool, marks SignatureMarks) RenderedAggregate {
			snapshot := sampleDailyRecapSnapshot()
			base := snapshot.Recipients[0]
			snapshot.Recipients = nil
			for i := 0; i < size; i++ {
				recipient := base
				recipient.SlotNumber = i + 1
				snapshot.Recipients = append(snapshot.Recipients, recipient)
			}
			snapshot.Signatories.Inline, snapshot.SignatureMarks = inline, marks
			return mustRender(t)(RenderDailyRecap(snapshot, logos))
		}},
		{"closing-titik-serah", span(1, 45), func(t *testing.T, size int, inline bool, marks SignatureMarks) RenderedAggregate {
			snapshot := sampleClosingSnapshot()
			snapshot.Rows = nil
			for i := 0; i < size; i++ {
				snapshot.Rows = append(snapshot.Rows, ClosingRow{LocalDate: fmt.Sprintf("2026-10-%02d", i%28+1), MachineBrand: "SHARK", MachineType: fmt.Sprintf("TIPE %d", i), Count: 3})
			}
			snapshot.Signatories.Inline, snapshot.SignatureMarks = inline, marks
			return mustRender(t)(RenderClosingTitikSerah(snapshot, logos))
		}},
		{"closing-kabupaten", span(1, 45), func(t *testing.T, size int, inline bool, marks SignatureMarks) RenderedAggregate {
			snapshot := sampleClosingKabupatenSnapshot()
			snapshot.Rows = nil
			for i := 0; i < size; i++ {
				snapshot.Rows = append(snapshot.Rows, ClosingKabupatenRow{Location: fmt.Sprintf("Lapangan Desa %d", i), MachineBrand: "SHARK", MachineType: "SPWP 80-30/3\"", Count: 3})
			}
			snapshot.Signatories.Inline, snapshot.SignatureMarks = inline, marks
			return mustRender(t)(RenderClosingKabupaten(snapshot, logos))
		}},
		// A note longer than a page minus the signatures cannot go with them.
		{"ba-pemeriksaan", span(0, 20), func(t *testing.T, size int, inline bool, marks SignatureMarks) RenderedAggregate {
			snapshot := samplePemeriksaanSnapshots()[0]
			snapshot.Form.Note = strings.TrimSpace(strings.Repeat("Barang diperiksa dan sesuai dengan spesifikasi. ", size*3))
			snapshot.Signatories.Inline, snapshot.SignatureMarks = inline, marks
			return mustRender(t)(RenderPemeriksaan([]PemeriksaanSnapshot{snapshot}, logos))
		}},
		{"sosialisasi", span(5, 90), activity(RenderSosialisasi)},
		{"training-10", span(5, 60), activity(RenderTraining10)},
		{"training-100", span(5, 60), activity(RenderTraining100)},
		{"tkdn", span(1, 30), func(t *testing.T, size int, inline bool, marks SignatureMarks) RenderedAggregate {
			snapshot := sampleTKDNSnapshot()
			items := snapshot.Items
			snapshot.Items = nil
			for i := 0; i < size; i++ {
				snapshot.Items = append(snapshot.Items, items[i%len(items)])
			}
			snapshot.Signatories.Inline, snapshot.SignatureMarks = inline, marks
			return mustRender(t)(RenderTKDN(snapshot, logos))
		}},
	}
}

func span(from, to int) []int {
	var sizes []int
	for size := from; size <= to; size++ {
		sizes = append(sizes, size)
	}
	return sizes
}

func mustRender(t *testing.T) func(RenderedAggregate, error) RenderedAggregate {
	return func(result RenderedAggregate, err error) RenderedAggregate {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
}

// With the schedule setting on, every BA with a Pertamina signature puts its
// signature table on the last page under the content, never alone on a page
// of its own, and never past the bottom margin, whatever the content length.
func TestInlineSignaturesFollowTheContent(t *testing.T) {
	for _, c := range inlineCases(t) {
		t.Run(c.key, func(t *testing.T) {
			for _, size := range c.sizes {
				separateRecorder, inlineRecorder := &signatureLayoutRecorder{}, &signatureLayoutRecorder{}
				separate := c.render(t, size, false, layoutMarks(separateRecorder, c.key))
				inline := c.render(t, size, true, layoutMarks(inlineRecorder, c.key))
				if len(separateRecorder.boxes) == 0 || len(inlineRecorder.boxes) == 0 {
					t.Fatalf("size %d: no signature boxes", size)
				}
				own, under := separateRecorder.boxes[0], inlineRecorder.boxes[0]
				if own.Page != separate.PageCount {
					t.Fatalf("size %d: separate signatures on page %d of %d", size, own.Page, separate.PageCount)
				}
				if under.Page != inline.PageCount {
					t.Fatalf("size %d: inline signatures on page %d of %d", size, under.Page, inline.PageCount)
				}
				if inline.PageCount > separate.PageCount {
					t.Fatalf("size %d: inline %d pages, separate %d", size, inline.PageCount, separate.PageCount)
				}
				// Alone on a page, the table would start where it does on its own page.
				if under.Y <= own.Y+1 {
					t.Fatalf("size %d: inline signatures alone at the top of page %d (y=%.1f)", size, under.Page, under.Y)
				}
				// Same left and right edges as the content table above.
				left, last := marginMM, inlineRecorder.boxes[len(inlineRecorder.boxes)-1]
				if c.key == "ba-pemeriksaan" {
					left = pemeriksaanSectionLeftMM
				}
				if math.Abs(under.X-left) > 0.01 || math.Abs(last.X+last.W-(pageWidthMM-marginMM)) > 0.01 {
					t.Fatalf("size %d: signatures from %.1f to %.1f mm", size, under.X, last.X+last.W)
				}
				// Attendance lists: at least a few rows over the signatures.
				if strings.HasPrefix(c.key, "sosialisasi") || strings.HasPrefix(c.key, "training") {
					top := own.Y - activitySignatureGap + activityTopGapMM
					if under.Page > 1 && under.Y < top+inlineTailRows*activityRowMM+inlineSignatureGapMM-0.5 {
						t.Fatalf("size %d: fewer than %d rows over the signatures (y=%.1f)", size, inlineTailRows, under.Y)
					}
				}
				for _, box := range inlineRecorder.boxes {
					if box.Y+box.H > pageHeightMM-bottomMarginMM {
						t.Fatalf("size %d: %s box ends at %.1f mm", size, box.Role, box.Y+box.H)
					}
				}
			}
		})
	}
}

// The signed page is the content's last page: no page of its own to print
// and scan, so the page-scan mode stays off and the full scan is used.
func TestInlineSignaturesTurnThePageScanOff(t *testing.T) {
	snapshot := sampleClosingSnapshot()
	snapshot.Signatories.Inline = true
	code := contentCode("closing-titik-serah", snapshot.DocumentDate, snapshot)
	wet, images, err := loadWetSignature(context.Background(), wetLoaderStub{enabled: true, scan: testPNG(t), scanCode: code}, "s", "closing-titik-serah", snapshot.DocumentDate, snapshot)
	if err != nil || wet.Enabled || wet.Scanned || images != nil {
		t.Fatalf("inline wet=%+v images=%d err=%v", wet, len(images), err)
	}
	pageCtx, request := withWetPage(context.Background())
	if _, _, err := loadWetSignature(pageCtx, nil, "s", "closing-titik-serah", snapshot.DocumentDate, snapshot); err != nil || !request.inline || request.code != code {
		t.Fatalf("page request inline=%v code=%q err=%v", request.inline, request.code, err)
	}
	if signaturesInline(sampleClosingSnapshot()) {
		t.Fatal("separate page by default")
	}
	// Old snapshots keep their code: the field is left out when off.
	if strings.Contains(contentCodeInput(t, sampleClosingSnapshot()), "inline") {
		t.Fatal("inline must be omitted when off")
	}
}

func contentCodeInput(t *testing.T, snapshot ClosingTitikSerahSnapshot) string {
	t.Helper()
	data, err := json.Marshal(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// BA Pemeriksaan with the signatures under it: every form with the usual
// one-line note fits one page (compact layout). On its own page, as before.
func TestInlinePemeriksaanFitsOnePage(t *testing.T) {
	logos := map[string][]byte{"logo-1": testPNG(t)}
	for _, form := range samplePemeriksaanSnapshots() {
		form.Form.Note = ""
		separate := mustRender(t)(RenderPemeriksaan([]PemeriksaanSnapshot{form}, logos))
		form.Signatories.Inline = true
		inline := mustRender(t)(RenderPemeriksaan([]PemeriksaanSnapshot{form}, logos))
		if inline.PageCount != 1 || separate.PageCount != 2 {
			t.Fatalf("%s: inline %d pages, separate %d", form.Form.Code, inline.PageCount, separate.PageCount)
		}
		// A note too long for one page keeps the normal layout.
		form.Form.Note = strings.Repeat("Barang diperiksa dan sesuai. ", 30)
		if long := mustRender(t)(RenderPemeriksaan([]PemeriksaanSnapshot{form}, logos)); long.PageCount != 2 {
			t.Fatalf("%s: long note %d pages", form.Form.Code, long.PageCount)
		}
	}
}

// TKDN with the signatures under it: the usual statement fits one page.
func TestInlineTKDNFitsOnePage(t *testing.T) {
	logos := map[string][]byte{"logo-1": testPNG(t)}
	snapshot := sampleTKDNSnapshot()
	if separate := mustRender(t)(RenderTKDN(snapshot, logos)); separate.PageCount != 2 {
		t.Fatalf("separate %d pages", separate.PageCount)
	}
	snapshot.Signatories.Inline = true
	if inline := mustRender(t)(RenderTKDN(snapshot, logos)); inline.PageCount != 1 {
		t.Fatalf("inline %d pages", inline.PageCount)
	}
}

// The page scan is offered as long as there is a page of its own to scan.
func TestPageScanSupportedFollowsTheSetting(t *testing.T) {
	for key := range inlineSignatureDocuments {
		if !wetSignatureDocuments[key] || !pageScanSupported(key, false) || pageScanSupported(key, true) {
			t.Fatalf("%s: page scan off=%v on=%v", key, pageScanSupported(key, false), pageScanSupported(key, true))
		}
	}
	if !pageScanSupported("dp3", true) || !pageScanSupported("gas-elpiji", true) {
		t.Fatal("BA without a Pertamina signature keep the page scan")
	}
}

// As in Banyumas (eight items) with signatory names on two lines, and even
// two items more.
func TestInlineTKDNWithMoreItemsFitsOnePage(t *testing.T) {
	logos := map[string][]byte{"logo-1": testPNG(t)}
	snapshot := sampleTKDNSnapshot()
	snapshot.Signatories.SupervisorName = "FAUZI NUR RIJAL, S.KOM."
	snapshot.Signatories.PertaminaRepName = "MUHAMMAD AINUL HABIBIY"
	snapshot.Signatories.Inline = true
	for extra := 0; extra <= 2; extra++ {
		if inline := mustRender(t)(RenderTKDN(snapshot, logos)); inline.PageCount != 1 {
			t.Fatalf("%d groups: inline %d pages", len(groupTKDNItems(snapshot.Items)), inline.PageCount)
		}
		snapshot.Items = append(snapshot.Items, TKDNItem{Name: fmt.Sprintf("Barang %d", extra), Brand: "N.A", QuantityPerPackage: 1})
	}
}

// As in Banyumas: long signatory names (three lines with the NIP) and a
// long PO number; every form still fits one page.
func TestInlinePemeriksaanWithLongNamesFitsOnePage(t *testing.T) {
	logos := map[string][]byte{"logo-1": testPNG(t)}
	for _, form := range samplePemeriksaanSnapshots() {
		form.Form.Note = ""
		form.PONumber = "2026/KSM-PO/XI/26362"
		form.Signatories.AgricultureOfficeName = "FADLI IRNANDA SAPUTRA, S.T."
		form.Signatories.AgricultureOfficeNIP = "199612132025051002"
		form.Signatories.InstallerName = "MUHAMAD WILDAN M"
		form.Signatories.SupervisorName = "FAUZI NUR RIJAL, S.KOM."
		form.Signatories.PertaminaRepName = "MUHAMMAD AINUL HABIBIY"
		form.Signatories.Inline = true
		if inline := mustRender(t)(RenderPemeriksaan([]PemeriksaanSnapshot{form}, logos)); inline.PageCount != 1 {
			t.Fatalf("%s: inline %d pages", form.Form.Code, inline.PageCount)
		}
	}
}
