package api

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"konkit/internal/auth"
	"konkit/internal/distribution"
	"konkit/internal/media"
)

const maxMediaRequestBody = 501 << 20

func (h *Handler) handleDistributionSlots(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if h.deps.Distribution == nil {
		writeUnavailable(w)
		return
	}
	if r.Method != http.MethodPost {
		methodNotAllowed(w, http.MethodPost)
		return
	}
	if !h.authorize(w, r, rc.principal, "distribution.pos_mesin") {
		return
	}
	var input distribution.CreateSlotInput
	if !decodeJSON(w, r, &input) {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.CreateSlot(r.Context(), rc.principal, input, scope, clientMeta(r))
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusCreated, result)
}

func (h *Handler) handleDistributionCandidates(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if h.deps.Distribution == nil {
		writeUnavailable(w)
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.SearchCandidate(r.Context(), r.URL.Query().Get("schedule_id"), r.URL.Query().Get("nik"), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

// inactiveCandidates is served by the distribution service (optional so test
// doubles need not implement it).
type inactiveCandidates interface {
	InactiveCandidates(context.Context, string, string, auth.RegencyScope) ([]distribution.CandidateMatch, error)
}

func (h *Handler) handleDistributionCandidateSuggestions(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if h.deps.Distribution == nil {
		writeUnavailable(w)
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	search := h.deps.Distribution.SuggestCandidates
	if r.URL.Query().Get("similar") == "1" {
		search = h.deps.Distribution.SimilarCandidates
	}
	if r.URL.Query().Get("inactive") == "1" {
		service, ok := h.deps.Distribution.(inactiveCandidates)
		if !ok {
			writeUnavailable(w)
			return
		}
		search = service.InactiveCandidates
	}
	result, err := search(r.Context(), r.URL.Query().Get("schedule_id"), r.URL.Query().Get("nik_prefix"), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionCandidateLookup(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if h.deps.Distribution == nil {
		writeUnavailable(w)
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.LookupCandidate(r.Context(), r.URL.Query().Get("schedule_id"), r.URL.Query().Get("nik"), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionSlotReplacements(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	if h.deps.Distribution == nil {
		writeUnavailable(w)
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if !h.authorize(w, r, rc.principal, "distribution.view") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.ListReplacements(r.Context(), r.URL.Query().Get("schedule_id"), slotNumber, scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionSlotLink(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	var input distribution.LinkSlotInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.SlotNumber = slotNumber
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.LinkSlot(r.Context(), rc.principal, input, clientMeta(r), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionSlotSearch(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if h.deps.Distribution == nil {
		writeUnavailable(w)
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if !h.authorize(w, r, rc.principal, "distribution.view") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.SearchSlot(r.Context(), r.URL.Query().Get("schedule_id"), r.URL.Query().Get("q"), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionSlotCatalog(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if h.deps.Distribution == nil {
		writeUnavailable(w)
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if !h.authorize(w, r, rc.principal, "distribution.view") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.ListSlotCatalog(r.Context(), r.URL.Query().Get("schedule_id"), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionSlotComplete(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	if !h.authorize(w, r, rc.principal, "distribution.pos_penyerahan") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	input := distribution.CompleteSlotInput{ScheduleID: r.URL.Query().Get("schedule_id"), SlotNumber: slotNumber}
	// Waktu penyelesaian dari HP (antrean offline); opsional.
	if raw := strings.TrimSpace(r.URL.Query().Get("completed_at")); raw != "" {
		completedAt, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			writeFieldError(w, http.StatusBadRequest, "validation_failed", "Waktu penyelesaian tidak valid", map[string]string{"completed_at": "gunakan format RFC 3339"})
			return
		}
		input.CompletedAt = &completedAt
	}
	result, err := h.deps.Distribution.CompleteSlot(r.Context(), rc.principal, input, clientMeta(r), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionSlot(w http.ResponseWriter, r *http.Request, rc requestContext, path string) {
	if h.deps.Distribution == nil {
		writeUnavailable(w)
		return
	}
	parts := strings.Split(strings.Trim(path, "/"), "/")
	if len(parts) == 1 && parts[0] == "search" && r.Method == http.MethodGet {
		h.handleDistributionSlotSearch(w, r, rc)
		return
	}
	if len(parts) == 1 && parts[0] == "serial-check" && r.Method == http.MethodGet {
		h.handleDistributionSerialCheck(w, r, rc)
		return
	}
	if len(parts) == 1 && parts[0] == "catalog" && r.Method == http.MethodGet {
		h.handleDistributionSlotCatalog(w, r, rc)
		return
	}
	if len(parts) == 1 && parts[0] == "export" {
		h.handleDistributionSlotExport(w, r, rc)
		return
	}
	if len(parts) == 2 && parts[1] == "media" && r.Method == http.MethodPost {
		h.handleDistributionSlotMediaUpload(w, r, rc, parts[0])
		return
	}
	if len(parts) == 2 {
		slotNumber, err := strconv.Atoi(parts[0])
		if err != nil {
			writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
			return
		}
		switch {
		case parts[1] == "link" && r.Method == http.MethodPost:
			h.handleDistributionSlotLink(w, r, rc, slotNumber)
			return
		case parts[1] == "complete" && r.Method == http.MethodPost:
			h.handleDistributionSlotComplete(w, r, rc, slotNumber)
			return
		case parts[1] == "handover-location" && r.Method == http.MethodPatch:
			h.handleDistributionHandoverUpdate(w, r, rc, slotNumber)
			return
		case parts[1] == "date" && r.Method == http.MethodPatch:
			h.handleDistributionDateUpdate(w, r, rc, slotNumber)
			return
		case parts[1] == "equipment" && r.Method == http.MethodPatch:
			h.handleDistributionEquipmentUpdate(w, r, rc, slotNumber)
			return
		case parts[1] == "equipment-serials" && r.Method == http.MethodPatch:
			h.handleDistributionEquipmentSerialsUpdate(w, r, rc, slotNumber)
			return
		case parts[1] == "recipient" && r.Method == http.MethodPatch:
			h.handleDistributionRecipientUpdate(w, r, rc, slotNumber)
			return
		case parts[1] == "replace-recipient" && r.Method == http.MethodPost:
			h.handleDistributionRecipientReplace(w, r, rc, slotNumber)
			return
		case parts[1] == "move-recipient" && (r.Method == http.MethodGet || r.Method == http.MethodPost):
			h.handleDistributionRecipientMove(w, r, rc, slotNumber)
			return
		case parts[1] == "unlink-recipient" && r.Method == http.MethodPost:
			h.handleDistributionRecipientUnlink(w, r, rc, slotNumber)
			return
		case parts[1] == "link-substitute" && r.Method == http.MethodPost:
			h.handleDistributionLinkSubstitute(w, r, rc, slotNumber)
			return
		case parts[1] == "replacements" && r.Method == http.MethodGet:
			h.handleDistributionSlotReplacements(w, r, rc, slotNumber)
			return
		case parts[1] == "signature":
			h.handleDistributionSignature(w, r, rc, slotNumber)
			return
		case parts[1] == "confirmation" && r.Method == http.MethodPut:
			h.handleDistributionConfirmation(w, r, rc, slotNumber)
			return
		case parts[1] == "reopen" && r.Method == http.MethodPost:
			h.handleDistributionSlotReopen(w, r, rc, slotNumber)
			return
		}
	}
	if len(parts) == 3 && parts[1] == "extra-slots" && (r.Method == http.MethodPost || r.Method == http.MethodDelete) {
		slotNumber, err := strconv.Atoi(parts[0])
		if err != nil {
			writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
			return
		}
		h.handleDistributionExtraSlot(w, r, rc, slotNumber, parts[2])
		return
	}
	writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
}

// handleDistributionExtraSlot: POST adds and DELETE removes an on-demand
// documentation slot such as Surat Kuasa on slots/{n}/extra-slots/{code}.
func (h *Handler) handleDistributionExtraSlot(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int, code string) {
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	input := distribution.ExtraSlotInput{ScheduleID: r.URL.Query().Get("schedule_id"), SlotNumber: slotNumber, Code: code}
	var result distribution.DistributionSlot
	var err error
	if r.Method == http.MethodPost {
		result, err = h.deps.Distribution.AddExtraSlot(r.Context(), rc.principal, input, clientMeta(r), scope)
	} else {
		result, err = h.deps.Distribution.RemoveExtraSlot(r.Context(), rc.principal, input, clientMeta(r), scope)
	}
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

// handleDistributionConfirmation: PUT slots/{n}/confirmation saves the
// occupation / representative / land owner answers of POS Dokumen.
func (h *Handler) handleDistributionConfirmation(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	var input distribution.ConfirmationInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.ScheduleID, input.SlotNumber = r.URL.Query().Get("schedule_id"), slotNumber
	result, err := h.deps.Distribution.SetConfirmation(r.Context(), rc.principal, input, clientMeta(r), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionDateUpdate(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	var input distribution.SetDistributionDateInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.ScheduleID = r.URL.Query().Get("schedule_id")
	input.SlotNumber = slotNumber
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.SetDistributionDate(r.Context(), rc.principal, input, clientMeta(r), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionEquipmentUpdate(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	var input distribution.UpdateEquipmentInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.ScheduleID = r.URL.Query().Get("schedule_id")
	input.SlotNumber = slotNumber
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.UpdateEquipment(r.Context(), rc.principal, input, clientMeta(r), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionEquipmentSerialsUpdate(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	if !h.authorize(w, r, rc.principal, "distribution.pos_mesin") {
		return
	}
	var input distribution.UpdateEquipmentSerialsInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.ScheduleID = r.URL.Query().Get("schedule_id")
	input.SlotNumber = slotNumber
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.UpdateEquipmentSerials(r.Context(), rc.principal, input, clientMeta(r), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionRecipientUpdate(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	var input distribution.UpdateRecipientInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.ScheduleID, input.SlotNumber = r.URL.Query().Get("schedule_id"), slotNumber
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.UpdateRecipient(r.Context(), rc.principal, input, clientMeta(r), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

// handleDistributionLinkSubstitute: POST slots/{n}/link-substitute puts a
// substitute in the place of a registered recipient, in one step.
func (h *Handler) handleDistributionLinkSubstitute(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	var input distribution.LinkSubstituteInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.ScheduleID, input.SlotNumber = r.URL.Query().Get("schedule_id"), slotNumber
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.LinkSubstitute(r.Context(), rc.principal, input, clientMeta(r), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionRecipientReplace(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	var input distribution.ReplaceRecipientInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.ScheduleID, input.SlotNumber = r.URL.Query().Get("schedule_id"), slotNumber
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.ReplaceRecipient(r.Context(), rc.principal, input, clientMeta(r), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

// handleDistributionRecipientMove tells what would go along to the right
// recipient (GET), and moves the slot to them (POST).
func (h *Handler) handleDistributionRecipientMove(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	var input distribution.MoveRecipientInput
	if r.Method == http.MethodPost && !decodeJSON(w, r, &input) {
		return
	}
	input.ScheduleID, input.SlotNumber = r.URL.Query().Get("schedule_id"), slotNumber
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	var result any
	var err error
	if r.Method == http.MethodGet {
		result, err = h.deps.Distribution.PreviewMove(r.Context(), input.ScheduleID, slotNumber, scope)
	} else {
		result, err = h.deps.Distribution.MoveRecipient(r.Context(), rc.principal, input, clientMeta(r), scope)
	}
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionRecipientUnlink(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := h.deps.Distribution.UnlinkRecipient(r.Context(), rc.principal, r.URL.Query().Get("schedule_id"), slotNumber, clientMeta(r), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (h *Handler) handleDistributionSlotReopen(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	var input distribution.ReopenSlotInput
	if !decodeJSON(w, r, &input) {
		return
	}
	permission, ok := distributionStagePermission(strings.TrimSpace(input.Stage))
	if !ok {
		writeServiceError(w, distribution.ErrRevisionStageInvalid)
		return
	}
	if !h.authorize(w, r, rc.principal, permission) {
		return
	}
	input.ScheduleID, input.SlotNumber = r.URL.Query().Get("schedule_id"), slotNumber
	scope, allowed := h.regencyScope(w, r, rc.principal)
	if !allowed {
		return
	}
	result, err := h.deps.Distribution.ReopenSlot(r.Context(), rc.principal, input, clientMeta(r), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func distributionStagePermission(stage string) (string, bool) {
	permissions := map[string]string{"mesin": "distribution.pos_mesin", "dokumen": "distribution.pos_dokumen", "penyerahan": "distribution.pos_penyerahan"}
	permission, ok := permissions[stage]
	return permission, ok
}

func (h *Handler) handleDistributionSlotMediaUpload(w http.ResponseWriter, r *http.Request, rc requestContext, slotID string) {
	if h.deps.Distribution == nil {
		writeUnavailable(w)
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	stage, err := h.deps.Distribution.DocumentationSlotStage(r.Context(), slotID, scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	permission, validStage := distributionStagePermission(stage)
	if !validStage {
		writeServiceError(w, distribution.ErrRevisionStageInvalid)
		return
	}
	if !h.authorize(w, r, rc.principal, permission) {
		return
	}
	started := time.Now()
	kind := media.Kind("unknown")
	loggedSize := int64(0)
	tracked := &statusTrackingResponseWriter{ResponseWriter: w, status: http.StatusOK}
	w = tracked
	defer func() { logMediaUpload("distribution", kind, loggedSize, tracked.status, started) }()

	allowed := map[string]int64{
		"source": 16, "file_size": 20, "captured_at": 64, "latitude": 32, "longitude": 32, "replace_media_id": 64,
	}
	store := func(ctx context.Context, upload mediaMultipart) (any, error) {
		loggedSize = upload.DeclaredSize
		input := distribution.UploadMediaInput{SlotID: slotID, OriginalFilename: upload.Filename, Source: strings.TrimSpace(upload.Fields["source"]), Data: upload.File, DeclaredSize: upload.DeclaredSize, ReplaceMediaID: strings.TrimSpace(upload.Fields["replace_media_id"])}
		if raw := strings.TrimSpace(upload.Fields["captured_at"]); raw != "" {
			value, err := time.Parse(time.RFC3339, raw)
			if err != nil {
				return nil, uploadFieldError{"Waktu pengambilan tidak valid", "captured_at", "Gunakan waktu RFC3339"}
			}
			input.CapturedAt = &value
		}
		var err error
		if input.Latitude, err = optionalFloat(upload.Fields["latitude"]); err != nil {
			return nil, uploadFieldError{"Koordinat tidak valid", "latitude", "Latitude tidak valid"}
		}
		if input.Longitude, err = optionalFloat(upload.Fields["longitude"]); err != nil {
			return nil, uploadFieldError{"Koordinat tidak valid", "longitude", "Longitude tidak valid"}
		}
		result, err := h.deps.Distribution.UploadMedia(ctx, rc.principal, input, clientMeta(r), scope)
		if err != nil {
			return nil, err
		}
		kind, loggedSize = mediaKindFromMIME(result.MimeType), result.ByteSize
		return result, nil
	}
	if r.URL.Query().Has("upload") {
		h.finishUpload(w, r, rc, allowed, store)
		return
	}
	stall := guardStall(w, r)
	defer stall.stop()
	upload, err := openMediaMultipart(w, r, maxMediaRequestBody, allowed, []string{"source", "file_size"})
	if err != nil {
		var tooLarge *http.MaxBytesError
		if stall.stalled {
			writeUploadError(w, err, stall)
		} else if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "media_too_large", "Berkas melebihi batas unggahan")
		} else {
			writeError(w, http.StatusBadRequest, "multipart_invalid", "Format unggahan tidak valid")
		}
		return
	}
	result, err := store(r.Context(), upload)
	if err != nil {
		writeUploadError(w, err, stall)
		return
	}
	writeData(w, http.StatusCreated, result)
}

func (h *Handler) handleDistributionMedia(w http.ResponseWriter, r *http.Request, rc requestContext, path string) {
	if h.deps.Distribution == nil {
		writeUnavailable(w)
		return
	}
	parts := strings.Split(strings.Trim(path, "/"), "/")
	if len(parts) == 2 && parts[1] == "retry-move" && r.Method == http.MethodPost {
		if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
			return
		}
		scope, ok := h.regencyScope(w, r, rc.principal)
		if !ok {
			return
		}
		result, err := h.deps.Distribution.RetryMediaMove(r.Context(), rc.principal, parts[0], clientMeta(r), scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeData(w, http.StatusOK, result)
		return
	}
	if len(parts) == 2 && parts[1] == "content" && r.Method == http.MethodGet {
		if !h.authorize(w, r, rc.principal, "distribution.view") {
			return
		}
		scope, ok := h.regencyScope(w, r, rc.principal)
		if !ok {
			return
		}
		content, err := h.deps.Distribution.OpenMedia(r.Context(), parts[0], scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		defer content.Reader.Close()
		w.Header().Set("Content-Type", content.MimeType)
		w.Header().Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": content.Filename}))
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.WriteHeader(http.StatusOK)
		_, _ = io.Copy(w, content.Reader)
		return
	}
	if len(parts) == 1 && r.Method == http.MethodDelete {
		scope, ok := h.regencyScope(w, r, rc.principal)
		if !ok {
			return
		}
		stage, err := h.deps.Distribution.MediaStage(r.Context(), parts[0], scope)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		permission, validStage := distributionStagePermission(stage)
		if !validStage {
			writeServiceError(w, distribution.ErrRevisionStageInvalid)
			return
		}
		if !h.authorize(w, r, rc.principal, permission) {
			return
		}
		if err := h.deps.Distribution.DeleteMedia(r.Context(), rc.principal, parts[0], clientMeta(r), scope); err != nil {
			writeServiceError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
}

func optionalFloat(raw string) (*float64, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	value, err := strconv.ParseFloat(raw, 64)
	if err != nil {
		return nil, err
	}
	return &value, nil
}

// handleDistributionSerialCheck: GET /distribution/slots/serial-check?serial=&schedule_id=&slot_number=
// schedule_id + slot_number (optional) exclude the slot being edited.
func (h *Handler) handleDistributionSerialCheck(w http.ResponseWriter, r *http.Request, rc requestContext) {
	if !h.authorize(w, r, rc.principal, "distribution.view") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	query := r.URL.Query()
	excludeSlot, _ := strconv.Atoi(query.Get("slot_number"))
	result, err := h.deps.Distribution.CheckSerial(r.Context(), query.Get("serial"), query.Get("schedule_id"), excludeSlot, scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

// handleDistributionSync serves the mobile delta sync:
// GET /distribution/sync/{slots|candidates}?schedule_id=&since=<RFC3339>
// Response: {data: {items: [...], server_time}}; server_time is the next cursor.
func (h *Handler) handleDistributionSync(w http.ResponseWriter, r *http.Request, rc requestContext, kind string) {
	if h.deps.Distribution == nil {
		writeUnavailable(w)
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if !h.authorize(w, r, rc.principal, "distribution.view") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	scheduleID, since := r.URL.Query().Get("schedule_id"), r.URL.Query().Get("since")
	var (
		result any
		err    error
	)
	if kind == "candidates" {
		result, err = h.deps.Distribution.SyncCandidates(r.Context(), scheduleID, since, scope)
	} else {
		result, err = h.deps.Distribution.SyncSlots(r.Context(), scheduleID, since, scope)
	}
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

// MyActivityService is implemented by the distribution service: the slots
// the signed-in user worked on ("Lanjutkan pekerjaan" per account).
type MyActivityService interface {
	MyActivity(context.Context, auth.Principal, string, auth.RegencyScope) ([]distribution.MyActivity, error)
}

func (h *Handler) handleDistributionMyActivity(w http.ResponseWriter, r *http.Request, rc requestContext) {
	service, ok := h.deps.Distribution.(MyActivityService)
	if !ok {
		writeUnavailable(w)
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if !h.authorize(w, r, rc.principal, "distribution.view") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := service.MyActivity(r.Context(), rc.principal, r.URL.Query().Get("schedule_id"), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

// distributionExport is the Excel export of the distribution service
// (optional so test doubles need not implement it).
type distributionExport interface {
	ExportMachineSerials(context.Context, string, []int, auth.RegencyScope) (distribution.ExportFile, error)
}

// handleDistributionSlotExport: POST {"schedule_id","slot_numbers"} downloads
// an Excel of the chosen slots' nomor bagi and nomor mesin.
func (h *Handler) handleDistributionSlotExport(w http.ResponseWriter, r *http.Request, rc requestContext) {
	service, ok := h.deps.Distribution.(distributionExport)
	if !ok {
		writeUnavailable(w)
		return
	}
	if r.Method != http.MethodPost {
		methodNotAllowed(w, http.MethodPost)
		return
	}
	if !h.authorize(w, r, rc.principal, "distribution.view") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	var input struct {
		ScheduleID  string `json:"schedule_id"`
		SlotNumbers []int  `json:"slot_numbers"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	file, err := service.ExportMachineSerials(r.Context(), input.ScheduleID, input.SlotNumbers, scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Length", strconv.Itoa(len(file.Data)))
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": file.Filename}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(file.Data)
}

// distributionHandover is the titik serah part of the distribution service
// (optional so test doubles need not implement it).
type distributionHandover interface {
	ListHandoverLocations(context.Context, string, auth.RegencyScope) ([]distribution.HandoverLocation, error)
	SetHandoverLocation(context.Context, auth.Principal, distribution.SetHandoverLocationInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
}

// handleDistributionHandoverLocations: GET ?schedule_id= lists the titik serah
// of the schedule's regency, shared by every officer and schedule there.
func (h *Handler) handleDistributionHandoverLocations(w http.ResponseWriter, r *http.Request, rc requestContext) {
	service, ok := h.deps.Distribution.(distributionHandover)
	if !ok {
		writeUnavailable(w)
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w, http.MethodGet)
		return
	}
	if !h.authorizeAny(w, r, rc.principal, "distribution.pos_dokumen", "bast.view") {
		return
	}
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := service.ListHandoverLocations(r.Context(), r.URL.Query().Get("schedule_id"), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

// handleDistributionHandoverUpdate: PATCH slots/{n}/handover-location
// {"handover_location_id","handover_location_name"}.
func (h *Handler) handleDistributionHandoverUpdate(w http.ResponseWriter, r *http.Request, rc requestContext, slotNumber int) {
	service, ok := h.deps.Distribution.(distributionHandover)
	if !ok {
		writeUnavailable(w)
		return
	}
	if !h.authorize(w, r, rc.principal, "distribution.pos_dokumen") {
		return
	}
	var input distribution.SetHandoverLocationInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.ScheduleID = r.URL.Query().Get("schedule_id")
	input.SlotNumber = slotNumber
	scope, ok := h.regencyScope(w, r, rc.principal)
	if !ok {
		return
	}
	result, err := service.SetHandoverLocation(r.Context(), rc.principal, input, clientMeta(r), scope)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}
