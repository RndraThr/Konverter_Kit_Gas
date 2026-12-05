package api

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"

	"konkit/internal/auth"
	"konkit/internal/pertamina"

	"google.golang.org/api/googleapi"
)

// PertaminaService is the Laporan Pertamina feature (internal/pertamina).
type PertaminaService interface {
	GoogleStatus(context.Context) (pertamina.ConnectionStatus, error)
	SaveGoogleClient(context.Context, auth.Principal, auth.ClientMeta, string, string) (pertamina.ConnectionStatus, error)
	GoogleAuthURL(context.Context, auth.Principal, string) (string, error)
	GoogleCallback(context.Context, auth.Principal, auth.ClientMeta, string, string) (pertamina.ConnectionStatus, error)
	GoogleDisconnect(context.Context, auth.Principal, auth.ClientMeta, string) (pertamina.ConnectionStatus, error)
	Zones(context.Context) ([]pertamina.Zone, error)
	Target(context.Context, string) (pertamina.Target, error)
	SaveTarget(context.Context, auth.Principal, auth.ClientMeta, string, string, string) (pertamina.Target, error)
	VerifyTarget(context.Context, string) (pertamina.Target, error)
	Rows(context.Context, string, pertamina.ReportType, auth.RegencyScope) ([]pertamina.ReportRow, error)
	CreateRow(context.Context, auth.Principal, string, pertamina.RowInput, auth.RegencyScope) (pertamina.ReportRow, error)
	UpdateRow(context.Context, auth.Principal, string, pertamina.RowInput, auth.RegencyScope) (pertamina.ReportRow, error)
	DeleteRow(context.Context, auth.Principal, auth.ClientMeta, string, bool, auth.RegencyScope) error
	SetRowPhotos(context.Context, auth.Principal, string, string, []pertamina.PhotoRef, auth.RegencyScope) (pertamina.ReportRow, error)
	UploadRowPhoto(context.Context, auth.Principal, string, string, string, []byte, auth.RegencyScope) (pertamina.ReportRow, error)
	Suggestions(context.Context, string, pertamina.ReportType) ([]pertamina.Suggestion, error)
	ImportSuggestions(context.Context, auth.Principal, string, pertamina.ReportType, []string, auth.RegencyScope) (int, error)
	Sources(context.Context, pertamina.SourceFilter, auth.RegencyScope) (pertamina.SourcePage, error)
	OpenSource(context.Context, string, string, auth.RegencyScope) (pertamina.SourceContent, error)
	StartSync(context.Context, auth.Principal, auth.ClientMeta, string, []pertamina.ReportType, string) (pertamina.Job, error)
	StartCopy(context.Context, auth.Principal, auth.ClientMeta, string, string, []string, []pertamina.PhotoRef, auth.RegencyScope) (pertamina.Job, error)
	KonkitList(context.Context, string, string, int, auth.RegencyScope) (pertamina.KonkitListing, error)
	ExpandSelection(context.Context, string, []string, []pertamina.PhotoRef, auth.RegencyScope) ([]pertamina.ExpandedFile, error)
	Samples(context.Context, string, string, int, string, auth.RegencyScope) (pertamina.SampleResult, error)
	Jobs(context.Context, string) ([]pertamina.Job, error)
	Job(context.Context, string) (pertamina.Job, error)
	DriveList(context.Context, string, string, string) (pertamina.DriveListing, error)
	DriveCreateFolder(context.Context, string, string, string) (pertamina.DriveItem, error)
	RecommendedFolders(context.Context, string, auth.RegencyScope) ([]pertamina.RecommendedFolder, error)
	DocNumbers(context.Context, string, string, auth.RegencyScope) ([]pertamina.DocNumber, error)
}

const pertaminaPagePath = "/dashboard/laporan-pertamina"

// handlePertamina serves /api/v1/pertamina/... (view = pertamina.view, manage = pertamina.manage):
//
//	GET    google                                 connection status (view)
//	PUT    google/client                          save OAuth client id/secret (manage)
//	POST   google/connect                         consent URL for {zone_id}'s account (manage)
//	GET    google/callback                        Google redirect target, then back to the page (manage)
//	DELETE google?zone_id=                        forget a zone's account (manage)
//	GET    zones                                  zones with their workbook (view)
//	GET    source-groups                          groups of the file browser (view)
//	PUT    targets                                link a spreadsheet to a zone (manage)
//	GET    targets/{id}                           workbook + Kab/Kota matching (view)
//	POST   targets/{id}/verify                    read the workbook again (manage)
//	GET    targets/{id}/rows?type=                report rows (view); POST creates one (manage)
//	GET    targets/{id}/suggestions?type=         rows Konkit can prefill (view)
//	POST   targets/{id}/suggestions/import        create/refresh rows from suggestions (manage)
//	POST   targets/{id}/sync                      queue a sheet sync (manage)
//	GET    targets/{id}/jobs                      recent jobs (view)
//	GET    targets/{id}/sources                   files of the zone (view)
//	GET    targets/{id}/drive                     Drive folder listing (view)
//	POST   targets/{id}/drive/folders             make a Drive folder (manage)
//	POST   targets/{id}/drive/copy                queue a copy of Konkit folders/files to Drive (manage)
//	GET    targets/{id}/konkit?path=&page=        Drive Konkit browser: one folder (view)
//	POST   targets/{id}/konkit/expand             every file a copy would make, for the preview (view)
//	GET    targets/{id}/samples?regency_id=&count=&seed=   random fully approved nomor bagi (view)
//	PATCH  rows/{id}, DELETE rows/{id}            edit / delete a row (manage)
//	PUT    rows/{id}/photos/{field}               choose files for a Link Foto field (manage)
//	POST   rows/{id}/photos/{field}               upload a file for a field, multipart "file" (manage)
//	GET    rows/{id}/recommended                  suggested Konkit folders per Link Foto field (view)
//	GET    jobs/{id}                              one job with its copies (view)
//	GET    sources/{type}/{id}/content            file preview (view)
func (h *Handler) handlePertamina(w http.ResponseWriter, r *http.Request, rc requestContext, path string) {
	service := h.deps.Pertamina
	if service == nil {
		writeUnavailable(w)
		return
	}
	parts := strings.Split(strings.Trim(path, "/"), "/")
	manage := r.Method != http.MethodGet
	if path == "google/callback" {
		manage = true
	}
	if strings.HasSuffix(path, "/konkit/expand") {
		manage = false // a read sent as POST because the selection can be long
	}
	if !h.authorize(w, r, rc.principal, map[bool]string{true: "pertamina.manage", false: "pertamina.view"}[manage]) {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	ctx := r.Context()
	meta := clientMeta(r)
	switch {
	case path == "google" && r.Method == http.MethodGet:
		result, err := service.GoogleStatus(ctx)
		writePertaminaResult(w, result, err)
	case path == "google" && r.Method == http.MethodDelete:
		result, err := service.GoogleDisconnect(ctx, rc.principal, meta, r.URL.Query().Get("zone_id"))
		writePertaminaResult(w, result, err)
	case path == "google/client" && r.Method == http.MethodPut:
		var input struct {
			ClientID     string `json:"client_id"`
			ClientSecret string `json:"client_secret"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.SaveGoogleClient(ctx, rc.principal, meta, input.ClientID, input.ClientSecret)
		writePertaminaResult(w, result, err)
	case path == "google/connect" && r.Method == http.MethodPost:
		var input struct {
			ZoneID string `json:"zone_id"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		authURL, err := service.GoogleAuthURL(ctx, rc.principal, input.ZoneID)
		writePertaminaResult(w, map[string]string{"auth_url": authURL}, err)
	case path == "google/callback" && r.Method == http.MethodGet:
		query := r.URL.Query()
		target := pertaminaPagePath + "?google=connected"
		if denied := query.Get("error"); denied != "" {
			target = pertaminaPagePath + "?google=error&message=" + url.QueryEscape("Akses Google tidak diizinkan ("+denied+").")
		} else if _, err := service.GoogleCallback(ctx, rc.principal, meta, query.Get("state"), query.Get("code")); err != nil {
			target = pertaminaPagePath + "?google=error&message=" + url.QueryEscape(pertaminaMessage(err))
		}
		http.Redirect(w, r, target, http.StatusFound)
	case path == "zones" && r.Method == http.MethodGet:
		result, err := service.Zones(ctx)
		writePertaminaResult(w, result, err)
	case path == "source-groups" && r.Method == http.MethodGet:
		writeData(w, http.StatusOK, pertamina.SourceGroups())
	case path == "targets" && r.Method == http.MethodPut:
		var input struct {
			ZoneID              string `json:"zone_id"`
			Spreadsheet         string `json:"spreadsheet"`
			DefaultReporterName string `json:"default_reporter_name"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.SaveTarget(ctx, rc.principal, meta, input.ZoneID, input.Spreadsheet, input.DefaultReporterName)
		writePertaminaResult(w, result, err)
	case len(parts) >= 2 && parts[0] == "targets":
		h.handlePertaminaTarget(w, r, rc, scope, parts[1], strings.Join(parts[2:], "/"))
	case len(parts) >= 2 && parts[0] == "rows":
		h.handlePertaminaRow(w, r, rc, scope, parts[1], parts[2:])
	case len(parts) == 2 && parts[0] == "jobs" && r.Method == http.MethodGet:
		result, err := service.Job(ctx, parts[1])
		writePertaminaResult(w, result, err)
	case len(parts) == 4 && parts[0] == "sources" && parts[3] == "content" && r.Method == http.MethodGet:
		content, err := service.OpenSource(ctx, parts[1], parts[2], scope)
		if err != nil {
			writePertaminaError(w, err)
			return
		}
		defer content.Reader.Close()
		w.Header().Set("Content-Type", content.MimeType)
		w.Header().Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": content.Filename}))
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "private, max-age=600")
		w.WriteHeader(http.StatusOK)
		_, _ = io.Copy(w, content.Reader)
	default:
		writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
	}
}

func (h *Handler) handlePertaminaTarget(w http.ResponseWriter, r *http.Request, rc requestContext, scope auth.RegencyScope, id, rest string) {
	service := h.deps.Pertamina
	ctx := r.Context()
	query := r.URL.Query()
	switch {
	case rest == "" && r.Method == http.MethodGet:
		result, err := service.Target(ctx, id)
		writePertaminaResult(w, result, err)
	case rest == "verify" && r.Method == http.MethodPost:
		result, err := service.VerifyTarget(ctx, id)
		writePertaminaResult(w, result, err)
	case rest == "rows" && r.Method == http.MethodGet:
		result, err := service.Rows(ctx, id, pertamina.ReportType(query.Get("type")), scope)
		writePertaminaResult(w, result, err)
	case rest == "rows" && r.Method == http.MethodPost:
		var input pertamina.RowInput
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.CreateRow(ctx, rc.principal, id, input, scope)
		if err != nil {
			writePertaminaError(w, err)
			return
		}
		writeData(w, http.StatusCreated, result)
	case rest == "suggestions" && r.Method == http.MethodGet:
		result, err := service.Suggestions(ctx, id, pertamina.ReportType(query.Get("type")))
		writePertaminaResult(w, result, err)
	case rest == "suggestions/import" && r.Method == http.MethodPost:
		var input struct {
			Type pertamina.ReportType `json:"type"`
			Keys []string             `json:"keys"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		count, err := service.ImportSuggestions(ctx, rc.principal, id, input.Type, input.Keys, scope)
		writePertaminaResult(w, map[string]int{"imported": count}, err)
	case rest == "sync" && r.Method == http.MethodPost:
		var input struct {
			Types []pertamina.ReportType `json:"types"`
			Sort  string                 `json:"sort"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.StartSync(ctx, rc.principal, clientMeta(r), id, input.Types, input.Sort)
		writePertaminaResult(w, result, err)
	case rest == "jobs" && r.Method == http.MethodGet:
		result, err := service.Jobs(ctx, id)
		writePertaminaResult(w, result, err)
	case rest == "sources" && r.Method == http.MethodGet:
		result, err := service.Sources(ctx, pertamina.SourceFilter{
			TargetID: id, RegencyID: strings.TrimSpace(query.Get("regency_id")), Group: strings.TrimSpace(query.Get("group")),
			Date: strings.TrimSpace(query.Get("date")), Page: intQuery(r, "page", 1),
		}, scope)
		writePertaminaResult(w, result, err)
	case rest == "drive" && r.Method == http.MethodGet:
		result, err := service.DriveList(ctx, id, strings.TrimSpace(query.Get("folder_id")), strings.TrimSpace(query.Get("page_token")))
		writePertaminaResult(w, result, err)
	case rest == "drive/folders" && r.Method == http.MethodPost:
		var input struct {
			ParentID string `json:"parent_id"`
			Name     string `json:"name"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.DriveCreateFolder(ctx, id, input.ParentID, input.Name)
		writePertaminaResult(w, result, err)
	case rest == "drive/copy" && r.Method == http.MethodPost:
		var input struct {
			FolderID string               `json:"folder_id"`
			Paths    []string             `json:"paths"`
			Files    []pertamina.PhotoRef `json:"files"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.StartCopy(ctx, rc.principal, clientMeta(r), id, input.FolderID, input.Paths, input.Files, scope)
		writePertaminaResult(w, result, err)
	case rest == "konkit" && r.Method == http.MethodGet:
		result, err := service.KonkitList(ctx, id, query.Get("path"), intQuery(r, "page", 1), scope)
		writePertaminaResult(w, result, err)
	case rest == "konkit/expand" && r.Method == http.MethodPost:
		var input struct {
			Paths []string             `json:"paths"`
			Files []pertamina.PhotoRef `json:"files"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.ExpandSelection(ctx, id, input.Paths, input.Files, scope)
		writePertaminaResult(w, result, err)
	case rest == "doc-numbers" && r.Method == http.MethodGet:
		result, err := service.DocNumbers(ctx, id, query.Get("regency_id"), scope)
		writePertaminaResult(w, result, err)
	case rest == "samples" && r.Method == http.MethodGet:
		result, err := service.Samples(ctx, id, query.Get("regency_id"), intQuery(r, "count", 10), query.Get("seed"), scope)
		writePertaminaResult(w, result, err)
	default:
		writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
	}
}

const maxPertaminaUploadBody = 26 << 20

func (h *Handler) handlePertaminaRow(w http.ResponseWriter, r *http.Request, rc requestContext, scope auth.RegencyScope, id string, rest []string) {
	service := h.deps.Pertamina
	ctx := r.Context()
	switch {
	case len(rest) == 0 && r.Method == http.MethodPatch:
		var input pertamina.RowInput
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.UpdateRow(ctx, rc.principal, id, input, scope)
		writePertaminaResult(w, result, err)
	case len(rest) == 0 && r.Method == http.MethodDelete:
		if err := service.DeleteRow(ctx, rc.principal, clientMeta(r), id, r.URL.Query().Get("keep_sheet") == "1", scope); err != nil {
			writePertaminaError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	case len(rest) == 1 && rest[0] == "recommended" && r.Method == http.MethodGet:
		result, err := service.RecommendedFolders(ctx, id, scope)
		writePertaminaResult(w, result, err)
	case len(rest) == 2 && rest[0] == "photos" && r.Method == http.MethodPut:
		var input struct {
			Items []pertamina.PhotoRef `json:"items"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.SetRowPhotos(ctx, rc.principal, id, rest[1], input.Items, scope)
		writePertaminaResult(w, result, err)
	case len(rest) == 2 && rest[0] == "photos" && r.Method == http.MethodPost:
		r.Body = http.MaxBytesReader(w, r.Body, maxPertaminaUploadBody)
		file, header, err := r.FormFile("file")
		if err != nil {
			writeError(w, http.StatusBadRequest, "file_required", "Pilih file JPG, PNG, WEBP, atau PDF (maksimal 25 MB)")
			return
		}
		defer func() { _ = file.Close() }()
		data, err := io.ReadAll(io.LimitReader(file, maxPertaminaUploadBody))
		if err != nil {
			writeError(w, http.StatusBadRequest, "file_unreadable", "File tidak dapat dibaca")
			return
		}
		result, err := service.UploadRowPhoto(ctx, rc.principal, id, rest[1], header.Filename, data, scope)
		writePertaminaResult(w, result, err)
	default:
		writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
	}
}

func writePertaminaResult(w http.ResponseWriter, result any, err error) {
	if err != nil {
		writePertaminaError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

var pertaminaValidationMessages = map[error]string{
	pertamina.ErrSpreadsheetInvalid:   "Link Google Sheet tidak valid. Tempel link lengkap dari address bar.",
	pertamina.ErrReportTypeInvalid:    "Jenis laporan tidak dikenal.",
	pertamina.ErrRegencyNotInZone:     "Kab/Kota tidak termasuk zona ini.",
	pertamina.ErrDateOutOfRange:       "Tanggal harus antara 01/01/2026 dan 31/12/2027.",
	pertamina.ErrQuantityOutOfRange:   "Jumlah harus angka 1 sampai 100.000.",
	pertamina.ErrTextTooLong:          "Teks terlalu panjang (nomor/nama maksimal 120 huruf, catatan 500).",
	pertamina.ErrPhotoFieldInvalid:    "Kolom foto tidak dikenal.",
	pertamina.ErrSourceInvalid:        "File yang dipilih tidak valid untuk baris ini.",
	pertamina.ErrTooManyPhotos:        "Terlalu banyak file dipilih.",
	pertamina.ErrUploadInvalid:        "Hanya file JPG, PNG, WEBP, atau PDF sampai 25 MB.",
	pertamina.ErrFolderOutsideRoot:    "Folder di luar folder Dokumentasi Pertamina.",
	pertamina.ErrFolderNameInvalid:    "Nama folder tidak valid.",
	pertamina.ErrNothingToCopy:        "Pilih minimal satu file.",
	pertamina.ErrDocumentNumberTaken:  "Nomor dokumen ini sudah dipakai baris lain di Kab/Kota yang sama.",
	pertamina.ErrClientIDInvalid:      "Client ID harus berakhiran .apps.googleusercontent.com.",
	pertamina.ErrClientSecretRequired: "Client Secret wajib diisi.",
	pertamina.ErrOAuthStateInvalid:    "Permintaan login Google kedaluwarsa. Ulangi dari tombol Hubungkan.",
	pertamina.ErrNoRefreshToken:       "Google tidak mengirim izin akses jangka panjang. Cabut akses aplikasi di akun Google lalu hubungkan ulang.",
	pertamina.ErrNodeInvalid:          "Folder Konkit tidak valid. Pilih folder di dalam Kab/Kota.",
	pertamina.ErrTooManyFiles:         "Pilihan terlalu besar (lebih dari 3.000 file). Pilih folder yang lebih kecil.",
	pertamina.ErrSampleRegency:        "Pilih Kab/Kota untuk sampel.",
	pertamina.ErrSampleCount:          "Jumlah sampel 1 sampai 100.",
}

func pertaminaMessage(err error) string {
	for target, message := range pertaminaValidationMessages {
		if errors.Is(err, target) {
			return message
		}
	}
	return pertamina.FriendlyError(err)
}

func writePertaminaError(w http.ResponseWriter, err error) {
	var apiError *googleapi.Error
	switch {
	case errors.Is(err, pertamina.ErrNotFound), errors.Is(err, pertamina.ErrZoneNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Data tidak ditemukan")
	case errors.Is(err, pertamina.ErrGoogleNotConnected), errors.Is(err, pertamina.ErrGoogleClientMissing),
		errors.Is(err, pertamina.ErrGoogleReconnect), errors.Is(err, pertamina.ErrSecretUnreadable):
		writeError(w, http.StatusConflict, "google_not_connected", pertamina.FriendlyError(err))
	case errors.Is(err, pertamina.ErrJobRunning):
		writeError(w, http.StatusConflict, "job_running", "Sinkron untuk sheet ini masih berjalan.")
	case errors.Is(err, pertamina.ErrTargetNotVerified):
		writeError(w, http.StatusConflict, "target_not_verified", pertamina.FriendlyError(err))
	case errors.Is(err, pertamina.ErrRowNotFoundInSheet):
		writeError(w, http.StatusConflict, "row_not_in_sheet", "Baris ini tidak ditemukan lagi di sheet.")
	case pertamina.IsTabsMissing(err), errors.Is(err, pertamina.ErrWorkbookNoRegions):
		writeError(w, http.StatusUnprocessableEntity, "workbook_invalid", pertamina.FriendlyError(err))
	case errors.As(err, &apiError):
		writeError(w, http.StatusBadGateway, "google_error", pertamina.FriendlyError(err))
	default:
		if message := pertaminaMessage(err); message != pertamina.FriendlyError(err) {
			writeError(w, http.StatusUnprocessableEntity, "validation_failed", message)
			return
		}
		writeServiceError(w, err)
	}
}
