package api

import (
	"context"
	"io"
	"net/http"
	"strings"

	"konkit/internal/auth"
	"konkit/internal/bast"
)

type BASTPrintService interface {
	Plan(context.Context, string, auth.RegencyScope) (bast.PrintPlan, error)
	Start(context.Context, auth.Principal, string, string, string, string, bool, auth.RegencyScope) (bast.PrintJob, error)
	Job(auth.Principal, string) (bast.PrintJob, error)
	File(auth.Principal, string) (io.ReadCloser, string, error)
}

// handleBASTPrint melayani cetak final per kabupaten (bast.view):
//
//	GET  plan?schedule_id=   bagian BA (urut cetak) dan tanggalnya
//	POST ?schedule_id=[&section=][&date=][&part=] mulai membuat PDF (tanpa
//	                         section: seluruh buku; date hanya untuk bagian per
//	                         tanggal; part: full, covers, content, regency;
//	                         copy=1: cover diberi cap COPY)
//	GET  {id}                progres pembuatan
//	GET  {id}/file           PDF yang sudah jadi
func (h *Handler) handleBASTPrint(w http.ResponseWriter, r *http.Request, rc requestContext, suffix string) {
	service := h.deps.BASTPrint
	if service == nil {
		writeUnavailable(w)
		return
	}
	if !h.authorize(w, r, rc.principal, "bast.view") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	query := r.URL.Query()
	id, file := strings.CutSuffix(suffix, "/file")
	switch {
	case suffix == "plan":
		if r.Method != http.MethodGet {
			methodNotAllowed(w, http.MethodGet)
			return
		}
		plan, err := service.Plan(r.Context(), query.Get("schedule_id"), scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, plan)
	case suffix == "":
		if r.Method != http.MethodPost {
			methodNotAllowed(w, http.MethodPost)
			return
		}
		job, err := service.Start(r.Context(), rc.principal, query.Get("schedule_id"), query.Get("section"), query.Get("date"), query.Get("part"), query.Get("copy") == "1", scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusAccepted, job)
	case file && id != "":
		if r.Method != http.MethodGet {
			methodNotAllowed(w, http.MethodGet)
			return
		}
		pdf, filename, err := service.File(rc.principal, id)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		defer pdf.Close()
		writePDF(w, "inline", filename, pdf)
	case !strings.Contains(suffix, "/"):
		if r.Method != http.MethodGet {
			methodNotAllowed(w, http.MethodGet)
			return
		}
		job, err := service.Job(rc.principal, suffix)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, job)
	default:
		writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
	}
}
