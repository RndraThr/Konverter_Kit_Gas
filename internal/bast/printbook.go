package bast

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"log"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"konkit/internal/auth"
	"konkit/internal/media"

	"github.com/go-pdf/fpdf"
	"github.com/google/uuid"
	pdfapi "github.com/pdfcpu/pdfcpu/pkg/api"
	"golang.org/x/image/draw"
)

// Cetak final: every BA of a kabupaten in one PDF ready to print, in
// printOrder, each BA opened by a BA cover (the layout of the paper covers
// used in the field). Most kinds are one bundle each. Training 100%, DP3,
// Rekap Harian and BA Perorangan are filed per date: they form one block,
// date by date (DP3, BA Perorangan, Training 100%, Rekap Harian), each date
// opened by a date cover. Dokumen Pendukung closes
// the book (user, 2026-12-15). Scanned pages are shrunk to about 150 dpi so the
// file opens and prints quickly. The order here is only the print order; the
// BA tabs keep their own order (user, 2026-12-14).

// printOrder is the order of the book.
var printOrder = []string{
	"Rakorda", "BA Gas LPG", "Sosialisasi", "Training 10%", "Closing Titik Serah",
	"Closing Kabupaten", "TKDN", "BA Pemeriksaan Barang", "Servis Berkala",
	"DP3", "BA Perorangan", "Training 100%", "Rekap Harian", "Dokumen Pendukung",
}

const (
	printRakorda = iota
	printGas
	printSosialisasi
	printTraining10
	printClosingTitikSerah
	printClosingKabupaten
	printTKDN
	printPemeriksaan
	printServis
	printDP3
	printPerorangan
	printTraining100
	printRekap
	printSupport
)

// printSectionKeys name the sections in requests, in printOrder.
var printSectionKeys = []string{
	"rakorda", "gas_lpg", "sosialisasi", "training_10", "closing_titik_serah",
	"closing_kabupaten", "tkdn", "pemeriksaan", "servis_berkala",
	"dp3", "perorangan", "training_100", "rekap_harian", "dokumen_pendukung",
}

// printPerDateKey names the block of the BA filed per date in requests.
const printPerDateKey = "ba_per_tanggal"

// printPerDate: the BA filed per date, printed date by date in one block.
func printPerDate(order int) bool {
	switch order {
	case printTraining100, printDP3, printRekap, printPerorangan:
		return true
	}
	return false
}

func printSectionOf(key string) (int, bool) {
	if key == printPerDateKey {
		return printDP3, true
	}
	for i, k := range printSectionKeys {
		if k == key && !printPerDate(i) {
			return i, true
		}
	}
	return 0, false
}

// printBlock is the place of a BA kind in the book: the per-date BA share
// one block (the place of the first of them).
func printBlock(order int) int {
	if printPerDate(order) {
		return printDP3
	}
	return order
}

// printScanWidth: scanned pages are shrunk to this width (about 150 dpi on A4).
const printScanWidth = 1240

// printSource is one file of the book.
type printSource struct {
	Order      int
	Date       string
	StorageKey string
	MimeType   string
	// ScanKey: BA Perorangan scan kept in the database (old uploads).
	ScanKey string
	// Digital: a BA made by the system; its pages are kept as they are.
	Digital bool
}

// PrintDate is one date of a section and the number of its files.
type PrintDate struct {
	Date  string `json:"date"`
	Files int    `json:"files"`
}

// PrintItem is one BA of a date in the per-date block.
type PrintItem struct {
	Label  string `json:"label"`
	Number int    `json:"number"`
	Files  int    `json:"files"`
}

// PrintDay is one date of the per-date block, its BA in print order.
type PrintDay struct {
	Date  string      `json:"date"`
	Items []PrintItem `json:"items"`
}

// PrintSection is one part of the book: one BA kind (Number is its tab on
// the cover), or the per-date block (PerDate, its dates in Days).
type PrintSection struct {
	Key     string      `json:"key"`
	Label   string      `json:"label"`
	Number  int         `json:"number"`
	PerDate bool        `json:"per_date"`
	Files   int         `json:"files"`
	Dates   []PrintDate `json:"dates"`
	Days    []PrintDay  `json:"days,omitempty"`
}

// PrintPlan is what can be printed for one kabupaten, in print order.
type PrintPlan struct {
	RegencyName string         `json:"regency_name"`
	Sections    []PrintSection `json:"sections"`
}

// printSources lists the files of every BA of a schedule: archived sheets,
// active finals, BA Perorangan (signed scan, else the system PDF) and
// Dokumen Pendukung (by upload date).
func (r *Repository) printSources(ctx context.Context, ctxData DP3Context) ([]printSource, error) {
	var sources []printSource
	add := func(query string, args []any, scan func(func(...any) error) (printSource, bool, error)) error {
		rows, err := r.pool.Query(ctx, query, args...)
		if err != nil {
			return fmt.Errorf("print sources: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			source, ok, err := scan(rows.Scan)
			if err != nil {
				return fmt.Errorf("print sources: %w", err)
			}
			if ok {
				sources = append(sources, source)
			}
		}
		return rows.Err()
	}
	uploadOrder := map[string]int{"rakorda": printRakorda, "sosialisasi": printSosialisasi, "training_10": printTraining10, "training_10_recap": printTraining10, "training_100": printTraining100}
	// The Training 10% recap is the one Training 10% BA of a kabupaten: when
	// it is uploaded, per-day Training 10% sheets are left out.
	if err := add(`SELECT u.document_kind, u.event_date::text, u.storage_key, u.mime_type FROM bast_rakorda_uploads u WHERE u.schedule_id::text=$1
		AND NOT (u.document_kind = 'training_10' AND EXISTS (SELECT 1 FROM bast_rakorda_uploads r WHERE r.schedule_id = u.schedule_id AND r.document_kind = 'training_10_recap'))
		ORDER BY u.event_date, u.created_at`, []any{ctxData.ScheduleID},
		func(scan func(...any) error) (printSource, bool, error) {
			var kind string
			var source printSource
			if err := scan(&kind, &source.Date, &source.StorageKey, &source.MimeType); err != nil {
				return source, false, err
			}
			order, ok := uploadOrder[kind]
			source.Order = order
			return source, ok, nil
		}); err != nil {
		return nil, err
	}
	if err := add(`SELECT document_type, document_date::text, COALESCE(storage_key,'') FROM bast_aggregate_documents WHERE schedule_id::text=$1 AND status='active' AND COALESCE(storage_key,'')<>'' ORDER BY document_date, document_type`, []any{ctxData.ScheduleID},
		func(scan func(...any) error) (printSource, bool, error) {
			var documentType string
			source := printSource{MimeType: "application/pdf"}
			if err := scan(&documentType, &source.Date, &source.StorageKey); err != nil {
				return source, false, err
			}
			order, ok := aggregatePrintOrder(documentType)
			source.Order = order
			return source, ok, nil
		}); err != nil {
		return nil, err
	}
	scanned := map[string]bool{}
	if err := add(`SELECT document_date::text, COALESCE(storage_key,'') FROM bast_full_scans WHERE schedule_id::text=$1 AND document_key=$2 ORDER BY document_date`, []any{ctxData.ScheduleID, peroranganDocumentKey},
		func(scan func(...any) error) (printSource, bool, error) {
			source := printSource{Order: printPerorangan, MimeType: "application/pdf"}
			if err := scan(&source.Date, &source.StorageKey); err != nil {
				return source, false, err
			}
			if source.StorageKey == "" {
				source.ScanKey = peroranganDocumentKey
			}
			scanned[source.Date] = true
			return source, true, nil
		}); err != nil {
		return nil, err
	}
	if err := add(`SELECT local_date::text, COALESCE(storage_key,'') FROM bast_daily_bundles WHERE program_id::text=$1 AND regency_id::text=$2 AND status='active' AND COALESCE(storage_key,'')<>'' ORDER BY local_date`, []any{ctxData.ProgramID, ctxData.RegencyID},
		func(scan func(...any) error) (printSource, bool, error) {
			source := printSource{Order: printPerorangan, MimeType: "application/pdf", Digital: true}
			if err := scan(&source.Date, &source.StorageKey); err != nil {
				return source, false, err
			}
			return source, !scanned[source.Date], nil
		}); err != nil {
		return nil, err
	}
	if err := add(`SELECT (uploaded_at AT TIME ZONE 'Asia/Jakarta')::date::text, storage_key, mime_type FROM activity_media
		WHERE program_id::text=$1 AND regency_id::text=$2 AND activity_type='dokumen_pendukung' AND status='active' ORDER BY uploaded_at`, []any{ctxData.ProgramID, ctxData.RegencyID},
		func(scan func(...any) error) (printSource, bool, error) {
			source := printSource{Order: printSupport}
			if err := scan(&source.Date, &source.StorageKey, &source.MimeType); err != nil {
				return source, false, err
			}
			return source, true, nil
		}); err != nil {
		return nil, err
	}
	sortPrintSources(sources)
	return sources, nil
}

func aggregatePrintOrder(documentType string) (int, bool) {
	switch {
	case documentType == "dp3":
		return printDP3, true
	case documentType == "daily_recap":
		return printRekap, true
	case strings.HasPrefix(documentType, "closing_titik_serah"):
		return printClosingTitikSerah, true
	case documentType == "closing_kabupaten":
		return printClosingKabupaten, true
	case documentType == AggregateDocumentServisBerkala:
		return printServis, true
	case documentType == "tkdn":
		return printTKDN, true
	case strings.HasPrefix(documentType, "pemeriksaan"):
		return printPemeriksaan, true
	case documentType == AggregateDocumentGasElpiji:
		return printGas, true
	}
	return 0, false
}

// sortPrintSources orders the files by block; inside a block by date, then
// by BA kind. Files of one kind and date keep the order they were found in.
func sortPrintSources(sources []printSource) {
	sort.SliceStable(sources, func(i, j int) bool {
		a, b := sources[i], sources[j]
		if printBlock(a.Order) != printBlock(b.Order) {
			return printBlock(a.Order) < printBlock(b.Order)
		}
		if a.Date != b.Date {
			return a.Date < b.Date
		}
		return a.Order < b.Order
	})
}

// sectionNumbers gives each BA kind present its tab number in the whole
// book, so a part printed alone carries the same numbers.
func sectionNumbers(sources []printSource) map[int]int {
	present := map[int]bool{}
	for _, source := range sources {
		present[source.Order] = true
	}
	numbers := map[int]int{}
	for order := range printOrder {
		if present[order] {
			numbers[order] = len(numbers) + 1
		}
	}
	return numbers
}

func planOf(regencyName string, sources []printSource) PrintPlan {
	plan := PrintPlan{RegencyName: regencyName, Sections: []PrintSection{}}
	numbers := sectionNumbers(sources)
	for _, source := range sources {
		key, label := printSectionKeys[source.Order], printOrder[source.Order]
		if printPerDate(source.Order) {
			key, label = printPerDateKey, "BA per tanggal"
		}
		if n := len(plan.Sections); n == 0 || plan.Sections[n-1].Key != key {
			section := PrintSection{Key: key, Label: label, PerDate: printPerDate(source.Order), Dates: []PrintDate{}}
			if !section.PerDate {
				section.Number = numbers[source.Order]
			}
			plan.Sections = append(plan.Sections, section)
		}
		section := &plan.Sections[len(plan.Sections)-1]
		section.Files++
		if n := len(section.Dates); n > 0 && section.Dates[n-1].Date == source.Date {
			section.Dates[n-1].Files++
		} else {
			section.Dates = append(section.Dates, PrintDate{Date: source.Date, Files: 1})
		}
		if !section.PerDate {
			continue
		}
		if n := len(section.Days); n == 0 || section.Days[n-1].Date != source.Date {
			section.Days = append(section.Days, PrintDay{Date: source.Date})
		}
		day := &section.Days[len(section.Days)-1]
		if n := len(day.Items); n > 0 && day.Items[n-1].Label == printOrder[source.Order] {
			day.Items[n-1].Files++
			continue
		}
		day.Items = append(day.Items, PrintItem{Label: printOrder[source.Order], Number: numbers[source.Order], Files: 1})
	}
	return plan
}

// ── Service ─────────────────────────────────────────────────────────────

// PrintJob is one book being made (or made) for a user.
type PrintJob struct {
	ID       string `json:"id"`
	Status   string `json:"status"` // running, done, failed
	Done     int    `json:"done"`
	Total    int    `json:"total"`
	Error    string `json:"error,omitempty"`
	Filename string `json:"filename"`
	owner    string
	part     string
	copy     bool
	path     string
	created  time.Time
}

// PrintService makes the print books. One book is made at a time: a book
// decodes hundreds of scanned pages.
type PrintService struct {
	repository *Repository
	storage    media.Storage
	mu         sync.Mutex
	jobs       map[string]*PrintJob
	building   sync.Mutex
}

func NewPrintService(repository *Repository, storage media.Storage) *PrintService {
	return &PrintService{repository: repository, storage: storage, jobs: map[string]*PrintJob{}}
}

// Plan lists the dates and their BA, in print order.
func (s *PrintService) Plan(ctx context.Context, scheduleID string, scope auth.RegencyScope) (PrintPlan, error) {
	ctxData, err := s.repository.GetDP3Context(ctx, strings.TrimSpace(scheduleID), scope)
	if err != nil {
		return PrintPlan{}, err
	}
	sources, err := s.repository.printSources(ctx, ctxData)
	if err != nil {
		return PrintPlan{}, err
	}
	return planOf(ctxData.RegencyName, sources), nil
}

// What a book holds: everything, only the covers (printed apart, on
// coloured paper), only the BA without covers, or the kabupaten cover alone.
const (
	PrintFull    = "full"
	PrintCovers  = "covers"
	PrintContent = "content"
	PrintRegency = "regency"
)

// printSelection is what one request prints: the whole book (no section),
// one section, or one date of a per-date section.
type printSelection struct {
	section int // -1: whole book
	date    string
	numbers map[int]int
}

func (p printSelection) whole() bool { return p.section < 0 }

// Start makes the book, one part of it (section key) or one date of the
// per-date block (its key and the date) in the background.
// With copy, every cover is stamped COPY (the set kept apart from the
// original, user 2026-12-15); the BA pages stay as they are.
func (s *PrintService) Start(ctx context.Context, actor auth.Principal, scheduleID, sectionKey, date, part string, copy bool, scope auth.RegencyScope) (PrintJob, error) {
	sectionKey, date, part = strings.TrimSpace(sectionKey), strings.TrimSpace(date), strings.TrimSpace(part)
	if part == "" {
		part = PrintFull
	}
	if date == AllDates {
		date = ""
	}
	switch part {
	case PrintFull, PrintCovers, PrintContent:
	case PrintRegency:
		sectionKey, date = "", ""
	default:
		return PrintJob{}, ErrInvalidInput
	}
	selection := printSelection{section: -1}
	if sectionKey != "" {
		order, ok := printSectionOf(sectionKey)
		if !ok {
			return PrintJob{}, ErrInvalidInput
		}
		selection.section = order
	}
	if date != "" {
		if _, err := time.Parse("2006-01-02", date); err != nil || selection.whole() || !printPerDate(selection.section) {
			return PrintJob{}, ErrInvalidInput
		}
		selection.date = date
	}
	ctxData, err := s.repository.GetDP3Context(ctx, strings.TrimSpace(scheduleID), scope)
	if err != nil {
		return PrintJob{}, err
	}
	sources, err := s.repository.printSources(ctx, ctxData)
	if err != nil {
		return PrintJob{}, err
	}
	selection.numbers = sectionNumbers(sources)
	if !selection.whole() {
		kept := sources[:0]
		for _, source := range sources {
			if printBlock(source.Order) == selection.section && (selection.date == "" || source.Date == selection.date) {
				kept = append(kept, source)
			}
		}
		sources = kept
	}
	if len(sources) == 0 && part != PrintRegency {
		return PrintJob{}, ErrNotFound
	}
	label := "SEMUA"
	if !selection.whole() {
		label = strings.ToUpper(printOrder[selection.section])
		if printPerDate(selection.section) {
			label = "BA PER TANGGAL"
		}
		if selection.date != "" {
			label += " " + selection.date
		}
	}
	switch part {
	case PrintCovers:
		label = "COVER " + label
	case PrintContent:
		label += " TANPA COVER"
	case PrintRegency:
		label, sources = "COVER KABUPATEN", nil
	}
	if copy {
		label += " COPY"
	}
	job := &PrintJob{ID: uuid.NewString(), Status: "running", Total: len(sources), owner: actor.UserID, created: time.Now(), part: part, copy: copy,
		Filename: safeFilenamePart("CETAK BA "+regencyTitle(ctxData.RegencyName)+" "+label) + ".pdf"}
	s.mu.Lock()
	s.sweepLocked()
	s.jobs[job.ID] = job
	s.mu.Unlock()
	go s.build(context.WithoutCancel(ctx), job, ctxData, selection, sources)
	return job.view(), nil
}

func (j *PrintJob) view() PrintJob {
	return PrintJob{ID: j.ID, Status: j.Status, Done: j.Done, Total: j.Total, Error: j.Error, Filename: j.Filename}
}

// Job returns the progress of a book of this user.
func (s *PrintService) Job(actor auth.Principal, id string) (PrintJob, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	job, ok := s.jobs[strings.TrimSpace(id)]
	if !ok || job.owner != actor.UserID {
		return PrintJob{}, ErrNotFound
	}
	return job.view(), nil
}

// File opens a finished book of this user.
func (s *PrintService) File(actor auth.Principal, id string) (io.ReadCloser, string, error) {
	s.mu.Lock()
	job, ok := s.jobs[strings.TrimSpace(id)]
	var path, filename string
	if ok && job.owner == actor.UserID && job.Status == "done" {
		path, filename = job.path, job.Filename
	}
	s.mu.Unlock()
	if path == "" {
		return nil, "", ErrNotFound
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, "", ErrNotFound
	}
	return file, filename, nil
}

// sweepLocked drops books older than an hour (and their files).
func (s *PrintService) sweepLocked() {
	for id, job := range s.jobs {
		if time.Since(job.created) > time.Hour && job.Status != "running" {
			if job.path != "" {
				_ = os.RemoveAll(filepath.Dir(job.path))
			}
			delete(s.jobs, id)
		}
	}
}

func (s *PrintService) progress(job *PrintJob, done int) {
	s.mu.Lock()
	job.Done = done
	s.mu.Unlock()
}

func (s *PrintService) build(ctx context.Context, job *PrintJob, ctxData DP3Context, selection printSelection, sources []printSource) {
	s.building.Lock()
	defer s.building.Unlock()
	started := time.Now()
	path, err := s.write(ctx, job, ctxData, selection, sources)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		log.Printf("print_book schedule=%s file=%q status=failed err=%v", ctxData.ScheduleID, job.Filename, err)
		job.Status, job.Error = "failed", "PDF cetak gagal dibuat. Coba lagi."
		return
	}
	job.Status, job.path, job.Done = "done", path, job.Total
	log.Printf("print_book schedule=%s file=%q files=%d status=done duration_ms=%d", ctxData.ScheduleID, job.Filename, len(sources), time.Since(started).Milliseconds())
}

func (s *PrintService) write(ctx context.Context, job *PrintJob, ctxData DP3Context, selection printSelection, sources []printSource) (string, error) {
	dir, err := os.MkdirTemp("", "cetak-ba-*")
	if err != nil {
		return "", err
	}
	book := newPrintBook(dir, ctxData)
	book.copy = job.copy
	fail := func(err error) (string, error) {
		_ = os.RemoveAll(dir)
		return "", err
	}
	covers, content := job.part != PrintContent, job.part == PrintFull || job.part == PrintContent
	if job.part == PrintRegency || (selection.whole() && covers) {
		book.regencyCover()
	}
	lastOrder, lastDate := -1, ""
	for i, source := range sources {
		perDate := printPerDate(source.Order)
		if perDate && source.Date != lastDate {
			lastDate, lastOrder = source.Date, -1
			if covers {
				book.dateCover(source.Date)
			}
		}
		if source.Order != lastOrder {
			lastOrder = source.Order
			if covers {
				dates := sectionDates(sources, source.Order)
				if perDate {
					dates = formatIndonesianDate(source.Date)
				}
				book.baCover(printOrder[source.Order], dates, selection.numbers[source.Order])
			}
		}
		if !content {
			s.progress(job, i+1)
			continue
		}
		if err := s.addSource(ctx, book, source); err != nil {
			log.Printf("print_book source=%s err=%v", source.StorageKey, err)
			book.notice(fmt.Sprintf("Berkas %s tidak dapat dibaca.", printOrder[source.Order]))
		}
		s.progress(job, i+1)
	}
	out := filepath.Join(dir, "cetak.pdf")
	if err := book.finish(out); err != nil {
		return fail(err)
	}
	return out, nil
}

// addSource puts one file in the book: images and scanned pages shrunk,
// system PDFs as they are.
func (s *PrintService) addSource(ctx context.Context, book *printBook, source printSource) error {
	var reader io.ReadCloser
	if source.ScanKey != "" {
		_, pdf, _, err := s.repository.ResolveFullScan(ctx, book.ctxData.ScheduleID, source.ScanKey, source.Date)
		if err != nil {
			return err
		}
		reader = io.NopCloser(bytes.NewReader(pdf))
	} else {
		opened, err := s.storage.Open(ctx, source.StorageKey)
		if err != nil {
			return err
		}
		reader = opened
	}
	defer reader.Close()
	if strings.HasPrefix(source.MimeType, "image/") {
		data, err := io.ReadAll(reader)
		if err != nil {
			return err
		}
		return book.image(data)
	}
	path := filepath.Join(book.dir, fmt.Sprintf("sumber-%d.pdf", book.seq()))
	file, err := os.Create(path)
	if err != nil {
		return err
	}
	if _, err := io.Copy(file, reader); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if source.Digital {
		book.raw(path)
		return nil
	}
	return book.scannedPDF(path)
}

// ── Book ────────────────────────────────────────────────────────────────

type printBook struct {
	copy    bool // stamp COPY on every cover
	stamped int  // covers stamped COPY
	dir     string
	ctxData DP3Context
	parts   []string
	pdf     *fpdf.Fpdf
	images  int
	counter int
	logos   map[string][]byte
}

func newPrintBook(dir string, ctxData DP3Context) *printBook {
	book := &printBook{dir: dir, ctxData: ctxData, logos: map[string][]byte{}}
	for _, name := range []string{"01-logo-kuning-transparan.png", "03-pt-kian-santang-muliatama-transparan.png"} {
		if data, err := builtinLogoFS.ReadFile("builtin_logos/" + name); err == nil {
			if small := coverLogo(data); small != nil {
				book.logos[name] = small
			}
		}
	}
	return book
}

// coverLogo crops a logo to its visible part (the files carry wide
// transparent margins, so two logos of the same height looked uneven),
// flattens it on white and shrinks it to a small JPEG: the logo files are
// large PNGs and every part of the book carries its covers.
func coverLogo(data []byte) []byte {
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil
	}
	bounds := visibleBounds(src)
	if bounds.Empty() {
		return nil
	}
	height := min(bounds.Dy(), 360)
	width := max(1, bounds.Dx()*height/bounds.Dy())
	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.Draw(dst, dst.Bounds(), image.White, image.Point{}, draw.Src)
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, bounds, draw.Over, nil)
	var out bytes.Buffer
	if err := jpeg.Encode(&out, dst, &jpeg.Options{Quality: 90}); err != nil {
		return nil
	}
	return out.Bytes()
}

// visibleBounds is the smallest rectangle holding the pixels that show.
func visibleBounds(img image.Image) image.Rectangle {
	b := img.Bounds()
	minX, minY, maxX, maxY := b.Max.X, b.Max.Y, b.Min.X-1, b.Min.Y-1
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			if _, _, _, a := img.At(x, y).RGBA(); a > 0x1000 {
				minX, minY, maxX, maxY = min(minX, x), min(minY, y), max(maxX, x), max(maxY, y)
			}
		}
	}
	if maxX < minX {
		return image.Rectangle{}
	}
	return image.Rect(minX, minY, maxX+1, maxY+1)
}

func (b *printBook) seq() int {
	b.counter++
	return b.counter
}

// page returns the PDF the next generated page goes in.
func (b *printBook) page() *fpdf.Fpdf {
	if b.pdf == nil {
		b.pdf = fpdf.New("P", "mm", "A4", "")
		b.pdf.SetAutoPageBreak(false, 0)
		b.pdf.SetMargins(0, 0, 0)
		registerArial(b.pdf)
		b.images = 0
	}
	return b.pdf
}

// flush writes the generated pages so far as one part.
func (b *printBook) flush() error {
	if b.pdf == nil {
		return nil
	}
	path := filepath.Join(b.dir, fmt.Sprintf("bagian-%d.pdf", b.seq()))
	err := b.pdf.OutputFileAndClose(path)
	b.pdf = nil
	if err != nil {
		return err
	}
	b.parts = append(b.parts, path)
	return nil
}

func (b *printBook) raw(path string) {
	if err := b.flush(); err != nil {
		log.Printf("print_book flush err=%v", err)
	}
	b.parts = append(b.parts, path)
}

// image puts one image on its own A4 page (landscape when wider than tall),
// shrunk to the print width.
func (b *printBook) image(data []byte) error {
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return err
	}
	small := data
	if config.Width > printScanWidth || !bytes.HasPrefix(data, []byte{0xFF, 0xD8}) {
		if small = shrinkJPEG(data, printScanWidth); small == nil {
			return errors.New("image cannot be decoded")
		}
		if config, _, err = image.DecodeConfig(bytes.NewReader(small)); err != nil {
			return err
		}
	}
	pdf := b.page()
	orientation, pageW, pageH := "P", 210.0, 297.0
	if config.Width > config.Height {
		orientation, pageW, pageH = "L", 297.0, 210.0
	}
	pdf.AddPageFormat(orientation, fpdf.SizeType{Wd: 210, Ht: 297})
	name := fmt.Sprintf("img%d", b.seq())
	pdf.RegisterImageOptionsReader(name, fpdf.ImageOptions{ImageType: "JPG"}, bytes.NewReader(small))
	scale := min(pageW/float64(config.Width), pageH/float64(config.Height))
	w, h := float64(config.Width)*scale, float64(config.Height)*scale
	pdf.ImageOptions(name, (pageW-w)/2, (pageH-h)/2, w, h, false, fpdf.ImageOptions{ImageType: "JPG"}, 0, "")
	b.images++
	// Images stay in memory until the part is written: write every 60.
	if b.images >= 60 {
		return b.flush()
	}
	return nil
}

// scannedPDF adds each page of a PDF: a page that is one scanned picture is
// shrunk, any other page is kept as it is.
func (b *printBook) scannedPDF(path string) error {
	pagesDir := filepath.Join(b.dir, fmt.Sprintf("halaman-%d", b.seq()))
	if err := os.Mkdir(pagesDir, 0o700); err != nil {
		return err
	}
	defer os.RemoveAll(pagesDir)
	defer os.Remove(path)
	count, err := pdfapi.PageCountFile(path)
	if err != nil {
		return err
	}
	if err := pdfapi.SplitFile(path, pagesDir, 1, nil); err != nil {
		return err
	}
	base := strings.TrimSuffix(filepath.Base(path), ".pdf")
	for page := 1; page <= count; page++ {
		pagePath := filepath.Join(pagesDir, fmt.Sprintf("%s_%d.pdf", base, page))
		data, err := os.ReadFile(pagePath)
		if err != nil {
			return err
		}
		if picture := scannedPicture(data); picture != nil && b.image(picture) == nil {
			continue
		}
		kept := filepath.Join(b.dir, fmt.Sprintf("hal-%d.pdf", b.seq()))
		if err := os.Rename(pagePath, kept); err != nil {
			return err
		}
		b.raw(kept)
	}
	return nil
}

// scannedPicture returns the picture of a page that is one scanned image (one
// large picture and nothing else on the page), turned the way the page shows
// it; nil otherwise. A digital page whose only picture is its letterhead, such
// as the Loading Order of Pertamina, is not a scan: printing just the picture
// would lose the text.
func scannedPicture(pagePDF []byte) []byte {
	rotate, ok := pictureOnlyPage(pagePDF)
	if !ok {
		return nil
	}
	pages, err := pdfapi.ExtractImagesRaw(bytes.NewReader(pagePDF), nil, nil)
	if err != nil {
		return nil
	}
	var found []byte
	for _, images := range pages {
		for _, img := range images {
			if img.Reader == nil {
				continue
			}
			if img.IsImgMask || found != nil {
				return nil
			}
			data, err := io.ReadAll(img)
			if err != nil || len(data) == 0 {
				return nil
			}
			found = data
		}
	}
	if found == nil {
		return nil
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(found))
	if err != nil || max(config.Width, config.Height) < 1000 {
		return nil
	}
	if rotate != 0 {
		return turnedJPEG(found, rotate)
	}
	return found
}

// pictureOperators are the content operators of a page that only shows a
// picture: graphics state, clipping, marked content and empty text blocks.
// Anything else (text, filled or stroked paths, shadings, inline images) is
// content the picture does not hold.
var pictureOperators = map[string]bool{
	"q": true, "Q": true, "cm": true, "Do": true, "gs": true, "w": true, "J": true, "j": true, "M": true, "d": true, "ri": true, "i": true,
	"re": true, "m": true, "l": true, "c": true, "v": true, "y": true, "h": true, "W": true, "W*": true, "n": true,
	"cs": true, "CS": true, "sc": true, "SC": true, "scn": true, "SCN": true, "g": true, "G": true, "rg": true, "RG": true, "k": true, "K": true,
	"BT": true, "ET": true, "Tf": true, "BMC": true, "BDC": true, "EMC": true, "MP": true, "DP": true,
}

// pictureOnlyPage reports whether a one-page PDF draws one upright image and
// nothing else, and the clockwise turn (0, 90, 180, 270) the page is shown
// with. When in doubt it says no: the page is then printed as it is.
func pictureOnlyPage(pagePDF []byte) (int, bool) {
	ctx, err := pdfapi.ReadAndValidate(bytes.NewReader(pagePDF), nil)
	if err != nil {
		return 0, false
	}
	page, _, inherited, err := ctx.PageDict(1, false)
	if err != nil || page == nil || inherited == nil {
		return 0, false
	}
	// Notes, stamps and form fields are drawn over the content.
	if annots, found := page.Find("Annots"); found {
		if list, err := ctx.DereferenceArray(annots); err != nil || len(list) > 0 {
			return 0, false
		}
	}
	content, err := ctx.PageContent(page, 1)
	if err != nil {
		return 0, false
	}
	// The axes of the picture: a b c d of the current transformation.
	matrix := [4]float64{1, 0, 0, 1}
	var saved [][4]float64
	var numbers []float64
	drawn := 0
	for _, token := range strings.Fields(string(content)) {
		if number, err := strconv.ParseFloat(token, 64); err == nil {
			numbers = append(numbers, number)
			continue
		}
		if strings.HasPrefix(token, "/") || strings.HasPrefix(token, "[") || strings.HasPrefix(token, "]") || token == "<<" || token == ">>" {
			continue
		}
		if !pictureOperators[token] {
			return 0, false
		}
		switch token {
		case "q":
			saved = append(saved, matrix)
		case "Q":
			if len(saved) > 0 {
				matrix, saved = saved[len(saved)-1], saved[:len(saved)-1]
			}
		case "cm":
			if len(numbers) < 6 {
				return 0, false
			}
			n := numbers[len(numbers)-6:]
			matrix = [4]float64{
				n[0]*matrix[0] + n[1]*matrix[2], n[0]*matrix[1] + n[1]*matrix[3],
				n[2]*matrix[0] + n[3]*matrix[2], n[2]*matrix[1] + n[3]*matrix[3],
			}
		case "Do":
			upright := matrix[0] > 0 && matrix[3] > 0 && math.Abs(matrix[1]) < matrix[0]/100 && math.Abs(matrix[2]) < matrix[3]/100
			if drawn++; drawn > 1 || !upright {
				return 0, false
			}
		}
		numbers = numbers[:0]
	}
	rotate := ((inherited.Rotate % 360) + 360) % 360
	return rotate, drawn == 1 && rotate%90 == 0
}

// turnedJPEG turns a picture clockwise by a quarter, half or three quarters
// and shrinks it so that the turned picture is at most printScanWidth wide.
func turnedJPEG(data []byte, rotate int) []byte {
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil
	}
	bounds := src.Bounds()
	across := bounds.Dx() // the side that becomes the width
	if rotate != 180 {
		across = bounds.Dy()
	}
	if across <= 0 {
		return nil
	}
	target := min(across, printScanWidth)
	w, h := max(1, bounds.Dx()*target/across), max(1, bounds.Dy()*target/across)
	small := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.ApproxBiLinear.Scale(small, small.Bounds(), src, bounds, draw.Src, nil)
	turned := image.NewRGBA(image.Rect(0, 0, w, h))
	if rotate != 180 {
		turned = image.NewRGBA(image.Rect(0, 0, h, w))
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			toX, toY := w-1-x, h-1-y
			switch rotate {
			case 90:
				toX, toY = h-1-y, x
			case 270:
				toX, toY = y, w-1-x
			}
			turned.SetRGBA(toX, toY, small.RGBAAt(x, y))
		}
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, turned, &jpeg.Options{Quality: 72}); err != nil {
		return nil
	}
	return out.Bytes()
}

func (b *printBook) finish(out string) error {
	if err := b.flush(); err != nil {
		return err
	}
	if len(b.parts) == 1 {
		return os.Rename(b.parts[0], out)
	}
	if err := pdfapi.MergeCreateFile(b.parts, out, false, nil); err != nil {
		return err
	}
	for _, part := range b.parts {
		_ = os.Remove(part)
	}
	return nil
}

// ── Covers ──────────────────────────────────────────────────────────────

// Cover colours: Kian Santang navy and orange. Date covers carry a navy
// strip, BA covers an orange one, so a stack of paper shows where each starts.
var (
	coverOrange = [3]int{232, 119, 34}
	coverNavy   = [3]int{22, 48, 92}
)

const coverLeft = 28.0 // left edge of the cover text

func regencyTitle(name string) string {
	name = strings.ToUpper(strings.TrimSpace(name))
	if rest, found := strings.CutPrefix(name, "KAB. "); found {
		return "KABUPATEN " + strings.TrimSpace(rest)
	}
	if strings.HasPrefix(name, "KABUPATEN ") || strings.HasPrefix(name, "KOTA ") {
		return name
	}
	return "KABUPATEN " + name
}

func (b *printBook) programLine() string {
	subject := "MESIN POMPA PETANI SASARAN"
	if b.ctxData.ProgramType == "fisherman" {
		subject = "KONVERTER KIT NELAYAN SASARAN"
	}
	year := b.ctxData.FiscalYear
	if year == 0 {
		year = time.Now().Year()
	}
	return fmt.Sprintf("%s TA %d", subject, year)
}

// coverFrame draws what every cover has: the colour strip on the left, the
// two logos side by side at one height with a hairline between them, and
// the program and company lines at the foot.
func (b *printBook) coverFrame(accent [3]int, withRegency bool) *fpdf.Fpdf {
	pdf := b.page()
	pdf.AddPageFormat("P", fpdf.SizeType{Wd: 210, Ht: 297})
	pdf.SetFillColor(accent[0], accent[1], accent[2])
	pdf.Rect(0, 0, 10, 297, "F")
	const logoY, logoH = 26.0, 15.0
	x := coverLeft
	for i, name := range []string{"01-logo-kuning-transparan.png", "03-pt-kian-santang-muliatama-transparan.png"} {
		data, ok := b.logos[name]
		if !ok {
			continue
		}
		pdf.RegisterImageOptionsReader(name, fpdf.ImageOptions{ImageType: "JPG"}, bytes.NewReader(data))
		w := logoH
		if info := pdf.GetImageInfo(name); info != nil && info.Height() > 0 {
			w = logoH * info.Width() / info.Height()
		}
		if i > 0 {
			pdf.SetDrawColor(205, 210, 218)
			pdf.SetLineWidth(0.3)
			pdf.Line(x+6, logoY, x+6, logoY+logoH)
			x += 12
		}
		pdf.ImageOptions(name, x, logoY, w, logoH, false, fpdf.ImageOptions{ImageType: "JPG"}, 0, "")
		x += w
	}
	pdf.SetDrawColor(220, 224, 230)
	pdf.SetLineWidth(0.3)
	pdf.Line(coverLeft, 250, 182, 250)
	pdf.SetTextColor(coverNavy[0], coverNavy[1], coverNavy[2])
	pdf.SetFont(arialFamily, "B", 10)
	pdf.SetXY(coverLeft, 255)
	pdf.CellFormat(154, 5.5, "PENDISTRIBUSIAN "+b.programLine(), "", 0, "L", false, 0, "")
	if withRegency {
		pdf.SetFont(arialFamily, "", 10)
		pdf.SetTextColor(90, 98, 110)
		pdf.SetXY(coverLeft, 261)
		pdf.CellFormat(154, 5.5, regencyTitle(b.ctxData.RegencyName), "", 0, "L", false, 0, "")
	}
	pdf.SetFont(arialFamily, "B", 8.5)
	pdf.SetTextColor(140, 146, 156)
	pdf.SetXY(coverLeft, 276)
	pdf.CellFormat(154, 5, "PT. KIAN SANTANG MULIATAMA, TBK", "", 0, "L", false, 0, "")
	if b.copy {
		copyStamp(pdf)
		b.stamped++
	}
	return pdf
}

// copyStamp: a red outlined COPY stamp at the top right, level with the
// logos and clear of the BA number tab on the right edge.
func copyStamp(pdf *fpdf.Fpdf) {
	const x, y, w, h = 146.0, 25.0, 44.0, 17.0
	pdf.SetDrawColor(200, 30, 30)
	pdf.SetLineWidth(1.2)
	pdf.Rect(x, y, w, h, "D")
	pdf.SetLineWidth(0.4)
	pdf.Rect(x+1.6, y+1.6, w-3.2, h-3.2, "D")
	pdf.SetTextColor(200, 30, 30)
	pdf.SetFont(arialFamily, "B", 24)
	pdf.SetXY(x, y+3.5)
	pdf.CellFormat(w, 10, "COPY", "", 0, "C", false, 0, "")
}

// coverTitle writes the middle of a cover: a small coloured label, the
// title and its subtitle, closed by a short accent bar.
func coverTitle(pdf *fpdf.Fpdf, accent [3]int, label, title, subtitle string, size float64) {
	pdf.SetTextColor(accent[0], accent[1], accent[2])
	pdf.SetFont(arialFamily, "B", 10.5)
	pdf.SetXY(coverLeft, 118)
	pdf.CellFormat(154, 6, label, "", 0, "L", false, 0, "")
	pdf.SetTextColor(coverNavy[0], coverNavy[1], coverNavy[2])
	pdf.SetFont(arialFamily, "B", size)
	pdf.SetXY(coverLeft, 127)
	pdf.MultiCell(154, size*0.48, title, "", "L", false)
	y := pdf.GetY() + 3
	if subtitle != "" {
		pdf.SetTextColor(90, 98, 110)
		pdf.SetFont(arialFamily, "", 13)
		pdf.SetXY(coverLeft, y)
		pdf.CellFormat(154, 7, subtitle, "", 0, "L", false, 0, "")
		y += 11
	}
	pdf.SetFillColor(coverOrange[0], coverOrange[1], coverOrange[2])
	pdf.Rect(coverLeft, y+2, 26, 1.6, "F")
}

func (b *printBook) regencyCover() {
	pdf := b.coverFrame(coverNavy, false)
	coverTitle(pdf, coverOrange, "BERKAS BERITA ACARA", strings.Replace(regencyTitle(b.ctxData.RegencyName), "KABUPATEN ", "KAB. ", 1), "", 34)
}

// dateCover opens one date of the per-date block.
func (b *printBook) dateCover(date string) {
	pdf := b.coverFrame(coverNavy, true)
	coverTitle(pdf, coverNavy, "BERITA ACARA TANGGAL", formatIndonesianDate(date), "", 26)
}

// sectionDates is the cover subtitle of a section: its one date, or its first
// and last date.
func sectionDates(sources []printSource, order int) string {
	first, last := "", ""
	for _, source := range sources {
		if source.Order != order || source.Date == "" {
			continue
		}
		if first == "" || source.Date < first {
			first = source.Date
		}
		if source.Date > last {
			last = source.Date
		}
	}
	switch {
	case first == "":
		return ""
	case first == last:
		return formatIndonesianDate(first)
	}
	return formatIndonesianDate(first) + " - " + formatIndonesianDate(last)
}

// baCover: the BA title, and a tab on the right edge with its number in the
// book so the BA can be found from the side of the stack.
func (b *printBook) baCover(label, dates string, number int) {
	pdf := b.coverFrame(coverOrange, true)
	coverTitle(pdf, coverOrange, fmt.Sprintf("BERITA ACARA  %02d", number), label, dates, 30)
	tabY := 30 + float64((number-1)%12)*20
	pdf.SetFillColor(coverOrange[0], coverOrange[1], coverOrange[2])
	pdf.Rect(200, tabY, 10, 16, "F")
	pdf.SetTextColor(255, 255, 255)
	pdf.SetFont(arialFamily, "B", 13)
	pdf.SetXY(200, tabY+4)
	pdf.CellFormat(10, 8, fmt.Sprint(number), "", 0, "C", false, 0, "")
}

// notice: a page saying a file could not be read, so the gap is visible.
func (b *printBook) notice(text string) {
	pdf := b.page()
	pdf.AddPageFormat("P", fpdf.SizeType{Wd: 210, Ht: 297})
	pdf.SetTextColor(150, 30, 30)
	pdf.SetFont(arialFamily, "B", 14)
	pdf.SetXY(15, 140)
	pdf.CellFormat(180, 10, text, "", 0, "C", false, 0, "")
}
