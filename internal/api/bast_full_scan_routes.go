package api

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	"konkit/internal/auth"
	"konkit/internal/bast"
)

type BASTFullScanService interface {
	Status(context.Context, string, string, string, auth.RegencyScope) (bast.FullScanStatus, error)
	Print(context.Context, string, string, string, auth.RegencyScope) (bast.AggregatePreview, error)
	Upload(context.Context, auth.Principal, string, string, string, bast.FullScanUpload, auth.RegencyScope, auth.ClientMeta) error
	Delete(context.Context, auth.Principal, string, string, string, auth.RegencyScope, auth.ClientMeta) error
	Open(context.Context, string, string, string, auth.RegencyScope) (io.ReadCloser, error)
	Page(context.Context, string, string, string, int, auth.RegencyScope) ([]byte, error)
	Preview(context.Context, string, string, string, auth.RegencyScope) (bast.ScanPreview, error)
	Thumb(context.Context, string, string, string, int, auth.RegencyScope) ([]byte, error)
	CancelFinal(context.Context, auth.Principal, string, auth.RegencyScope, auth.ClientMeta) error
}

type fullScanMover interface {
	Move(context.Context, auth.Principal, string, string, string, string, auth.RegencyScope, auth.ClientMeta) (bast.MoveResult, error)
}

type fullScanDateLister interface {
	Dates(context.Context, string, string, auth.RegencyScope) ([]string, error)
}

// moveFinalMessage: why a moved BA is not final yet, for the coordinator.
func moveFinalMessage(reason string) string {
	switch {
	case strings.Contains(reason, "signatories"):
		return "Penandatangan BA belum lengkap. Lengkapi di Penandatangan, lalu finalisasi."
	case strings.Contains(reason, "not found"):
		return "Isian BA di tanggal baru belum ada. Isi lalu finalisasi."
	case strings.Contains(reason, "recipients"):
		return "Belum ada penerima di tanggal baru."
	}
	return "Finalisasi di tanggal baru belum berhasil. Buka BA-nya lalu finalisasi."
}

// handleBASTFullScan melayani /api/v1/bast/full-scan
// (?schedule_id=&document=&date=[&location_id=]):
//
//	GET          status pindai lengkap (bast.view)
//	GET  print   PDF BA lengkap untuk dicetak (bast.view)
//	GET  scan    PDF pindaian (bast.view)
//	GET  page    satu halaman pindaian, &page=N (bast.view)
//	GET  preview penerima dan halamannya + halaman ber-thumbnail (bast.view)
//	GET  thumb   JPG kecil satu halaman, &page=N (bast.view)
//	PUT  scan    unggah multipart: "file" (PDF) atau beberapa "page" (JPG/PNG,
//	             dijilid jadi satu PDF) (bast.manage); date=all untuk satu PDF
//	             berisi semua tanggal (BA Perorangan). Dipecah di latar belakang.
//	DELETE scan  hapus pindaian (bast.manage); &final=cancel ikut membatalkan final
//	DELETE final ?id= batalkan BA final mana pun dan pindaian tanggalnya (bast.manage)
func (h *Handler) handleBASTFullScan(w http.ResponseWriter, r *http.Request, rc requestContext, suffix string) {
	service := h.deps.BASTFullScan
	if service == nil {
		writeUnavailable(w)
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	query := r.URL.Query()
	scheduleID, document, date := strings.TrimSpace(query.Get("schedule_id")), strings.TrimSpace(query.Get("document")), strings.TrimSpace(query.Get("date"))
	switch suffix {
	case "dates":
		// GET dates?schedule_id=&document=[&location_id=]: dates with a final or scan.
		if r.Method != http.MethodGet {
			methodNotAllowed(w, http.MethodGet)
			return
		}
		lister, ok := service.(fullScanDateLister)
		if !ok {
			writeUnavailable(w)
			return
		}
		if !h.authorize(w, r, rc.principal, "bast.view") {
			return
		}
		dates, err := lister.Dates(r.Context(), document, scheduleID, scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		if dates == nil {
			dates = []string{}
		}
		writeData(w, http.StatusOK, dates)
	case "move":
		// POST move?schedule_id=&document=&date=FROM&to=TO[&location_id=]:
		// the BA of one date, with its signed scan, goes to another date.
		if r.Method != http.MethodPost {
			methodNotAllowed(w, http.MethodPost)
			return
		}
		mover, ok := service.(fullScanMover)
		if !ok {
			writeUnavailable(w)
			return
		}
		if !h.authorize(w, r, rc.principal, "bast.manage") {
			return
		}
		to := strings.TrimSpace(query.Get("to"))
		result, err := mover.Move(r.Context(), rc.principal, document, scheduleID, date, to, scope, clientMeta(r))
		if err != nil {
			writeServiceError(w, err)
			return
		}
		if result.FinalError != "" {
			result.FinalError = moveFinalMessage(result.FinalError)
		}
		writeData(w, http.StatusOK, result)
	case "final":
		if r.Method != http.MethodDelete {
			methodNotAllowed(w, http.MethodDelete)
			return
		}
		if !h.authorize(w, r, rc.principal, "bast.manage") {
			return
		}
		if err := service.CancelFinal(r.Context(), rc.principal, strings.TrimSpace(query.Get("id")), scope, clientMeta(r)); err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, map[string]bool{"cancelled": true})
	case "":
		if r.Method != http.MethodGet {
			methodNotAllowed(w, http.MethodGet)
			return
		}
		if !h.authorize(w, r, rc.principal, "bast.view") {
			return
		}
		status, err := service.Status(r.Context(), document, scheduleID, date, scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, status)
	case "print":
		if r.Method != http.MethodGet {
			methodNotAllowed(w, http.MethodGet)
			return
		}
		if !h.authorize(w, r, rc.principal, "bast.view") {
			return
		}
		preview, err := service.Print(r.Context(), document, scheduleID, date, scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		w.Header().Set("X-Page-Count", strconv.Itoa(preview.PageCount))
		writePDF(w, "inline", preview.Filename, bytes.NewReader(preview.PDF))
	case "scan":
		h.handleBASTFullScanFile(w, r, rc, service, scope, document, scheduleID, date)
	case "page":
		if r.Method != http.MethodGet {
			methodNotAllowed(w, http.MethodGet)
			return
		}
		if !h.authorize(w, r, rc.principal, "bast.view") {
			return
		}
		page, err := strconv.Atoi(query.Get("page"))
		if err != nil || page < 1 {
			writeFieldError(w, http.StatusBadRequest, "validation_failed", "Nomor halaman tidak valid", map[string]string{"page": "harus angka 1 atau lebih"})
			return
		}
		pdf, err := service.Page(r.Context(), document, scheduleID, date, page, scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writePDF(w, "inline", fmt.Sprintf("pindaian-%s-%s-hal-%d.pdf", document, date, page), bytes.NewReader(pdf))
	case "preview":
		if r.Method != http.MethodGet {
			methodNotAllowed(w, http.MethodGet)
			return
		}
		if !h.authorize(w, r, rc.principal, "bast.view") {
			return
		}
		preview, err := service.Preview(r.Context(), document, scheduleID, date, scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, preview)
	case "thumb":
		if r.Method != http.MethodGet {
			methodNotAllowed(w, http.MethodGet)
			return
		}
		if !h.authorize(w, r, rc.principal, "bast.view") {
			return
		}
		page, err := strconv.Atoi(query.Get("page"))
		if err != nil || page < 1 {
			writeFieldError(w, http.StatusBadRequest, "validation_failed", "Nomor halaman tidak valid", map[string]string{"page": "harus angka 1 atau lebih"})
			return
		}
		thumb, err := service.Thumb(r.Context(), document, scheduleID, date, page, scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		// The URL carries the scan version (v=): a new scan is a new URL, so
		// the browser keeps each thumbnail for good.
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
		w.Header().Set("Content-Length", strconv.Itoa(len(thumb)))
		_, _ = w.Write(thumb)
	default:
		writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
	}
}

func (h *Handler) handleBASTFullScanFile(w http.ResponseWriter, r *http.Request, rc requestContext, service BASTFullScanService, scope auth.RegencyScope, document, scheduleID, date string) {
	switch r.Method {
	case http.MethodGet:
		if !h.authorize(w, r, rc.principal, "bast.view") {
			return
		}
		pdf, err := service.Open(r.Context(), document, scheduleID, date, scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		defer pdf.Close()
		writePDF(w, "inline", "pindaian-"+document+"-"+date+".pdf", pdf)
	case http.MethodPut:
		if !h.authorize(w, r, rc.principal, "bast.manage") {
			return
		}
		upload, cleanup, ok := readFullScanUpload(w, r)
		if !ok {
			return
		}
		defer cleanup()
		if err := service.Upload(r.Context(), rc.principal, document, scheduleID, date, upload, scope, clientMeta(r)); err != nil {
			var pages *bast.FullScanPageError
			if errors.As(err, &pages) {
				writeError(w, http.StatusUnprocessableEntity, "full_scan_page_count", fmt.Sprintf("Pindaian berisi %d halaman, sedangkan BA %d halaman. Pindai semua halaman BA yang dicetak.", pages.Got, pages.Want))
				return
			}
			writeServiceError(w, err)
			return
		}
		statusDate := date
		if statusDate == bast.AllDates {
			statusDate = strings.TrimSpace(r.URL.Query().Get("status_date"))
		}
		status, err := service.Status(r.Context(), document, scheduleID, statusDate, scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, status)
	case http.MethodDelete:
		if !h.authorize(w, r, rc.principal, "bast.manage") {
			return
		}
		deleteCtx := r.Context()
		// ?final=cancel: the final made from the scan goes with it.
		if r.URL.Query().Get("final") == "cancel" {
			deleteCtx = bast.WithCancelFinal(deleteCtx)
		}
		if err := service.Delete(deleteCtx, rc.principal, document, scheduleID, date, scope, clientMeta(r)); err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, map[string]string{"document": document})
	default:
		methodNotAllowed(w, "GET, PUT, DELETE")
	}
}

// readFullScanUpload membaca PDF pindaian dari multipart: satu "file" (PDF)
// atau halaman "page" (JPG/PNG) yang dijilid menjadi satu PDF. Berkas besar
// ditampung di berkas sementara (bukan memori) oleh ParseMultipartForm.
func readFullScanUpload(w http.ResponseWriter, r *http.Request) (bast.FullScanUpload, func(), bool) {
	none := func() {}
	r.Body = http.MaxBytesReader(w, r.Body, bast.MaxFullScanBytes+(2<<20))
	if err := r.ParseMultipartForm(16 << 20); err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "file_too_large", "Berkas pindaian melebihi batas 500 MiB")
		return bast.FullScanUpload{}, none, false
	}
	cleanup := func() { _ = r.MultipartForm.RemoveAll() }
	if pages := r.MultipartForm.File["page"]; len(pages) > 0 {
		data, ok := assembleRakordaScan(w, pages)
		if !ok {
			cleanup()
			return bast.FullScanUpload{}, none, false
		}
		return bast.FullScanUpload{Filename: "pindaian.pdf", Size: int64(len(data)), Source: bytes.NewReader(data)}, cleanup, true
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		cleanup()
		writeFieldError(w, http.StatusBadRequest, "validation_failed", "Berkas pindaian wajib dipilih", map[string]string{"file": "wajib diisi"})
		return bast.FullScanUpload{}, none, false
	}
	if header.Size > bast.MaxFullScanBytes {
		file.Close()
		cleanup()
		writeError(w, http.StatusRequestEntityTooLarge, "file_too_large", "Berkas pindaian melebihi batas 500 MiB")
		return bast.FullScanUpload{}, none, false
	}
	return bast.FullScanUpload{Filename: header.Filename, Size: header.Size, Source: file}, func() { file.Close(); cleanup() }, true
}
