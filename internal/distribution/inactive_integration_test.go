package distribution

import (
	"context"
	"testing"

	"konkit/internal/auth"
)

// Cancelled recipients are found to be brought back, by NIK and by name; the
// catalog tells photos of POS Dokumen that nobody knows whose they are.
func TestInactiveCandidatesAndUnlinkedCatalog(t *testing.T) {
	ctx := context.Background()
	pool := distributionIntegrationPool(t)
	scheduleID := seedReplacementSchedule(t, pool)
	fixture := linkedReplacementSlot(t, pool, scheduleID)
	repo := NewRepository(pool)
	scope := auth.RegencyScope{Unrestricted: true}
	_, err := repo.UnlinkRecipient(ctx, auth.Principal{}, scheduleID, fixture.slotNumber, auth.ClientMeta{}, scope)
	must(t, err)
	_, err = pool.Exec(ctx, `UPDATE package_allocations SET status='cancelled' WHERE id=$1`, fixture.allocationID)
	must(t, err)
	for _, query := range []string{fixture.nik, "PENERIMA AWAL"} {
		found, err := repo.InactiveCandidates(ctx, scheduleID, query, 5, scope)
		must(t, err)
		if len(found) != 1 || found[0].AllocationStatus != "cancelled" || found[0].NIK != fixture.nik {
			t.Fatalf("%s: %+v", query, found)
		}
	}
	if found, err := repo.InactiveCandidates(ctx, scheduleID, fixture.nik, 5, auth.RegencyScope{}); err != nil || len(found) != 0 {
		t.Fatalf("outside the regency: %+v %v", found, err)
	}

	unlinked := func() bool {
		entries, err := repo.ListSlotCatalog(ctx, scheduleID, scope)
		must(t, err)
		for _, e := range entries {
			if e.SlotNumber == fixture.slotNumber {
				return e.Unlinked
			}
		}
		t.Fatal("slot not in the catalog")
		return false
	}
	if unlinked() {
		t.Fatal("nothing was photographed")
	}
	_, err = pool.Exec(ctx, `
		WITH doc AS (INSERT INTO documentation_slots(distribution_slot_id,slot_code,label_snapshot,stage,is_required,min_files,max_files,sort_order,input_source,media_kind)
			VALUES($1,'family_card','KK','dokumen',true,1,1,1,'both','image') ON CONFLICT DO NOTHING RETURNING id)
		INSERT INTO media_files(documentation_slot_id,storage_key,original_filename,mime_type,byte_size,checksum,source)
		SELECT id, gen_random_uuid(), 'kk.jpg', 'image/jpeg', 1, 'x', 'camera' FROM doc`, fixture.slotID)
	must(t, err)
	if !unlinked() {
		t.Fatal("photos without a recipient are told")
	}
}
