package bast

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"konkit/internal/audit"
	"konkit/internal/auth"

	"github.com/jackc/pgx/v5"
	pdfapi "github.com/pdfcpu/pdfcpu/pkg/api"
)

// Pindai lengkap: seluruh BA dicetak, ditandatangani dan diparaf basah, lalu
// semua halamannya dipindai (atau PDF hasil pindai diunggah). Selama ada
// pindaian, PDF pindaian itulah yang menjadi preview dan PDF final; snapshot
// data BA tetap disimpan seperti biasa. Tanpa pindaian BA dibuat sistem
// (tanda tangan digital, atau halaman tanda tangan basah). Kode isi (sama
// dengan tanda tangan basah) mengikat pindaian ke isi BA: bila isi berubah,
// finalisasi menunggu pindaian ulang (atau pindaian dihapus).

// WetMode adalah mode tanda tangan satu BA dari panel Penandatangan:
// halaman tanda tangan basah (Wet) atau digital.
type WetMode struct {
	Wet bool
}

// fullScanDocuments adalah BA yang mendukung pindai lengkap.
var fullScanDocuments = map[string]bool{
	"dp3": true, "rekap-harian": true, "closing-titik-serah": true,
	"closing-kabupaten": true, "servis-berkala": true, "tkdn": true,
	"ba-perorangan": true, "gas-elpiji": true, "ba-pemeriksaan": true,
}

// MaxFullScanBytes membatasi PDF pindaian satu unggahan. PDF disimpan di
// penyimpanan berkas dan dipecah per halaman di latar belakang, jadi pindaian
// asli ratusan halaman tidak perlu dikecilkan.
const MaxFullScanBytes = 500 << 20

var (
	// ErrFullScanRequired: pindaian lengkap BA ini dibuat untuk isi lama;
	// perlu dipindai ulang atau dihapus sebelum finalisasi.
	ErrFullScanRequired = errors.New("full document scan does not match the document")
	// ErrSignedScanRequired: a BA is final only with its signed scan.
	ErrSignedScanRequired = errors.New("upload the signed scan before finalizing")
	// ErrScanProcessing: the scan is uploaded but not stored yet; the BA is
	// finalized by itself once it is.
	ErrScanProcessing = errors.New("signed scan is still being processed")
	// ErrFullScanInvalid: berkas bukan PDF yang dapat dibaca atau terlalu besar.
	ErrFullScanInvalid = errors.New("full document scan must be a readable PDF up to 500 MB")
)

// FullScanPageError: jumlah halaman pindaian tidak sama dengan BA yang dicetak.
type FullScanPageError struct{ Want, Got int }

func (e *FullScanPageError) Error() string {
	return fmt.Sprintf("full document scan has %d pages, the document has %d", e.Got, e.Want)
}

// systemRenderKey: Preview merender BA buatan sistem walau pindaian lengkap
// sudah ada (untuk dicetak, dan menghitung halaman yang harus dipindai).
type systemRenderKey struct{}

func withSystemRender(ctx context.Context) context.Context {
	return context.WithValue(ctx, systemRenderKey{}, true)
}

func systemRender(ctx context.Context) bool {
	value, _ := ctx.Value(systemRenderKey{}).(bool)
	return value
}

// blankPrintKey: BA dicetak tanpa tanda tangan dan stempel digital, untuk
// ditandatangani di kertas lalu dipindai lengkap.
type blankPrintKey struct{}

func blankPrint(ctx context.Context) bool {
	value, _ := ctx.Value(blankPrintKey{}).(bool)
	return value
}

// fullScanPreview: preview BA menampilkan pindaian yang cocok bila ada.
func fullScanPreview(wet WetSignature, pdf []byte, pages int) ([]byte, int) {
	if !wet.Full || len(wet.FullPDF) == 0 {
		return pdf, pages
	}
	if count, err := pdfPageCount(wet.FullPDF); err == nil {
		pages = count
	}
	return wet.FullPDF, pages
}

// RequireSignedScan makes finalizing a BA without its signed scan fail. On in
// the server (cmd/server); tests that finalize system BA leave it off.
var RequireSignedScan = false

type scanJobChecker interface {
	ScanJobPending(ctx context.Context, scheduleID, documentKey, date string) bool
}

// ScanJobPending: an uploaded scan of the date is still waiting or being
// processed.
func (r *Repository) ScanJobPending(ctx context.Context, scheduleID, documentKey, date string) bool {
	var pending bool
	_ = r.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM bast_full_scan_jobs WHERE schedule_id::text=$1 AND document_key=$2 AND $3::date = ANY(dates) AND status IN ('pending','processing'))`, scheduleID, documentKey, date).Scan(&pending)
	return pending
}

type fullScanLoader interface {
	ResolveFullScan(ctx context.Context, scheduleID, documentKey, date string) (exists bool, pdf []byte, code string, err error)
}

// loadFullScan: ok bila mode pindai lengkap berlaku untuk BA ini.
func loadFullScan(ctx context.Context, repository any, scheduleID, documentKey, date, code string) (WetSignature, bool, error) {
	if !fullScanDocuments[wetBaseKey(documentKey)] {
		return WetSignature{}, false, nil
	}
	loader, ok := repository.(fullScanLoader)
	if !ok {
		return WetSignature{}, false, nil
	}
	exists, pdf, scanCode, err := loader.ResolveFullScan(ctx, scheduleID, documentKey, date)
	if err != nil {
		return WetSignature{}, false, err
	}
	if !exists {
		if pending, ok := repository.(scanJobChecker); ok && pending.ScanJobPending(ctx, scheduleID, documentKey, date) {
			return WetSignature{Processing: true}, false, nil
		}
		return WetSignature{}, false, nil
	}
	wet := WetSignature{Full: true, Code: code}
	if len(pdf) > 0 && scanCode == code && !systemRender(ctx) {
		wet.FullPDF = pdf
	}
	return wet, true, nil
}

// fullScanFinalPDF: PDF yang disimpan saat finalisasi; pindaian bila mode
// pindai lengkap aktif (wajib ada), selain itu PDF buatan sistem.
func fullScanFinalPDF(wet WetSignature, rendered []byte) ([]byte, error) {
	if !wet.Full {
		// Stamps are always wet: the signed scan is the final, also in digital
		// mode, on the app (any version) and the website (user, 2026-12-08).
		if wet.Processing {
			return nil, ErrScanProcessing
		}
		if RequireSignedScan {
			return nil, ErrSignedScanRequired
		}
		return rendered, nil
	}
	if len(wet.FullPDF) == 0 {
		return nil, ErrFullScanRequired
	}
	return wet.FullPDF, nil
}

// pdfPages returns pages start..end (1-based, inclusive) of a PDF.
func pdfPages(data []byte, start, end int) ([]byte, error) {
	if start < 1 || end < start {
		return nil, fmt.Errorf("invalid page range %d-%d", start, end)
	}
	var out bytes.Buffer
	if err := pdfapi.Trim(bytes.NewReader(data), &out, []string{fmt.Sprintf("%d-%d", start, end)}, nil); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// pdfPageCount membaca jumlah halaman PDF; galat berarti bukan PDF yang sah.
func pdfPageCount(data []byte) (int, error) {
	count, err := pdfapi.PageCount(bytes.NewReader(data), nil)
	if err != nil || count < 1 {
		return 0, ErrFullScanInvalid
	}
	return count, nil
}

// ── Repository ──────────────────────────────────────────────────────────

// FullScanMeta menjelaskan pindaian lengkap yang tersimpan.
type FullScanMeta struct {
	ContentCode string
	PageCount   int
	ByteSize    int
	UploadedAt  time.Time
}

// ResolveFullScan mengembalikan pindaian lengkap BA ini (exists false bila
// belum ada).
func (r *Repository) ResolveFullScan(ctx context.Context, scheduleID, documentKey, date string) (bool, []byte, string, error) {
	var pdf []byte
	var code string
	var storageKey *string
	err := r.pool.QueryRow(ctx, `SELECT pdf, content_code, storage_key FROM bast_full_scans WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date`, scheduleID, documentKey, date).Scan(&pdf, &code, &storageKey)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil, "", nil
	}
	if err != nil {
		return false, nil, "", fmt.Errorf("resolve full scan: %w", err)
	}
	if pdf == nil && storageKey != nil {
		if pdf, err = r.readStored(ctx, *storageKey); err != nil {
			return false, nil, "", err
		}
	}
	return true, pdf, code, nil
}

func (r *Repository) GetFullScan(ctx context.Context, scheduleID, documentKey, date string, scope auth.RegencyScope) (*FullScanMeta, error) {
	var meta FullScanMeta
	err := r.pool.QueryRow(ctx, `
		SELECT s.content_code, s.page_count, s.byte_size, s.uploaded_at FROM bast_full_scans s
		JOIN program_schedules ps ON ps.id = s.schedule_id
		WHERE s.schedule_id::text=$1 AND s.document_key=$2 AND s.document_date=$3::date AND ($4 OR ps.regency_id::text = ANY($5))
	`, scheduleID, documentKey, date, scope.Unrestricted, scope.RegencyIDs).Scan(&meta.ContentCode, &meta.PageCount, &meta.ByteSize, &meta.UploadedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get full scan: %w", err)
	}
	return &meta, nil
}

func (r *Repository) OpenFullScan(ctx context.Context, scheduleID, documentKey, date string, scope auth.RegencyScope) (io.ReadCloser, error) {
	var pdf []byte
	var storageKey *string
	err := r.pool.QueryRow(ctx, `
		SELECT s.pdf, s.storage_key FROM bast_full_scans s
		JOIN program_schedules ps ON ps.id = s.schedule_id
		WHERE s.schedule_id::text=$1 AND s.document_key=$2 AND s.document_date=$3::date AND ($4 OR ps.regency_id::text = ANY($5))
	`, scheduleID, documentKey, date, scope.Unrestricted, scope.RegencyIDs).Scan(&pdf, &storageKey)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("open full scan: %w", err)
	}
	if pdf == nil && storageKey != nil {
		storage, err := r.scanStorage()
		if err != nil {
			return nil, err
		}
		return storage.Open(ctx, *storageKey)
	}
	return io.NopCloser(bytes.NewReader(pdf)), nil
}

// OpenFullScanPage: satu halaman pindaian (dari berkas halaman, atau dipotong
// dari pindaian lama di database).
func (r *Repository) OpenFullScanPage(ctx context.Context, scheduleID, documentKey, date string, page int, scope auth.RegencyScope) ([]byte, error) {
	var pdf []byte
	var pageKey *string
	err := r.pool.QueryRow(ctx, `
		SELECT s.pdf, p.storage_key FROM bast_full_scans s
		JOIN program_schedules ps ON ps.id = s.schedule_id
		LEFT JOIN bast_full_scan_pages p ON p.schedule_id=s.schedule_id AND p.document_key=s.document_key AND p.document_date=s.document_date AND p.page_no=$6
		WHERE s.schedule_id::text=$1 AND s.document_key=$2 AND s.document_date=$3::date AND ($4 OR ps.regency_id::text = ANY($5))
	`, scheduleID, documentKey, date, scope.Unrestricted, scope.RegencyIDs, page).Scan(&pdf, &pageKey)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("open full scan page: %w", err)
	}
	if pageKey != nil {
		return r.readStored(ctx, *pageKey)
	}
	if pdf == nil {
		return nil, ErrNotFound
	}
	count, err := pdfPageCount(pdf)
	if err != nil || page < 1 || page > count {
		return nil, ErrNotFound
	}
	return pdfPages(pdf, page, page)
}

func (r *Repository) PutFullScan(ctx context.Context, actor auth.Principal, scheduleID, documentKey, date, code string, pageCount int, pdf []byte, scope auth.RegencyScope, meta auth.ClientMeta) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin full scan: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := lockSchedule(ctx, tx, scheduleID, scope); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO bast_full_scans(schedule_id, document_key, document_date, content_code, page_count, pdf, byte_size, uploaded_by)
		VALUES ($1::uuid, $2, $3::date, $4, $5, $6, $7, NULLIF($8,'')::uuid)
		ON CONFLICT (schedule_id, document_key, document_date) DO UPDATE SET content_code=EXCLUDED.content_code, page_count=EXCLUDED.page_count, pdf=EXCLUDED.pdf, byte_size=EXCLUDED.byte_size, uploaded_by=EXCLUDED.uploaded_by, uploaded_at=now()
	`, scheduleID, documentKey, date, code, pageCount, pdf, len(pdf), actor.UserID); err != nil {
		return fmt.Errorf("save full scan: %w", err)
	}
	if err := audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: "bast.full_scan_uploaded", ResourceType: "bast_full_scan", ResourceID: scheduleID, Metadata: map[string]any{"document_key": documentKey, "document_date": date, "content_code": code, "page_count": pageCount}, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (r *Repository) DeleteFullScan(ctx context.Context, actor auth.Principal, scheduleID, documentKey, date string, scope auth.RegencyScope, meta auth.ClientMeta) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin delete full scan: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := lockSchedule(ctx, tx, scheduleID, scope); err != nil {
		return err
	}
	stored, err := storedScanKeys(ctx, tx, scheduleID, documentKey, date)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM bast_full_scans WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date`, scheduleID, documentKey, date); err != nil {
		return fmt.Errorf("delete full scan: %w", err)
	}
	cancelled := int64(0)
	if cancelFinalFrom(ctx) {
		exact, prefix := scanAggregateTypes(documentKey)
		if exact != "" || prefix != "" {
			rows, err := tx.Query(ctx, `UPDATE bast_aggregate_documents SET status='superseded', updated_at=now()
				WHERE schedule_id::text=$1 AND document_date=$2::date AND status IN ('active','stale')
				AND (document_type=$3 OR ($4 <> '' AND document_type LIKE $4 || '%'))
				RETURNING COALESCE(storage_key,'')`, scheduleID, date, exact, prefix)
			if err != nil {
				return fmt.Errorf("cancel final with full scan: %w", err)
			}
			// The cancelled finals leave the folder too, not only the scan.
			finals, err := pgx.CollectRows(rows, pgx.RowTo[string])
			if err != nil {
				return fmt.Errorf("cancel final with full scan: %w", err)
			}
			cancelled = int64(len(finals))
			stored = append(stored, finals...)
			if exact == AggregateDocumentGasElpiji && cancelled > 0 {
				if _, err := tx.Exec(ctx, `UPDATE bast_aggregate_documents SET status='stale', updated_at=now() WHERE schedule_id::text=$1 AND document_type=$2 AND status='active'`, scheduleID, AggregateDocumentGasElpijiMerged); err != nil {
					return fmt.Errorf("mark merged gas stale: %w", err)
				}
			}
		}
	}
	if err := audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: "bast.full_scan_deleted", ResourceType: "bast_full_scan", ResourceID: scheduleID, Metadata: map[string]any{"document_key": documentKey, "document_date": date, "finals_cancelled": cancelled}, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	r.deleteStored(ctx, stored)
	return nil
}

// ── Service ─────────────────────────────────────────────────────────────

type fullScanRepository interface {
	GetFullScan(context.Context, string, string, string, auth.RegencyScope) (*FullScanMeta, error)
	OpenFullScan(context.Context, string, string, string, auth.RegencyScope) (io.ReadCloser, error)
	OpenFullScanPage(context.Context, string, string, string, int, auth.RegencyScope) ([]byte, error)
	DeleteFullScan(context.Context, auth.Principal, string, string, string, auth.RegencyScope, auth.ClientMeta) error
	StoreFullScanSource(context.Context, string, string, io.Reader) (string, error)
	CreateFullScanJob(context.Context, auth.Principal, fullScanJob, int64, auth.RegencyScope, auth.ClientMeta) (string, error)
	FullScanProgress(context.Context, string, string, string) (*FullScanProgress, error)
}

// FullScanDocument adalah satu BA yang mendukung pindai lengkap: Preview
// merender BA lengkap (yang dicetak), Code mengembalikan kode isinya. Dates
// (opsional) adalah tanggal BA berurutan, untuk satu PDF berisi semua
// tanggal (BA Perorangan).
type FullScanDocument struct {
	Preview func(ctx context.Context, scheduleID, date string, scope auth.RegencyScope) (AggregatePreview, error)
	Code    func(ctx context.Context, scheduleID, date string, scope auth.RegencyScope) (string, error)
	Dates   func(ctx context.Context, scheduleID string, scope auth.RegencyScope) ([]string, error)
}

// AllDates: unggahan satu PDF untuk semua tanggal BA, urut seperti dicetak.
const AllDates = "all"

// WetPageCode adalah Code untuk BA yang mendukung tanda tangan basah: kode
// isi dari halaman tanda tangannya.
func WetPageCode(previewer WetPreviewer) func(context.Context, string, string, auth.RegencyScope) (string, error) {
	return func(ctx context.Context, scheduleID, date string, scope auth.RegencyScope) (string, error) {
		pageCtx, request := withWetPage(ctx)
		if _, err := previewer.Preview(pageCtx, scheduleID, date, scope); err != nil {
			return "", err
		}
		return request.code, nil
	}
}

// FullScanStatus adalah status pindai lengkap satu BA pada satu tanggal.
type FullScanStatus struct {
	Supported bool   `json:"supported"`
	Enabled   bool   `json:"enabled"`
	Code      string `json:"code,omitempty"`
	// PageCount: jumlah halaman BA yang dicetak (pindaian harus sama).
	PageCount int           `json:"page_count,omitempty"`
	Scan      *FullScanView `json:"scan,omitempty"`
	// Processing: unggahan yang sedang dipecah (atau gagal dipecah).
	Processing *FullScanProgress `json:"processing,omitempty"`
	// MultiDate: BA ini bisa diunggah satu PDF untuk semua tanggal.
	MultiDate bool `json:"multi_date,omitempty"`
	// Final: the BA of this date is final (its own row offers its actions).
	Final bool `json:"final,omitempty"`
}

type finalChecker interface {
	HasActiveFinal(ctx context.Context, scheduleID, documentKey, date string) bool
}

// HasActiveFinal: the BA of a full-scan key has an active final on the date.
func (r *Repository) HasActiveFinal(ctx context.Context, scheduleID, documentKey, date string) bool {
	exact, prefix := scanAggregateTypes(documentKey)
	if exact == "" && prefix == "" {
		return false
	}
	var found bool
	_ = r.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM bast_aggregate_documents WHERE schedule_id::text=$1 AND document_date=$2::date AND status='active'
		AND (document_type=$3 OR ($4 <> '' AND document_type LIKE $4 || '%')))`, scheduleID, date, exact, prefix).Scan(&found)
	return found
}

type finalDateLister interface {
	FinalDates(ctx context.Context, scheduleID, documentKey string, scope auth.RegencyScope) ([]string, error)
}

// FinalDates: the dates on which the BA of a full-scan key has an active
// final or a signed scan, so a panel can open them without guessing.
func (r *Repository) FinalDates(ctx context.Context, scheduleID, documentKey string, scope auth.RegencyScope) ([]string, error) {
	exact, prefix := scanAggregateTypes(documentKey)
	rows, err := r.pool.Query(ctx, `
		SELECT DISTINCT d::text FROM (
			SELECT a.document_date AS d, a.schedule_id FROM bast_aggregate_documents a
			WHERE a.schedule_id::text=$1 AND a.status='active' AND ((a.document_type=$3 AND $3 <> '') OR ($4 <> '' AND a.document_type LIKE $4 || '%'))
			UNION
			SELECT s.document_date, s.schedule_id FROM bast_full_scans s WHERE s.schedule_id::text=$1 AND s.document_key=$2
		) x JOIN program_schedules ps ON ps.id = x.schedule_id
		WHERE $5 OR ps.regency_id::text = ANY($6)
		ORDER BY 1`, scheduleID, documentKey, exact, prefix, scope.Unrestricted, scope.RegencyIDs)
	if err != nil {
		return nil, fmt.Errorf("list final dates: %w", err)
	}
	dates, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, fmt.Errorf("list final dates: %w", err)
	}
	return dates, nil
}

// Dates lists the dates on which the BA is final or scanned.
func (s *FullScanService) Dates(ctx context.Context, documentKey, scheduleID string, scope auth.RegencyScope) ([]string, error) {
	if _, ok := s.document(documentKey); !ok || strings.TrimSpace(scheduleID) == "" {
		return nil, ErrInvalidInput
	}
	lister, ok := s.repository.(finalDateLister)
	if !ok {
		return []string{}, nil
	}
	key, err := s.scanKey(ctx, documentKey, scheduleID, scope)
	if err != nil {
		return nil, err
	}
	return lister.FinalDates(ctx, strings.TrimSpace(scheduleID), key, scope)
}

// FullScanView: Valid false berarti isi BA berubah setelah dipindai.
type FullScanView struct {
	UploadedAt time.Time `json:"uploaded_at"`
	PageCount  int       `json:"page_count"`
	ByteSize   int       `json:"byte_size"`
	Valid      bool      `json:"valid"`
}

// FullScanUpload adalah satu PDF pindaian yang diunggah.
type FullScanUpload struct {
	Filename string
	Size     int64
	Source   io.ReadSeeker
}

type FullScanService struct {
	repository fullScanRepository
	documents  map[string]FullScanDocument
	wake       func()
	// moveFinalize and movePrepare: see SetMover.
	moveFinalize ScanFinalizer
	movePrepare  map[string]MovePrepare
}

func NewFullScanService(repository fullScanRepository, documents map[string]FullScanDocument) *FullScanService {
	return &FullScanService{repository: repository, documents: documents}
}

// SetWorker: unggahan baru membangunkan pekerja pemecah pindaian.
func (s *FullScanService) SetWorker(wake func()) { s.wake = wake }

func (s *FullScanService) document(documentKey string) (FullScanDocument, bool) {
	document, ok := s.documents[documentKey]
	return document, ok && fullScanDocuments[documentKey] && document.Preview != nil && document.Code != nil
}

// Print merender BA lengkap untuk dicetak dan ditandatangani.
func (s *FullScanService) Print(ctx context.Context, documentKey, scheduleID, date string, scope auth.RegencyScope) (AggregatePreview, error) {
	document, ok := s.document(documentKey)
	if !ok || !validWetInput(scheduleID, date) {
		return AggregatePreview{}, ErrInvalidInput
	}
	printCtx := context.WithValue(withSystemRender(ctx), blankPrintKey{}, true)
	return document.Preview(printCtx, strings.TrimSpace(scheduleID), strings.TrimSpace(date), scope)
}

func (s *FullScanService) Status(ctx context.Context, documentKey, scheduleID, date string, scope auth.RegencyScope) (FullScanStatus, error) {
	document, ok := s.document(documentKey)
	if !ok {
		return FullScanStatus{}, nil
	}
	if !validWetInput(scheduleID, date) {
		return FullScanStatus{}, ErrInvalidInput
	}
	scheduleID, date = strings.TrimSpace(scheduleID), strings.TrimSpace(date)
	status := FullScanStatus{Supported: true, MultiDate: document.Dates != nil}
	if code, err := document.Code(ctx, scheduleID, date, scope); err == nil {
		status.Code = code
	}
	key, err := s.scanKey(ctx, documentKey, scheduleID, scope)
	if err != nil {
		return FullScanStatus{}, err
	}
	meta, err := s.repository.GetFullScan(ctx, scheduleID, key, date, scope)
	if err != nil {
		return FullScanStatus{}, err
	}
	if meta != nil {
		status.Scan = &FullScanView{UploadedAt: meta.UploadedAt, PageCount: meta.PageCount, ByteSize: meta.ByteSize, Valid: status.Code != "" && meta.ContentCode == status.Code}
	}
	// A matching scan has the printed BA's page count already: rendering the
	// BA again (hundreds of recipients for BA Perorangan) only to count its
	// pages made opening the preview wait seconds.
	if status.Scan != nil && status.Scan.Valid {
		status.PageCount = meta.PageCount
	} else if preview, err := document.Preview(withSystemRender(ctx), scheduleID, date, scope); err == nil {
		status.PageCount = preview.PageCount
	}
	if status.Processing, err = s.repository.FullScanProgress(ctx, scheduleID, key, date); err != nil {
		return FullScanStatus{}, err
	}
	if checker, ok := s.repository.(finalChecker); ok {
		status.Final = checker.HasActiveFinal(ctx, scheduleID, key, date)
	}
	return status, nil
}

// Upload menyimpan PDF pindaian bila jumlah halamannya sama dengan BA yang
// dicetak (date "all": jumlah semua tanggal), lalu pekerja latar belakang
// memecahnya per tanggal dan per halaman.
func (s *FullScanService) Upload(ctx context.Context, actor auth.Principal, documentKey, scheduleID, date string, upload FullScanUpload, scope auth.RegencyScope, meta auth.ClientMeta) error {
	document, ok := s.document(documentKey)
	date = strings.TrimSpace(date)
	allDates := date == AllDates
	if !ok || (allDates && document.Dates == nil) || (!allDates && !validWetInput(scheduleID, date)) || strings.TrimSpace(scheduleID) == "" {
		return ErrInvalidInput
	}
	if upload.Source == nil || upload.Size <= 0 || upload.Size > MaxFullScanBytes {
		return ErrFullScanInvalid
	}
	got, err := pdfapi.PageCount(upload.Source, nil)
	if err != nil || got < 1 {
		return ErrFullScanInvalid
	}
	scheduleID = strings.TrimSpace(scheduleID)
	dates := []string{date}
	if allDates {
		if dates, err = document.Dates(ctx, scheduleID, scope); err != nil {
			return err
		}
		if len(dates) == 0 {
			return ErrNoRecipients
		}
	}
	job := fullScanJob{ScheduleID: scheduleID, Dates: dates, TotalPages: got}
	want := 0
	for _, day := range dates {
		preview, err := document.Preview(withSystemRender(ctx), scheduleID, day, scope)
		if err != nil {
			return err
		}
		code, err := document.Code(ctx, scheduleID, day, scope)
		if err != nil {
			return err
		}
		pages := preview.PageCount
		if pages < 1 {
			pages = got
		}
		want += pages
		job.DatePages = append(job.DatePages, pages)
		job.Codes = append(job.Codes, code)
	}
	if got != want {
		// One date: the scan is used as uploaded, whatever its page count
		// (field teams add or drop pages; user, 2026-12-10). Several dates
		// still need the exact count, to cut the PDF per date.
		if len(dates) > 1 {
			return &FullScanPageError{Want: want, Got: got}
		}
		job.DatePages[0] = got
	}
	if job.DocumentKey, err = s.scanKey(ctx, documentKey, scheduleID, scope); err != nil {
		return err
	}
	if _, err := upload.Source.Seek(0, io.SeekStart); err != nil {
		return err
	}
	filename := "Pindaian " + strings.ReplaceAll(documentKey, "-", " ") + " " + date + ".pdf"
	if job.SourceKey, err = s.repository.StoreFullScanSource(ctx, scheduleID, filename, upload.Source); err != nil {
		return err
	}
	if _, err := s.repository.CreateFullScanJob(ctx, actor, job, upload.Size, scope, meta); err != nil {
		return err
	}
	if s.wake != nil {
		s.wake()
	}
	return nil
}

func (s *FullScanService) Delete(ctx context.Context, actor auth.Principal, documentKey, scheduleID, date string, scope auth.RegencyScope, meta auth.ClientMeta) error {
	if _, ok := s.document(documentKey); !ok || !validWetInput(scheduleID, date) {
		return ErrInvalidInput
	}
	key, err := s.scanKey(ctx, documentKey, scheduleID, scope)
	if err != nil {
		return err
	}
	return s.repository.DeleteFullScan(ctx, actor, strings.TrimSpace(scheduleID), key, strings.TrimSpace(date), scope, meta)
}

func (s *FullScanService) Open(ctx context.Context, documentKey, scheduleID, date string, scope auth.RegencyScope) (io.ReadCloser, error) {
	if _, ok := s.document(documentKey); !ok || !validWetInput(scheduleID, date) {
		return nil, ErrInvalidInput
	}
	key, err := s.scanKey(ctx, documentKey, scheduleID, scope)
	if err != nil {
		return nil, err
	}
	return s.repository.OpenFullScan(ctx, strings.TrimSpace(scheduleID), key, strings.TrimSpace(date), scope)
}

// Page: satu halaman pindaian, untuk preview halaman demi halaman.
func (s *FullScanService) Page(ctx context.Context, documentKey, scheduleID, date string, page int, scope auth.RegencyScope) ([]byte, error) {
	if _, ok := s.document(documentKey); !ok || !validWetInput(scheduleID, date) || page < 1 {
		return nil, ErrInvalidInput
	}
	key, err := s.scanKey(ctx, documentKey, scheduleID, scope)
	if err != nil {
		return nil, err
	}
	return s.repository.OpenFullScanPage(ctx, strings.TrimSpace(scheduleID), key, strings.TrimSpace(date), page, scope)
}

// scanPreviewReader: repository yang menyimpan preview cepat (pekerja).
type scanPreviewReader interface {
	scanPreview(context.Context, string, string, string, int) (ScanPreview, error)
	scanThumb(context.Context, string, string, string, int) ([]byte, error)
}

// Preview: penerima dan halamannya beserta halaman yang punya thumbnail,
// dibaca dari yang disiapkan pekerja (tanpa render). ErrNotFound bila
// tanggal ini belum punya pindaian.
func (s *FullScanService) Preview(ctx context.Context, documentKey, scheduleID, date string, scope auth.RegencyScope) (ScanPreview, error) {
	meta, key, err := s.storedMeta(ctx, documentKey, scheduleID, date, scope)
	if err != nil {
		return ScanPreview{}, err
	}
	reader, ok := s.repository.(scanPreviewReader)
	if !ok {
		return ScanPreview{PageCount: meta.PageCount, Thumbs: []int{}, Recipients: []ScanRecipient{}}, nil
	}
	return reader.scanPreview(ctx, strings.TrimSpace(scheduleID), key, strings.TrimSpace(date), meta.PageCount)
}

// Thumb: JPG kecil satu halaman pindaian. ErrNotFound bila halaman itu tidak
// punya thumbnail (browser menggambar halamannya).
func (s *FullScanService) Thumb(ctx context.Context, documentKey, scheduleID, date string, page int, scope auth.RegencyScope) ([]byte, error) {
	if page < 1 {
		return nil, ErrInvalidInput
	}
	_, key, err := s.storedMeta(ctx, documentKey, scheduleID, date, scope)
	if err != nil {
		return nil, err
	}
	reader, ok := s.repository.(scanPreviewReader)
	if !ok {
		return nil, ErrNotFound
	}
	return reader.scanThumb(ctx, strings.TrimSpace(scheduleID), key, strings.TrimSpace(date), page)
}

// storedMeta: pindaian tersimpan tanggal ini (juga memeriksa akses kabupaten).
func (s *FullScanService) storedMeta(ctx context.Context, documentKey, scheduleID, date string, scope auth.RegencyScope) (*FullScanMeta, string, error) {
	if _, ok := s.document(documentKey); !ok || !validWetInput(scheduleID, date) {
		return nil, "", ErrInvalidInput
	}
	key, err := s.scanKey(ctx, documentKey, scheduleID, scope)
	if err != nil {
		return nil, "", err
	}
	meta, err := s.repository.GetFullScan(ctx, strings.TrimSpace(scheduleID), key, strings.TrimSpace(date), scope)
	if err != nil {
		return nil, "", err
	}
	if meta == nil {
		return nil, "", ErrNotFound
	}
	return meta, key, nil
}

// scanKey: BA Serah Terima menyimpan satu pindaian per titik serah, sama
// seperti tanda tangan basah.
func (s *FullScanService) scanKey(ctx context.Context, documentKey, scheduleID string, scope auth.RegencyScope) (string, error) {
	if documentKey != "closing-titik-serah" {
		return documentKey, nil
	}
	lister, ok := s.repository.(handoverLocationLister)
	if !ok {
		return documentKey, nil
	}
	locations, err := lister.ListHandoverLocations(ctx, strings.TrimSpace(scheduleID), scope)
	if err != nil {
		return "", err
	}
	location, err := pickHandoverLocation(locations, handoverLocationFrom(ctx))
	if err != nil {
		return "", err
	}
	return closingWetKey(location.ID), nil
}

type cancelFinalKey struct{}

// WithCancelFinal makes deleting a full scan also cancel the final made from
// it: uploading is finalizing (user, 2026-12-08), so deleting the scan takes
// the BA back to not final, like deleting a Training sheet.
func WithCancelFinal(ctx context.Context) context.Context {
	return context.WithValue(ctx, cancelFinalKey{}, true)
}

func cancelFinalFrom(ctx context.Context) bool {
	value, _ := ctx.Value(cancelFinalKey{}).(bool)
	return value
}

// scanAggregateTypes maps a full-scan key to the aggregate document type of
// its final: one exact type, or a prefix (Pemeriksaan forms). BA Perorangan
// bundles are not aggregates and are left alone.
func scanAggregateTypes(documentKey string) (exact, prefix string) {
	if location, found := strings.CutPrefix(documentKey, "closing-titik-serah@"); found {
		return "closing_titik_serah:" + location, ""
	}
	switch documentKey {
	case "dp3":
		return "dp3", ""
	case "rekap-harian":
		return "daily_recap", ""
	case "closing-kabupaten":
		return "closing_kabupaten", ""
	case "servis-berkala":
		return "servis_berkala", ""
	case "tkdn":
		return "tkdn", ""
	case "gas-elpiji":
		return AggregateDocumentGasElpiji, ""
	case "ba-pemeriksaan":
		return "", "pemeriksaan:"
	}
	return "", ""
}

// scanKeyOfAggregate is the full-scan key of a final's BA; empty for finals
// whose scan is shared or kept apart (Pemeriksaan forms, merged Gas LPG).
func scanKeyOfAggregate(documentType string) string {
	if location, found := strings.CutPrefix(documentType, "closing_titik_serah:"); found {
		return "closing-titik-serah@" + location
	}
	switch documentType {
	case "dp3":
		return "dp3"
	case "daily_recap":
		return "rekap-harian"
	case "closing_kabupaten":
		return "closing-kabupaten"
	case "servis_berkala":
		return "servis-berkala"
	case "tkdn":
		return "tkdn"
	case AggregateDocumentGasElpiji:
		return "gas-elpiji"
	}
	return ""
}

// CancelFinal cancels a final BA (status superseded, kept in the history) and
// deletes the signed scan of its date, so the BA can be uploaded again. Any
// coordinator may do it (bast.manage, user 2026-12-08).
func (r *Repository) CancelFinal(ctx context.Context, actor auth.Principal, id string, scope auth.RegencyScope, meta auth.ClientMeta) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin cancel final: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var scheduleID, documentType, date string
	err = tx.QueryRow(ctx, `UPDATE bast_aggregate_documents d SET status='superseded', updated_at=now()
		FROM program_schedules ps
		WHERE ps.id=d.schedule_id AND d.id::text=$1 AND d.status IN ('active','stale') AND d.document_type <> $2
		AND ($3 OR ps.regency_id::text=ANY($4))
		RETURNING d.schedule_id::text, d.document_type, d.document_date::text`, strings.TrimSpace(id), AggregateDocumentGasElpijiMerged, scope.Unrestricted, scope.RegencyIDs).Scan(&scheduleID, &documentType, &date)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		return fmt.Errorf("cancel final: %w", err)
	}
	// Every version of this BA and date goes, with its PDF in the folder: a
	// cancelled BA left there looked like a duplicate of the next final.
	rows, err := tx.Query(ctx, `UPDATE bast_aggregate_documents SET status='superseded', updated_at=now()
		WHERE schedule_id::text=$1 AND document_type=$2 AND document_date=$3::date AND (status IN ('active','stale') OR id::text=$4)
		RETURNING COALESCE(storage_key,'')`, scheduleID, documentType, date, strings.TrimSpace(id))
	if err != nil {
		return fmt.Errorf("cancel other versions: %w", err)
	}
	stored, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return fmt.Errorf("cancel other versions: %w", err)
	}
	if documentType == AggregateDocumentGasElpiji {
		if _, err := tx.Exec(ctx, `UPDATE bast_aggregate_documents SET status='stale', updated_at=now() WHERE schedule_id::text=$1 AND document_type=$2 AND status='active'`, scheduleID, AggregateDocumentGasElpijiMerged); err != nil {
			return fmt.Errorf("mark merged gas stale: %w", err)
		}
	}
	if key := scanKeyOfAggregate(documentType); key != "" {
		scanKeys, err := storedScanKeys(ctx, tx, scheduleID, key, date)
		if err != nil {
			return err
		}
		stored = append(stored, scanKeys...)
		if _, err := tx.Exec(ctx, `DELETE FROM bast_full_scans WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date`, scheduleID, key, date); err != nil {
			return fmt.Errorf("delete scan of cancelled final: %w", err)
		}
	}
	if err := audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: "bast.final_cancelled", ResourceType: "bast_aggregate_document", ResourceID: strings.TrimSpace(id), Metadata: map[string]any{"schedule_id": scheduleID, "document_type": documentType, "document_date": date}, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	r.deleteStored(ctx, stored)
	return nil
}

type finalCanceller interface {
	CancelFinal(ctx context.Context, actor auth.Principal, id string, scope auth.RegencyScope, meta auth.ClientMeta) error
}

// CancelFinal: see Repository.CancelFinal.
func (s *FullScanService) CancelFinal(ctx context.Context, actor auth.Principal, id string, scope auth.RegencyScope, meta auth.ClientMeta) error {
	canceller, ok := s.repository.(finalCanceller)
	if !ok || strings.TrimSpace(id) == "" {
		return ErrInvalidInput
	}
	return canceller.CancelFinal(ctx, actor, id, scope, meta)
}
