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

// LinkSubstituteInput puts a substitute in a slot in the place of the
// recipient registered with OriginalNIK; the other fields are the substitute's.
type LinkSubstituteInput struct {
	OriginalNIK string `json:"original_nik"`
	ReplaceRecipientInput
}

type substituteRepository interface {
	LinkSubstitute(ctx context.Context, actor auth.Principal, input LinkSubstituteInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
}

// LinkSubstitute checks the form and puts the substitute in the slot.
func (s *Service) LinkSubstitute(ctx context.Context, actor auth.Principal, input LinkSubstituteInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	repository, ok := s.posDokumenRecipient.(substituteRepository)
	if !ok {
		return DistributionSlot{}, errors.New("distribution POS Dokumen is unavailable")
	}
	input.OriginalNIK = stripNonDigits.ReplaceAllString(input.OriginalNIK, "")
	if len(input.OriginalNIK) != 16 {
		return DistributionSlot{}, ErrNIKInvalid
	}
	input.Substitute = true
	if err := normalizeReplacement(&input.ReplaceRecipientInput); err != nil {
		return DistributionSlot{}, err
	}
	return repository.LinkSubstitute(ctx, actor, input, meta, scope)
}

// LinkSubstitute ties a substitute to the recipient they stand in for, whose
// right it uses, so it never counts as one recipient more. The slot may be
// open, linked to the original recipient, or already linked to the substitute
// (added before it was known they are one).
func (r *Repository) LinkSubstitute(ctx context.Context, actor auth.Principal, input LinkSubstituteInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	if input.NIK == input.OriginalNIK {
		return DistributionSlot{}, ErrReplacementSameRecipient
	}
	var slotID string
	err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		var err error
		if slotID, err = lockOpenSlot(ctx, tx, input.ScheduleID, input.SlotNumber, scope); err != nil {
			return err
		}
		before, err := readConfirmation(ctx, tx, slotID)
		if err != nil {
			return err
		}
		var currentNIK string
		if err := tx.QueryRow(ctx, `SELECT COALESCE(p.nik, '') FROM distribution_slots ds LEFT JOIN people p ON p.id = ds.recipient_person_id WHERE ds.id = $1`, slotID).Scan(&currentNIK); err != nil {
			return fmt.Errorf("read linked recipient: %w", err)
		}
		switch currentNIK {
		case "":
			link := LinkSlotInput{ScheduleID: input.ScheduleID, SlotNumber: input.SlotNumber, NIK: input.OriginalNIK}
			if _, err := r.linkSlot(ctx, tx, actor, link, meta, scope); err != nil {
				return err
			}
			_, err = r.replaceRecipient(ctx, tx, actor, input.ReplaceRecipientInput, meta, scope)
		case input.OriginalNIK:
			_, err = r.replaceRecipient(ctx, tx, actor, input.ReplaceRecipientInput, meta, scope)
		case input.NIK:
			err = r.recordSubstitute(ctx, tx, actor, slotID, input, meta)
		default:
			err = ErrSlotNotOpen
		}
		if err != nil {
			return err
		}
		if currentNIK != "" && currentNIK != input.NIK {
			return nil
		}
		// The KTP photographed before linking is the substitute's: what was
		// answered about it stays.
		if _, err := tx.Exec(ctx, `UPDATE distribution_slots SET ktp_farmer = $2 WHERE id = $1`, slotID, before.KTPFarmer); err != nil {
			return fmt.Errorf("keep KTP answer: %w", err)
		}
		return syncConfirmationSlots(ctx, tx, slotID, Confirmation{KTPFarmer: before.KTPFarmer})
	})
	if err != nil {
		return DistributionSlot{}, err
	}
	return r.getSlotByID(ctx, slotID)
}

// recordSubstitute notes that the recipient already in the slot stands in for
// another one, whose allocation is released.
func (r *Repository) recordSubstitute(ctx context.Context, tx pgx.Tx, actor auth.Principal, slotID string, input LinkSubstituteInput, meta auth.ClientMeta) error {
	original, err := lockCandidateByNIK(ctx, tx, input.ScheduleID, input.OriginalNIK)
	if err != nil {
		return err
	}
	if err := receivableCandidateError(original); err != nil {
		return err
	}
	if err := previousReceiptError(ctx, tx, original.PersonID, slotID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE package_allocations SET status='replaced', actual_recipient_person_id=NULL, updated_at=now() WHERE id=$1`, original.AllocationID); err != nil {
		return fmt.Errorf("release original allocation: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO recipient_replacements(distribution_slot_id,old_allocation_id,old_person_id,new_allocation_id,new_person_id,origin,reason,replaced_by)
		SELECT id,$2,$3,allocation_id,recipient_person_id,'existing_allocation',$4,NULLIF($5,'')::uuid FROM distribution_slots WHERE id=$1`,
		slotID, original.AllocationID, original.PersonID, strings.TrimSpace(input.Reason), actor.UserID); err != nil {
		return fmt.Errorf("record substitute: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE distribution_slots SET substitute=true, represented=false, representative_relation='', representative_name='', updated_at=now() WHERE id=$1`, slotID); err != nil {
		return fmt.Errorf("mark substitute: %w", err)
	}
	yes, no := true, false
	if err := syncConfirmationSlots(ctx, tx, slotID, Confirmation{Substitute: &yes, Represented: &no}); err != nil {
		return err
	}
	return audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: "distribution.substitute_recorded", ResourceType: "distribution_slot", ResourceID: slotID,
		Metadata: map[string]any{"slot_number": input.SlotNumber, "old_person_id": original.PersonID, "reason": input.Reason}, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent})
}
