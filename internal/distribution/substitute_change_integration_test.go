package distribution

import (
	"context"
	"testing"

	"konkit/internal/auth"
)

// Either side of a recorded substitute can be corrected, and whoever was named
// by mistake is receivable again.
func TestChangeSubstituteAndOriginal(t *testing.T) {
	pool := distributionIntegrationPool(t)
	ctx := context.Background()
	scheduleID := seedReplacementSchedule(t, pool)
	repo := NewRepository(pool)
	scope := auth.RegencyScope{Unrestricted: true}
	f := linkedReplacementSlot(t, pool, scheduleID)
	otherNIK, subNIK, rightNIK := uniqueNIK(501), uniqueNIK(502), uniqueNIK(503)
	_, other := createReplacementCandidate(t, pool, scheduleID, "ASLI SEBENARNYA", otherNIK, "ready", nil)
	_, sub := createReplacementCandidate(t, pool, scheduleID, "PENGGANTI SALAH", subNIK, "ready", nil)
	status := func(id string) (s string) {
		must(t, pool.QueryRow(ctx, `SELECT status FROM package_allocations WHERE id=$1`, id).Scan(&s))
		return s
	}
	link := func(original, nik string) (DistributionSlot, error) {
		return repo.LinkSubstitute(ctx, auth.Principal{}, LinkSubstituteInput{OriginalNIK: original, ReplaceRecipientInput: ReplaceRecipientInput{
			ScheduleID: scheduleID, SlotNumber: f.slotNumber, NIK: nik, FullName: "Pengganti", Reason: "Meninggal", Substitute: true}}, auth.ClientMeta{}, scope)
	}
	slot, err := link(f.nik, subNIK)
	must(t, err)
	if slot.SubstituteFor == nil || slot.SubstituteFor.NIK != f.nik || slot.SubstituteFor.Reason != "Meninggal" {
		t.Fatalf("substitute for = %+v", slot.SubstituteFor)
	}

	// The original was the wrong one; the signature of the substitute stays.
	_, err = repo.SaveRecipientSignature(ctx, auth.Principal{}, SaveSignatureInput{ScheduleID: scheduleID, SlotNumber: f.slotNumber, ImagePNG: []byte("png")}, auth.ClientMeta{}, scope)
	must(t, err)
	slot, err = link(otherNIK, subNIK)
	must(t, err)
	if slot.SubstituteFor.NIK != otherNIK || slot.NIK != subNIK || slot.RecipientSignedAt == nil {
		t.Fatalf("slot = %+v", slot)
	}
	if status(f.allocationID) != "ready" || status(other) != "replaced" {
		t.Fatalf("originals = %s, %s", status(f.allocationID), status(other))
	}

	// The substitute was the wrong one.
	replace := func(nik, name string) DistributionSlot {
		s, err := repo.ReplaceRecipient(ctx, auth.Principal{}, ReplaceRecipientInput{ScheduleID: scheduleID, SlotNumber: f.slotNumber, NIK: nik, FullName: name, Reason: "Salah pilih"}, auth.ClientMeta{}, scope)
		must(t, err)
		return s
	}
	slot = replace(rightNIK, "Pengganti Baru")
	if slot.SubstituteFor == nil || slot.SubstituteFor.NIK != otherNIK || slot.NIK != rightNIK || !said(slot.Confirmation.Substitute) || slot.RecipientSignedAt != nil {
		t.Fatalf("slot = %+v for %+v", slot, slot.SubstituteFor)
	}
	if status(sub) != "ready" || status(other) != "replaced" {
		t.Fatalf("allocations = %s, %s", status(sub), status(other))
	}
	// One only added for this goes again, so they can be added once more.
	added := *slot.AllocationID
	slot = replace(subNIK, "")
	var left int
	must(t, pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM package_allocations WHERE id=$1) + (SELECT count(*) FROM people WHERE nik=$2)`, added, rightNIK).Scan(&left))
	if slot.NIK != subNIK || left != 0 || slot.SubstituteFor.NIK != otherNIK {
		t.Fatalf("slot = %+v, left = %d", slot, left)
	}
	var records int
	must(t, pool.QueryRow(ctx, `SELECT count(*) FROM recipient_replacements WHERE distribution_slot_id=$1`, f.slotID).Scan(&records))
	if records != 1 {
		t.Fatalf("%d records", records)
	}
}
