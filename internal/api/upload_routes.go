package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"konkit/internal/activities"
	"konkit/internal/auth"
	"konkit/internal/distribution"
	"konkit/internal/media"
	"konkit/internal/uploads"
)

const (
	maxUploadPiece = 8 << 20
	// Storing a finished file goes on when the phone's connection breaks.
	finishTimeout = 20 * time.Minute
)

var validUploadKey = regexp.MustCompile(`^[A-Za-z0-9-]{8,100}$`)

// KnownActivityMedia finds a file the user already stored in an album.
type KnownActivityMedia interface {
	Known(ctx context.Context, actor auth.Principal, programID, regencyID, activityType, checksum string, scope auth.RegencyScope) (activities.ActivityMedia, error)
}

// handleUploads: GET uploads/{key} tells how much arrived, PUT adds a piece.
// The file is stored by the usual media endpoints with ?upload={key}.
func (h *Handler) handleUploads(w http.ResponseWriter, r *http.Request, rc requestContext, key string) {
	if h.deps.Uploads == nil {
		writeUnavailable(w)
		return
	}
	if !h.authorizeAny(w, r, rc.principal, "activities.manage", "distribution.pos_mesin", "distribution.pos_dokumen", "distribution.pos_penyerahan") {
		return
	}
	if key == "known" && r.Method == http.MethodGet {
		h.handleKnownActivityMedia(w, r, rc)
		return
	}
	if !validUploadKey.MatchString(key) {
		writeError(w, http.StatusBadRequest, "upload_invalid", "Unggahan tidak valid")
		return
	}
	switch r.Method {
	case http.MethodGet:
		offset, done := h.deps.Uploads.Offset(rc.principal.UserID, key)
		writeData(w, http.StatusOK, map[string]any{"offset": offset, "done": done})
	case http.MethodPut:
		offset, offsetErr := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
		total, totalErr := strconv.ParseInt(r.URL.Query().Get("total"), 10, 64)
		if offsetErr != nil || totalErr != nil || offset < 0 {
			writeError(w, http.StatusBadRequest, "upload_invalid", "Unggahan tidak valid")
			return
		}
		stall := guardStall(w, r)
		defer stall.stop()
		received, err := h.deps.Uploads.Append(rc.principal.UserID, key, offset, total, media.MaxVideoBytes, http.MaxBytesReader(w, r.Body, maxUploadPiece))
		if err != nil {
			writeUploadError(w, err, stall)
			return
		}
		writeData(w, http.StatusOK, map[string]any{"offset": received, "done": false})
	default:
		methodNotAllowed(w, http.MethodGet+", "+http.MethodPut)
	}
}

func (h *Handler) handleKnownActivityMedia(w http.ResponseWriter, r *http.Request, rc requestContext) {
	known, ok := h.deps.Activities.(KnownActivityMedia)
	if !ok {
		writeUnavailable(w)
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	q := r.URL.Query()
	item, err := known.Known(r.Context(), rc.principal, q.Get("program_id"), q.Get("regency_id"), q.Get("activity_type"), q.Get("sha256"), scope)
	if errors.Is(err, activities.ErrNotFound) {
		writeData(w, http.StatusOK, nil)
		return
	}
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, item)
}

// uploadFieldError is a form field with an unusable value.
type uploadFieldError struct{ message, name, hint string }

func (e uploadFieldError) Error() string { return e.message }

func writeUploadError(w http.ResponseWriter, err error, stall *stallGuard) {
	var tooLarge *http.MaxBytesError
	var field uploadFieldError
	switch {
	case errors.As(err, &field):
		writeFieldError(w, http.StatusBadRequest, "validation_failed", field.message, map[string]string{field.name: field.hint})
	case stall != nil && stall.stalled:
		writeError(w, http.StatusRequestTimeout, "upload_stalled", "Koneksi terputus saat mengunggah")
	case errors.Is(err, errMultipartTrailingPart):
		writeError(w, http.StatusBadRequest, "multipart_invalid", "Format unggahan tidak valid")
	case errors.Is(err, uploads.ErrOffset), errors.Is(err, uploads.ErrIncomplete):
		writeError(w, http.StatusConflict, "upload_offset", "Bagian berkas tidak berurutan")
	case errors.Is(err, uploads.ErrFull), errors.Is(err, uploads.ErrBusy):
		writeError(w, http.StatusServiceUnavailable, "upload_busy", "Server sibuk, dicoba lagi otomatis")
	case errors.Is(err, uploads.ErrTooLarge), errors.As(err, &tooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, "media_too_large", "Berkas melebihi batas unggahan")
	default:
		writeServiceError(w, err)
	}
}

// finishUpload stores a file that arrived in pieces. The body is a JSON object
// with the fields the multipart form has.
func (h *Handler) finishUpload(w http.ResponseWriter, r *http.Request, rc requestContext, allowed map[string]int64, store func(context.Context, mediaMultipart) (any, error)) {
	key := r.URL.Query().Get("upload")
	fields := map[string]string{}
	valid := h.deps.Uploads != nil && validUploadKey.MatchString(key) &&
		json.NewDecoder(http.MaxBytesReader(w, r.Body, maxMultipartMetadataBytes)).Decode(&fields) == nil
	for name, value := range fields {
		limit, ok := allowed[name]
		valid = valid && ok && int64(len(value)) <= limit
	}
	if !valid {
		writeError(w, http.StatusBadRequest, "upload_invalid", "Unggahan tidak valid")
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), finishTimeout)
	defer cancel()
	result, err := h.deps.Uploads.Finish(rc.principal.UserID, key, func(file io.Reader, size int64) (any, error) {
		return store(ctx, mediaMultipart{Fields: fields, Filename: strings.TrimSpace(r.URL.Query().Get("filename")), File: file, DeclaredSize: size})
	}, mayPass)
	if err != nil {
		writeUploadError(w, err, nil)
		return
	}
	writeData(w, http.StatusCreated, result)
}

// mayPass: anything but a refusal of the file can succeed later.
func mayPass(err error) bool {
	if errors.Is(err, distribution.ErrVideoUploadBusy) || errors.Is(err, activities.ErrVideoUploadBusy) {
		return true
	}
	probe := &statusProbe{header: http.Header{}, status: http.StatusOK}
	writeUploadError(probe, err, nil)
	return probe.status >= http.StatusInternalServerError
}

type statusProbe struct {
	header http.Header
	status int
}

func (p *statusProbe) Header() http.Header         { return p.header }
func (p *statusProbe) Write(b []byte) (int, error) { return len(b), nil }
func (p *statusProbe) WriteHeader(status int)      { p.status = status }

// uploadStall is how long an upload may stay without a single byte arriving.
// A phone that lost its signal otherwise held a video place for 30 minutes.
var uploadStall = 60 * time.Second

type stallGuard struct {
	body       io.ReadCloser
	controller *http.ResponseController
	stalled    bool
}

// guardStall makes reading the request body fail when nothing arrives for
// uploadStall. Call stop when the body is no longer read.
func guardStall(w http.ResponseWriter, r *http.Request) *stallGuard {
	g := &stallGuard{body: r.Body, controller: http.NewResponseController(w)}
	r.Body = g
	return g
}

func (g *stallGuard) Read(p []byte) (int, error) {
	_ = g.controller.SetReadDeadline(time.Now().Add(uploadStall))
	n, err := g.body.Read(p)
	var network net.Error
	if err != nil && errors.As(err, &network) && network.Timeout() {
		if !g.stalled {
			log.Printf("media_upload stalled: no data for %s", uploadStall)
		}
		g.stalled = true
		return n, err
	}
	// The server watches the connection while the request is handled: a
	// deadline left behind would cancel it.
	_ = g.controller.SetReadDeadline(time.Time{})
	return n, err
}

func (g *stallGuard) Close() error { return g.body.Close() }

func (g *stallGuard) stop() {
	if !g.stalled {
		_ = g.controller.SetReadDeadline(time.Now().Add(uploadStall))
	}
}
