package monitoring

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"konkit/internal/audit"
	"konkit/internal/auth"
	"konkit/internal/distribution"
)

// Editor changes a recipient's data with the same checks as the field app
// (the distribution service: NIK, phone and serial formats).
type Editor interface {
	UpdateRecipient(ctx context.Context, actor auth.Principal, input distribution.UpdateRecipientInput, meta auth.ClientMeta, scope auth.RegencyScope) (distribution.DistributionSlot, error)
	UpdateEquipmentSerials(ctx context.Context, actor auth.Principal, input distribution.UpdateEquipmentSerialsInput, meta auth.ClientMeta, scope auth.RegencyScope) (distribution.DistributionSlot, error)
	CopyMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID, documentationSlotID string, meta auth.ClientMeta, scope auth.RegencyScope) (distribution.MediaFile, error)
	RemoveMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID string, meta auth.ClientMeta) error
	UndoRemoveMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID string, meta auth.ClientMeta) error
	MoveMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID, documentationSlotID, swapWithMediaID string, meta auth.ClientMeta) error
}

// ErrFieldUnknown: the field cannot be corrected from monitoring.
var ErrFieldUnknown = errors.New("field cannot be corrected from monitoring")

// ErrValueRequired: the name cannot be emptied.
var ErrValueRequired = errors.New("value is required")

// ErrEditorUnavailable: the server was started without the distribution service.
var ErrEditorUnavailable = errors.New("monitoring data correction is unavailable")

// EditDataInput corrects one reviewable field (see distribution.ReviewableFields).
type EditDataInput struct {
	Field string `json:"field"`
	Value string `json:"value"`
}

func (s *Service) WithEditor(editor Editor) *Service {
	s.editor = editor
	return s
}

// EditData lets the central team correct a recipient's data itself instead
// of sending it back to the field. A completed recipient stays completed;
// its final BA is marked to be made again, and a flag on the field clears
// because the value it marked is gone.
func (s *Service) EditData(ctx context.Context, actor auth.Principal, scheduleID string, slotNumber int, input EditDataInput, scope auth.RegencyScope, meta auth.ClientMeta) (SlotDetail, error) {
	if s.editor == nil {
		return SlotDetail{}, ErrEditorUnavailable
	}
	input.Field = strings.TrimSpace(input.Field)
	if _, ok := distribution.ReviewableFields[input.Field]; !ok {
		return SlotDetail{}, ErrFieldUnknown
	}
	slot, err := s.slots.SearchSlot(ctx, scheduleID, strconv.Itoa(slotNumber), scope)
	if err != nil {
		return SlotDetail{}, err
	}
	old := slot.FieldValue(input.Field)
	value := strings.TrimSpace(input.Value)
	var updated distribution.DistributionSlot
	switch input.Field {
	case "machine_serial_number", "converter_serial_number":
		serials := distribution.UpdateEquipmentSerialsInput{
			ScheduleID: scheduleID, SlotNumber: slotNumber, Central: true,
			MachineSerialNumber: slot.MachineSerialNumber, ConverterSerialNumber: slot.ConverterSerialNumber,
		}
		if input.Field == "machine_serial_number" {
			serials.MachineSerialNumber = value
		} else {
			serials.ConverterSerialNumber = value
		}
		updated, err = s.editor.UpdateEquipmentSerials(ctx, actor, serials, meta, scope)
	default:
		// The recipient form saves every detail at once: send the current
		// values with the one field changed. Name and NIK left empty keep theirs.
		recipient := distribution.UpdateRecipientInput{
			ScheduleID: scheduleID, SlotNumber: slotNumber,
			Address: slot.Address, Village: slot.Village, District: slot.District,
			PhoneNumber: slot.PhoneNumber, SectorIdentifier: slot.SectorIdentifier,
		}
		switch input.Field {
		case "full_name":
			if value == "" {
				return SlotDetail{}, ErrValueRequired
			}
			recipient.FullName = value
		case "nik":
			if value == "" {
				return SlotDetail{}, distribution.ErrNIKInvalid
			}
			recipient.NIK = value
		case "address":
			recipient.Address = value
		case "village":
			recipient.Village = value
		case "district":
			recipient.District = value
		case "phone_number":
			recipient.PhoneNumber = value
		case "sector_identifier":
			recipient.SectorIdentifier = value
		}
		updated, err = s.editor.UpdateRecipient(ctx, actor, recipient, meta, scope)
	}
	if err != nil {
		return SlotDetail{}, err
	}
	if err := audit.Record(ctx, s.pool, audit.Event{
		ActorUserID: actor.UserID, Action: "monitoring.data_corrected", ResourceType: "distribution_slot", ResourceID: updated.ID,
		Metadata:  map[string]any{"slot_number": slotNumber, "field": input.Field, "old_value": old, "new_value": updated.FieldValue(input.Field)},
		IPAddress: meta.IPAddress, UserAgent: meta.UserAgent,
	}); err != nil {
		return SlotDetail{}, err
	}
	return s.Slot(ctx, scheduleID, slotNumber, scope)
}
