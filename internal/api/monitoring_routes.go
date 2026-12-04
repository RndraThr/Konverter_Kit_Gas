package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"konkit/internal/auth"
	"konkit/internal/distribution"
	"konkit/internal/media"
	"konkit/internal/monitoring"
)

// MonitoringService is the central team's live distribution monitoring.
type MonitoringService interface {
	Overview(ctx context.Context, programID, date string, scope auth.RegencyScope) (monitoring.Overview, error)
	SaveCalendar(ctx context.Context, actor auth.Principal, input monitoring.CalendarInput, scope auth.RegencyScope, meta auth.ClientMeta) error
	SaveAssignments(ctx context.Context, actor auth.Principal, input monitoring.AssignmentInput, scope auth.RegencyScope, meta auth.ClientMeta) error
	Queue(ctx context.Context, scheduleID string, scope auth.RegencyScope) ([]monitoring.QueueItem, error)
	Slot(ctx context.Context, scheduleID string, slotNumber int, scope auth.RegencyScope) (monitoring.SlotDetail, error)
	Approve(ctx context.Context, actor auth.Principal, scheduleID string, slotNumber int, input monitoring.ApproveInput, scope auth.RegencyScope, meta auth.ClientMeta) (monitoring.SlotDetail, error)
	RequestRevision(ctx context.Context, actor auth.Principal, scheduleID string, slotNumber int, input monitoring.RevisionInput, scope auth.RegencyScope, meta auth.ClientMeta) (monitoring.SlotDetail, error)
	EditData(ctx context.Context, actor auth.Principal, scheduleID string, slotNumber int, input monitoring.EditDataInput, scope auth.RegencyScope, meta auth.ClientMeta) (monitoring.SlotDetail, error)
	ChangeMedia(ctx context.Context, actor auth.Principal, scheduleID string, slotNumber int, action string, input monitoring.MediaActionInput, scope auth.RegencyScope, meta auth.ClientMeta) (monitoring.SlotDetail, error)
	ActivityOverview(ctx context.Context, programID string, scope auth.RegencyScope) ([]monitoring.ActivityCell, error)
	ActivityAlbum(ctx context.Context, ref monitoring.ActivityRef, scope auth.RegencyScope) (monitoring.ActivityAlbum, error)
	ApproveActivity(ctx context.Context, actor auth.Principal, input monitoring.ActivityApproveInput, scope auth.RegencyScope, meta auth.ClientMeta) (monitoring.ActivityAlbum, error)
	RequestActivityRevision(ctx context.Context, actor auth.Principal, input monitoring.ActivityRevisionInput, scope auth.RegencyScope, meta auth.ClientMeta) (monitoring.ActivityAlbum, error)
	RemoveActivityMedia(ctx context.Context, actor auth.Principal, input monitoring.ActivityMediaInput, scope auth.RegencyScope, meta auth.ClientMeta) (monitoring.ActivityAlbum, error)
	RestoreActivityMedia(ctx context.Context, actor auth.Principal, input monitoring.ActivityMediaInput, scope auth.RegencyScope, meta auth.ClientMeta) (monitoring.ActivityAlbum, error)
	ActivityRejections(ctx context.Context, scheduleID string, scope auth.RegencyScope) ([]monitoring.ActivityRejection, error)
	SerialDuplicates(ctx context.Context, programID string, scope auth.RegencyScope) ([]monitoring.SerialDuplicate, error)
	NotifySerialDuplicate(ctx context.Context, actor auth.Principal, programID, field, serial string, scope auth.RegencyScope) (int, error)
	BAOverview(ctx context.Context, programID string, scope auth.RegencyScope) ([]monitoring.BACell, error)
	BAItems(ctx context.Context, scheduleID, baType string, scope auth.RegencyScope) ([]monitoring.BAItem, error)
	ApproveBA(ctx context.Context, actor auth.Principal, input monitoring.BAApproveInput, scope auth.RegencyScope, meta auth.ClientMeta) error
	RequestBARevision(ctx context.Context, actor auth.Principal, input monitoring.BARevisionInput, scope auth.RegencyScope, meta auth.ClientMeta) error
	Rotate(ctx context.Context, actor auth.Principal, input monitoring.RotateInput, scope auth.RegencyScope, meta auth.ClientMeta) (monitoring.RotateResult, error)
	Reasons(ctx context.Context) (monitoring.QuickReasons, error)
	SaveReasons(ctx context.Context, actor auth.Principal, input monitoring.QuickReasons, meta auth.ClientMeta) (monitoring.QuickReasons, error)
}

// handleMonitoring serves /api/v1/monitoring/...:
//
//	GET  overview?program_id=&date=        kabupaten, phase days, assignments, live numbers
//	PUT  calendar                          phase days and Rakornas (monitoring.manage)
//	PUT  assignments                       reviewers and field leaders (monitoring.manage)
//	GET  queue?schedule_id=                recipients to check
//	GET  slots/{n}?schedule_id=            one recipient with photos and latest check
//	POST slots/{n}/approve?schedule_id=    approve photos, default every unchecked one (monitoring.review)
//	POST slots/{n}/revision?schedule_id=   reject photos and tell the field (monitoring.review)
//	POST slots/{n}/data?schedule_id=       correct one recipient field directly (monitoring.review)
//	POST slots/{n}/media-copy?schedule_id= copy a photo to another slot of the recipient (admin, super admin)
//	POST slots/{n}/media-move?schedule_id= move a photo to another slot of the recipient; swap_with_media_id swaps with a photo of a full slot (admin, super admin)
//	POST slots/{n}/media-remove, media-restore  remove a photo or put it back (admin, super admin)
//	GET  activities?program_id=            activity photo counts per kabupaten and type
//	GET  activities/album?schedule_id=&activity_type=   one album with its checks
//	POST activities/approve                approve activity photos (monitoring.review)
//	POST activities/revision               reject activity photos and tell the field (monitoring.review)
//	GET  activities/rejections?schedule_id= rejected photos to replace (activities.view: the app)
//	GET  serial-duplicates?program_id=     equipment serials recorded on several slots
//	POST serial-duplicates/notify          tell who entered it and the leaders (monitoring.review)
//	GET  ba?program_id=                    uploaded BA counts per kabupaten and type
//	GET  ba/items?schedule_id=&type=       uploaded BA of one type with their checks
//	POST ba/approve                        approve BA (monitoring.review)
//	POST ba/revision                       send BA back with reasons (monitoring.review)
//	GET  reasons                           quick revision reasons (monitoring.view)
//	PUT  reasons                           change the quick revision reasons (monitoring.manage)
//	POST rotate                            turn a photo or BA file and save it (monitoring.review)
func (h *Handler) handleMonitoring(w http.ResponseWriter, r *http.Request, rc requestContext, path string) {
	service := h.deps.Monitoring
	if service == nil {
		writeUnavailable(w)
		return
	}
	permission := "monitoring.view"
	if path == "activities/rejections" && r.Method == http.MethodGet {
		if !h.authorizeAny(w, r, rc.principal, "activities.view", "monitoring.view") {
			return
		}
		scope, ok := h.regencyScope(w, r, rc.principal)
		if !ok {
			return
		}
		result, err := service.ActivityRejections(r.Context(), r.URL.Query().Get("schedule_id"), scope)
		writeMonitoringResult(w, result, err)
		return
	}
	switch {
	case path == "calendar" || path == "assignments" || (path == "reasons" && r.Method == http.MethodPut):
		permission = "monitoring.manage"
	case r.Method == http.MethodPost:
		permission = "monitoring.review"
	}
	if !h.authorize(w, r, rc.principal, permission) {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	query := r.URL.Query()
	scheduleID := strings.TrimSpace(query.Get("schedule_id"))
	switch {
	case path == "reasons" && r.Method == http.MethodGet:
		result, err := service.Reasons(r.Context())
		writeMonitoringResult(w, result, err)
	case path == "reasons" && r.Method == http.MethodPut:
		var input monitoring.QuickReasons
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.SaveReasons(r.Context(), rc.principal, input, clientMeta(r))
		writeMonitoringResult(w, result, err)
	case path == "overview" && r.Method == http.MethodGet:
		result, err := service.Overview(r.Context(), query.Get("program_id"), query.Get("date"), scope)
		writeMonitoringResult(w, result, err)
	case path == "calendar" && r.Method == http.MethodPut:
		var input monitoring.CalendarInput
		if !decodeJSON(w, r, &input) {
			return
		}
		writeMonitoringResult(w, map[string]bool{"saved": true}, service.SaveCalendar(r.Context(), rc.principal, input, scope, clientMeta(r)))
	case path == "assignments" && r.Method == http.MethodPut:
		var input monitoring.AssignmentInput
		if !decodeJSON(w, r, &input) {
			return
		}
		writeMonitoringResult(w, map[string]bool{"saved": true}, service.SaveAssignments(r.Context(), rc.principal, input, scope, clientMeta(r)))
	case path == "queue" && r.Method == http.MethodGet:
		result, err := service.Queue(r.Context(), scheduleID, scope)
		writeMonitoringResult(w, result, err)
	case path == "ba" && r.Method == http.MethodGet:
		result, err := service.BAOverview(r.Context(), query.Get("program_id"), scope)
		writeMonitoringResult(w, result, err)
	case path == "ba/items" && r.Method == http.MethodGet:
		result, err := service.BAItems(r.Context(), scheduleID, strings.TrimSpace(query.Get("type")), scope)
		writeMonitoringResult(w, result, err)
	case path == "ba/approve" && r.Method == http.MethodPost:
		var input monitoring.BAApproveInput
		if !decodeJSON(w, r, &input) {
			return
		}
		writeMonitoringResult(w, map[string]bool{"saved": true}, service.ApproveBA(r.Context(), rc.principal, input, scope, clientMeta(r)))
	case path == "ba/revision" && r.Method == http.MethodPost:
		var input monitoring.BARevisionInput
		if !decodeJSON(w, r, &input) {
			return
		}
		writeMonitoringResult(w, map[string]bool{"saved": true}, service.RequestBARevision(r.Context(), rc.principal, input, scope, clientMeta(r)))
	case path == "rotate" && r.Method == http.MethodPost:
		var input monitoring.RotateInput
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.Rotate(r.Context(), rc.principal, input, scope, clientMeta(r))
		writeMonitoringResult(w, result, err)
	case path == "serial-duplicates/notify" && r.Method == http.MethodPost:
		var input struct {
			ProgramID string `json:"program_id"`
			Field     string `json:"field"`
			Serial    string `json:"serial"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		told, err := service.NotifySerialDuplicate(r.Context(), rc.principal, input.ProgramID, input.Field, input.Serial, scope)
		writeMonitoringResult(w, map[string]int{"notified": told}, err)
	case path == "serial-duplicates" && r.Method == http.MethodGet:
		result, err := service.SerialDuplicates(r.Context(), query.Get("program_id"), scope)
		writeMonitoringResult(w, result, err)
	case path == "activities" && r.Method == http.MethodGet:
		result, err := service.ActivityOverview(r.Context(), query.Get("program_id"), scope)
		writeMonitoringResult(w, result, err)
	case path == "activities/album" && r.Method == http.MethodGet:
		result, err := service.ActivityAlbum(r.Context(), monitoring.ActivityRef{ScheduleID: scheduleID, ActivityType: strings.TrimSpace(query.Get("activity_type"))}, scope)
		writeMonitoringResult(w, result, err)
	case path == "activities/approve" && r.Method == http.MethodPost:
		var input monitoring.ActivityApproveInput
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.ApproveActivity(r.Context(), rc.principal, input, scope, clientMeta(r))
		writeMonitoringResult(w, result, err)
	case path == "activities/revision" && r.Method == http.MethodPost:
		var input monitoring.ActivityRevisionInput
		if !decodeJSON(w, r, &input) {
			return
		}
		result, err := service.RequestActivityRevision(r.Context(), rc.principal, input, scope, clientMeta(r))
		writeMonitoringResult(w, result, err)
	case (path == "activities/media-remove" || path == "activities/media-restore") && r.Method == http.MethodPost:
		var input monitoring.ActivityMediaInput
		if !decodeJSON(w, r, &input) {
			return
		}
		if !rc.principal.IsAdmin() {
			writeError(w, http.StatusForbidden, "forbidden", "Hanya admin dan super admin yang dapat menghapus foto")
			return
		}
		change := service.RemoveActivityMedia
		if path == "activities/media-restore" {
			change = service.RestoreActivityMedia
		}
		result, err := change(r.Context(), rc.principal, input, scope, clientMeta(r))
		if errors.Is(err, monitoring.ErrActivityFlagUnknown) {
			writeError(w, http.StatusConflict, "activity_media_gone", "Foto ini sudah dihapus atau bukan bagian dari kegiatan ini; muat ulang")
			return
		}
		writeMonitoringResult(w, result, err)
	case strings.HasPrefix(path, "slots/"):
		parts := strings.Split(strings.TrimPrefix(path, "slots/"), "/")
		number, err := strconv.Atoi(parts[0])
		if err != nil || number < 1 || len(parts) > 2 {
			writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
			return
		}
		action := ""
		if len(parts) == 2 {
			action = parts[1]
		}
		switch {
		case action == "" && r.Method == http.MethodGet:
			result, err := service.Slot(r.Context(), scheduleID, number, scope)
			writeMonitoringResult(w, result, err)
		case action == "approve" && r.Method == http.MethodPost:
			var input monitoring.ApproveInput
			if r.ContentLength != 0 && !decodeJSON(w, r, &input) {
				return
			}
			result, err := service.Approve(r.Context(), rc.principal, scheduleID, number, input, scope, clientMeta(r))
			writeMonitoringResult(w, result, err)
		case action == "revision" && r.Method == http.MethodPost:
			var input monitoring.RevisionInput
			if !decodeJSON(w, r, &input) {
				return
			}
			result, err := service.RequestRevision(r.Context(), rc.principal, scheduleID, number, input, scope, clientMeta(r))
			writeMonitoringResult(w, result, err)
		case action == "data" && r.Method == http.MethodPost:
			var input monitoring.EditDataInput
			if !decodeJSON(w, r, &input) {
				return
			}
			result, err := service.EditData(r.Context(), rc.principal, scheduleID, number, input, scope, clientMeta(r))
			writeMonitoringResult(w, result, err)
		case (action == monitoring.MediaCopy || action == monitoring.MediaMove || action == monitoring.MediaRemove || action == monitoring.MediaRestore) && r.Method == http.MethodPost:
			if !rc.principal.IsAdmin() {
				writeError(w, http.StatusForbidden, "forbidden", "Hanya admin dan super admin yang dapat menyalin, memindahkan atau menghapus foto")
				return
			}
			var input monitoring.MediaActionInput
			if !decodeJSON(w, r, &input) {
				return
			}
			result, err := service.ChangeMedia(r.Context(), rc.principal, scheduleID, number, action, input, scope, clientMeta(r))
			switch {
			case errors.Is(err, distribution.ErrMediaLimitReached):
				writeError(w, http.StatusConflict, "media_limit_reached", "Slot ini sudah penuh, hapus dulu foto yang ada")
			case errors.Is(err, distribution.ErrMediaPolicyInvalid):
				writeError(w, http.StatusConflict, "media_policy_invalid", "Jenis file ini tidak bisa dipakai di slot tujuan")
			default:
				writeMonitoringResult(w, result, err)
			}
		default:
			writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
		}
	default:
		writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
	}
}

func writeMonitoringResult(w http.ResponseWriter, result any, err error) {
	switch {
	case err == nil:
		writeData(w, http.StatusOK, result)
	case errors.Is(err, monitoring.ErrProgramNotFound), errors.Is(err, monitoring.ErrScheduleNotFound), errors.Is(err, monitoring.ErrActivityAlbumNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Program atau jadwal tidak ditemukan")
	case errors.Is(err, monitoring.ErrRakornasForbidden):
		writeError(w, http.StatusForbidden, "forbidden", "Jadwal Rakornas hanya dapat diubah akun tanpa batasan kabupaten")
	case errors.Is(err, monitoring.ErrInvalidPhase):
		writeError(w, http.StatusUnprocessableEntity, "monitoring_phase_invalid", "Tanggal atau tahap jadwal tidak valid")
	case errors.Is(err, monitoring.ErrReasonInvalid):
		writeError(w, http.StatusUnprocessableEntity, "monitoring_reason_invalid", "Alasan terlalu panjang (maks. 120 huruf) atau terlalu banyak (maks. 30 per kelompok)")
	case errors.Is(err, monitoring.ErrInvalidUser):
		writeError(w, http.StatusUnprocessableEntity, "monitoring_user_invalid", "Pengguna yang dipilih tidak aktif atau tidak ditemukan")
	case errors.Is(err, monitoring.ErrNothingToApprove):
		writeError(w, http.StatusConflict, "monitoring_nothing_to_approve", "Tidak ada foto baru untuk disetujui")
	case errors.Is(err, monitoring.ErrRevisionEmpty):
		writeError(w, http.StatusUnprocessableEntity, "monitoring_revision_empty", "Tandai minimal satu foto yang perlu diperbaiki")
	case errors.Is(err, monitoring.ErrDuplicateNotFound):
		writeError(w, http.StatusConflict, "monitoring_duplicate_gone", "Serial ini sudah tidak dobel")
	case errors.Is(err, monitoring.ErrBAItemUnknown):
		writeError(w, http.StatusUnprocessableEntity, "monitoring_ba_unknown", "BA ini sudah diganti atau bukan milik kabupaten ini; muat ulang")
	case errors.Is(err, monitoring.ErrActivityFlagUnknown):
		writeError(w, http.StatusUnprocessableEntity, "monitoring_flag_unknown", "Foto yang ditandai bukan bagian dari kegiatan ini")
	case errors.Is(err, monitoring.ErrRotateTarget):
		writeError(w, http.StatusNotFound, "monitoring_rotate_not_found", "File sudah diganti atau dihapus; muat ulang")
	case errors.Is(err, media.ErrRotateUnsupported), errors.Is(err, media.ErrReplaceUnsupported), errors.Is(err, monitoring.ErrRotateUnavailable):
		writeError(w, http.StatusUnprocessableEntity, "monitoring_rotate_unsupported", "File ini tidak dapat diputar")
	case errors.Is(err, media.ErrRotateDegrees):
		writeError(w, http.StatusUnprocessableEntity, "monitoring_rotate_degrees", "Putaran harus kelipatan 90 derajat")
	case errors.Is(err, monitoring.ErrFieldUnknown):
		writeError(w, http.StatusUnprocessableEntity, "monitoring_field_unknown", "Data ini tidak dapat diubah dari monitoring")
	case errors.Is(err, monitoring.ErrValueRequired):
		writeError(w, http.StatusUnprocessableEntity, "monitoring_value_required", "Nama tidak boleh kosong")
	case errors.Is(err, monitoring.ErrFlagUnknown):
		writeError(w, http.StatusUnprocessableEntity, "monitoring_flag_unknown", "Foto yang ditandai bukan milik pelanggan ini")
	default:
		writeServiceError(w, err)
	}
}
