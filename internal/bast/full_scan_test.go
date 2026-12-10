package bast

import (
	"bytes"
	"context"
	"errors"
	"io"
	"testing"

	"konkit/internal/auth"

	"github.com/go-pdf/fpdf"
)

func pdfWithPages(t *testing.T, pages int) []byte {
	t.Helper()
	doc := fpdf.New("P", "mm", "A4", "")
	for i := 0; i < pages; i++ {
		doc.AddPage()
	}
	var out bytes.Buffer
	if err := doc.Output(&out); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// fullScanRepositoryStub saves a job as if the worker processed it at once.
type fullScanRepositoryStub struct {
	saved  []byte
	code   string
	pages  int
	stored []byte
	jobs   []fullScanJob
}

func (s *fullScanRepositoryStub) GetFullScan(context.Context, string, string, string, auth.RegencyScope) (*FullScanMeta, error) {
	if s.saved == nil {
		return nil, nil
	}
	return &FullScanMeta{ContentCode: s.code, PageCount: s.pages}, nil
}
func (s *fullScanRepositoryStub) OpenFullScan(context.Context, string, string, string, auth.RegencyScope) (io.ReadCloser, error) {
	return io.NopCloser(bytes.NewReader(s.saved)), nil
}
func (s *fullScanRepositoryStub) OpenFullScanPage(_ context.Context, _, _, _ string, page int, _ auth.RegencyScope) ([]byte, error) {
	return pdfPages(s.saved, page, page)
}
func (s *fullScanRepositoryStub) DeleteFullScan(context.Context, auth.Principal, string, string, string, auth.RegencyScope, auth.ClientMeta) error {
	s.saved = nil
	return nil
}
func (s *fullScanRepositoryStub) StoreFullScanSource(_ context.Context, _, _ string, source io.Reader) (string, error) {
	data, err := io.ReadAll(source)
	s.stored = data
	return "source-key", err
}
func (s *fullScanRepositoryStub) CreateFullScanJob(_ context.Context, _ auth.Principal, job fullScanJob, _ int64, _ auth.RegencyScope, _ auth.ClientMeta) (string, error) {
	s.jobs = append(s.jobs, job)
	s.saved, s.code, s.pages = s.stored, job.Codes[0], job.DatePages[0]
	return "job-1", nil
}
func (s *fullScanRepositoryStub) FullScanProgress(context.Context, string, string, string) (*FullScanProgress, error) {
	return nil, nil
}

func scanUpload(data []byte) FullScanUpload {
	return FullScanUpload{Filename: "scan.pdf", Size: int64(len(data)), Source: bytes.NewReader(data)}
}

func TestFullScanUploadOfOneDateTakesAnyPageCount(t *testing.T) {
	code := "AAAA1111"
	repo := &fullScanRepositoryStub{}
	service := NewFullScanService(repo, map[string]FullScanDocument{"dp3": {
		Preview: func(context.Context, string, string, auth.RegencyScope) (AggregatePreview, error) {
			return AggregatePreview{PageCount: 3}, nil
		},
		Code: func(context.Context, string, string, auth.RegencyScope) (string, error) { return code, nil },
	}})
	ctx, scope := context.Background(), auth.RegencyScope{Unrestricted: true}

	// Fewer pages than printed: kept as uploaded.
	if err := service.Upload(ctx, auth.Principal{}, "dp3", "schedule-1", "2026-11-05", scanUpload(pdfWithPages(t, 2)), scope, auth.ClientMeta{}); err != nil {
		t.Fatal(err)
	}
	if job := repo.jobs[len(repo.jobs)-1]; job.DatePages[0] != 2 || job.TotalPages != 2 {
		t.Fatalf("job=%+v", job)
	}
	if err := service.Upload(ctx, auth.Principal{}, "dp3", "schedule-1", "2026-11-05", scanUpload([]byte("not a pdf")), scope, auth.ClientMeta{}); !errors.Is(err, ErrFullScanInvalid) {
		t.Fatalf("err=%v", err)
	}
	if err := service.Upload(ctx, auth.Principal{}, "dp3", "schedule-1", "2026-11-05", scanUpload(pdfWithPages(t, 3)), scope, auth.ClientMeta{}); err != nil {
		t.Fatal(err)
	}
	status, err := service.Status(ctx, "dp3", "schedule-1", "2026-11-05", scope)
	if err != nil || !status.Supported || status.PageCount != 3 || status.Scan == nil || !status.Scan.Valid || status.Scan.PageCount != 3 {
		t.Fatalf("status=%+v err=%v", status, err)
	}
	// The document changed after the scan: it has to be scanned again.
	code = "BBBB2222"
	if status, _ := service.Status(ctx, "dp3", "schedule-1", "2026-11-05", scope); status.Scan == nil || status.Scan.Valid {
		t.Fatalf("status after change=%+v", status.Scan)
	}
	// A BA without full scan support is refused.
	if err := service.Upload(ctx, auth.Principal{}, "gas-elpiji", "schedule-1", "2026-11-05", scanUpload(pdfWithPages(t, 3)), scope, auth.ClientMeta{}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("gas-elpiji err=%v", err)
	}
}

func TestFullScanUploadForAllDatesSplitsPagesPerDate(t *testing.T) {
	pagesPerDate := map[string]int{"2026-11-28": 2, "2026-11-29": 3}
	repo := &fullScanRepositoryStub{}
	service := NewFullScanService(repo, map[string]FullScanDocument{
		"ba-perorangan": {
			Preview: func(_ context.Context, _, date string, _ auth.RegencyScope) (AggregatePreview, error) {
				return AggregatePreview{PageCount: pagesPerDate[date]}, nil
			},
			Code: func(_ context.Context, _, date string, _ auth.RegencyScope) (string, error) { return "C" + date, nil },
			Dates: func(context.Context, string, auth.RegencyScope) ([]string, error) {
				return []string{"2026-11-28", "2026-11-29"}, nil
			},
		},
		"dp3": {
			Preview: func(context.Context, string, string, auth.RegencyScope) (AggregatePreview, error) {
				return AggregatePreview{PageCount: 5}, nil
			},
			Code: func(context.Context, string, string, auth.RegencyScope) (string, error) { return "C", nil },
		},
	})
	ctx, scope := context.Background(), auth.RegencyScope{Unrestricted: true}
	var pages *FullScanPageError
	if err := service.Upload(ctx, auth.Principal{}, "ba-perorangan", "schedule-1", AllDates, scanUpload(pdfWithPages(t, 4)), scope, auth.ClientMeta{}); !errors.As(err, &pages) || pages.Want != 5 {
		t.Fatalf("err=%v", err)
	}
	if err := service.Upload(ctx, auth.Principal{}, "ba-perorangan", "schedule-1", AllDates, scanUpload(pdfWithPages(t, 5)), scope, auth.ClientMeta{}); err != nil {
		t.Fatal(err)
	}
	job := repo.jobs[len(repo.jobs)-1]
	if len(job.Dates) != 2 || job.DatePages[0] != 2 || job.DatePages[1] != 3 || job.Codes[1] != "C2026-11-29" || job.TotalPages != 5 || job.SourceKey != "source-key" {
		t.Fatalf("job=%+v", job)
	}
	// Only BA with dates take one PDF for every date.
	if err := service.Upload(ctx, auth.Principal{}, "dp3", "schedule-1", AllDates, scanUpload(pdfWithPages(t, 5)), scope, auth.ClientMeta{}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("dp3 all dates err=%v", err)
	}
}

func TestFullScanFinalPDFUsesTheMatchingScan(t *testing.T) {
	rendered := []byte("%PDF-rendered")
	if got, err := fullScanFinalPDF(WetSignature{}, rendered); err != nil || !bytes.Equal(got, rendered) {
		t.Fatalf("digital: %q %v", got, err)
	}
	if _, err := fullScanFinalPDF(WetSignature{Full: true, Code: "C"}, rendered); !errors.Is(err, ErrFullScanRequired) {
		t.Fatalf("missing scan: %v", err)
	}
	scan := []byte("%PDF-scan")
	if got, err := fullScanFinalPDF(WetSignature{Full: true, Code: "C", FullPDF: scan}, rendered); err != nil || !bytes.Equal(got, scan) {
		t.Fatalf("scan: %q %v", got, err)
	}
}

type fullScanLoaderStub struct {
	exists bool
	pdf    []byte
	code   string
}

func (s fullScanLoaderStub) ResolveFullScan(context.Context, string, string, string) (bool, []byte, string, error) {
	return s.exists, s.pdf, s.code, nil
}

func TestLoadWetSignatureReportsFullScan(t *testing.T) {
	snapshot := map[string]string{"recipients": "x"}
	code := contentCode("dp3", "2026-11-05", snapshot)
	wet, _, err := loadWetSignature(context.Background(), fullScanLoaderStub{exists: true, pdf: []byte("%PDF"), code: code}, "s", "dp3", "2026-11-05", snapshot)
	if err != nil || !wet.Full || wet.Enabled || string(wet.FullPDF) != "%PDF" {
		t.Fatalf("wet=%+v err=%v", wet, err)
	}
	// A scan of other content is not used.
	wet, _, _ = loadWetSignature(context.Background(), fullScanLoaderStub{exists: true, pdf: []byte("%PDF"), code: "OTHER"}, "s", "dp3", "2026-11-05", snapshot)
	if !wet.Full || wet.FullPDF != nil {
		t.Fatalf("stale scan used: %+v", wet)
	}
	// No scan: falls through to the wet signature (none here).
	if wet, _, _ := loadWetSignature(context.Background(), fullScanLoaderStub{}, "s", "dp3", "2026-11-05", snapshot); wet.Full {
		t.Fatalf("wet=%+v", wet)
	}
}

func TestFullScanPreviewShowsTheMatchingScan(t *testing.T) {
	scan := pdfWithPages(t, 2)
	if pdf, pages := fullScanPreview(WetSignature{Full: true, FullPDF: scan}, []byte("%PDF-system"), 3); !bytes.Equal(pdf, scan) || pages != 2 {
		t.Fatalf("pages=%d", pages)
	}
	if pdf, pages := fullScanPreview(WetSignature{Full: true}, []byte("%PDF-system"), 3); string(pdf) != "%PDF-system" || pages != 3 {
		t.Fatalf("without scan pages=%d", pages)
	}
	// Printing renders the system BA even with a scan.
	snapshot := map[string]string{"recipients": "x"}
	code := contentCode("dp3", "2026-11-05", snapshot)
	wet, _, _ := loadWetSignature(withSystemRender(context.Background()), fullScanLoaderStub{exists: true, pdf: scan, code: code}, "s", "dp3", "2026-11-05", snapshot)
	if !wet.Full || wet.FullPDF != nil {
		t.Fatalf("system render used the scan: %+v", wet.Full)
	}
}

func TestMergePDFsJoinsThePagesInOrder(t *testing.T) {
	merged, err := mergePDFs([][]byte{pdfWithPages(t, 1), pdfWithPages(t, 2), pdfWithPages(t, 1)})
	if err != nil || merged.PageCount != 4 {
		t.Fatalf("pages=%d err=%v", merged.PageCount, err)
	}
	if count, err := pdfPageCount(merged.PDF); err != nil || count != 4 {
		t.Fatalf("count=%d err=%v", count, err)
	}
	single := pdfWithPages(t, 2)
	if one, err := mergePDFs([][]byte{single}); err != nil || one.PageCount != 2 || !bytes.Equal(one.PDF, single) {
		t.Fatalf("single pages=%d err=%v", one.PageCount, err)
	}
}

func TestPDFPagesCutsOneRecipientOutOfTheScan(t *testing.T) {
	scan := pdfWithPages(t, 5)
	part, err := pdfPages(scan, 2, 3)
	if err != nil {
		t.Fatal(err)
	}
	if count, err := pdfPageCount(part); err != nil || count != 2 {
		t.Fatalf("count=%d err=%v", count, err)
	}
	if _, err := pdfPages(scan, 3, 2); err == nil {
		t.Fatal("reversed range accepted")
	}
	if _, err := pdfPages(scan, 0, 1); err == nil {
		t.Fatal("page 0 accepted")
	}
}

func TestGasElpijiSupportsFullScan(t *testing.T) {
	if !fullScanDocuments["gas-elpiji"] || overviewFullScanKeys["gas-elpiji"] != "gas-elpiji" {
		t.Fatal("gas elpiji should support pindai lengkap")
	}
}

func TestFullScanStatusDoesNotRenderTheBAWhenTheScanMatches(t *testing.T) {
	code, renders := "AAAA1111", 0
	repo := &fullScanRepositoryStub{}
	service := NewFullScanService(repo, map[string]FullScanDocument{"dp3": {
		Preview: func(context.Context, string, string, auth.RegencyScope) (AggregatePreview, error) {
			renders++
			return AggregatePreview{PageCount: 3}, nil
		},
		Code: func(context.Context, string, string, auth.RegencyScope) (string, error) { return code, nil },
	}})
	ctx, scope := context.Background(), auth.RegencyScope{Unrestricted: true}
	if err := service.Upload(ctx, auth.Principal{}, "dp3", "schedule-1", "2026-11-05", scanUpload(pdfWithPages(t, 3)), scope, auth.ClientMeta{}); err != nil {
		t.Fatal(err)
	}
	renders = 0
	status, err := service.Status(ctx, "dp3", "schedule-1", "2026-11-05", scope)
	if err != nil || status.PageCount != 3 || status.Scan == nil || !status.Scan.Valid {
		t.Fatalf("status=%+v err=%v", status, err)
	}
	if renders != 0 {
		t.Fatalf("BA rendered %d times for a matching scan", renders)
	}
	// Changed after the scan: the page count to print again comes from the BA.
	code = "BBBB2222"
	if status, _ := service.Status(ctx, "dp3", "schedule-1", "2026-11-05", scope); status.PageCount != 3 || renders != 1 {
		t.Fatalf("status=%+v renders=%d", status, renders)
	}
}

func TestScanAggregateTypes(t *testing.T) {
	cases := map[string][2]string{
		"tkdn":                     {"tkdn", ""},
		"rekap-harian":             {"daily_recap", ""},
		"closing-titik-serah@loc1": {"closing_titik_serah:loc1", ""},
		"ba-pemeriksaan":           {"", "pemeriksaan:"},
		"ba-perorangan":            {"", ""},
	}
	for key, want := range cases {
		if exact, prefix := scanAggregateTypes(key); exact != want[0] || prefix != want[1] {
			t.Errorf("%s: %q %q", key, exact, prefix)
		}
	}
}

func TestFinalNeedsSignedScan(t *testing.T) {
	RequireSignedScan = true
	defer func() { RequireSignedScan = false }()
	if _, err := fullScanFinalPDF(WetSignature{}, []byte("system")); !errors.Is(err, ErrSignedScanRequired) {
		t.Fatalf("no scan: err=%v", err)
	}
	if pdf, err := fullScanFinalPDF(WetSignature{Full: true, FullPDF: []byte("scan")}, []byte("system")); err != nil || string(pdf) != "scan" {
		t.Fatalf("scan: %q %v", pdf, err)
	}
}
