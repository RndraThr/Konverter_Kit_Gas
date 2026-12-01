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
	changed, err := changeOriginal(ctx, tx, slotID, original, strings.TrimSpace(input.Reason), actor.UserID)
	if err != nil {
		return err
	}
	if changed {
		// Another original: recorded already.
	} else if _, err := tx.Exec(ctx, `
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

// SubstituteFor names the recipient whose right a substitute uses.
type SubstituteFor struct {
	FullName string `json:"full_name"`
	NIK      string `json:"nik"`
	Reason   string `json:"reason"`
}

// currentReplacement is the record that brought the recipient of a slot.
const currentReplacement = `
	SELECT rr.id FROM recipient_replacements rr JOIN distribution_slots ds ON ds.id = rr.distribution_slot_id AND ds.allocation_id = rr.new_allocation_id
	WHERE rr.distribution_slot_id = $1 ORDER BY rr.replaced_at DESC, rr.id LIMIT 1`

func (r *Repository) substituteFor(ctx context.Context, slotID string) (*SubstituteFor, error) {
	var s SubstituteFor
	err := r.pool.QueryRow(ctx, `
		SELECT p.full_name, COALESCE(p.nik,''), rr.reason FROM recipient_replacements rr JOIN people p ON p.id = rr.old_person_id
		WHERE rr.id = (`+currentReplacement+`)`, slotID).Scan(&s.FullName, &s.NIK, &s.Reason)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read substituted recipient: %w", err)
	}
	return &s, nil
}

// changeOriginal corrects whose right a recorded substitute uses: the one
// named by mistake is receivable again. False when none was recorded.
func changeOriginal(ctx context.Context, tx pgx.Tx, slotID string, original lockedCandidate, reason, actorID string) (bool, error) {
	var recordID, allocationID string
	err := tx.QueryRow(ctx, `
		SELECT rr.id::text, rr.old_allocation_id::text FROM recipient_replacements rr JOIN distribution_slots ds ON ds.id = rr.distribution_slot_id
		WHERE ds.substitute AND rr.id = (`+currentReplacement+`)`, slotID).Scan(&recordID, &allocationID)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read recorded substitute: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE package_allocations SET status='ready', updated_at=now() WHERE id=$1 AND status='replaced' AND distribution_number IS NULL`, allocationID); err != nil {
		return false, fmt.Errorf("give original back: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE recipient_replacements SET old_allocation_id=$2, old_person_id=$3, reason=$4, replaced_by=NULLIF($5,'')::uuid, replaced_at=now() WHERE id=$1`,
		recordID, original.AllocationID, original.PersonID, reason, actorID); err != nil {
		return false, fmt.Errorf("correct original: %w", err)
	}
	return true, nil
}

// correctSubstitute puts another substitute in the record of the one picked by
// mistake, who is receivable again unless only added for this. False when none
// was recorded.
func correctSubstitute(ctx context.Context, tx pgx.Tx, slotID, wrongAllocationID, allocationID, personID, origin string) (bool, error) {
	var recordID, wrongOrigin string
	err := tx.QueryRow(ctx, `SELECT id::text, origin FROM recipient_replacements WHERE distribution_slot_id=$1 AND new_allocation_id=$2 ORDER BY replaced_at DESC, id LIMIT 1`,
		slotID, wrongAllocationID).Scan(&recordID, &wrongOrigin)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read recorded substitute: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE recipient_replacements SET new_allocation_id=$2, new_person_id=$3, origin=$4 WHERE id=$1`, recordID, allocationID, personID, origin); err != nil {
		return false, fmt.Errorf("correct substitute: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE package_allocations SET status='ready', updated_at=now() WHERE id=$1`, wrongAllocationID); err != nil {
		return false, fmt.Errorf("give wrong substitute back: %w", err)
	}
	if wrongOrigin == "new_allocation" {
		if err := removeAdded(ctx, tx, wrongAllocationID); err != nil {
			return false, err
		}
	}
	return true, nil
}

// undoReplacement gives back whoever made room for a recipient that was taken
// off the slot; one only added to stand in for them goes again. Whatever was
// answered since: the record tells. Without one nothing happens.
func undoReplacement(ctx context.Context, tx pgx.Tx, slotID, allocationID string) error {
	var recordID, oldAllocationID, origin string
	err := tx.QueryRow(ctx, `SELECT id::text, old_allocation_id::text, origin FROM recipient_replacements
		WHERE distribution_slot_id=$1 AND new_allocation_id=$2 ORDER BY replaced_at DESC, id LIMIT 1`, slotID, allocationID).Scan(&recordID, &oldAllocationID, &origin)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read replacement: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE package_allocations SET status='ready', updated_at=now() WHERE id=$1 AND status='replaced' AND distribution_number IS NULL`, oldAllocationID); err != nil {
		return fmt.Errorf("give original back: %w", err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM recipient_replacements WHERE id=$1`, recordID); err != nil {
		return fmt.Errorf("remove replacement: %w", err)
	}
	if origin != "new_allocation" {
		return nil
	}
	return removeAdded(ctx, tx, allocationID)
}

// removeAdded takes out a recipient only added to stand in for another one, so
// they neither count nor stand in the way when they are added again. One that
// something else tells of is only cancelled.
func removeAdded(ctx context.Context, tx pgx.Tx, allocationID string) error {
	var nominationID, personID string
	err := tx.QueryRow(ctx, `
		DELETE FROM package_allocations pa USING candidate_nominations cn
		WHERE pa.id=$1 AND cn.id=pa.nomination_id AND cn.batch_id IS NULL
			AND NOT EXISTS (SELECT 1 FROM distribution_slots WHERE allocation_id=pa.id)
			AND NOT EXISTS (SELECT 1 FROM recipient_replacements WHERE old_allocation_id=pa.id OR new_allocation_id=pa.id)
		RETURNING cn.id::text, cn.person_id::text`, allocationID).Scan(&nominationID, &personID)
	if errors.Is(err, pgx.ErrNoRows) {
		if _, err := tx.Exec(ctx, `UPDATE package_allocations SET status='cancelled', updated_at=now() WHERE id=$1`, allocationID); err != nil {
			return fmt.Errorf("cancel added recipient: %w", err)
		}
		return nil
	}
	if err != nil {
		return fmt.Errorf("remove added recipient: %w", err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM candidate_nominations WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM package_allocations WHERE nomination_id=$1)`, nominationID); err != nil {
		return fmt.Errorf("remove added nomination: %w", err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM people p WHERE p.id=$1
		AND NOT EXISTS (SELECT 1 FROM candidate_nominations WHERE person_id=p.id)
		AND NOT EXISTS (SELECT 1 FROM package_allocations WHERE intended_person_id=p.id OR actual_recipient_person_id=p.id)
		AND NOT EXISTS (SELECT 1 FROM distribution_slots WHERE recipient_person_id=p.id)
		AND NOT EXISTS (SELECT 1 FROM distribution_slot_signatures WHERE person_id=p.id)
		AND NOT EXISTS (SELECT 1 FROM recipient_replacements WHERE old_person_id=p.id OR new_person_id=p.id)
		AND NOT EXISTS (SELECT 1 FROM eligibility_checks WHERE person_id=p.id)`, personID); err != nil {
		return fmt.Errorf("remove added person: %w", err)
	}
	return nil
}
