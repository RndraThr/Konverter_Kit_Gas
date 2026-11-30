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
)

// MediaActionInput changes the photos of one recipient: MediaID is the photo,
// DocumentationSlotID where a copy of it goes.
type MediaActionInput struct {
	MediaID             string `json:"media_id"`
	DocumentationSlotID string `json:"documentation_slot_id"`
}

// ChangeMedia copies a photo to another documentation slot of the same
// recipient, removes a photo, or puts a removed one back.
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
	default:
		err = distribution.ErrMediaNotFound
	}
	if err != nil {
		return SlotDetail{}, err
	}
	return s.Slot(ctx, scheduleID, slotNumber, scope)
}
