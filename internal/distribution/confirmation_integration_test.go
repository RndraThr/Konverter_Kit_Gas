package distribution

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"konkit/internal/auth"
)

func TestIntegrationConfirmationAdjustsDocumentation(t *testing.T) {
	pool := distributionIntegrationPool(t)
	fixture := seedMediaFixture(t, pool)
	repo := NewRepository(pool)
	ctx := context.Background()
	scope := auth.RegencyScope{Unrestricted: true}
	must(t, func() error {
		_, err := pool.Exec(ctx, `
			INSERT INTO documentation_slots(distribution_slot_id,slot_code,label_snapshot,stage,is_required,min_files,max_files,input_source,require_location,require_captured_at,sort_order)
			VALUES($1,'recipient_id_card','Foto KTP dan Nomor Urut','dokumen',true,1,1,'camera',true,false,30),
			      ($1,'profession_certificate','Foto Surat Keterangan Profesi','dokumen',false,0,2,'camera',true,false,80)
		`, fixture.distributionSlotID)
		return err
	}())
	yes, no := true, false
	input := func(c Confirmation) ConfirmationInput {
		return ConfirmationInput{ScheduleID: fixture.scheduleID, SlotNumber: fixture.slotNumber, Confirmation: c}
	}

	// Not a farmer, represented by a son, land of the father.
	slot, err := repo.SetConfirmation(ctx, auth.Principal{}, input(Confirmation{KTPFarmer: &no, KTPOccupation: " Wiraswasta ", Represented: &yes, RepresentativeRelation: "Anak", RepresentativeName: "Budi", LandOwner: LandOwnerFamily, LandOwnerRelation: "Ayah"}), auth.ClientMeta{}, scope)
	if err != nil {
		t.Fatal(err)
	}
	if c := slot.Confirmation; c.KTPOccupation != "Wiraswasta" || c.RepresentativeName != "Budi" || c.LandOwnerRelation != "Ayah" {
		t.Fatalf("confirmation = %+v", c)
	}
	if p := findSummary(slot.Documentation, "profession_certificate"); p == nil || !p.Required || p.MinFiles != 1 {
		t.Fatalf("profession slot = %+v", p)
	}
	if findSummary(slot.Documentation, "power_of_attorney") == nil {
		t.Fatal("power of attorney not added")
	}

	// Farmer, came in person: SK Profesi optional again, Surat Kuasa removed.
	slot, err = repo.SetConfirmation(ctx, auth.Principal{}, input(Confirmation{KTPFarmer: &yes, KTPOccupation: "ignored", Represented: &no, RepresentativeName: "ignored", LandOwner: LandOwnerSelf}), auth.ClientMeta{}, scope)
	if err != nil {
		t.Fatal(err)
	}
	if c := slot.Confirmation; c.KTPOccupation != "" || c.RepresentativeName != "" || c.LandOwner != LandOwnerSelf {
		t.Fatalf("confirmation = %+v", c)
	}
	if p := findSummary(slot.Documentation, "profession_certificate"); p == nil || p.Required {
		t.Fatalf("profession slot = %+v", p)
	}
	if findSummary(slot.Documentation, "power_of_attorney") != nil {
		t.Fatal("power of attorney not removed")
	}

	// Not a farmer needs no occupation.
	slot, err = repo.SetConfirmation(ctx, auth.Principal{}, input(Confirmation{KTPFarmer: &no}), auth.ClientMeta{}, scope)
	if err != nil {
		t.Fatal(err)
	}
	if p := findSummary(slot.Documentation, "profession_certificate"); p == nil || !p.Required {
		t.Fatalf("profession slot = %+v", p)
	}
	// Incomplete answers are refused.
	for _, bad := range []Confirmation{
		{Represented: &yes, RepresentativeRelation: "Tetangga"},
		{LandOwner: LandOwnerFamily},
		{LandOwner: "sewa"},
	} {
		if _, err := repo.SetConfirmation(ctx, auth.Principal{}, input(bad), auth.ClientMeta{}, scope); !errors.Is(err, ErrConfirmationInvalid) {
			t.Fatalf("%+v err = %v", bad, err)
		}
	}
}

// Several answers apply at once: each brings its slots, in order after the
// KTP, and the name on the KTP replaces the registered one until taken back.
func TestIntegrationConfirmationHoldsSeveralAnswers(t *testing.T) {
	pool := distributionIntegrationPool(t)
	ctx := context.Background()
	scheduleID := seedReplacementSchedule(t, pool)
	fixture := linkedReplacementSlot(t, pool, scheduleID)
	repo := NewRepository(pool)
	scope := auth.RegencyScope{Unrestricted: true}
	_, err := pool.Exec(ctx, `
		INSERT INTO documentation_slots(distribution_slot_id,slot_code,label_snapshot,stage,is_required,min_files,max_files,input_source,require_location,require_captured_at,sort_order)
		VALUES($1,'recipient_id_card','KTP','dokumen',true,1,1,'both',false,false,30),($1,'family_card','KK','dokumen',true,1,1,'both',false,false,40),
		      ($1,'profession_certificate','SK','dokumen',false,0,2,'both',false,false,80) ON CONFLICT DO NOTHING`, fixture.slotID)
	must(t, err)
	yes, no := true, false
	set := func(c Confirmation) (DistributionSlot, error) {
		return repo.SetConfirmation(ctx, auth.Principal{}, ConfirmationInput{ScheduleID: scheduleID, SlotNumber: fixture.slotNumber, Confirmation: c}, auth.ClientMeta{}, scope)
	}
	before, err := repo.SearchSlot(ctx, scheduleID, fmt.Sprint(fixture.slotNumber), scope)
	must(t, err)
	everything := Confirmation{KTPFarmer: &no, KTPOccupation: "Buruh", NameDiffers: &yes, KTPName: " nama  di ktp ", Represented: &no, Substitute: &yes}
	codes := func(slot DistributionSlot) string {
		var out []string
		for _, d := range slot.Documentation {
			if d.Stage == "dokumen" && d.Required {
				out = append(out, d.Code)
			}
		}
		return strings.Join(out, " ")
	}
	const all = "recipient_id_card profession_certificate name_difference_certificate substitute_certificate family_card"
	for range 2 { // saving the same answers again changes nothing
		slot, err := set(everything)
		must(t, err)
		if got := codes(slot); got != all {
			t.Fatalf("required documents = %s", got)
		}
		if slot.FullName != "NAMA DI KTP" || slot.Confirmation.RegisteredName != before.FullName {
			t.Fatalf("name = %q, registered = %q", slot.FullName, slot.Confirmation.RegisteredName)
		}
	}
	if _, err := repo.RemoveExtraSlot(ctx, auth.Principal{}, ExtraSlotInput{ScheduleID: scheduleID, SlotNumber: fixture.slotNumber, Code: SlotSubstitute}, auth.ClientMeta{}, scope); !errors.Is(err, ErrExtraSlotRequired) {
		t.Fatalf("remove required slot err = %v", err)
	}
	same := everything
	same.KTPName = before.FullName
	if _, err := set(same); !errors.Is(err, ErrConfirmationInvalid) {
		t.Fatalf("same name err = %v", err)
	}
	// Ticks alone, without their details, bring the slots and keep the name.
	slot, err := set(Confirmation{KTPFarmer: &no, NameDiffers: &yes, Represented: &no, Substitute: &yes})
	must(t, err)
	if got := codes(slot); got != all || slot.FullName != before.FullName {
		t.Fatalf("ticks only: %s, name %q", got, slot.FullName)
	}
	_, err = set(everything)
	must(t, err)
	// A substitute comes in person.
	if _, err := set(Confirmation{Represented: &yes}); !errors.Is(err, ErrConfirmationInvalid) {
		t.Fatalf("represented substitute err = %v", err)
	}
	// Each moment only answers its own questions.
	slot, err = set(Confirmation{Substitute: &no, Represented: &yes, RepresentativeRelation: "Anak"})
	must(t, err)
	slot, err = set(Confirmation{LandOwner: LandOwnerSelf})
	must(t, err)
	if c := slot.Confirmation; c.KTPFarmer == nil || *c.KTPFarmer || c.KTPName != "NAMA DI KTP" || slot.FullName != "NAMA DI KTP" || c.RegisteredName != before.FullName || !said(c.Represented) || c.RepresentativeRelation != "Anak" || c.LandOwner != LandOwnerSelf {
		t.Fatalf("answers of other moments lost: %+v", c)
	}
	if got := codes(slot); got != "recipient_id_card profession_certificate power_of_attorney name_difference_certificate family_card" {
		t.Fatalf("required documents = %s", got)
	}
	// A photo keeps its slot when the answer is taken back.
	_, err = pool.Exec(ctx, `INSERT INTO media_files(documentation_slot_id,storage_key,original_filename,mime_type,byte_size,checksum,source)
		SELECT id,gen_random_uuid(),'x.jpg','image/jpeg',1,repeat('a',64),'camera' FROM documentation_slots WHERE distribution_slot_id=$1 AND slot_code=$2`, fixture.slotID, SlotPowerOfAttorney)
	must(t, err)
	slot, err = set(Confirmation{KTPFarmer: &yes, NameDiffers: &no, Represented: &no, Substitute: &no})
	must(t, err)
	if got := codes(slot); got != "recipient_id_card power_of_attorney family_card" {
		t.Fatalf("all in order, required documents = %s", got)
	}
	if slot.FullName != before.FullName || slot.Confirmation.RegisteredName != "" {
		t.Fatalf("name not restored: %q %+v", slot.FullName, slot.Confirmation)
	}
}

// The answers are about one person: replacing the recipient clears them, and
// only a substitute needs the Suket Pengganti.
func TestIntegrationReplacingResetsTheConfirmation(t *testing.T) {
	for _, substitute := range []bool{false, true} {
		t.Run(fmt.Sprint("substitute ", substitute), func(t *testing.T) {
			pool := distributionIntegrationPool(t)
			ctx := context.Background()
			scheduleID := seedReplacementSchedule(t, pool)
			fixture := linkedReplacementSlot(t, pool, scheduleID)
			repo := NewRepository(pool)
			scope := auth.RegencyScope{Unrestricted: true}
			_, err := pool.Exec(ctx, `
				INSERT INTO documentation_slots(distribution_slot_id,slot_code,label_snapshot,stage,is_required,min_files,max_files,input_source,require_location,require_captured_at,sort_order)
				VALUES($1,'recipient_id_card','KTP','dokumen',true,1,1,'both',false,false,30) ON CONFLICT DO NOTHING`, fixture.slotID)
			must(t, err)
			var mediaID string
			must(t, pool.QueryRow(ctx, `INSERT INTO media_files(documentation_slot_id,storage_key,original_filename,mime_type,byte_size,checksum,source)
				SELECT id,gen_random_uuid(),'x.jpg','image/jpeg',1,repeat('a',64),'camera' FROM documentation_slots WHERE distribution_slot_id=$1 AND slot_code='recipient_id_card' RETURNING id::text`, fixture.slotID).Scan(&mediaID))
			_, err = pool.Exec(ctx, `INSERT INTO media_reviews(media_id,status) VALUES($1,'approved')`, mediaID)
			must(t, err)
			yes := true
			_, err = repo.SetConfirmation(ctx, auth.Principal{}, ConfirmationInput{ScheduleID: scheduleID, SlotNumber: fixture.slotNumber,
				Confirmation: Confirmation{NameDiffers: &yes, KTPName: "Nama KTP Lama", Represented: &yes, RepresentativeRelation: "Anak", LandOwner: LandOwnerOther}}, auth.ClientMeta{}, scope)
			must(t, err)
			slot, err := repo.ReplaceRecipient(ctx, auth.Principal{}, ReplaceRecipientInput{ScheduleID: scheduleID, SlotNumber: fixture.slotNumber, NIK: uniqueNIK(700),
				FullName: "Orang Lain", Reason: "Alasan", Substitute: substitute}, auth.ClientMeta{}, scope)
			must(t, err)
			c := slot.Confirmation
			if c.KTPFarmer != nil || c.NameDiffers != nil || said(c.Represented) || (c.Represented != nil) != substitute || c.LandOwner != "" || c.RegisteredName != "" || c.RepresentativeRelation != "" || said(c.Substitute) != substitute {
				t.Fatalf("confirmation after replacing = %+v", c)
			}
			if findSummary(slot.Documentation, SlotPowerOfAttorney) != nil || findSummary(slot.Documentation, SlotNameDifference) != nil || (findSummary(slot.Documentation, SlotSubstitute) != nil) != substitute {
				t.Fatalf("documentation after replacing = %+v", slot.Documentation)
			}
			var reviews int
			must(t, pool.QueryRow(ctx, `SELECT count(*) FROM media_reviews WHERE media_id=$1`, mediaID).Scan(&reviews))
			if reviews != 0 {
				t.Fatal("the previous recipient's documents must be checked again")
			}
			if !substitute {
				return
			}
			// Correcting the person picked keeps the substitute.
			slot, err = repo.ReplaceRecipient(ctx, auth.Principal{}, ReplaceRecipientInput{ScheduleID: scheduleID, SlotNumber: fixture.slotNumber, NIK: uniqueNIK(701), FullName: "Pengganti Benar", Reason: "Salah pilih NIK"}, auth.ClientMeta{}, scope)
			must(t, err)
			if !said(slot.Confirmation.Substitute) || findSummary(slot.Documentation, SlotSubstitute) == nil {
				t.Fatalf("substitute lost: %+v", slot.Confirmation)
			}
		})
	}
}

// A substitute takes the place of a registered recipient in one step, from an
// open slot, from the original's slot, or noted afterwards; the KTP answered
// before linking is the substitute's and stays.
func TestIntegrationLinkSubstitute(t *testing.T) {
	pool := distributionIntegrationPool(t)
	ctx := context.Background()
	repo := NewRepository(pool)
	scope := auth.RegencyScope{Unrestricted: true}
	yes, no := true, false
	start := func(t *testing.T, linked bool) (string, replacementFixture, string) {
		scheduleID := seedReplacementSchedule(t, pool)
		f := linkedReplacementSlot(t, pool, scheduleID)
		if !linked {
			_, err := pool.Exec(ctx, `UPDATE distribution_slots SET status='open', allocation_id=NULL, recipient_person_id=NULL WHERE id=$1`, f.slotID)
			must(t, err)
			_, err = pool.Exec(ctx, `UPDATE package_allocations SET distribution_number=NULL WHERE id=$1`, f.allocationID)
			must(t, err)
		}
		_, err := pool.Exec(ctx, `
			INSERT INTO documentation_slots(distribution_slot_id,slot_code,label_snapshot,stage,is_required,min_files,max_files,input_source,require_location,require_captured_at,sort_order)
			VALUES($1,'recipient_id_card','KTP','dokumen',true,1,1,'both',false,false,30),($1,'profession_certificate','SK','dokumen',false,0,2,'both',false,false,80) ON CONFLICT DO NOTHING`, f.slotID)
		must(t, err)
		_, err = repo.SetConfirmation(ctx, auth.Principal{}, ConfirmationInput{ScheduleID: scheduleID, SlotNumber: f.slotNumber, Confirmation: Confirmation{KTPFarmer: &no}}, auth.ClientMeta{}, scope)
		must(t, err)
		return scheduleID, f, uniqueNIK(800)
	}
	link := func(scheduleID string, f replacementFixture, original, nik string) (DistributionSlot, error) {
		return repo.LinkSubstitute(ctx, auth.Principal{}, LinkSubstituteInput{OriginalNIK: original, ReplaceRecipientInput: ReplaceRecipientInput{
			ScheduleID: scheduleID, SlotNumber: f.slotNumber, NIK: nik, FullName: "Pengganti", Reason: "Meninggal", Substitute: true}}, auth.ClientMeta{}, scope)
	}
	check := func(t *testing.T, f replacementFixture, slot DistributionSlot, nik string, profession bool) {
		t.Helper()
		c := slot.Confirmation
		if slot.Status != "linked" || slot.NIK != nik || !said(c.Substitute) || c.Represented == nil || *c.Represented || findSummary(slot.Documentation, SlotSubstitute) == nil {
			t.Fatalf("slot = %+v", slot)
		}
		if p := findSummary(slot.Documentation, "profession_certificate"); p.Required != profession || (c.KTPFarmer != nil) != profession {
			t.Fatalf("profession = %+v, farmer = %v", p, c.KTPFarmer)
		}
		var status string
		var replacements int
		must(t, pool.QueryRow(ctx, `SELECT status FROM package_allocations WHERE id=$1`, f.allocationID).Scan(&status))
		must(t, pool.QueryRow(ctx, `SELECT count(*) FROM recipient_replacements WHERE distribution_slot_id=$1 AND old_allocation_id=$2`, f.slotID, f.allocationID).Scan(&replacements))
		if status != "replaced" || replacements != 1 {
			t.Fatalf("original allocation = %s, replacements = %d", status, replacements)
		}
	}
	t.Run("open slot", func(t *testing.T) {
		scheduleID, f, nik := start(t, false)
		slot, err := link(scheduleID, f, f.nik, nik)
		must(t, err)
		check(t, f, slot, nik, true)
	})
	t.Run("linked to the original", func(t *testing.T) {
		scheduleID, f, nik := start(t, true)
		slot, err := link(scheduleID, f, f.nik, nik)
		must(t, err)
		check(t, f, slot, nik, false)
	})
	t.Run("noted afterwards", func(t *testing.T) {
		scheduleID, f, nik := start(t, true)
		// Corrected to somebody else, who turns out to be the original's substitute.
		_, err := repo.ReplaceRecipient(ctx, auth.Principal{}, ReplaceRecipientInput{ScheduleID: scheduleID, SlotNumber: f.slotNumber, NIK: nik, FullName: "Pengganti", Reason: "Salah pilih"}, auth.ClientMeta{}, scope)
		must(t, err)
		_, err = pool.Exec(ctx, `DELETE FROM recipient_replacements WHERE distribution_slot_id=$1`, f.slotID)
		must(t, err)
		_, err = pool.Exec(ctx, `UPDATE package_allocations SET status='candidate' WHERE id=$1`, f.allocationID)
		must(t, err)
		_, err = repo.SetConfirmation(ctx, auth.Principal{}, ConfirmationInput{ScheduleID: scheduleID, SlotNumber: f.slotNumber, Confirmation: Confirmation{KTPFarmer: &no, Represented: &yes}}, auth.ClientMeta{}, scope)
		must(t, err)
		slot, err := link(scheduleID, f, f.nik, nik)
		must(t, err)
		check(t, f, slot, nik, true)
		if findSummary(slot.Documentation, SlotPowerOfAttorney) != nil {
			t.Fatal("a substitute needs no power of attorney")
		}
		if _, err := link(scheduleID, f, f.nik, uniqueNIK(801)); !errors.Is(err, ErrSlotNotOpen) {
			t.Fatalf("third person err = %v", err)
		}
	})
	t.Run("nothing is saved when the substitute cannot be", func(t *testing.T) {
		scheduleID, f, nik := start(t, false)
		if _, err := link(scheduleID, f, f.nik, f.nik); !errors.Is(err, ErrReplacementSameRecipient) {
			t.Fatalf("same person err = %v", err)
		}
		if _, err := link(scheduleID, f, uniqueNIK(802), nik); !errors.Is(err, ErrCandidateNotFound) {
			t.Fatalf("unknown original err = %v", err)
		}
		_, err := repo.LinkSubstitute(ctx, auth.Principal{}, LinkSubstituteInput{OriginalNIK: f.nik, ReplaceRecipientInput: ReplaceRecipientInput{ScheduleID: scheduleID, SlotNumber: f.slotNumber, NIK: nik, Reason: "x"}}, auth.ClientMeta{}, scope)
		if !errors.Is(err, ErrReplacementNameRequired) {
			t.Fatalf("no name err = %v", err)
		}
		slot, err := repo.SearchSlot(ctx, scheduleID, fmt.Sprint(f.slotNumber), scope)
		must(t, err)
		if slot.Status != "open" || slot.NIK != "" {
			t.Fatalf("slot half linked: %+v", slot)
		}
	})
}

// Candidates are found by the first digits of the NIK or by part of the name,
// and who comes is answered before a recipient is picked.
func TestIntegrationOpenSlotPresenceAndNameSearch(t *testing.T) {
	pool := distributionIntegrationPool(t)
	ctx := context.Background()
	repo := NewRepository(pool)
	service := NewService(repo, nil, nil)
	scope := auth.RegencyScope{Unrestricted: true}
	scheduleID := seedReplacementSchedule(t, pool)
	f := linkedReplacementSlot(t, pool, scheduleID)
	_, err := pool.Exec(ctx, `UPDATE distribution_slots SET status='open', allocation_id=NULL, recipient_person_id=NULL WHERE id=$1`, f.slotID)
	must(t, err)
	_, err = pool.Exec(ctx, `UPDATE package_allocations SET distribution_number=NULL WHERE id=$1`, f.allocationID)
	must(t, err)
	_, err = pool.Exec(ctx, `
		INSERT INTO documentation_slots(distribution_slot_id,slot_code,label_snapshot,stage,is_required,min_files,max_files,input_source,require_location,require_captured_at,sort_order)
		VALUES($1,'recipient_id_card','KTP','dokumen',true,1,1,'both',false,false,30) ON CONFLICT DO NOTHING`, f.slotID)
	must(t, err)
	// A wrong last digit, two swapped ones and a missing one still find the recipient.
	last := "0"
	if f.nik[15:] == "0" {
		last = "1"
	}
	var name string
	must(t, pool.QueryRow(ctx, `SELECT full_name FROM people WHERE nik=$1`, f.nik).Scan(&name))
	for _, typo := range []string{f.nik[:15] + last, f.nik[:15], name[:len(name)-1], name[:2] + "X" + name[2:]} {
		found, err := service.SimilarCandidates(ctx, scheduleID, typo, scope)
		must(t, err)
		if len(found) != 1 || found[0].NIK != f.nik {
			t.Fatalf("similar to %q: %+v", typo, found)
		}
	}
	if d := editDistance("3507010506820001", "3507010506280001", 2); d != 1 {
		t.Fatalf("swapped digits: %d", d)
	}
	for _, query := range []string{"penerima  aw", f.nik[:6]} {
		found, err := service.SuggestCandidates(ctx, scheduleID, query, scope)
		must(t, err)
		if len(found) != 1 || found[0].NIK != f.nik {
			t.Fatalf("%q found %+v", query, found)
		}
	}
	yes, no := true, false
	slot, err := repo.SetConfirmation(ctx, auth.Principal{}, ConfirmationInput{ScheduleID: scheduleID, SlotNumber: f.slotNumber, Confirmation: Confirmation{Represented: &no, Substitute: &yes}}, auth.ClientMeta{}, scope)
	must(t, err)
	if findSummary(slot.Documentation, SlotSubstitute) == nil {
		t.Fatal("Suket Pengganti must show before the substitute is linked")
	}
	// Linked as usual after all: not a substitute, nobody was replaced.
	slot, err = repo.LinkSlot(ctx, auth.Principal{}, LinkSlotInput{ScheduleID: scheduleID, SlotNumber: f.slotNumber, NIK: f.nik}, auth.ClientMeta{}, scope)
	must(t, err)
	if slot.Confirmation.Substitute != nil {
		t.Fatalf("substitute after a plain link = %v", *slot.Confirmation.Substitute)
	}
}
