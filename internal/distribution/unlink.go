package distribution

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"konkit/internal/audit"
	"konkit/internal/auth"

	"github.com/jackc/pgx/v5"
)

// ErrUnlinkNotAllowed: a reopened distribution keeps a recipient, and a
// substitute is not moved like one; those are corrected in place.
var ErrUnlinkNotAllowed = errors.New("recipient cannot be taken off this slot")

type unlinkRepository interface {
	UnlinkRecipient(ctx context.Context, actor auth.Principal, scheduleID string, slotNumber int, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
}

// UnlinkRecipient takes a recipient picked by mistake off an unfinished slot.
func (s *Service) UnlinkRecipient(ctx context.Context, actor auth.Principal, scheduleID string, slotNumber int, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	repository, ok := s.posDokumenRecipient.(unlinkRepository)
	if !ok {
		return DistributionSlot{}, errors.New("distribution POS Dokumen is unavailable")
	}
	if scheduleID = strings.TrimSpace(scheduleID); scheduleID == "" {
		return DistributionSlot{}, ErrScheduleRequired
	}
	if slotNumber < 1 {
		return DistributionSlot{}, ErrSlotNumberRequired
	}
	return repository.UnlinkRecipient(ctx, actor, scheduleID, slotNumber, meta, scope)
}

// UnlinkRecipient opens the slot again: the recipient is back in the list,
// without a trace of a replacement. The answers and the signature are theirs
// and go; the photos belong to the number and stay.
func (r *Repository) UnlinkRecipient(ctx context.Context, actor auth.Principal, scheduleID string, slotNumber int, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	var slotID string
	err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		var err error
		if slotID, err = lockOpenSlot(ctx, tx, scheduleID, slotNumber, scope); err != nil {
			return err
		}
		var fixed bool
		if err := tx.QueryRow(ctx, `
			SELECT ds.needs_recompletion FROM distribution_slots ds WHERE ds.id = $1`, slotID).Scan(&fixed); err != nil {
			return fmt.Errorf("read linked recipient: %w", err)
		}
		linked, err := readLinkedRecipient(ctx, tx, slotID)
		if err != nil {
			return err
		}
		if fixed {
			return ErrUnlinkNotAllowed
		}
		saved, err := readConfirmation(ctx, tx, slotID)
		if err != nil {
			return err
		}
		// What was typed was about someone else: their own data comes back.
		if err := linked.giveBack(ctx, tx, saved, nil); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM distribution_slot_signatures WHERE distribution_slot_id = $1`, slotID); err != nil {
			return fmt.Errorf("remove signature: %w", err)
		}
		if _, err := tx.Exec(ctx, `UPDATE distribution_slots SET allocation_id = NULL, recipient_person_id = NULL, recipient_origin = NULL, status = 'open', updated_at = now() WHERE id = $1`, slotID); err != nil {
			return fmt.Errorf("unlink slot: %w", err)
		}
		if err := undoReplacement(ctx, tx, slotID, linked.allocationID); err != nil {
			return err
		}
		if err := resetConfirmation(ctx, tx, slotID, false); err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: "distribution.recipient_unlinked", ResourceType: "distribution_slot", ResourceID: slotID,
			Metadata: map[string]any{"slot_number": slotNumber, "allocation_id": linked.allocationID, "person_id": linked.now.PersonID, "old_data": linked.now}, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent})
	})
	if err != nil {
		return DistributionSlot{}, err
	}
	return r.getSlotByID(ctx, slotID)
}
