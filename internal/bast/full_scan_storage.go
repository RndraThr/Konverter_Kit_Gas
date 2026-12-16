package bast

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"konkit/internal/audit"
	"konkit/internal/auth"
	"konkit/internal/media"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	pdfapi "github.com/pdfcpu/pdfcpu/pkg/api"
)

// Pindaian lengkap besar: PDF asli disimpan di penyimpanan berkas (Drive),
// lalu pekerja latar belakang memecahnya per tanggal (BA Perorangan boleh
// berisi beberapa tanggal, urut seperti dicetak) dan per halaman. Preview
// memuat satu halaman, BA satu penerima diambil dari halamannya, dan PDF
// tanggal utuh dipakai saat finalisasi. Pindaian lama di kolom pdf tetap
// dibaca seperti biasa.

// scanFolderChild: subfolder BA kabupaten untuk berkas pindaian.
const scanFolderChild = "_PINDAIAN"

// FullScanProgress: unggahan pindaian yang sedang (atau gagal) diproses.
type FullScanProgress struct {
	Status     string   `json:"status"`
	PagesDone  int      `json:"pages_done"`
	TotalPages int      `json:"total_pages"`
	Dates      []string `json:"dates"`
	Error      string   `json:"error,omitempty"`
}

// fullScanJob adalah satu unggahan yang menunggu dipecah.
type fullScanJob struct {
	ID          string
	ScheduleID  string
	DocumentKey string
	Dates       []string
	DatePages   []int
	Codes       []string
	SourceKey   string
	TotalPages  int
	Attempts    int
	UploadedBy  string
}

type scanPage struct {
	Number     int
	StorageKey string
	ByteSize   int
	// Thumbnail: JPG kecil halaman, nil bila tidak bisa dibuat.
	Thumbnail []byte
}

// SetScanStorage memberi repository tempat menyimpan berkas pindaian.
func (r *Repository) SetScanStorage(storage media.Storage) { r.storage = storage }

func (r *Repository) scanStorage() (media.Storage, error) {
	if r.storage == nil {
		return nil, errors.New("full scan storage is not configured")
	}
	return r.storage, nil
}

// scanFolder: folder BA kabupaten jadwal, subfolder _PINDAIAN.
func (r *Repository) scanFolder(ctx context.Context, scheduleID string) []string {
	return r.baFolder(ctx, scheduleID, scanFolderChild)
}

// baFolder: a subfolder of the kabupaten's BA folder.
func (r *Repository) baFolder(ctx context.Context, scheduleID, child string) []string {
	var programType, regencyName string
	var zoneName *string
	err := r.pool.QueryRow(ctx, `
		SELECT p.program_type, z.name, rg.name
		FROM program_schedules s
		JOIN programs p ON p.id = s.program_id
		JOIN regencies rg ON rg.id = s.regency_id
		LEFT JOIN program_regency_assignments a ON a.program_id = p.id AND a.regency_id = rg.id
		LEFT JOIN program_zones z ON z.id = a.zone_id
		WHERE s.id::text = $1`, scheduleID).Scan(&programType, &zoneName, &regencyName)
	if err == nil && zoneName != nil {
		if path, buildErr := media.BuildFolderPath(media.FolderPathInput{ProgramType: programType, ZoneName: *zoneName, RegencyName: regencyName, Category: media.FolderBA, Child: child}); buildErr == nil {
			return path
		}
	}
	return []string{"PINDAIAN BA", scheduleID}
}

// StoreFullScanSource menyimpan PDF unggahan apa adanya.
func (r *Repository) StoreFullScanSource(ctx context.Context, scheduleID, filename string, source io.Reader) (string, error) {
	storage, err := r.scanStorage()
	if err != nil {
		return "", err
	}
	key, _, _, err := media.PutNamed(ctx, storage, uuid.NewString(), filename, r.scanFolder(ctx, scheduleID), source)
	if err != nil {
		return "", fmt.Errorf("store full scan: %w", err)
	}
	return key, nil
}

func (r *Repository) deleteStored(ctx context.Context, keys []string) {
	if r.storage == nil {
		return
	}
	for _, key := range keys {
		if key == "" {
			continue
		}
		if err := r.storage.Delete(ctx, key); err != nil {
			log.Printf("full_scan_delete key=%s err=%v", key, err)
		}
	}
}

// CreateFullScanJob mencatat unggahan untuk diproses pekerja.
func (r *Repository) CreateFullScanJob(ctx context.Context, actor auth.Principal, job fullScanJob, byteSize int64, scope auth.RegencyScope, meta auth.ClientMeta) (string, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return "", fmt.Errorf("begin full scan job: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := lockSchedule(ctx, tx, job.ScheduleID, scope); err != nil {
		return "", err
	}
	var id string
	if err := tx.QueryRow(ctx, `
		INSERT INTO bast_full_scan_jobs(schedule_id, document_key, dates, date_pages, codes, source_key, byte_size, total_pages, uploaded_by)
		VALUES ($1::uuid, $2, $3::date[], $4, $5, $6, $7, $8, NULLIF($9,'')::uuid) RETURNING id::text
	`, job.ScheduleID, job.DocumentKey, job.Dates, job.DatePages, job.Codes, job.SourceKey, byteSize, job.TotalPages, actor.UserID).Scan(&id); err != nil {
		return "", fmt.Errorf("create full scan job: %w", err)
	}
	if err := audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: "bast.full_scan_uploaded", ResourceType: "bast_full_scan", ResourceID: job.ScheduleID, Metadata: map[string]any{"document_key": job.DocumentKey, "dates": job.Dates, "page_count": job.TotalPages, "byte_size": byteSize, "job_id": id}, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent}); err != nil {
		return "", err
	}
	return id, tx.Commit(ctx)
}

// maxFullScanAttempts: unggahan yang gagal sekian kali ditandai gagal.
const maxFullScanAttempts = 3

// fullScanLockTTL: pekerja yang berhenti di tengah (server dimulai ulang)
// dianggap mati setelah sekian lama; unggahannya diproses ulang.
const fullScanLockTTL = 15 * time.Minute

// fullScanLockInterval: TTL dalam bentuk interval Postgres. Duration.String()
// ("15m0s") bukan interval yang sah.
var fullScanLockInterval = fmt.Sprintf("%d seconds", int(fullScanLockTTL.Seconds()))

// ClaimFullScanJob mengambil satu unggahan yang menunggu.
func (r *Repository) ClaimFullScanJob(ctx context.Context) (*fullScanJob, error) {
	if _, err := r.pool.Exec(ctx, `
		UPDATE bast_full_scan_jobs SET status='failed', error='Pemrosesan berhenti berulang kali. Unggah ulang PDF.', finished_at=now()
		WHERE status='processing' AND locked_at < now() - $1::interval AND attempts >= $2`, fullScanLockInterval, maxFullScanAttempts); err != nil {
		return nil, fmt.Errorf("expire full scan jobs: %w", err)
	}
	var job fullScanJob
	var dates []time.Time
	err := r.pool.QueryRow(ctx, `
		UPDATE bast_full_scan_jobs SET status='processing', locked_at=now(), attempts=attempts+1, pages_done=0, error=''
		WHERE id = (
			SELECT id FROM bast_full_scan_jobs
			WHERE status='pending' OR (status='processing' AND locked_at < now() - $1::interval)
			ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED
		)
		RETURNING id::text, schedule_id::text, document_key, dates, date_pages, codes, source_key, total_pages, attempts, COALESCE(uploaded_by::text,'')
	`, fullScanLockInterval).Scan(&job.ID, &job.ScheduleID, &job.DocumentKey, &dates, &job.DatePages, &job.Codes, &job.SourceKey, &job.TotalPages, &job.Attempts, &job.UploadedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("claim full scan job: %w", err)
	}
	for _, date := range dates {
		job.Dates = append(job.Dates, date.Format(time.DateOnly))
	}
	return &job, nil
}

func (r *Repository) progressFullScanJob(ctx context.Context, id string, done int) {
	if _, err := r.pool.Exec(ctx, `UPDATE bast_full_scan_jobs SET pages_done=$2, locked_at=now() WHERE id::text=$1`, id, done); err != nil {
		log.Printf("full_scan_progress job=%s err=%v", id, err)
	}
}

func (r *Repository) finishFullScanJob(ctx context.Context, id, failure string) {
	status := "done"
	if failure != "" {
		status = "failed"
	}
	if _, err := r.pool.Exec(ctx, `UPDATE bast_full_scan_jobs SET status=$2, error=$3, finished_at=now(), locked_at=NULL WHERE id::text=$1`, id, status, failure); err != nil {
		log.Printf("full_scan_finish job=%s err=%v", id, err)
	}
}

// saveFullScanDate menyimpan pindaian satu tanggal (PDF tanggal dan
// halamannya) menggantikan pindaian sebelumnya, lalu menghapus berkas lama.
func (r *Repository) saveFullScanDate(ctx context.Context, job *fullScanJob, date, code string, pageCount int, storageKey string, byteSize int64, pages []scanPage) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin save full scan: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	old, err := storedScanKeys(ctx, tx, job.ScheduleID, job.DocumentKey, date)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO bast_full_scans(schedule_id, document_key, document_date, content_code, page_count, pdf, storage_key, byte_size, uploaded_by)
		VALUES ($1::uuid, $2, $3::date, $4, $5, NULL, $6, $7, NULLIF($8,'')::uuid)
		ON CONFLICT (schedule_id, document_key, document_date) DO UPDATE SET content_code=EXCLUDED.content_code, page_count=EXCLUDED.page_count, pdf=NULL, storage_key=EXCLUDED.storage_key, byte_size=EXCLUDED.byte_size, uploaded_by=EXCLUDED.uploaded_by, uploaded_at=now(), content_version=bast_full_scans.content_version+1, pages_indexed=false
	`, job.ScheduleID, job.DocumentKey, date, code, pageCount, storageKey, clampInt(byteSize), job.UploadedBy); err != nil {
		return fmt.Errorf("save full scan: %w", err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM bast_full_scan_pages WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date`, job.ScheduleID, job.DocumentKey, date); err != nil {
		return fmt.Errorf("clear full scan pages: %w", err)
	}
	for _, page := range pages {
		if _, err := tx.Exec(ctx, `INSERT INTO bast_full_scan_pages(schedule_id, document_key, document_date, page_no, storage_key, byte_size, thumbnail, thumb_tried) VALUES ($1::uuid, $2, $3::date, $4, $5, $6, $7, true)`, job.ScheduleID, job.DocumentKey, date, page.Number, page.StorageKey, page.ByteSize, page.Thumbnail); err != nil {
			return fmt.Errorf("save full scan page: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	keep := map[string]bool{storageKey: true, job.SourceKey: true}
	var stale []string
	for _, key := range old {
		if !keep[key] {
			stale = append(stale, key)
		}
	}
	r.deleteStored(ctx, stale)
	return nil
}

func clampInt(v int64) int {
	if v > int64(^uint32(0)>>1) {
		return int(^uint32(0) >> 1)
	}
	return int(v)
}

// storedScanKeys: berkas pindaian tersimpan satu tanggal (PDF dan halaman).
func storedScanKeys(ctx context.Context, tx pgx.Tx, scheduleID, documentKey, date string) ([]string, error) {
	rows, err := tx.Query(ctx, `
		SELECT storage_key FROM bast_full_scans WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date AND storage_key IS NOT NULL
		UNION ALL
		SELECT storage_key FROM bast_full_scan_pages WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date`, scheduleID, documentKey, date)
	if err != nil {
		return nil, fmt.Errorf("list full scan files: %w", err)
	}
	defer rows.Close()
	var keys []string
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return nil, err
		}
		keys = append(keys, key)
	}
	return keys, rows.Err()
}

// FullScanProgress: unggahan terbaru untuk tanggal ini yang belum selesai,
// atau yang gagal setelah pindaian terakhir tersimpan.
func (r *Repository) FullScanProgress(ctx context.Context, scheduleID, documentKey, date string) (*FullScanProgress, error) {
	var progress FullScanProgress
	var dates []time.Time
	err := r.pool.QueryRow(ctx, `
		SELECT j.status, j.pages_done, j.total_pages, j.dates, j.error
		FROM bast_full_scan_jobs j
		LEFT JOIN bast_full_scans s ON s.schedule_id=j.schedule_id AND s.document_key=j.document_key AND s.document_date=$3::date
		WHERE j.schedule_id::text=$1 AND j.document_key=$2 AND $3::date = ANY(j.dates)
			AND (j.status IN ('pending','processing') OR (j.status='failed' AND (s.uploaded_at IS NULL OR j.created_at > s.uploaded_at)))
		ORDER BY j.created_at DESC LIMIT 1`, scheduleID, documentKey, date).Scan(&progress.Status, &progress.PagesDone, &progress.TotalPages, &dates, &progress.Error)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("full scan progress: %w", err)
	}
	for _, d := range dates {
		progress.Dates = append(progress.Dates, d.Format(time.DateOnly))
	}
	return &progress, nil
}

// pagedFullScan: pindaian yang tersimpan per halaman.
type pagedFullScan struct {
	Code      string
	PageCount int
	Pages     map[int]string
	// Slots: the recipient number of each page already matched to one.
	Slots map[int]int
}

// slotPages gives the first and last page of a recipient in a scan whose
// pages are matched to recipients. mapped is false when no page is matched
// yet; start is 0 when the recipient has no page in the scan.
func (s pagedFullScan) slotPages(slot int) (start, end int, mapped bool) {
	for page := 1; page <= s.PageCount; page++ {
		owner, ok := s.Slots[page]
		if !ok {
			continue
		}
		mapped = true
		if owner != slot || (end != 0 && end != page-1) {
			continue
		}
		if start == 0 {
			start = page
		}
		end = page
	}
	return start, end, mapped
}

// PagedFullScan mengembalikan halaman pindaian tersimpan (ok false bila
// pindaian tidak ada atau masih di database).
func (r *Repository) PagedFullScan(ctx context.Context, scheduleID, documentKey, date string) (pagedFullScan, bool, error) {
	scan := pagedFullScan{Pages: map[int]string{}, Slots: map[int]int{}}
	var storageKey *string
	err := r.pool.QueryRow(ctx, `SELECT content_code, page_count, storage_key FROM bast_full_scans WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date`, scheduleID, documentKey, date).Scan(&scan.Code, &scan.PageCount, &storageKey)
	if errors.Is(err, pgx.ErrNoRows) {
		return scan, false, nil
	}
	if err != nil {
		return scan, false, fmt.Errorf("paged full scan: %w", err)
	}
	if storageKey == nil {
		return scan, false, nil
	}
	rows, err := r.pool.Query(ctx, `SELECT page_no, storage_key, slot_number FROM bast_full_scan_pages WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date`, scheduleID, documentKey, date)
	if err != nil {
		return scan, false, fmt.Errorf("paged full scan pages: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var number int
		var key string
		var slot *int
		if err := rows.Scan(&number, &key, &slot); err != nil {
			return scan, false, err
		}
		scan.Pages[number] = key
		if slot != nil {
			scan.Slots[number] = *slot
		}
	}
	if err := rows.Err(); err != nil {
		return scan, false, err
	}
	return scan, len(scan.Pages) == scan.PageCount, nil
}

func (r *Repository) readStored(ctx context.Context, key string) ([]byte, error) {
	storage, err := r.scanStorage()
	if err != nil {
		return nil, err
	}
	reader, err := storage.Open(ctx, key)
	if err != nil {
		return nil, fmt.Errorf("open full scan file: %w", err)
	}
	defer reader.Close()
	return io.ReadAll(reader)
}

// scanPageRange menggabungkan halaman start..end pindaian berhalaman.
func (r *Repository) scanPageRange(ctx context.Context, scan pagedFullScan, start, end int) ([]byte, error) {
	if start < 1 || end < start || end > scan.PageCount {
		return nil, fmt.Errorf("invalid page range %d-%d", start, end)
	}
	parts := make([]io.ReadSeeker, 0, end-start+1)
	for page := start; page <= end; page++ {
		data, err := r.readStored(ctx, scan.Pages[page])
		if err != nil {
			return nil, err
		}
		if start == end {
			return data, nil
		}
		parts = append(parts, bytes.NewReader(data))
	}
	var out bytes.Buffer
	if err := pdfapi.MergeRaw(parts, &out, false, nil); err != nil {
		return nil, fmt.Errorf("merge full scan pages: %w", err)
	}
	return out.Bytes(), nil
}

// ── Pekerja ─────────────────────────────────────────────────────────────

// FullScanWorker memecah unggahan pindaian satu per satu. Dibangunkan setiap
// ada unggahan, dan memeriksa ulang setiap menit (unggahan yang terhenti
// karena server dimulai ulang diambil lagi).
type FullScanWorker struct {
	repository *Repository
	wake       chan struct{}
	interval   time.Duration
	// indexer memetakan halaman satu tanggal ke penerimanya (BA Perorangan),
	// dijalankan sekali setelah tanggal itu tersimpan.
	indexer func(ctx context.Context, scheduleID, documentKey, date string) error
	// finalizer finalizes the BA of a date as soon as its signed scan is
	// stored: uploading is finalizing (user, 2026-12-08).
	finalizer ScanFinalizer
}

// ScanFinalizer finalizes the BA of one date with the scan just stored.
type ScanFinalizer func(ctx context.Context, actor auth.Principal, scheduleID, documentKey, date string) error

// SetFinalizer: finalize each date once its scan is stored.
func (w *FullScanWorker) SetFinalizer(finalizer ScanFinalizer) {
	w.finalizer = finalizer
}

// SetIndexer: pemetaan halaman ke penerima setelah pindaian tersimpan.
func (w *FullScanWorker) SetIndexer(indexer func(ctx context.Context, scheduleID, documentKey, date string) error) {
	w.indexer = indexer
}

func NewFullScanWorker(repository *Repository) *FullScanWorker {
	return &FullScanWorker{repository: repository, wake: make(chan struct{}, 1), interval: time.Minute}
}

// Wake meminta pekerja memeriksa unggahan sekarang.
func (w *FullScanWorker) Wake() {
	if w == nil {
		return
	}
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

func (w *FullScanWorker) Run(ctx context.Context) {
	ticker := time.NewTicker(w.interval)
	defer ticker.Stop()
	for {
		w.drain(ctx)
		w.backfill(ctx)
		select {
		case <-ctx.Done():
			return
		case <-w.wake:
		case <-ticker.C:
		}
	}
}

func (w *FullScanWorker) drain(ctx context.Context) {
	for ctx.Err() == nil {
		job, err := w.repository.ClaimFullScanJob(ctx)
		if err != nil {
			log.Printf("full_scan_claim err=%v", err)
			return
		}
		if job == nil {
			return
		}
		started := time.Now()
		if err := w.process(ctx, job); err != nil {
			log.Printf("full_scan_job id=%s document=%s pages=%d status=failed err=%v", job.ID, job.DocumentKey, job.TotalPages, err)
			w.repository.finishFullScanJob(context.WithoutCancel(ctx), job.ID, "PDF gagal diproses. Unggah ulang PDF-nya.")
			continue
		}
		w.repository.finishFullScanJob(ctx, job.ID, "")
		log.Printf("full_scan_job id=%s document=%s pages=%d status=done duration_ms=%d", job.ID, job.DocumentKey, job.TotalPages, time.Since(started).Milliseconds())
	}
}

func (w *FullScanWorker) process(ctx context.Context, job *fullScanJob) error {
	storage, err := w.repository.scanStorage()
	if err != nil {
		return err
	}
	dir, err := os.MkdirTemp("", "pindaian-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	source := filepath.Join(dir, "sumber.pdf")
	if err := w.download(ctx, storage, job.SourceKey, source); err != nil {
		return err
	}
	if count, err := pdfapi.PageCountFile(source); err != nil || count != job.TotalPages {
		return fmt.Errorf("source has %d pages, want %d: %v", count, job.TotalPages, err)
	}
	pagesDir := filepath.Join(dir, "halaman")
	if err := os.Mkdir(pagesDir, 0o700); err != nil {
		return err
	}
	if err := pdfapi.SplitFile(source, pagesDir, 1, nil); err != nil {
		return fmt.Errorf("split full scan: %w", err)
	}
	folder := w.repository.scanFolder(ctx, job.ScheduleID)
	label := strings.ReplaceAll(strings.SplitN(job.DocumentKey, "@", 2)[0], "-", " ")
	done, offset := 0, 0
	for i, date := range job.Dates {
		count := job.DatePages[i]
		// PDF tanggal: unggahan satu tanggal dipakai apa adanya.
		dateKey, dateSize := job.SourceKey, int64(0)
		if len(job.Dates) > 1 {
			datePath := filepath.Join(dir, "tanggal-"+date+".pdf")
			if err := pdfapi.TrimFile(source, datePath, []string{fmt.Sprintf("%d-%d", offset+1, offset+count)}, nil); err != nil {
				return fmt.Errorf("cut date %s: %w", date, err)
			}
			if dateKey, dateSize, err = putFile(ctx, storage, datePath, fmt.Sprintf("Pindaian %s %s.pdf", label, date), folder); err != nil {
				return err
			}
		} else if info, statErr := os.Stat(source); statErr == nil {
			dateSize = info.Size()
		}
		uploaded := []string{}
		if dateKey != job.SourceKey {
			uploaded = append(uploaded, dateKey)
		}
		pages := make([]scanPage, 0, count)
		for page := 1; page <= count; page++ {
			path := filepath.Join(pagesDir, fmt.Sprintf("sumber_%d.pdf", offset+page))
			var thumb []byte
			if data, readErr := os.ReadFile(path); readErr == nil {
				thumb = scanThumbnail(data)
			}
			key, size, err := putFile(ctx, storage, path, fmt.Sprintf("Pindaian %s %s hal %d.pdf", label, date, page), folder)
			if err != nil {
				w.repository.deleteStored(context.WithoutCancel(ctx), uploaded)
				return err
			}
			uploaded = append(uploaded, key)
			pages = append(pages, scanPage{Number: page, StorageKey: key, ByteSize: clampInt(size), Thumbnail: thumb})
			done++
			if done%10 == 0 {
				w.repository.progressFullScanJob(ctx, job.ID, done)
			}
		}
		if err := w.repository.saveFullScanDate(ctx, job, date, job.Codes[i], count, dateKey, dateSize, pages); err != nil {
			w.repository.deleteStored(context.WithoutCancel(ctx), uploaded)
			return err
		}
		offset += count
		w.repository.progressFullScanJob(ctx, job.ID, done)
		w.index(ctx, job.ScheduleID, job.DocumentKey, date)
		w.finalize(ctx, job, date)
	}
	// Unggahan beberapa tanggal sudah tersimpan per tanggal.
	if len(job.Dates) > 1 {
		w.repository.deleteStored(ctx, []string{job.SourceKey})
	}
	return nil
}

// finalize runs the finalizer for a date; a failure only logs, the BA can
// still be finalized by hand.
func (w *FullScanWorker) finalize(ctx context.Context, job *fullScanJob, date string) {
	if w.finalizer == nil {
		return
	}
	actor := auth.Principal{UserID: job.UploadedBy}
	if err := w.finalizer(ctx, actor, job.ScheduleID, job.DocumentKey, date); err != nil {
		log.Printf("full_scan_finalize schedule=%s document=%s date=%s err=%v", job.ScheduleID, job.DocumentKey, date, err)
	}
}

// index memetakan halaman satu tanggal ke penerima, sekali saja: gagal atau
// tidak cocok pun ditandai sudah dicoba (preview kembali per halaman).
func (w *FullScanWorker) index(ctx context.Context, scheduleID, documentKey, date string) {
	if w.indexer != nil && documentKey == peroranganDocumentKey {
		if err := w.indexer(ctx, scheduleID, documentKey, date); err != nil {
			log.Printf("full_scan_index schedule=%s date=%s err=%v", scheduleID, date, err)
		}
	}
	w.repository.markScanIndexed(ctx, scheduleID, documentKey, date)
}

// backfillBatch: halaman yang dibuatkan thumbnail sekali jalan, agar
// pindaian lama terisi bertahap tanpa memonopoli server.
const backfillBatch = 40

// backfill melengkapi pindaian yang tersimpan sebelum preview cepat ada
// (atau yang belum dipetakan): thumbnail halaman dan pemetaan penerima.
func (w *FullScanWorker) backfill(ctx context.Context) {
	for ctx.Err() == nil {
		todo, err := w.repository.scanThumbTodo(ctx, backfillBatch)
		if err != nil {
			log.Printf("full_scan_thumb_todo err=%v", err)
			break
		}
		if len(todo) == 0 {
			break
		}
		for _, page := range todo {
			var thumb []byte
			if data, err := w.repository.readStored(ctx, page.StorageKey); err == nil {
				thumb = scanThumbnail(data)
			}
			w.repository.saveScanThumb(ctx, page, thumb)
		}
		// Unggahan baru didahulukan.
		select {
		case <-w.wake:
			w.Wake()
			return
		default:
		}
	}
	dates, err := w.repository.scanIndexTodo(ctx, 10)
	if err != nil {
		log.Printf("full_scan_index_todo err=%v", err)
		return
	}
	for _, d := range dates {
		w.index(ctx, d.ScheduleID, d.DocumentKey, d.Date)
	}
}

func (w *FullScanWorker) download(ctx context.Context, storage media.Storage, key, path string) error {
	reader, err := storage.Open(ctx, key)
	if err != nil {
		return fmt.Errorf("open full scan source: %w", err)
	}
	defer reader.Close()
	file, err := os.Create(path)
	if err != nil {
		return err
	}
	if _, err := io.Copy(file, reader); err != nil {
		file.Close()
		return fmt.Errorf("download full scan source: %w", err)
	}
	return file.Close()
}

func putFile(ctx context.Context, storage media.Storage, path, filename string, folder []string) (string, int64, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer file.Close()
	key, size, _, err := media.PutNamed(ctx, storage, uuid.NewString(), filename, folder, file)
	if err != nil {
		return "", 0, fmt.Errorf("store %s: %w", filename, err)
	}
	return key, size, nil
}

// ── Preview cepat ───────────────────────────────────────────────────────

// scanPageRef: satu halaman pindaian tersimpan.
type scanPageRef struct {
	ScheduleID  string
	DocumentKey string
	Date        string
	Page        int
	StorageKey  string
}

func (r *Repository) scanThumbTodo(ctx context.Context, limit int) ([]scanPageRef, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT schedule_id::text, document_key, document_date::text, page_no, storage_key
		FROM bast_full_scan_pages WHERE NOT thumb_tried
		ORDER BY schedule_id, document_key, document_date, page_no LIMIT $1`, limit)
	if err != nil {
		return nil, fmt.Errorf("full scan thumb todo: %w", err)
	}
	defer rows.Close()
	var out []scanPageRef
	for rows.Next() {
		var ref scanPageRef
		if err := rows.Scan(&ref.ScheduleID, &ref.DocumentKey, &ref.Date, &ref.Page, &ref.StorageKey); err != nil {
			return nil, err
		}
		out = append(out, ref)
	}
	return out, rows.Err()
}

func (r *Repository) saveScanThumb(ctx context.Context, page scanPageRef, thumb []byte) {
	if _, err := r.pool.Exec(ctx, `
		UPDATE bast_full_scan_pages SET thumbnail=$5, thumb_tried=true
		WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date AND page_no=$4`,
		page.ScheduleID, page.DocumentKey, page.Date, page.Page, thumb); err != nil {
		log.Printf("full_scan_thumb_save err=%v", err)
	}
}

// scanDateRef: satu tanggal pindaian tersimpan.
type scanDateRef struct {
	ScheduleID  string
	DocumentKey string
	Date        string
}

func (r *Repository) scanIndexTodo(ctx context.Context, limit int) ([]scanDateRef, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT schedule_id::text, document_key, document_date::text FROM bast_full_scans
		WHERE NOT pages_indexed AND storage_key IS NOT NULL AND document_key=$1
		ORDER BY uploaded_at LIMIT $2`, peroranganDocumentKey, limit)
	if err != nil {
		return nil, fmt.Errorf("full scan index todo: %w", err)
	}
	defer rows.Close()
	var out []scanDateRef
	for rows.Next() {
		var ref scanDateRef
		if err := rows.Scan(&ref.ScheduleID, &ref.DocumentKey, &ref.Date); err != nil {
			return nil, err
		}
		out = append(out, ref)
	}
	return out, rows.Err()
}

func (r *Repository) markScanIndexed(ctx context.Context, scheduleID, documentKey, date string) {
	if _, err := r.pool.Exec(ctx, `UPDATE bast_full_scans SET pages_indexed=true WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date`, scheduleID, documentKey, date); err != nil {
		log.Printf("full_scan_mark_indexed err=%v", err)
	}
}

// setScanPageSlots mencatat nomor bagi pemilik setiap halaman.
func (r *Repository) setScanPageSlots(ctx context.Context, scheduleID, documentKey, date string, ranges []RenderedRecipientPages) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE bast_full_scan_pages SET slot_number=NULL WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date`, scheduleID, documentKey, date); err != nil {
		return err
	}
	for _, pages := range ranges {
		if _, err := tx.Exec(ctx, `
			UPDATE bast_full_scan_pages SET slot_number=$4
			WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date AND page_no BETWEEN $5 AND $6`,
			scheduleID, documentKey, date, pages.SlotNumber, pages.PageStart, pages.PageEnd); err != nil {
			return fmt.Errorf("set full scan page slots: %w", err)
		}
	}
	return tx.Commit(ctx)
}

// ScanRecipient: halaman satu penerima di pindaian satu tanggal.
type ScanRecipient struct {
	SlotNumber int    `json:"slot_number"`
	FullName   string `json:"full_name"`
	PageStart  int    `json:"page_start"`
	PageEnd    int    `json:"page_end"`
}

// ScanPreview: isi pindaian satu tanggal untuk preview cepat. Recipients
// kosong bila halamannya belum (atau tidak bisa) dipetakan ke penerima.
type ScanPreview struct {
	PageCount  int             `json:"page_count"`
	Thumbs     []int           `json:"thumbs"`
	Recipients []ScanRecipient `json:"recipients"`
}

// scanPreview membaca pemetaan dan thumbnail yang sudah disiapkan pekerja:
// satu query, tanpa merender apa pun.
func (r *Repository) scanPreview(ctx context.Context, scheduleID, documentKey, date string, pageCount int) (ScanPreview, error) {
	preview := ScanPreview{PageCount: pageCount, Thumbs: []int{}, Recipients: []ScanRecipient{}}
	rows, err := r.pool.Query(ctx, `
		SELECT p.page_no, p.slot_number, p.thumbnail IS NOT NULL, COALESCE(pe.full_name, '')
		FROM bast_full_scan_pages p
		LEFT JOIN distribution_slots ds ON ds.schedule_id=p.schedule_id AND ds.slot_number=p.slot_number
		LEFT JOIN people pe ON pe.id=ds.recipient_person_id
		WHERE p.schedule_id::text=$1 AND p.document_key=$2 AND p.document_date=$3::date
		ORDER BY p.page_no`, scheduleID, documentKey, date)
	if err != nil {
		return preview, fmt.Errorf("full scan preview: %w", err)
	}
	defer rows.Close()
	mapped := true
	for rows.Next() {
		var page int
		var slot *int
		var thumb bool
		var name string
		if err := rows.Scan(&page, &slot, &thumb, &name); err != nil {
			return preview, err
		}
		if thumb {
			preview.Thumbs = append(preview.Thumbs, page)
		}
		if slot == nil {
			mapped = false
			continue
		}
		last := len(preview.Recipients) - 1
		if last >= 0 && preview.Recipients[last].SlotNumber == *slot && preview.Recipients[last].PageEnd == page-1 {
			preview.Recipients[last].PageEnd = page
			continue
		}
		preview.Recipients = append(preview.Recipients, ScanRecipient{SlotNumber: *slot, FullName: name, PageStart: page, PageEnd: page})
	}
	if err := rows.Err(); err != nil {
		return preview, err
	}
	if !mapped {
		preview.Recipients = []ScanRecipient{}
	}
	return preview, nil
}

func (r *Repository) scanThumb(ctx context.Context, scheduleID, documentKey, date string, page int) ([]byte, error) {
	var thumb []byte
	err := r.pool.QueryRow(ctx, `SELECT thumbnail FROM bast_full_scan_pages WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date AND page_no=$4`, scheduleID, documentKey, date, page).Scan(&thumb)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && thumb == nil) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("full scan thumb: %w", err)
	}
	return thumb, nil
}
