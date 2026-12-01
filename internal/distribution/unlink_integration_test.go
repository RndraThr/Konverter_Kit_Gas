package distribution

import (
	"context"
	"errors"
	"testing"

	"konkit/internal/auth"
)

func TestUnlinkRecipientGivesThemBackToTheList(t *testing.T) {
	pool := distributionIntegrationPool(t)
	ctx := context.Background()
	scheduleID := seedReplacementSchedule(t, pool)
	fixture := linkedReplacementSlot(t, pool, scheduleID)
	repo := NewRepository(pool)
	scope := auth.RegencyScope{Unrestricted: true}

	yes := true
	_, err := repo.SetConfirmation(ctx, auth.Principal{}, ConfirmationInput{ScheduleID: scheduleID, SlotNumber: fixture.slotNumber,
		Confirmation: Confirmation{NameDiffers: &yes, KTPName: "Nama Lain"}}, auth.ClientMeta{}, scope)
	must(t, err)
	if _, err := repo.UnlinkRecipient(ctx, auth.Principal{}, scheduleID, fixture.slotNumber, auth.ClientMeta{}, auth.RegencyScope{}); !errors.Is(err, ErrSlotNotFound) {
		t.Fatalf("outside the regency: %v", err)
	}
	slot, err := repo.UnlinkRecipient(ctx, auth.Principal{}, scheduleID, fixture.slotNumber, auth.ClientMeta{}, scope)
	must(t, err)
	if slot.Status != "open" || slot.FullName != "" || slot.Confirmation.NameDiffers != nil {
		t.Fatalf("slot = %+v", slot)
	}
	var status, name string
	var number *int
	var replacements int
	must(t, pool.QueryRow(ctx, `SELECT pa.status, pa.distribution_number, p.full_name, (SELECT count(*) FROM recipient_replacements WHERE distribution_slot_id=$2)
		FROM package_allocations pa JOIN people p ON p.id=pa.intended_person_id WHERE pa.id=$1`, fixture.allocationID, fixture.slotID).Scan(&status, &number, &name, &replacements))
	if status != "ready" || number != nil || name != "Penerima Awal" || replacements != 0 {
		t.Fatalf("allocation = %s %v %s %d", status, number, name, replacements)
	}
	if _, err := repo.UnlinkRecipient(ctx, auth.Principal{}, scheduleID, fixture.slotNumber, auth.ClientMeta{}, scope); !errors.Is(err, ErrRecipientNotLinked) {
		t.Fatalf("twice: %v", err)
	}
	// Linkable again, here or elsewhere.
	_, err = repo.LinkSlot(ctx, auth.Principal{}, LinkSlotInput{ScheduleID: scheduleID, SlotNumber: fixture.slotNumber, NIK: fixture.nik}, auth.ClientMeta{}, scope)
	must(t, err)
}

// A substitute is taken off like anyone, also when they were answered to have
// come in person since: the one they stood in for is back in the list, and
// they can be added again.
func TestUnlinkRecipientUndoesSubstitute(t *testing.T) {
	for _, answered := range []bool{false, true} {
		pool := distributionIntegrationPool(t)
		ctx := context.Background()
		scheduleID := seedReplacementSchedule(t, pool)
		f := linkedReplacementSlot(t, pool, scheduleID)
		repo := NewRepository(pool)
		scope := auth.RegencyScope{Unrestricted: true}
		nik := uniqueNIK(810)
		link := func() {
			t.Helper()
			_, err := repo.LinkSubstitute(ctx, auth.Principal{}, LinkSubstituteInput{OriginalNIK: f.nik, ReplaceRecipientInput: ReplaceRecipientInput{
				ScheduleID: scheduleID, SlotNumber: f.slotNumber, NIK: nik, FullName: "Pengganti", Reason: "Sakit", Substitute: true}}, auth.ClientMeta{}, scope)
			must(t, err)
		}
		link()
		if answered {
			no := false
			_, err := repo.SetConfirmation(ctx, auth.Principal{}, ConfirmationInput{ScheduleID: scheduleID, SlotNumber: f.slotNumber, Confirmation: Confirmation{Substitute: &no}}, auth.ClientMeta{}, scope)
			must(t, err)
		}
		slot, err := repo.UnlinkRecipient(ctx, auth.Principal{}, scheduleID, f.slotNumber, auth.ClientMeta{}, scope)
		must(t, err)
		var status string
		var records, people int
		must(t, pool.QueryRow(ctx, `SELECT status, (SELECT count(*) FROM recipient_replacements WHERE distribution_slot_id=$2), (SELECT count(*) FROM people WHERE nik=$3) FROM package_allocations WHERE id=$1`,
			f.allocationID, f.slotID, nik).Scan(&status, &records, &people))
		if slot.Status != "open" || slot.SubstituteFor != nil || said(slot.Confirmation.Substitute) || status != "ready" || records != 0 || people != 0 {
			t.Fatalf("answered=%v: slot = %+v, original = %s, records = %d, people = %d", answered, slot, status, records, people)
		}
		link()
	}
}

func TestUnlinkRecipientKeepsReopenedAndCompleted(t *testing.T) {
	pool := distributionIntegrationPool(t)
	ctx := context.Background()
	scheduleID := seedReplacementSchedule(t, pool)
	fixture := linkedReplacementSlot(t, pool, scheduleID)
	repo := NewRepository(pool)
	scope := auth.RegencyScope{Unrestricted: true}
	_, err := pool.Exec(ctx, `UPDATE distribution_slots SET needs_recompletion=true, reopened_at=now(), reopened_stage='dokumen', revision_reason='NIK salah' WHERE id=$1`, fixture.slotID)
	must(t, err)
	if _, err := repo.UnlinkRecipient(ctx, auth.Principal{}, scheduleID, fixture.slotNumber, auth.ClientMeta{}, scope); !errors.Is(err, ErrUnlinkNotAllowed) {
		t.Fatalf("reopened: %v", err)
	}
	_, err = pool.Exec(ctx, `UPDATE distribution_slots SET status='completed', needs_recompletion=false WHERE id=$1`, fixture.slotID)
	must(t, err)
	if _, err := repo.UnlinkRecipient(ctx, auth.Principal{}, scheduleID, fixture.slotNumber, auth.ClientMeta{}, scope); !errors.Is(err, ErrAlreadyCompleted) {
		t.Fatalf("completed: %v", err)
	}
}
