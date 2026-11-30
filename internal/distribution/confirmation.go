package distribution

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"konkit/internal/audit"
	"konkit/internal/auth"
	"konkit/internal/textnorm"

	"github.com/jackc/pgx/v5"
)

// ErrConfirmationInvalid: an answer of the recipient confirmation is missing or unknown.
var ErrConfirmationInvalid = errors.New("recipient confirmation is invalid")

// ErrExtraSlotRequired: the confirmation says the slot is needed, so it stays.
var ErrExtraSlotRequired = errors.New("documentation slot is required by the recipient confirmation")

// Land owner answers.
const (
	LandOwnerSelf   = "self"
	LandOwnerFamily = "family"
	LandOwnerOther  = "other"
)

// RepresentativeRelations and LandOwnerRelations are the choices offered in
// POS Dokumen; an answer outside the list is refused.
var (
	RepresentativeRelations = []string{"Istri/Suami", "Anak", "Orang tua", "Saudara", "Lainnya"}
	LandOwnerRelations      = []string{"Ayah", "Ibu", "Istri/Suami", "Mertua", "Anak", "Saudara", "Lainnya"}
)

// Confirmation is what the field officer confirms right after photographing
// the KTP. Several answers can apply at once and each brings its own
// documents. A nil pointer is a question not answered yet.
type Confirmation struct {
	// Not a farmer on the KTP: SK Profesi.
	KTPFarmer     *bool  `json:"ktp_farmer"`
	KTPOccupation string `json:"ktp_occupation"`
	// The registered name is not the one on the KTP: Suket Beda Nama. KTPName
	// becomes the recipient's name; RegisteredName keeps the old one.
	NameDiffers    *bool  `json:"name_differs"`
	KTPName        string `json:"ktp_name"`
	RegisteredName string `json:"registered_name"`
	// Someone else comes for the recipient: Surat Kuasa, and both KTP on the
	// one KTP photo.
	Represented            *bool  `json:"represented"`
	RepresentativeRelation string `json:"representative_relation"`
	RepresentativeName     string `json:"representative_name"`
	// Substitute: the right moved to another person: Suket Pengganti.
	Substitute *bool `json:"substitute"`

	LandOwner         string `json:"land_owner"`
	LandOwnerRelation string `json:"land_owner_relation"`
}

type ConfirmationInput struct {
	ScheduleID string `json:"-"`
	SlotNumber int    `json:"-"`
	Confirmation
}

// normalizeConfirmation trims the answers, drops the details of an answer that
// does not need them and refuses unknown answers. Questions may be answered one at a
// time and their details may follow later: a tick alone brings the slots.
func normalizeConfirmation(c *Confirmation) error {
	c.KTPOccupation = strings.TrimSpace(c.KTPOccupation)
	c.KTPName = strings.Join(strings.Fields(textnorm.BusinessUpper(c.KTPName)), " ")
	c.RegisteredName = ""
	c.RepresentativeRelation = strings.TrimSpace(c.RepresentativeRelation)
	c.RepresentativeName = strings.TrimSpace(c.RepresentativeName)
	c.LandOwner = strings.TrimSpace(c.LandOwner)
	c.LandOwnerRelation = strings.TrimSpace(c.LandOwnerRelation)
	// A substitute comes in person.
	if said(c.Represented) && said(c.Substitute) {
		return ErrConfirmationInvalid
	}
	if c.KTPFarmer == nil || *c.KTPFarmer {
		c.KTPOccupation = ""
	} else if len(c.KTPOccupation) > 100 {
		return ErrConfirmationInvalid
	}
	if !said(c.NameDiffers) {
		c.KTPName = ""
	} else if len(c.KTPName) > 200 {
		return ErrConfirmationInvalid
	}
	if !said(c.Represented) {
		c.RepresentativeRelation, c.RepresentativeName = "", ""
	} else if (c.RepresentativeRelation != "" && !slices.Contains(RepresentativeRelations, c.RepresentativeRelation)) || len(c.RepresentativeName) > 200 {
		return ErrConfirmationInvalid
	}
	switch c.LandOwner {
	case "", LandOwnerSelf, LandOwnerOther:
		c.LandOwnerRelation = ""
	case LandOwnerFamily:
		if !slices.Contains(LandOwnerRelations, c.LandOwnerRelation) {
			return ErrConfirmationInvalid
		}
	default:
		return ErrConfirmationInvalid
	}
	return nil
}

// said is true only for a question answered with yes.
func said(answer *bool) bool { return answer != nil && *answer }

// extraAnswer is the answer that decides about an extra slot (nil: not
// answered, the slot is left as it is).
func (c Confirmation) extraAnswer(code string) *bool {
	switch code {
	case SlotPowerOfAttorney:
		return c.Represented
	case SlotNameDifference:
		return c.NameDiffers
	case SlotSubstitute:
		return c.Substitute
	}
	return nil
}

// over fills the questions not answered in c from what was saved: who came is
// asked when the recipient is picked, the KTP when it is photographed, the land
// with its certificate, and none of them touches the others.
func (c Confirmation) over(saved Confirmation) Confirmation {
	if c.KTPFarmer == nil {
		c.KTPFarmer, c.KTPOccupation = saved.KTPFarmer, saved.KTPOccupation
	}
	if c.NameDiffers == nil {
		c.NameDiffers, c.KTPName, c.RegisteredName = saved.NameDiffers, saved.KTPName, saved.RegisteredName
	}
	if c.Represented == nil {
		c.Represented, c.RepresentativeRelation, c.RepresentativeName = saved.Represented, saved.RepresentativeRelation, saved.RepresentativeName
	}
	if c.Substitute == nil {
		c.Substitute = saved.Substitute
	}
	if c.LandOwner == "" {
		c.LandOwner, c.LandOwnerRelation = saved.LandOwner, saved.LandOwnerRelation
	}
	return c
}

// SetConfirmation saves the confirmation of an unfinished handover and adjusts
// its documentation: every answer that applies adds its slots, and a slot no
// longer needed goes again while it holds no photo.
func (r *Repository) SetConfirmation(ctx context.Context, actor auth.Principal, input ConfirmationInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	if err := normalizeConfirmation(&input.Confirmation); err != nil {
		return DistributionSlot{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return DistributionSlot{}, fmt.Errorf("begin confirmation: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	slotID, err := lockOpenSlot(ctx, tx, input.ScheduleID, input.SlotNumber, scope)
	if err != nil {
		return DistributionSlot{}, err
	}
	saved, err := readConfirmation(ctx, tx, slotID)
	if err != nil {
		return DistributionSlot{}, err
	}
	c := input.Confirmation.over(saved)
	if said(c.Represented) && said(c.Substitute) {
		return DistributionSlot{}, ErrConfirmationInvalid
	}
	oldName, newName, err := applyKTPName(ctx, tx, slotID, &c)
	if err != nil {
		return DistributionSlot{}, err
	}
	var landOwner *string
	if c.LandOwner != "" {
		landOwner = &c.LandOwner
	}
	if _, err := tx.Exec(ctx, `
		UPDATE distribution_slots SET ktp_farmer=$2, ktp_occupation=$3, represented=$4, representative_relation=$5,
			representative_name=$6, land_owner=$7, land_owner_relation=$8, name_differs=$9, ktp_name=$10, registered_name=$11, substitute=$12, updated_at=now()
		WHERE id=$1`, slotID, c.KTPFarmer, c.KTPOccupation, c.Represented, c.RepresentativeRelation, c.RepresentativeName, landOwner, c.LandOwnerRelation,
		c.NameDiffers, c.KTPName, c.RegisteredName, c.Substitute); err != nil {
		return DistributionSlot{}, fmt.Errorf("save confirmation: %w", err)
	}
	if err := syncConfirmationSlots(ctx, tx, slotID, c); err != nil {
		return DistributionSlot{}, err
	}
	metadata := map[string]any{"ktp_farmer": c.KTPFarmer, "ktp_occupation": c.KTPOccupation, "name_differs": c.NameDiffers, "represented": c.Represented,
		"representative_relation": c.RepresentativeRelation, "substitute": c.Substitute, "land_owner": c.LandOwner, "land_owner_relation": c.LandOwnerRelation}
	if oldName != newName {
		metadata["old_full_name"], metadata["full_name"] = oldName, newName
	}
	if err := audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: "distribution.confirmation_saved", ResourceType: "distribution_slot", ResourceID: slotID,
		Metadata: metadata, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent}); err != nil {
		return DistributionSlot{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return DistributionSlot{}, fmt.Errorf("commit confirmation: %w", err)
	}
	return r.getSlotByID(ctx, slotID)
}

// applyKTPName gives the recipient the name on the KTP and keeps the
// registered one; taking the answer back restores it. It returns the name
// before and after.
func applyKTPName(ctx context.Context, tx pgx.Tx, slotID string, c *Confirmation) (string, string, error) {
	var personID *string
	var name, savedKTP, registered string
	if err := tx.QueryRow(ctx, `SELECT ds.recipient_person_id::text, COALESCE(p.full_name,''), ds.ktp_name, ds.registered_name
		FROM distribution_slots ds LEFT JOIN people p ON p.id=ds.recipient_person_id WHERE ds.id=$1`, slotID).Scan(&personID, &name, &savedKTP, &registered); err != nil {
		return "", "", fmt.Errorf("read recipient name: %w", err)
	}
	if personID == nil {
		// The name is compared with the linked recipient's.
		if said(c.NameDiffers) {
			return "", "", ErrRecipientNotLinked
		}
		return name, name, nil
	}
	next := name
	if said(c.NameDiffers) && c.KTPName != "" {
		if registered == "" {
			registered = name
		}
		if strings.EqualFold(c.KTPName, strings.TrimSpace(registered)) {
			return "", "", ErrConfirmationInvalid
		}
		c.RegisteredName, next = registered, c.KTPName
	} else if registered != "" && name == savedKTP {
		next = registered
	}
	if next != name {
		if _, err := tx.Exec(ctx, `UPDATE people SET full_name=$2, updated_at=now() WHERE id=$1`, *personID, next); err != nil {
			return "", "", fmt.Errorf("save name on the KTP: %w", err)
		}
	}
	return name, next, nil
}

// syncConfirmationSlots makes the documentation follow the answers given.
func syncConfirmationSlots(ctx context.Context, tx pgx.Tx, slotID string, c Confirmation) error {
	if c.KTPFarmer != nil {
		if _, err := tx.Exec(ctx, `UPDATE documentation_slots SET is_required=$2, min_files=CASE WHEN $2 THEN GREATEST(min_files,1) ELSE min_files END, updated_at=now()
			WHERE distribution_slot_id=$1 AND slot_code='profession_certificate'`, slotID, !*c.KTPFarmer); err != nil {
			return fmt.Errorf("adjust profession slot: %w", err)
		}
	}
	for i, extra := range ExtraSlots {
		answer := c.extraAnswer(extra.Code)
		if answer == nil {
			continue
		}
		if *answer {
			if _, err := addExtraSlot(ctx, tx, slotID, extra, i); err != nil {
				return err
			}
			continue
		}
		if _, err := tx.Exec(ctx, `
			DELETE FROM documentation_slots s WHERE s.distribution_slot_id=$1 AND s.slot_code=$2
				AND NOT EXISTS (SELECT 1 FROM media_files m WHERE m.documentation_slot_id=s.id AND m.status='accepted')`, slotID, extra.Code); err != nil {
			return fmt.Errorf("remove extra slot: %w", err)
		}
	}
	return nil
}

// addExtraSlot adds an on-demand slot after its anchor (the KTP), in the
// order of ExtraSlots. It reports whether the slot was new.
func addExtraSlot(ctx context.Context, tx pgx.Tx, slotID string, extra ExtraSlot, position int) (bool, error) {
	tag, err := tx.Exec(ctx, `
		INSERT INTO documentation_slots(distribution_slot_id,slot_code,label_snapshot,stage,is_required,min_files,max_files,input_source,media_kind,require_location,require_captured_at,sort_order)
		SELECT distribution_slot_id,$3,$4,stage,true,1,$5,input_source,media_kind,require_location,require_captured_at,sort_order+$6
		FROM documentation_slots WHERE distribution_slot_id=$1 AND slot_code=$2
		ON CONFLICT DO NOTHING`, slotID, extra.AnchorCode, extra.Code, extra.Label, extra.MaxFiles, position+1)
	if err != nil {
		return false, fmt.Errorf("add extra slot: %w", err)
	}
	return tag.RowsAffected() > 0, nil
}

// resetConfirmation prepares the documentation for another recipient after
// the answers were cleared (see the reset trigger): slots the previous
// recipient needed go while empty, and document photos taken before are
// checked again. A substitute stays one.
func resetConfirmation(ctx context.Context, tx pgx.Tx, slotID string, substitute bool) error {
	yes, no := true, false
	c := Confirmation{KTPFarmer: &yes, NameDiffers: &no, Represented: &no, Substitute: &no}
	if substitute {
		c.Substitute = &yes
		// A substitute comes in person.
		if _, err := tx.Exec(ctx, `UPDATE distribution_slots SET substitute=true, represented=false WHERE id=$1`, slotID); err != nil {
			return fmt.Errorf("mark substitute: %w", err)
		}
	}
	if err := syncConfirmationSlots(ctx, tx, slotID, c); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		DELETE FROM media_reviews mr USING media_files m, documentation_slots d
		WHERE mr.media_id=m.id AND d.id=m.documentation_slot_id AND d.distribution_slot_id=$1 AND d.stage='dokumen' AND mr.status='approved'`, slotID); err != nil {
		return fmt.Errorf("reset document checks: %w", err)
	}
	return nil
}

// confirmation reads the saved confirmation of a handover.
func (r *Repository) confirmation(ctx context.Context, slotID string) (Confirmation, error) {
	return readConfirmation(ctx, r.pool, slotID)
}

func readConfirmation(ctx context.Context, q interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, slotID string) (Confirmation, error) {
	var c Confirmation
	var landOwner *string
	err := q.QueryRow(ctx, `SELECT ktp_farmer, ktp_occupation, name_differs, ktp_name, registered_name, represented, representative_relation, representative_name,
			substitute, land_owner, land_owner_relation
		FROM distribution_slots WHERE id=$1`, slotID).Scan(&c.KTPFarmer, &c.KTPOccupation, &c.NameDiffers, &c.KTPName, &c.RegisteredName, &c.Represented,
		&c.RepresentativeRelation, &c.RepresentativeName, &c.Substitute, &landOwner, &c.LandOwnerRelation)
	if err != nil {
		return c, fmt.Errorf("read confirmation: %w", err)
	}
	if landOwner != nil {
		c.LandOwner = *landOwner
	}
	return c, nil
}
