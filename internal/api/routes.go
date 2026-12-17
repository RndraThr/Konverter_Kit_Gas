package api

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"konkit/internal/activities"
	"konkit/internal/administration"
	"konkit/internal/audit"
	"konkit/internal/auth"
	"konkit/internal/bast"
	"konkit/internal/dcp3"
	"konkit/internal/distribution"
	"konkit/internal/finalreport"
	apphealth "konkit/internal/health"
	"konkit/internal/media"
	"konkit/internal/profile"
	"konkit/internal/programs"
	"konkit/internal/recipients"
	"konkit/internal/reports"
	"konkit/internal/settings"

	"github.com/jackc/pgx/v5/pgconn"
)

func (h *Handler) handleMe(w http.ResponseWriter, r *http.Request, rc requestContext) {
	switch r.Method {
	case http.MethodGet:
		permissions, err := h.deps.Auth.Permissions(r.Context(), rc.principal)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		data := map[string]any{
			"id": rc.principal.UserID, "full_name": rc.principal.FullName,
			"username": rc.principal.Username, "email": rc.principal.Email,
			"roles": rc.principal.Roles, "permissions": permissions,
		}
		if h.deps.Profile != nil {
			result, profileErr := h.deps.Profile.Get(r.Context(), rc.principal.UserID)
			if profileErr != nil {
				writeServiceError(w, profileErr)
				return
			}
			data["full_name"], data["username"], data["email"] = result.FullName, result.Username, result.Email
			data["roles"], data["is_active"], data["last_login_at"] = result.Roles, result.IsActive, result.LastLoginAt
			data["created_at"], data["updated_at"] = result.CreatedAt, result.UpdatedAt
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"data": data,
			"meta": map[string]string{"csrf_token": csrfToken(h, rc.token)},
		})
	case http.MethodPatch:
		if h.deps.Profile == nil {
			writeUnavailable(w)
			return
		}
		var input profile.UpdateInput
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := h.deps.Profile.Update(r.Context(), rc.principal, input, clientMeta(r))
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, result)
	default:
		methodNotAllowed(w, http.MethodGet+", "+http.MethodPatch)
	}
}

func (h *Handler) handleMyPassword(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if r.Method != http.MethodPut {
		methodNotAllowed(w, http.MethodPut)
		return
	}
	if h.deps.Profile == nil {
		writeUnavailable(w)
		return
	}
	var input profile.PasswordInput
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := h.deps.Profile.ChangePassword(r.Context(), rc.principal, rc.token, input, clientMeta(r)); err != nil {
		writeServiceError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// SessionService is implemented by the profile service: the signed-in
// user's devices (mobile Akun → Session).
type SessionService interface {
	Sessions(context.Context, auth.Principal, string) ([]profile.Session, error)
	RevokeSession(context.Context, auth.Principal, string, string, auth.ClientMeta) error
}

// handleMySessions lists the user's active sessions (GET me/sessions) and
// signs out another device (DELETE me/sessions/{id}).
func (h *Handler) handleMySessions(w http.ResponseWriter, r *http.Request, rc requestContext, id string) {
	sessions, ok := h.deps.Profile.(SessionService)
	if !ok {
		writeUnavailable(w)
		return
	}
	switch {
	case id == "" && r.Method == http.MethodGet:
		result, err := sessions.Sessions(r.Context(), rc.principal, rc.token)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, result)
	case id != "" && r.Method == http.MethodDelete:
		if err := sessions.RevokeSession(r.Context(), rc.principal, rc.token, id, clientMeta(r)); err != nil {
			writeServiceError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	case id == "":
		methodNotAllowed(w, http.MethodGet)
	default:
		methodNotAllowed(w, http.MethodDelete)
	}
}

func (h *Handler) handleUsers(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if h.deps.Administration == nil {
		writeUnavailable(w)
		return
	}
	switch r.Method {
	case http.MethodGet:
		if !h.authorize(w, r, rc.principal, "users.view") {
			return
		}
		page, err := h.deps.Administration.ListUsers(r.Context(), administration.UserFilter{
			Page: intQuery(r, "page", 1), PageSize: intQuery(r, "page_size", 20), Search: r.URL.Query().Get("search"),
			Active: boolQuery(r, "active"), RoleCode: r.URL.Query().Get("role"),
		})
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, page)
	case http.MethodPost:
		if !h.authorize(w, r, rc.principal, "users.manage") {
			return
		}
		var input administration.CreateUserInput
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := h.deps.Administration.CreateUser(r.Context(), rc.principal, input, clientMeta(r))
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusCreated, result)
	default:
		methodNotAllowed(w, http.MethodGet+", "+http.MethodPost)
	}
}

func (h *Handler) handleDashboardSummary(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if h.deps.Administration == nil {
		writeUnavailable(w)
		return
	}
	if !h.authorize(w, r, rc.principal, "dashboard.view") {
		return
	}
	counts, err := h.deps.Administration.UserCounts(r.Context())
	if err != nil {
		writeServiceError(w, err)
		return
	}
	roles, err := h.deps.Administration.ListRoles(r.Context())
	if err != nil {
		writeServiceError(w, err)
		return
	}
	summary := map[string]any{"users": counts.Total, "active_users": counts.Active, "inactive_users": counts.Inactive, "roles": len(roles)}
	if h.deps.Health != nil {
		report := h.deps.Health.Check(r.Context())
		summary["system"] = map[string]any{"status": report.Status, "database": map[string]any{"status": report.Database.Status}}
	}
	if h.deps.Profile != nil {
		if current, profileErr := h.deps.Profile.Get(r.Context(), rc.principal.UserID); profileErr == nil {
			summary["current_user"] = map[string]any{"full_name": current.FullName, "last_login_at": current.LastLoginAt}
		}
	}
	if h.deps.Audit != nil {
		if recent, auditErr := h.deps.Audit.List(r.Context(), audit.Filter{Page: 1, PageSize: 5}); auditErr == nil {
			items := make([]map[string]any, 0, len(recent.Items))
			for _, entry := range recent.Items {
				items = append(items, map[string]any{"id": entry.ID, "action": entry.Action, "actor_name": entry.ActorName, "created_at": entry.CreatedAt})
			}
			summary["recent_activity"] = items
		}
	}
	writeData(w, http.StatusOK, summary)
}

func (h *Handler) handleUser(w http.ResponseWriter, r *http.Request, rc requestContext, suffix string) {
	if h.deps.Administration == nil {
		writeUnavailable(w)
		return
	}
	parts := strings.Split(strings.Trim(suffix, "/"), "/")
	if len(parts) == 2 && parts[1] == "password" {
		if r.Method != http.MethodPut {
			methodNotAllowed(w, http.MethodPut)
			return
		}
		if !h.authorize(w, r, rc.principal, "users.manage") {
			return
		}
		var input struct {
			Password string `json:"password"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		if err := h.deps.Administration.SetPassword(r.Context(), rc.principal, parts[0], input.Password, clientMeta(r)); err != nil {
			writeServiceError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if len(parts) != 1 {
		writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
		return
	}
	if r.Method == http.MethodGet {
		if !h.authorize(w, r, rc.principal, "users.view") {
			return
		}
		result, err := h.deps.Administration.GetUser(r.Context(), parts[0])
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, result)
		return
	}
	if r.Method != http.MethodPatch {
		methodNotAllowed(w, http.MethodGet+", "+http.MethodPatch)
		return
	}
	if !h.authorize(w, r, rc.principal, "users.manage") {
		return
	}
	var input administration.UpdateUserInput
	if !decodeJSON(w, r, &input) {
		return
	}
	result, err := h.deps.Administration.UpdateUser(r.Context(), rc.principal, parts[0], input, clientMeta(r))
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleRoles(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if h.deps.Administration == nil {
		writeUnavailable(w)
		return
	}
	switch r.Method {
	case http.MethodGet:
		if !h.authorize(w, r, rc.principal, "roles.view") {
			return
		}
		result, err := h.deps.Administration.ListRoles(r.Context())
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, result)
	case http.MethodPost:
		if !h.authorize(w, r, rc.principal, "roles.manage") {
			return
		}
		var input administration.RoleInput
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := h.deps.Administration.CreateRole(r.Context(), rc.principal, input, clientMeta(r))
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusCreated, result)
	default:
		methodNotAllowed(w, http.MethodGet+", "+http.MethodPost)
	}
}

func (h *Handler) handleRoleOptions(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if h.deps.Administration == nil {
		writeUnavailable(w)
		return
	}
	if !h.authorizeAny(w, r, rc.principal, "users.view", "users.manage") {
		return
	}
	roles, err := h.deps.Administration.ListRoles(r.Context())
	if err != nil {
		writeServiceError(w, err)
		return
	}
	options := make([]administration.RoleRef, 0, len(roles))
	for _, role := range roles {
		options = append(options, administration.RoleRef{ID: role.ID, Code: role.Code, Name: role.Name})
	}
	writeData(w, http.StatusOK, options)
}

func (h *Handler) handleRole(w http.ResponseWriter, r *http.Request, rc requestContext, id string) {
	if h.deps.Administration == nil {
		writeUnavailable(w)
		return
	}
	if r.Method == http.MethodGet {
		if !h.authorize(w, r, rc.principal, "roles.view") {
			return
		}
		result, err := h.deps.Administration.GetRole(r.Context(), id)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, result)
		return
	}
	if !h.authorize(w, r, rc.principal, "roles.manage") {
		return
	}
	switch r.Method {
	case http.MethodPatch:
		var input administration.RoleInput
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := h.deps.Administration.UpdateRole(r.Context(), rc.principal, id, input, clientMeta(r))
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, result)
	case http.MethodDelete:
		if err := h.deps.Administration.DeleteRole(r.Context(), rc.principal, id, clientMeta(r)); err != nil {
			writeServiceError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	default:
		methodNotAllowed(w, http.MethodGet+", "+http.MethodPatch+", "+http.MethodDelete)
	}
}

func (h *Handler) handlePermissions(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if h.deps.Administration == nil {
		writeUnavailable(w)
		return
	}
	if !h.authorize(w, r, rc.principal, "roles.view") {
		return
	}
	result, err := h.deps.Administration.ListPermissions(r.Context())
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleSettings(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if h.deps.Settings == nil {
		writeUnavailable(w)
		return
	}
	switch r.Method {
	case http.MethodGet:
		if !h.authorize(w, r, rc.principal, "settings.view") {
			return
		}
		result, err := h.deps.Settings.List(r.Context())
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, result)
	case http.MethodPatch:
		if !h.authorize(w, r, rc.principal, "settings.manage") {
			return
		}
		var input struct {
			Values map[string]string `json:"values"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := h.deps.Settings.Update(r.Context(), rc.principal, input.Values, clientMeta(r))
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, result)
	default:
		methodNotAllowed(w, http.MethodGet+", "+http.MethodPatch)
	}
}

// handleFieldOptions: GET system/field-options tells field officers the
// settings that change how their screens work.
func (h *Handler) handleFieldOptions(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if h.deps.Settings == nil {
		writeUnavailable(w)
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if !h.authorizeAny(w, r, rc.principal, documentationExampleReadPermissions...) {
		return
	}
	list, err := h.deps.Settings.List(r.Context())
	if err != nil {
		writeServiceError(w, err)
		return
	}
	options := map[string]bool{"ktp_reading": true}
	for _, setting := range list {
		if setting.Key == "ktp_reading" {
			options["ktp_reading"] = setting.Value != "off"
		}
	}
	writeData(w, http.StatusOK, options)
}

func (h *Handler) handleSystemHealth(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if h.deps.Health == nil {
		writeUnavailable(w)
		return
	}
	if !h.authorize(w, r, rc.principal, "health.view") {
		return
	}
	report := h.deps.Health.Check(r.Context())
	status := http.StatusOK
	if report.Status != apphealth.StatusHealthy {
		status = http.StatusServiceUnavailable
	}
	writeData(w, status, report)
}

func (h *Handler) handleAudit(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if h.deps.Audit == nil {
		writeUnavailable(w)
		return
	}
	if !h.authorize(w, r, rc.principal, "audit.view") {
		return
	}
	filter, fields := auditFilterFromRequest(r)
	if len(fields) > 0 {
		writeFieldError(w, http.StatusBadRequest, "validation_failed", "Filter riwayat aktivitas tidak valid", fields)
		return
	}
	result, err := h.deps.Audit.List(r.Context(), filter)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func auditFilterFromRequest(r *http.Request) (audit.Filter, map[string]string) {
	query := r.URL.Query()
	filter := audit.Filter{
		Page:         intQuery(r, "page", 1),
		PageSize:     intQuery(r, "page_size", 20),
		Query:        strings.TrimSpace(query.Get("query")),
		Action:       strings.TrimSpace(query.Get("action")),
		ResourceType: strings.TrimSpace(query.Get("resource_type")),
		ActorUserID:  strings.TrimSpace(query.Get("actor_user_id")),
		Actor:        strings.TrimSpace(query.Get("actor")),
		DateFrom:     strings.TrimSpace(query.Get("date_from")),
		DateTo:       strings.TrimSpace(query.Get("date_to")),
	}
	fields := map[string]string{}
	var from, to time.Time
	var err error
	if filter.DateFrom != "" {
		from, err = time.Parse("2006-01-02", filter.DateFrom)
		if err != nil {
			fields["date_from"] = "Gunakan tanggal YYYY-MM-DD"
		}
	}
	if filter.DateTo != "" {
		to, err = time.Parse("2006-01-02", filter.DateTo)
		if err != nil {
			fields["date_to"] = "Gunakan tanggal YYYY-MM-DD"
		}
	}
	if _, invalidFrom := fields["date_from"]; !invalidFrom {
		if _, invalidTo := fields["date_to"]; !invalidTo && !from.IsZero() && !to.IsZero() && from.After(to) {
			fields["date_to"] = "Tanggal akhir tidak boleh sebelum tanggal awal"
		}
	}
	return filter, fields
}

func csrfToken(h *Handler, rawToken string) string {
	return auth.CSRFToken(h.deps.SessionSecret, rawToken)
}

func methodNotAllowed(w http.ResponseWriter, allow string) {
	w.Header().Set("Allow", allow)
	writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Metode tidak didukung")
}

func writeUnavailable(w http.ResponseWriter) {
	writeError(w, http.StatusServiceUnavailable, "service_unavailable", "Layanan belum siap")
}

func writeServiceError(w http.ResponseWriter, err error) {
	var pgErr *pgconn.PgError
	var scanPages *bast.FullScanPageError
	switch {
	case errors.As(err, &pgErr) && pgErr.Code == "22P02":
		// A malformed id (not a UUID) in the URL or body names no row, the same as an unknown one.
		writeError(w, http.StatusNotFound, "not_found", "Data tidak ditemukan")
	case errors.Is(err, profile.ErrNotFound), errors.Is(err, administration.ErrNotFound), errors.Is(err, programs.ErrNotFound), errors.Is(err, dcp3.ErrPreviewNotFound), errors.Is(err, distribution.ErrSlotNotFound), errors.Is(err, distribution.ErrCandidateNotFound), errors.Is(err, distribution.ErrMediaNotFound), errors.Is(err, reports.ErrScheduleNotFound), errors.Is(err, recipients.ErrNotFound), errors.Is(err, recipients.ErrScheduleNotFound), errors.Is(err, activities.ErrNotFound), errors.Is(err, activities.ErrRegencyNotFound), errors.Is(err, activities.ErrSlotNotFound), errors.Is(err, bast.ErrNotFound), errors.Is(err, finalreport.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Data tidak ditemukan")
	case errors.Is(err, profile.ErrIdentityInUse), errors.Is(err, administration.ErrIdentityInUse):
		writeFieldError(w, http.StatusConflict, "conflict", "Data sudah digunakan", map[string]string{"username": err.Error(), "email": err.Error()})
	case errors.Is(err, administration.ErrRoleCodeInUse):
		writeFieldError(w, http.StatusConflict, "conflict", "Data sudah digunakan", map[string]string{"code": err.Error()})
	case errors.Is(err, programs.ErrDocumentCodeInUse), errors.Is(err, programs.ErrCodeInUse):
		writeFieldError(w, http.StatusConflict, "conflict", "Kode sudah digunakan", map[string]string{"code": err.Error()})
	case errors.Is(err, programs.ErrZoneNotConfigured):
		writeError(w, http.StatusConflict, "zone_not_configured", "Kabupaten belum dikonfigurasi ke zona")
	case errors.Is(err, programs.ErrZoneNotEmpty):
		writeError(w, http.StatusConflict, "zone_not_empty", "Pindahkan semua kabupaten dari zona ini sebelum menghapusnya")
	case errors.Is(err, programs.ErrZonePlaceholderImmutable):
		writeError(w, http.StatusConflict, "zone_placeholder_immutable", "Zona placeholder tidak dapat diubah")
	case errors.Is(err, programs.ErrZoneProgramMismatch):
		writeError(w, http.StatusConflict, "zone_program_mismatch", "Zona tidak termasuk dalam program ini")
	case errors.Is(err, finalreport.ErrProgramRequired), errors.Is(err, finalreport.ErrRegencyRequired), errors.Is(err, finalreport.ErrCountNegative),
		errors.Is(err, finalreport.ErrSlideKeyInvalid), errors.Is(err, finalreport.ErrTooManyPicks), errors.Is(err, finalreport.ErrPhotoOutOfScope),
		errors.Is(err, finalreport.ErrDuplicatePick), errors.Is(err, finalreport.ErrPhotoTypeInvalid):
		writeFieldError(w, http.StatusBadRequest, "validation_failed", err.Error(), map[string]string{"request": err.Error()})
	case errors.Is(err, media.ErrInvalidFolderPath):
		writeError(w, http.StatusConflict, "folder_path_invalid", "Folder Drive tidak dapat ditentukan: lengkapi jenis program, zona, dan nama kabupaten di Persiapan Program")
	case errors.Is(err, programs.ErrRegencyOutOfScope), errors.Is(err, finalreport.ErrRegencyOutOfScope):
		writeError(w, http.StatusForbidden, "regency_out_of_scope", "Kabupaten ini berada di luar akses Anda")
	case errors.Is(err, bast.ErrDateTaken):
		writeError(w, http.StatusConflict, "date_taken", "Tanggal tujuan sudah punya BA ini. Hapus BA di tanggal itu dulu.")
	case errors.Is(err, bast.ErrZoneNotConfigured):
		writeError(w, http.StatusConflict, "zone_not_configured", "Kabupaten belum dikonfigurasi ke zona")
	case errors.Is(err, bast.ErrBrandingNotConfigured):
		writeError(w, http.StatusConflict, "ba_logo_required", "Minimal satu logo BA aktif harus dikonfigurasi")
	case errors.Is(err, bast.ErrFinalTotalMissing):
		writeError(w, http.StatusConflict, "final_total_missing", "Jumlah total pembagian kabupaten belum dikunci")
	case errors.Is(err, bast.ErrFinalTotalLocked):
		writeError(w, http.StatusConflict, "final_total_locked", "Jumlah total tidak dapat diubah setelah dokumen difinalisasi")
	case errors.Is(err, bast.ErrSlotOutOfRange):
		writeError(w, http.StatusConflict, "slot_out_of_range", "Nomor pembagian melebihi jumlah total kabupaten")
	case errors.Is(err, bast.ErrTemplateUnavailable):
		writeError(w, http.StatusConflict, "template_unavailable", "Template BA Perorangan untuk jenis program ini belum tersedia")
	case errors.Is(err, bast.ErrEquipmentUnavailable):
		writeError(w, http.StatusConflict, "equipment_unavailable", "Data mesin, selang, atau konkit distribusi tidak lengkap; periksa pilihan alat pada nomor bagi")
	case errors.Is(err, bast.ErrNoRecipients):
		writeError(w, http.StatusConflict, "no_recipients", "Belum ada distribusi selesai pada tanggal ini")
	case errors.Is(err, bast.ErrBundleConflict):
		writeError(w, http.StatusConflict, "bundle_conflict", "Bundle telah diubah operator lain; muat ulang data")
	case errors.Is(err, bast.ErrAggregateConflict):
		writeError(w, http.StatusConflict, "document_conflict", "Dokumen telah diubah operator lain; muat ulang data")
	case errors.Is(err, bast.ErrAggregateNoRecipients):
		writeError(w, http.StatusConflict, "no_recipients", "Belum ada penerima pada jadwal ini")
	case errors.Is(err, bast.ErrHandoverLocationRequired):
		writeError(w, http.StatusConflict, "handover_location_required", "Lokasi/titik serah belum dikonfigurasi atau belum dipilih")
	case errors.Is(err, bast.ErrHandoverLocationInvalid):
		writeError(w, http.StatusBadRequest, "handover_location_invalid", "Titik serah tidak valid atau bukan milik kabupaten jadwal ini")
	case errors.Is(err, bast.ErrHandoverLocationDuplicate):
		writeError(w, http.StatusConflict, "handover_location_duplicate", "Nama itu sudah dipakai titik serah lain. Gunakan Gabungkan untuk menyatukannya")
	case errors.Is(err, bast.ErrHandoverLocationInUse):
		writeError(w, http.StatusConflict, "handover_location_in_use", "Titik serah masih dipakai penerima. Gabungkan ke lokasi lain dulu")
	case errors.Is(err, bast.ErrHandoverUnassigned):
		writeError(w, http.StatusConflict, "handover_unassigned", "Masih ada penerima yang belum punya titik serah")
	case errors.Is(err, bast.ErrHandoverClosingIncomplete):
		writeError(w, http.StatusConflict, "handover_closing_incomplete", "BA Serah Terima setiap titik serah harus final terlebih dahulu")
	case errors.Is(err, bast.ErrServisScheduleRequired):
		writeError(w, http.StatusConflict, "servis_schedule_required", "Lengkapi tanggal servis ke-1 dan ke-2 sebelum finalisasi")
	case errors.Is(err, bast.ErrGasElpijiInputMissing):
		writeError(w, http.StatusConflict, "gas_elpiji_input_missing", "Isian BA Gas LPG belum ada di tanggal asal maupun tujuan. Isi dulu di tanggal tujuan sesuai kertas, lalu pindahkan.")
	case errors.Is(err, bast.ErrGasElpijiIncomplete):
		writeError(w, http.StatusConflict, "gas_elpiji_incomplete", "Lengkapi lokasi gudang, alamat, PIC, jumlah tabung, dan nama kedua penanda tangan sebelum finalisasi")
	case errors.Is(err, bast.ErrGasElpijiNoReceipts):
		writeError(w, http.StatusConflict, "gas_elpiji_no_receipts", "Belum ada penerimaan LPG yang difinalisasi untuk digabung")
	case errors.Is(err, bast.ErrTKDNTotalRequired):
		writeError(w, http.StatusConflict, "tkdn_total_required", "Isi TKDN gabungan sebelum finalisasi")
	case errors.Is(err, bast.ErrSignatoryImageInvalid):
		writeError(w, http.StatusBadRequest, "signatory_image_invalid", "Gambar harus PNG dengan ukuran maksimal 2 MB")
	case errors.Is(err, bast.ErrWetScanInvalid):
		writeError(w, http.StatusBadRequest, "wet_scan_invalid", "Berkas pindaian harus gambar (PNG/JPG) atau PDF dengan ukuran maksimal 8 MB")
	case errors.Is(err, bast.ErrScanProcessing):
		writeError(w, http.StatusConflict, "scan_processing", "Pindaian sedang diproses. BA otomatis final setelah selesai, tidak perlu finalisasi lagi.")
	case errors.Is(err, bast.ErrSignedScanRequired):
		writeError(w, http.StatusConflict, "signed_scan_required", "Unggah BA bertanda tangan dulu sebelum finalisasi")
	case errors.As(err, &scanPages):
		writeError(w, http.StatusUnprocessableEntity, "full_scan_page_count", fmt.Sprintf("Pindaian berisi %d halaman, sedangkan BA %d halaman. Pindai semua halaman BA yang dicetak.", scanPages.Got, scanPages.Want))
	case errors.Is(err, bast.ErrFullScanRequired):
		writeError(w, http.StatusConflict, "full_scan_required", "Pindaian BA lengkap dibuat untuk isi lama. Pindai ulang BA terbaru, atau hapus pindaian agar BA dibuat sistem.")
	case errors.Is(err, bast.ErrFullScanInvalid):
		writeError(w, http.StatusBadRequest, "full_scan_invalid", "Pindaian harus PDF yang dapat dibaca atau foto halaman JPG/PNG, maksimal 30 MB")
	case errors.Is(err, bast.ErrWetSignatureRequired):
		writeError(w, http.StatusConflict, "wet_signature_required", "Unggah halaman tanda tangan basah sebelum finalisasi")
	case errors.Is(err, bast.ErrSignatoryRequired):
		writeError(w, http.StatusConflict, "signatory_required", "Penandatangan dokumen belum lengkap")
	case errors.Is(err, bast.ErrRecipientIdentityIncomplete):
		writeError(w, http.StatusConflict, "recipient_identity_incomplete", "Identitas penerima belum lengkap")
	case errors.Is(err, bast.ErrAllocationSnapshotIncomplete):
		writeError(w, http.StatusConflict, "allocation_snapshot_incomplete", "Snapshot alokasi penerima belum lengkap")
	case errors.Is(err, bast.ErrVerificationSnapshotIncomplete):
		writeError(w, http.StatusConflict, "verification_snapshot_incomplete", "Snapshot verifikasi distribusi belum lengkap")
	case errors.Is(err, bast.ErrMachinePowerRequired):
		writeError(w, http.StatusConflict, "machine_power_required", "Daya mesin belum lengkap")
	case errors.Is(err, bast.ErrMachineFuelRequired):
		writeError(w, http.StatusConflict, "machine_fuel_required", "Jenis BBM mesin belum lengkap")
	case errors.Is(err, dcp3.ErrDuplicateImport):
		writeError(w, http.StatusConflict, "duplicate_import", "File DCP3 ini sudah pernah diunggah pada jadwal yang sama")
	case errors.Is(err, dcp3.ErrImportState):
		writeError(w, http.StatusConflict, "import_state_invalid", "Batch DCP3 tidak dapat diimport pada status saat ini")
	case errors.Is(err, distribution.ErrIdentityIncomplete):
		writeError(w, http.StatusConflict, "identity_incomplete", "Identitas wajib penerima belum lengkap")
	case errors.Is(err, distribution.ErrSignatureInvalid):
		writeError(w, http.StatusBadRequest, "signature_invalid", "Tanda tangan harus berupa gambar PNG yang valid")
	case errors.Is(err, distribution.ErrDocumentationIncomplete):
		writeError(w, http.StatusConflict, "documentation_incomplete", "Dokumentasi wajib belum lengkap")
	case errors.Is(err, distribution.ErrMediaMoveFailed):
		writeError(w, http.StatusConflict, "media_move_failed", "Pemindahan dokumentasi gagal. Coba pindahkan lagi sebelum menyelesaikan distribusi")
	case errors.Is(err, distribution.ErrMediaMovePending):
		writeError(w, http.StatusConflict, "media_move_pending", "Dokumentasi masih dipindahkan ke folder final")
	case errors.Is(err, distribution.ErrEquipmentOptionNotFound):
		writeError(w, http.StatusConflict, "equipment_option_not_found", "Pilihan mesin, selang, atau konkit tidak ditemukan pada template paket jadwal")
	case errors.Is(err, distribution.ErrPreviouslyReceived):
		writeError(w, http.StatusConflict, "previously_received", "Penerima sudah pernah menerima paket sebelumnya")
	case errors.Is(err, distribution.ErrSlotNotOpen):
		writeError(w, http.StatusConflict, "slot_not_open", "Nomor bagi ini sudah terhubung atau tidak lagi terbuka")
	case errors.Is(err, distribution.ErrSlotNotLinked):
		writeError(w, http.StatusConflict, "slot_not_linked", "Nomor bagi ini belum terhubung ke penerima")
	case errors.Is(err, distribution.ErrExtraSlotUnknown):
		writeError(w, http.StatusNotFound, "extra_slot_unknown", "Slot tambahan ini tidak tersedia untuk nomor bagi ini")
	case errors.Is(err, distribution.ErrConfirmationInvalid):
		writeError(w, http.StatusBadRequest, "confirmation_invalid", "Lengkapi jawaban konfirmasi penerima")
	case errors.Is(err, distribution.ErrExtraSlotRequired):
		writeError(w, http.StatusConflict, "extra_slot_required", "Slot ini wajib sesuai konfirmasi KTP. Ubah konfirmasinya dulu.")
	case errors.Is(err, distribution.ErrExtraSlotHasMedia):
		writeError(w, http.StatusConflict, "extra_slot_has_media", "Hapus foto di slot ini terlebih dahulu")
	case errors.Is(err, distribution.ErrCopySameSlot):
		writeError(w, http.StatusConflict, "copy_same_slot", "Foto sudah ada di slot ini")
	case errors.Is(err, distribution.ErrMoveSwapNotInTarget):
		writeError(w, http.StatusConflict, "swap_not_in_target", "Foto yang ditukar tidak ada di slot tujuan")
	case errors.Is(err, distribution.ErrCopyOtherRecipient):
		writeError(w, http.StatusConflict, "copy_other_recipient", "Foto hanya bisa disalin dalam penerima yang sama")
	case errors.Is(err, distribution.ErrReplaceNotFlagged):
		writeError(w, http.StatusConflict, "replace_not_flagged", "Distribusi sudah selesai; hanya foto yang ditandai revisi yang bisa diganti")
	case errors.Is(err, distribution.ErrAlreadyCompleted):
		writeError(w, http.StatusConflict, "already_completed", "Distribusi untuk nomor bagi ini sudah selesai")
	case errors.Is(err, distribution.ErrRevisionNotCompleted):
		writeError(w, http.StatusConflict, "revision_not_completed", "Hanya distribusi selesai yang dapat dibuka untuk revisi")
	case errors.Is(err, distribution.ErrUnlinkNotAllowed):
		writeError(w, http.StatusConflict, "unlink_not_allowed", "Nomor bagi yang sedang direvisi tidak bisa dilepas. Pakai Cari orang lain")
	case errors.Is(err, distribution.ErrRecipientNotLinked):
		writeError(w, http.StatusConflict, "recipient_not_linked", "Nomor bagi belum terhubung ke penerima")
	case errors.Is(err, distribution.ErrCandidateNeedsReview):
		writeError(w, http.StatusConflict, "candidate_needs_review", "Calon penerima ini masih berstatus perlu ditinjau sehingga belum dapat menerima paket")
	case errors.Is(err, distribution.ErrCandidateNotAvailable):
		writeError(w, http.StatusConflict, "candidate_not_available", "Alokasi calon penerima ini sudah tidak dapat menerima paket")
	case errors.Is(err, distribution.ErrCandidateAlreadyAssigned):
		writeError(w, http.StatusConflict, "candidate_already_assigned", "Calon penerima ini sudah terpasang pada nomor bagi lain")
	case errors.Is(err, distribution.ErrReplacementSameRecipient):
		writeError(w, http.StatusConflict, "replacement_same_recipient", "Penerima pengganti sama dengan penerima saat ini")
	case errors.Is(err, distribution.ErrSlotQuotaExceeded):
		writeError(w, http.StatusConflict, "slot_quota_exceeded", "Kuota slot untuk jadwal ini sudah tercapai")
	case errors.Is(err, distribution.ErrSlotNumberTaken):
		writeError(w, http.StatusConflict, "slot_number_taken", "Nomor bagi ini sudah dibuat")
	case errors.Is(err, distribution.ErrHandoverLocationRequired):
		writeError(w, http.StatusBadRequest, "handover_location_required", "Pilih atau isi titik serah")
	case errors.Is(err, distribution.ErrDistributionDateLocked):
		writeError(w, http.StatusConflict, "distribution_date_locked", "Tanggal distribusi tidak dapat diubah setelah foto pertama diunggah")
	case errors.Is(err, distribution.ErrEquipmentLocked):
		writeError(w, http.StatusConflict, "equipment_locked", "Data mesin tidak dapat diubah setelah foto POS Mesin diunggah")
	case errors.Is(err, dcp3.ErrWorkbookTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, "workbook_too_large", err.Error())
	case errors.Is(err, distribution.ErrMediaTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, "media_too_large", err.Error())
	case errors.Is(err, distribution.ErrMediaPolicyInvalid):
		writeError(w, http.StatusUnsupportedMediaType, "media_policy_invalid", err.Error())
	case errors.Is(err, distribution.ErrVideoUploadBusy):
		writeError(w, http.StatusTooManyRequests, "video_upload_busy", err.Error())
	case errors.Is(err, administration.ErrLastSuperAdmin), errors.Is(err, administration.ErrSelfDeactivation), errors.Is(err, administration.ErrRoleInUse), errors.Is(err, administration.ErrSystemRole):
		writeError(w, http.StatusConflict, "operation_rejected", err.Error())
	case errors.Is(err, recipients.ErrAlreadyCancelled), errors.Is(err, recipients.ErrNotCancelled), errors.Is(err, recipients.ErrCancelNotAllowed):
		writeError(w, http.StatusConflict, "operation_rejected", err.Error())
	case errors.Is(err, recipients.ErrNIKInUse), errors.Is(err, distribution.ErrNIKInUse):
		writeFieldError(w, http.StatusConflict, "conflict", err.Error(), map[string]string{"nik": err.Error()})
	case errors.Is(err, profile.ErrFullNameInvalid), errors.Is(err, profile.ErrUsernameInvalid), errors.Is(err, profile.ErrEmailInvalid),
		errors.Is(err, profile.ErrCurrentPassword), errors.Is(err, profile.ErrPasswordTooShort), errors.Is(err, profile.ErrPasswordUnchanged),
		errors.Is(err, administration.ErrInvalidInput), errors.Is(err, administration.ErrPasswordTooShort), errors.Is(err, administration.ErrRoleNotFound),
		errors.Is(err, administration.ErrPermissionNotFound), errors.Is(err, administration.ErrRoleCodeInvalid), errors.Is(err, settings.ErrInvalidSetting),
		errors.Is(err, programs.ErrInvalidInput), errors.Is(err, programs.ErrDocumentCodeInvalid), errors.Is(err, programs.ErrProgramTypeInvalid),
		errors.Is(err, programs.ErrScheduleDatesInvalid), errors.Is(err, programs.ErrTemplateSlotInvalid):
		writeFieldError(w, http.StatusBadRequest, "validation_failed", err.Error(), validationFields(err))
	case errors.Is(err, distribution.ErrScheduleRequired), errors.Is(err, distribution.ErrQueryRequired),
		errors.Is(err, distribution.ErrNIKInvalid), errors.Is(err, distribution.ErrPhoneInvalid), errors.Is(err, distribution.ErrSlotNumberRequired), errors.Is(err, distribution.ErrDistributionDateRequired),
		errors.Is(err, distribution.ErrSerialInvalid), errors.Is(err, distribution.ErrSyncCursorInvalid), errors.Is(err, activities.ErrSyncCursorInvalid):
		writeFieldError(w, http.StatusBadRequest, "validation_failed", err.Error(), validationFields(err))
	case errors.Is(err, distribution.ErrRevisionReasonRequired), errors.Is(err, distribution.ErrRevisionStageInvalid):
		writeFieldError(w, http.StatusUnprocessableEntity, "validation_failed", err.Error(), map[string]string{"revision": err.Error()})
	case errors.Is(err, distribution.ErrReplacementReasonRequired), errors.Is(err, distribution.ErrReplacementNameRequired):
		writeFieldError(w, http.StatusUnprocessableEntity, "validation_failed", err.Error(), map[string]string{"replacement": err.Error()})
	case errors.Is(err, reports.ErrScheduleRequired):
		writeFieldError(w, http.StatusBadRequest, "validation_failed", err.Error(), map[string]string{"request": err.Error()})
	case errors.Is(err, recipients.ErrFullNameRequired), errors.Is(err, recipients.ErrNIKInvalid):
		writeFieldError(w, http.StatusBadRequest, "validation_failed", err.Error(), validationFields(err))
	case errors.Is(err, distribution.ErrMediaTypeInvalid), errors.Is(err, distribution.ErrMediaSourceInvalid), errors.Is(err, distribution.ErrMediaLocationRequired),
		errors.Is(err, distribution.ErrMediaCapturedAtRequired), errors.Is(err, distribution.ErrMediaLimitReached):
		message := mediaMessage(err)
		writeFieldError(w, http.StatusBadRequest, "media_invalid", message, map[string]string{"file": message})
	case errors.Is(err, dcp3.ErrHeadersInvalid):
		writeFieldError(w, http.StatusBadRequest, "dcp3_headers_invalid", err.Error(), map[string]string{"file": err.Error()})
	case errors.Is(err, dcp3.ErrMappingInvalid), errors.Is(err, dcp3.ErrTooManyRows), errors.Is(err, dcp3.ErrTooManyColumns),
		errors.Is(err, dcp3.ErrWorkbookInvalid):
		writeFieldError(w, http.StatusBadRequest, "dcp3_invalid", err.Error(), map[string]string{"file": err.Error()})
	case errors.Is(err, activities.ErrSlotDuplicate):
		writeFieldError(w, http.StatusConflict, "conflict", "Nama dokumen sudah ada di kabupaten ini", map[string]string{"name": "sudah ada"})
	case errors.Is(err, activities.ErrActivityTypeInvalid), errors.Is(err, activities.ErrSourceInvalid), errors.Is(err, activities.ErrRegencyRequired),
		errors.Is(err, activities.ErrSlotInvalid), errors.Is(err, activities.ErrSlotNameRequired), errors.Is(err, activities.ErrDocumentNameRequired),
		errors.Is(err, activities.ErrScanPagesRequired), errors.Is(err, activities.ErrScanTooManyPages):
		writeFieldError(w, http.StatusBadRequest, "validation_failed", err.Error(), map[string]string{"request": err.Error()})
	case errors.Is(err, activities.ErrMediaTypeInvalid):
		writeFieldError(w, http.StatusBadRequest, "media_invalid", err.Error(), map[string]string{"file": err.Error()})
	case errors.Is(err, activities.ErrFileTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, "media_too_large", err.Error())
	case errors.Is(err, activities.ErrVideoUploadBusy):
		writeError(w, http.StatusTooManyRequests, "video_upload_busy", err.Error())
	case errors.Is(err, bast.ErrInvalidInput):
		writeFieldError(w, http.StatusBadRequest, "validation_failed", err.Error(), map[string]string{"request": err.Error()})
	default:
		// The client only sees a generic message, so the cause must reach the server log.
		log.Printf("api internal error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Terjadi kesalahan pada server")
	}
}

func validationFields(err error) map[string]string {
	switch {
	case errors.Is(err, profile.ErrFullNameInvalid):
		return map[string]string{"full_name": err.Error()}
	case errors.Is(err, profile.ErrUsernameInvalid):
		return map[string]string{"username": err.Error()}
	case errors.Is(err, profile.ErrEmailInvalid):
		return map[string]string{"email": err.Error()}
	case errors.Is(err, profile.ErrCurrentPassword):
		return map[string]string{"current_password": err.Error()}
	case errors.Is(err, profile.ErrPasswordTooShort), errors.Is(err, profile.ErrPasswordUnchanged):
		return map[string]string{"new_password": err.Error()}
	case errors.Is(err, administration.ErrPasswordTooShort):
		return map[string]string{"password": err.Error()}
	case errors.Is(err, administration.ErrRoleCodeInvalid):
		return map[string]string{"code": err.Error()}
	case errors.Is(err, administration.ErrRoleNotFound):
		return map[string]string{"role_ids": err.Error()}
	case errors.Is(err, administration.ErrPermissionNotFound):
		return map[string]string{"permission_codes": err.Error()}
	case errors.Is(err, settings.ErrInvalidSetting):
		return map[string]string{"values": err.Error()}
	case errors.Is(err, recipients.ErrFullNameRequired):
		return map[string]string{"full_name": err.Error()}
	case errors.Is(err, recipients.ErrNIKInvalid):
		return map[string]string{"nik": err.Error()}
	case errors.Is(err, distribution.ErrPhoneInvalid):
		return map[string]string{"phone_number": err.Error()}
	default:
		return map[string]string{"request": err.Error()}
	}
}

// mediaMessage tells the field officer why a photo was not taken.
func mediaMessage(err error) string {
	switch {
	case errors.Is(err, distribution.ErrMediaTypeInvalid):
		return "Jenis file ini tidak bisa dipakai untuk dokumentasi"
	case errors.Is(err, distribution.ErrMediaSourceInvalid):
		return "Foto ini harus diambil dengan cara yang ditentukan untuk slotnya"
	case errors.Is(err, distribution.ErrMediaLocationRequired):
		return "Foto ini wajib memiliki lokasi. Nyalakan GPS lalu ulangi"
	case errors.Is(err, distribution.ErrMediaCapturedAtRequired):
		return "Waktu pengambilan foto tidak terbaca. Ambil ulang fotonya"
	case errors.Is(err, distribution.ErrMediaLimitReached):
		return "Slot foto ini sudah terisi penuh. Ganti atau hapus foto lamanya dulu"
	default:
		return err.Error()
	}
}
