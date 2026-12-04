package monitoring

import (
	"context"

	"konkit/internal/auth"
	"konkit/internal/distribution"
)

// Photo changes of the review dialog (the last part of the endpoint).
const (
	MediaCopy    = "media-copy"
	MediaRemove  = "media-remove"
	MediaRestore = "media-restore"
	MediaMove    = "media-move"
)

// MediaActionInput changes the photos of one recipient: MediaID is the photo,
// DocumentationSlotID where a copy of it goes or where it moves to, and
// SwapWithMediaID the photo of a full target slot it trades places with.
type MediaActionInput struct {
	MediaID             string `json:"media_id"`
	DocumentationSlotID string `json:"documentation_slot_id"`
	SwapWithMediaID     string `json:"swap_with_media_id,omitempty"`
}

// ChangeMedia copies or moves a photo to another documentation slot of the
// same recipient (a move into a full slot swaps two photos), removes a photo,
// or puts a removed one back.
func (s *Service) ChangeMedia(ctx context.Context, actor auth.Principal, scheduleID string, slotNumber int, action string, input MediaActionInput, scope auth.RegencyScope, meta auth.ClientMeta) (SlotDetail, error) {
	if s.editor == nil {
		return SlotDetail{}, ErrEditorUnavailable
	}
	slot, err := slotMetaOf(ctx, s.pool, scheduleID, slotNumber, scope, false)
	if err != nil {
		return SlotDetail{}, err
	}
	switch action {
	case MediaCopy:
		_, err = s.editor.CopyMedia(ctx, actor, slot.id, input.MediaID, input.DocumentationSlotID, meta, scope)
	case MediaRemove:
		err = s.editor.RemoveMedia(ctx, actor, slot.id, input.MediaID, meta)
	case MediaRestore:
		err = s.editor.UndoRemoveMedia(ctx, actor, slot.id, input.MediaID, meta)
	case MediaMove:
		err = s.editor.MoveMedia(ctx, actor, slot.id, input.MediaID, input.DocumentationSlotID, input.SwapWithMediaID, meta)
	default:
		err = distribution.ErrMediaNotFound
	}
	if err != nil {
		return SlotDetail{}, err
	}
	return s.Slot(ctx, scheduleID, slotNumber, scope)
}
