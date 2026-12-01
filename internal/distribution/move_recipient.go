package distribution

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"konkit/internal/audit"
	"konkit/internal/auth"

	"github.com/jackc/pgx/v5"
)

// What can go along when a slot is moved to the right recipient.
const (
	MoveAddress   = "address"
	MovePhone     = "phone_number"
	MoveSector    = "sector_identifier"
	MoveAnswers   = "answers"
	MoveSignature = "signature"
)

// recipientOrigin is the data of a recipient before they were linked.
type recipientOrigin struct {
	PersonID         string `json:"person_id"`
	FullName         string `json:"full_name"`
	NIK              string `json:"nik"`
	Address          string `json:"address"`
	Village          string `json:"village"`
	District         string `json:"district"`
	PhoneNumber      string `json:"phone_number"`
	SectorIdentifier string `json:"sector_identifier"`
	AllocationStatus string `json:"allocation_status"`
}

// readOrigin reads the recipient of an allocation as they are now.
func readOrigin(ctx context.Context, tx pgx.Tx, allocationID string) (recipientOrigin, error) {
	var o recipientOrigin
	err := tx.QueryRow(ctx, `
		SELECT p.id::text, p.full_name, COALESCE(p.nik,''), COALESCE(p.address,''), COALESCE(p.village,''), COALESCE(p.district,''), COALESCE(p.phone_number,''),
			COALESCE((SELECT psi.normalized_value FROM person_sector_identifiers psi WHERE psi.person_id=p.id ORDER BY psi.id LIMIT 1),''), pa.status
		FROM package_allocations pa JOIN candidate_nominations cn ON cn.id=pa.nomination_id JOIN people p ON p.id=cn.person_id
		WHERE pa.id::text=$1`, allocationID).Scan(&o.PersonID, &o.FullName, &o.NIK, &o.Address, &o.Village, &o.District, &o.PhoneNumber, &o.SectorIdentifier, &o.AllocationStatus)
	if errors.Is(err, pgx.ErrNoRows) {
		return recipientOrigin{}, ErrCandidateNotFound
	}
	if err != nil {
		return recipientOrigin{}, fmt.Errorf("read recipient data: %w", err)
	}
	return o, nil
}

func saveOrigin(ctx context.Context, tx pgx.Tx, slotID string, o recipientOrigin) error {
	raw, err := json.Marshal(o)
	if err != nil {
		return fmt.Errorf("encode recipient origin: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE distribution_slots SET recipient_origin=$2 WHERE id=$1`, slotID, raw); err != nil {
		return fmt.Errorf("save recipient origin: %w", err)
	}
	return nil
}

// linkedRecipient is the slot's recipient now and as they were before.
type linkedRecipient struct {
	allocationID string
	programType  string
	now          recipientOrigin
	origin       recipientOrigin
	// The origin was kept when linking; else only the contact data of the
	// DCP3 file is known, and not even that for a recipient added by hand.
	known    bool
	imported bool
}

func readLinkedRecipient(ctx context.Context, tx pgx.Tx, slotID string) (linkedRecipient, error) {
	var l linkedRecipient
	var status string
	var allocationID, personID, programType *string
	var raw, imported []byte
	err := tx.QueryRow(ctx, `
		SELECT ds.status, ds.allocation_id::text, ds.recipient_person_id::text, cn.program_type, ds.recipient_origin, ir.normalized_data_json
		FROM distribution_slots ds
		LEFT JOIN package_allocations pa ON pa.id=ds.allocation_id
		LEFT JOIN candidate_nominations cn ON cn.id=pa.nomination_id
		LEFT JOIN dcp3_import_rows ir ON ir.id=cn.import_row_id
		WHERE ds.id=$1`, slotID).Scan(&status, &allocationID, &personID, &programType, &raw, &imported)
	if err != nil {
		return l, fmt.Errorf("read linked recipient: %w", err)
	}
	if status != "linked" || allocationID == nil || personID == nil || programType == nil {
		return l, ErrRecipientNotLinked
	}
	l.allocationID, l.programType = *allocationID, *programType
	if l.now, err = readOrigin(ctx, tx, l.allocationID); err != nil {
		return l, err
	}
	if raw != nil {
		if err := json.Unmarshal(raw, &l.origin); err != nil {
			return l, fmt.Errorf("decode recipient origin: %w", err)
		}
		l.known = l.origin.PersonID == *personID && l.origin.PersonID == l.now.PersonID
	}
	if l.known {
		return l, nil
	}
	l.origin = l.now
	if imported != nil {
		var row struct {
			Address          string `json:"address"`
			Village          string `json:"village"`
			District         string `json:"district"`
			PhoneNumber      string `json:"phone_number"`
			SectorIdentifier string `json:"sector_identifier"`
		}
		if err := json.Unmarshal(imported, &row); err != nil {
			return l, fmt.Errorf("decode import row: %w", err)
		}
		// The village in the place of an address was no address.
		if strings.EqualFold(strings.TrimSpace(row.Address), strings.TrimSpace(row.Village)) {
			row.Address = ""
		}
		l.origin.Address, l.origin.PhoneNumber, l.origin.SectorIdentifier = row.Address, row.PhoneNumber, row.SectorIdentifier
		if row.Village != "" {
			l.origin.Village = row.Village
		}
		if row.District != "" {
			l.origin.District = row.District
		}
		l.imported = true
	}
	return l, nil
}

// typed is what differs from the data the recipient came with.
func (l linkedRecipient) typed() recipientOrigin {
	differing := func(now, before string) string {
		if l.known && now == before {
			return ""
		}
		return now
	}
	return recipientOrigin{
		Address: differing(l.now.Address, l.origin.Address), Village: differing(l.now.Village, l.origin.Village), District: differing(l.now.District, l.origin.District),
		PhoneNumber: differing(l.now.PhoneNumber, l.origin.PhoneNumber), SectorIdentifier: differing(l.now.SectorIdentifier, l.origin.SectorIdentifier),
	}
}

// giveBack puts a recipient taken off the slot back as they were. Without a
// kept origin only the contact data that was moved ([keep]) is given back, the
// rest may have been right. saved is the confirmation of the slot.
func (l linkedRecipient) giveBack(ctx context.Context, tx pgx.Tx, saved Confirmation, keep []string) error {
	o := l.now
	status := "ready"
	switch {
	case l.known:
		o = l.origin
		if o.AllocationStatus == "needs_review" || o.AllocationStatus == "candidate" {
			status = o.AllocationStatus
		}
	default:
		if saved.RegisteredName != "" && o.FullName == saved.KTPName {
			o.FullName = saved.RegisteredName
		}
		if l.imported && slices.Contains(keep, MoveAddress) {
			o.Address, o.Village, o.District = l.origin.Address, l.origin.Village, l.origin.District
		}
		if l.imported && slices.Contains(keep, MovePhone) {
			o.PhoneNumber = l.origin.PhoneNumber
		}
		if l.imported && slices.Contains(keep, MoveSector) {
			o.SectorIdentifier = l.origin.SectorIdentifier
		}
	}
	if _, err := tx.Exec(ctx, `
		UPDATE people SET full_name=$2, nik=NULLIF($3,''), address=NULLIF($4,''), village=NULLIF($5,''), district=NULLIF($6,''), phone_number=NULLIF($7,''), updated_at=now()
		WHERE id=$1`, l.now.PersonID, o.FullName, o.NIK, o.Address, o.Village, o.District, o.PhoneNumber); err != nil {
		if constraint, ok := uniqueViolationConstraint(err); ok && constraint == peopleNIKUniqueIndex {
			return ErrNIKInUse
		}
		return fmt.Errorf("give recipient data back: %w", err)
	}
	if o.SectorIdentifier != l.now.SectorIdentifier {
		if o.SectorIdentifier == "" {
			if _, err := tx.Exec(ctx, `DELETE FROM person_sector_identifiers WHERE person_id=$1 AND normalized_value=$2`, l.now.PersonID, l.now.SectorIdentifier); err != nil {
				return fmt.Errorf("give sector identifier back: %w", err)
			}
		} else if err := updateRecipientDetails(ctx, tx, l.now.PersonID, l.programType, "", "", "", "", o.SectorIdentifier); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE package_allocations SET distribution_number=NULL, status=$2, actual_recipient_person_id=NULL, updated_at=now() WHERE id=$1`, l.allocationID, status); err != nil {
		return fmt.Errorf("release allocation: %w", err)
	}
	return nil
}

// MovePreview tells what would go along to the right recipient.
type MovePreview struct {
	// Known: only what was typed here is listed. Else everything the recipient
	// has now, and the officer tells what is whose.
	Known            bool   `json:"known"`
	Address          string `json:"address"`
	Village          string `json:"village"`
	District         string `json:"district"`
	PhoneNumber      string `json:"phone_number"`
	SectorIdentifier string `json:"sector_identifier"`
	Signed           bool   `json:"signed"`
}

type MoveRecipientInput struct {
	ScheduleID   string `json:"-"`
	SlotNumber   int    `json:"-"`
	AllocationID string `json:"allocation_id"`
	// The recipient the officer saw: another one may be linked meanwhile.
	FromNIK string   `json:"from_nik"`
	Keep    []string `json:"keep"`
}

type moveRepository interface {
	PreviewMove(ctx context.Context, scheduleID string, slotNumber int, scope auth.RegencyScope) (MovePreview, error)
	MoveRecipient(ctx context.Context, actor auth.Principal, input MoveRecipientInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
}

// PreviewMove lists what was filled in at a slot linked to the wrong person.
func (s *Service) PreviewMove(ctx context.Context, scheduleID string, slotNumber int, scope auth.RegencyScope) (MovePreview, error) {
	repository, ok := s.posDokumenRecipient.(moveRepository)
	if !ok {
		return MovePreview{}, errors.New("distribution POS Dokumen is unavailable")
	}
	if scheduleID = strings.TrimSpace(scheduleID); scheduleID == "" {
		return MovePreview{}, ErrScheduleRequired
	}
	return repository.PreviewMove(ctx, scheduleID, slotNumber, scope)
}

// MoveRecipient moves a slot to the right person with what was filled in.
func (s *Service) MoveRecipient(ctx context.Context, actor auth.Principal, input MoveRecipientInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	repository, ok := s.posDokumenRecipient.(moveRepository)
	if !ok {
		return DistributionSlot{}, errors.New("distribution POS Dokumen is unavailable")
	}
	input.ScheduleID, input.AllocationID = strings.TrimSpace(input.ScheduleID), strings.TrimSpace(input.AllocationID)
	if input.ScheduleID == "" {
		return DistributionSlot{}, ErrScheduleRequired
	}
	if input.SlotNumber < 1 {
		return DistributionSlot{}, ErrSlotNumberRequired
	}
	if input.AllocationID == "" {
		return DistributionSlot{}, ErrCandidateNotFound
	}
	input.FromNIK = stripNonDigits.ReplaceAllString(input.FromNIK, "")
	return repository.MoveRecipient(ctx, actor, input, meta, scope)
}

func (r *Repository) PreviewMove(ctx context.Context, scheduleID string, slotNumber int, scope auth.RegencyScope) (MovePreview, error) {
	var preview MovePreview
	err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		slotID, err := lockOpenSlot(ctx, tx, scheduleID, slotNumber, scope)
		if err != nil {
			return err
		}
		l, err := readLinkedRecipient(ctx, tx, slotID)
		if err != nil {
			return err
		}
		t := l.typed()
		preview = MovePreview{Known: l.known, Address: t.Address, Village: t.Village, District: t.District, PhoneNumber: t.PhoneNumber, SectorIdentifier: t.SectorIdentifier}
		return tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM distribution_slot_signatures sig `+signedRecipientJoin+` WHERE sig.distribution_slot_id=$1)`, slotID).Scan(&preview.Signed)
	})
	return preview, err
}

// MoveRecipient gives the number to the person it was meant for: what was
// typed goes along as chosen, and the person picked by mistake is back in the
// list as they were. Their name and NIK never go along. Also while the slot is
// reopened for a revision.
func (r *Repository) MoveRecipient(ctx context.Context, actor auth.Principal, input MoveRecipientInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	var slotID string
	err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		var err error
		if slotID, err = lockOpenSlot(ctx, tx, input.ScheduleID, input.SlotNumber, scope); err != nil {
			return err
		}
		old, err := readLinkedRecipient(ctx, tx, slotID)
		if err != nil {
			return err
		}
		if input.FromNIK != old.now.NIK {
			return ErrSlotNotOpen
		}
		saved, err := readConfirmation(ctx, tx, slotID)
		if err != nil {
			return err
		}
		if said(saved.Substitute) {
			return ErrUnlinkNotAllowed
		}
		if input.AllocationID == old.allocationID {
			return ErrReplacementSameRecipient
		}
		var next lockedCandidate
		var nik string
		err = tx.QueryRow(ctx, `
			SELECT pa.id::text, p.id::text, cn.program_type, pa.status, pa.distribution_number, COALESCE(p.nik,'')
			FROM package_allocations pa JOIN candidate_nominations cn ON cn.id=pa.nomination_id JOIN people p ON p.id=cn.person_id
			WHERE pa.schedule_id=$1 AND pa.id::text=$2 FOR UPDATE OF pa`, input.ScheduleID, input.AllocationID).
			Scan(&next.AllocationID, &next.PersonID, &next.ProgramType, &next.Status, &next.DistributionNumber, &nik)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrCandidateNotFound
		}
		if err != nil {
			return fmt.Errorf("lock right recipient: %w", err)
		}
		if err := receivableCandidateError(next); err != nil {
			return err
		}
		if len(nik) != 16 {
			return ErrCandidateNeedsReview
		}
		if next.PersonID == old.now.PersonID {
			return ErrReplacementSameRecipient
		}
		if err := previousReceiptError(ctx, tx, next.PersonID, slotID); err != nil {
			return err
		}
		origin, err := readOrigin(ctx, tx, next.AllocationID)
		if err != nil {
			return err
		}
		keeps := func(what string) bool { return slices.Contains(input.Keep, what) }

		if err := old.giveBack(ctx, tx, saved, input.Keep); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE package_allocations SET distribution_number=$2, status='ready', updated_at=now() WHERE id=$1`, next.AllocationID, input.SlotNumber); err != nil {
			return fmt.Errorf("assign right allocation: %w", err)
		}
		if _, err := tx.Exec(ctx, `UPDATE distribution_slots SET allocation_id=$2, recipient_person_id=$3, updated_at=now() WHERE id=$1`, slotID, next.AllocationID, next.PersonID); err != nil {
			return fmt.Errorf("move slot: %w", err)
		}
		if err := saveOrigin(ctx, tx, slotID, origin); err != nil {
			return err
		}
		if err := undoReplacement(ctx, tx, slotID, old.allocationID); err != nil {
			return err
		}
		typed := old.typed()
		if !keeps(MoveAddress) {
			typed.Address, typed.Village, typed.District = "", "", ""
		}
		if !keeps(MovePhone) {
			typed.PhoneNumber = ""
		}
		if !keeps(MoveSector) {
			typed.SectorIdentifier = ""
		}
		if err := updateRecipientDetails(ctx, tx, next.PersonID, next.ProgramType, typed.Address, typed.Village, typed.District, typed.PhoneNumber, typed.SectorIdentifier); err != nil {
			return err
		}
		if keeps(MoveSignature) {
			_, err = tx.Exec(ctx, `UPDATE distribution_slot_signatures SET person_id=$2 WHERE distribution_slot_id=$1 AND person_id=$3`, slotID, next.PersonID, old.now.PersonID)
		} else {
			_, err = tx.Exec(ctx, `DELETE FROM distribution_slot_signatures WHERE distribution_slot_id=$1`, slotID)
		}
		if err != nil {
			return fmt.Errorf("move signature: %w", err)
		}
		// Empties the slots of the answers and has the documents checked again.
		if err := resetConfirmation(ctx, tx, slotID, false); err != nil {
			return err
		}
		if keeps(MoveAnswers) {
			// The trigger cleared them. Another name on the KTP is left out: it
			// was compared with the data of the wrong person.
			no := false
			answers := saved
			answers.NameDiffers, answers.KTPName, answers.RegisteredName = nil, "", ""
			var landOwner *string
			if answers.LandOwner != "" {
				landOwner = &answers.LandOwner
			}
			if _, err := tx.Exec(ctx, `
				UPDATE distribution_slots SET ktp_farmer=$2, ktp_occupation=$3, represented=$4, representative_relation=$5, representative_name=$6,
					land_owner=$7, land_owner_relation=$8, substitute=$9 WHERE id=$1`, slotID, answers.KTPFarmer, answers.KTPOccupation, answers.Represented,
				answers.RepresentativeRelation, answers.RepresentativeName, landOwner, answers.LandOwnerRelation, answers.Substitute); err != nil {
				return fmt.Errorf("keep answers: %w", err)
			}
			answers.NameDiffers = &no
			if err := syncConfirmationSlots(ctx, tx, slotID, answers); err != nil {
				return err
			}
		}
		if err := r.queueMediaMovesForSlot(ctx, tx, slotID); err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: "distribution.recipient_moved", ResourceType: "distribution_slot", ResourceID: slotID,
			Metadata: map[string]any{"slot_number": input.SlotNumber, "old_allocation_id": old.allocationID, "new_allocation_id": next.AllocationID,
				"old_person_id": old.now.PersonID, "new_person_id": next.PersonID, "keep": input.Keep, "origin_known": old.known, "old_data": old.now},
			IPAddress: meta.IPAddress, UserAgent: meta.UserAgent})
	})
	if err != nil {
		return DistributionSlot{}, err
	}
	return r.getSlotByID(ctx, slotID)
}
