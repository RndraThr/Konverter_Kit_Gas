package distribution

import (
	"context"
	"errors"
	"testing"

	"konkit/internal/auth"

	"github.com/jackc/pgx/v5/pgxpool"
)

type moveData struct{ name, nik, address, village, phone, sector, status string }

func readMoveData(t *testing.T, pool *pgxpool.Pool, allocationID string) moveData {
	t.Helper()
	var d moveData
	must(t, pool.QueryRow(context.Background(), `
		SELECT p.full_name, COALESCE(p.nik,''), COALESCE(p.address,''), COALESCE(p.village,''), COALESCE(p.phone_number,''),
			COALESCE((SELECT normalized_value FROM person_sector_identifiers WHERE person_id=p.id),''), pa.status || COALESCE(' ' || pa.distribution_number::text, '')
		FROM package_allocations pa JOIN people p ON p.id=pa.intended_person_id WHERE pa.id=$1`, allocationID).
		Scan(&d.name, &d.nik, &d.address, &d.village, &d.phone, &d.sector, &d.status))
	return d
}

// A was picked, but everything typed and signed is B's.
func movedFixture(t *testing.T) (*pgxpool.Pool, *Repository, replacementFixture, string) {
	t.Helper()
	pool := distributionIntegrationPool(t)
	ctx := context.Background()
	scheduleID := seedReplacementSchedule(t, pool)
	repo := NewRepository(pool)
	scope := auth.RegencyScope{Unrestricted: true}
	created, err := repo.CreateSlot(ctx, auth.Principal{}, CreateSlotInput{ScheduleID: scheduleID}, scope, auth.ClientMeta{})
	must(t, err)
	nikA, nikB := uniqueNIK(0), uniqueNIK(900)
	personA, allocationA := createReplacementCandidate(t, pool, scheduleID, "ORANG A", nikA, "ready", nil)
	personB, allocationB := createReplacementCandidate(t, pool, scheduleID, "ORANG B", nikB, "ready", nil)
	_, err = pool.Exec(ctx, `UPDATE people SET address='ALAMAT A', village='DESA A', phone_number='081111111111' WHERE id=$1`, personA)
	must(t, err)
	_, err = pool.Exec(ctx, `UPDATE people SET address='ALAMAT LAMA B', village='DESA B' WHERE id=$1`, personB)
	must(t, err)
	_, err = pool.Exec(ctx, `INSERT INTO person_sector_identifiers(person_id,identifier_type,normalized_value,display_value) VALUES($1,'farmer_card','KARTU-A','KARTU-A')`, personA)
	must(t, err)
	linked, err := repo.LinkSlot(ctx, auth.Principal{}, LinkSlotInput{ScheduleID: scheduleID, SlotNumber: created.SlotNumber, NIK: nikA, Address: "ALAMAT B"}, auth.ClientMeta{}, scope)
	must(t, err)
	yes, no := true, false
	_, err = repo.UpdateRecipient(ctx, auth.Principal{}, UpdateRecipientInput{ScheduleID: scheduleID, SlotNumber: created.SlotNumber, FullName: "ORANG AB", PhoneNumber: "082222222222"}, auth.ClientMeta{}, scope)
	must(t, err)
	_, err = repo.SetConfirmation(ctx, auth.Principal{}, ConfirmationInput{ScheduleID: scheduleID, SlotNumber: created.SlotNumber,
		Confirmation: Confirmation{KTPFarmer: &no, Represented: &yes, Substitute: &no}}, auth.ClientMeta{}, scope)
	must(t, err)
	_, err = repo.SaveRecipientSignature(ctx, auth.Principal{}, SaveSignatureInput{ScheduleID: scheduleID, SlotNumber: created.SlotNumber, ImagePNG: []byte("png")}, auth.ClientMeta{}, scope)
	must(t, err)
	return pool, repo, replacementFixture{scheduleID: scheduleID, slotNumber: created.SlotNumber, slotID: linked.ID, allocationID: allocationA, personID: personA, nik: nikA}, allocationB
}

func TestMoveRecipientTakesWhatWasTypedAlong(t *testing.T) {
	pool, repo, f, b := movedFixture(t)
	ctx := context.Background()
	scope := auth.RegencyScope{Unrestricted: true}
	before := readMoveData(t, pool, b)

	preview, err := repo.PreviewMove(ctx, f.scheduleID, f.slotNumber, scope)
	must(t, err)
	// The village and the kartu tani are A's own.
	want := MovePreview{Known: true, Address: "ALAMAT B", PhoneNumber: "082222222222", Signed: true}
	if preview != want {
		t.Fatalf("preview = %+v", preview)
	}
	slot, err := repo.MoveRecipient(ctx, auth.Principal{}, MoveRecipientInput{ScheduleID: f.scheduleID, SlotNumber: f.slotNumber, AllocationID: b, FromNIK: f.nik,
		Keep: []string{MoveAddress, MovePhone, MoveSector, MoveAnswers, MoveSignature}}, auth.ClientMeta{}, scope)
	must(t, err)
	if slot.FullName != "ORANG B" || slot.Status != "linked" || slot.RecipientSignedAt == nil {
		t.Fatalf("slot = %+v", slot)
	}
	c := slot.Confirmation
	if c.KTPFarmer == nil || *c.KTPFarmer || !said(c.Represented) || c.NameDiffers != nil {
		t.Fatalf("answers = %+v", c)
	}
	if got := readMoveData(t, pool, b); got != (moveData{"ORANG B", before.nik, "ALAMAT B", "DESA B", "082222222222", "", "ready 1"}) {
		t.Fatalf("B = %+v", got)
	}
	// A is as before: name, address, phone, kartu tani, and free again.
	if got := readMoveData(t, pool, f.allocationID); got != (moveData{"ORANG A", f.nik, "ALAMAT A", "DESA A", "081111111111", "KARTU-A", "ready"}) {
		t.Fatalf("A = %+v", got)
	}
	var replacements int
	must(t, pool.QueryRow(ctx, `SELECT count(*) FROM recipient_replacements WHERE distribution_slot_id=$1`, f.slotID).Scan(&replacements))
	if replacements != 0 {
		t.Fatalf("%d replacements recorded", replacements)
	}
}

func TestMoveRecipientLeavesWhatIsNotChosen(t *testing.T) {
	pool, repo, f, b := movedFixture(t)
	ctx := context.Background()
	slot, err := repo.MoveRecipient(ctx, auth.Principal{}, MoveRecipientInput{ScheduleID: f.scheduleID, SlotNumber: f.slotNumber, AllocationID: b, FromNIK: f.nik}, auth.ClientMeta{}, auth.RegencyScope{Unrestricted: true})
	must(t, err)
	if slot.RecipientSignedAt != nil || slot.Confirmation.KTPFarmer != nil {
		t.Fatalf("slot = %+v", slot)
	}
	if got := readMoveData(t, pool, b); got.address != "ALAMAT LAMA B" || got.phone != "" {
		t.Fatalf("B = %+v", got)
	}
	if got := readMoveData(t, pool, f.allocationID); got.address != "ALAMAT A" || got.name != "ORANG A" {
		t.Fatalf("A = %+v", got)
	}
}

func TestMoveRecipientRefusals(t *testing.T) {
	pool, repo, f, b := movedFixture(t)
	ctx := context.Background()
	scope := auth.RegencyScope{Unrestricted: true}
	move := func(allocation, from string, s auth.RegencyScope) error {
		_, err := repo.MoveRecipient(ctx, auth.Principal{}, MoveRecipientInput{ScheduleID: f.scheduleID, SlotNumber: f.slotNumber, AllocationID: allocation, FromNIK: from}, auth.ClientMeta{}, s)
		return err
	}
	number := 77
	_, assigned := createReplacementCandidate(t, pool, f.scheduleID, "PUNYA NOMOR", uniqueNIK(950), "ready", &number)
	_, replaced := createReplacementCandidate(t, pool, f.scheduleID, "DIGANTI", uniqueNIK(951), "replaced", nil)
	for name, tc := range map[string]struct {
		err  error
		want error
	}{
		"another regency":     {move(b, f.nik, auth.RegencyScope{}), ErrSlotNotFound},
		"linked to someone":   {move(b, uniqueNIK(952), scope), ErrSlotNotOpen},
		"the same recipient":  {move(f.allocationID, f.nik, scope), ErrReplacementSameRecipient},
		"has a number":        {move(assigned, f.nik, scope), ErrCandidateAlreadyAssigned},
		"replaced earlier":    {move(replaced, f.nik, scope), ErrCandidateNotAvailable},
		"not in the schedule": {move("00000000-0000-0000-0000-000000000000", f.nik, scope), ErrCandidateNotFound},
	} {
		if !errors.Is(tc.err, tc.want) {
			t.Errorf("%s: %v", name, tc.err)
		}
	}
	// Nothing changed; reopened for a revision it still works.
	if got := readMoveData(t, pool, f.allocationID); got.address != "ALAMAT B" {
		t.Fatalf("A = %+v", got)
	}
	_, err := pool.Exec(ctx, `UPDATE distribution_slots SET needs_recompletion=true, reopened_at=now(), reopened_stage='dokumen', revision_reason='NIK salah' WHERE id=$1`, f.slotID)
	must(t, err)
	must(t, move(b, f.nik, scope))
	_, err = pool.Exec(ctx, `UPDATE distribution_slots SET status='completed', needs_recompletion=false WHERE id=$1`, f.slotID)
	must(t, err)
	if err := move(f.allocationID, "", scope); !errors.Is(err, ErrAlreadyCompleted) {
		t.Fatalf("completed: %v", err)
	}
}

func TestMoveRecipientLinkedBeforeTheOriginWasKept(t *testing.T) {
	pool, repo, f, b := movedFixture(t)
	ctx := context.Background()
	scope := auth.RegencyScope{Unrestricted: true}
	_, err := pool.Exec(ctx, `UPDATE distribution_slots SET recipient_origin=NULL WHERE id=$1`, f.slotID)
	must(t, err)
	preview, err := repo.PreviewMove(ctx, f.scheduleID, f.slotNumber, scope)
	must(t, err)
	if preview.Known || preview.Address != "ALAMAT B" || preview.SectorIdentifier != "KARTU-A" {
		t.Fatalf("preview = %+v", preview)
	}
	_, err = repo.MoveRecipient(ctx, auth.Principal{}, MoveRecipientInput{ScheduleID: f.scheduleID, SlotNumber: f.slotNumber, AllocationID: b, FromNIK: f.nik, Keep: []string{MovePhone}}, auth.ClientMeta{}, scope)
	must(t, err)
	if got := readMoveData(t, pool, b); got.phone != "082222222222" || got.address != "ALAMAT LAMA B" || got.sector != "" {
		t.Fatalf("B = %+v", got)
	}
	// Added by hand: nothing to give back from, nothing is lost.
	if got := readMoveData(t, pool, f.allocationID); got.address != "ALAMAT B" || got.sector != "KARTU-A" {
		t.Fatalf("A = %+v", got)
	}
}

func TestUnlinkRecipientGivesTheDataBack(t *testing.T) {
	pool, repo, f, _ := movedFixture(t)
	_, err := repo.UnlinkRecipient(context.Background(), auth.Principal{}, f.scheduleID, f.slotNumber, auth.ClientMeta{}, auth.RegencyScope{Unrestricted: true})
	must(t, err)
	if got := readMoveData(t, pool, f.allocationID); got != (moveData{"ORANG A", f.nik, "ALAMAT A", "DESA A", "081111111111", "KARTU-A", "ready"}) {
		t.Fatalf("A = %+v", got)
	}
}
