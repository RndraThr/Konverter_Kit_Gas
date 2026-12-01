package activities

import (
	"context"
	"errors"
	"testing"

	"konkit/internal/auth"

	"github.com/jackc/pgx/v5/pgxpool"
)

type activityFixture struct {
	inScopeRegencyID    string
	outOfScopeRegencyID string
	actorUserID         string
}

func seedActivityFixture(t *testing.T, pool *pgxpool.Pool) activityFixture {
	t.Helper()
	ctx := context.Background()
	var fixture activityFixture

	must(t, pool.QueryRow(ctx, `INSERT INTO regencies(province_name,name,document_code,is_active) VALUES('Sulawesi Selatan','Wajo Activities Test','WAT',true) RETURNING id::text`).Scan(&fixture.inScopeRegencyID))
	must(t, pool.QueryRow(ctx, `INSERT INTO regencies(province_name,name,document_code,is_active) VALUES('Sulawesi Selatan','Bone Activities Test','BAT',true) RETURNING id::text`).Scan(&fixture.outOfScopeRegencyID))
	must(t, pool.QueryRow(ctx, `INSERT INTO users(username,email,password_hash) VALUES('activities-test-actor','activities-test-actor@example.test','x') RETURNING id::text`).Scan(&fixture.actorUserID))

	t.Cleanup(func() {
		cleanupCtx := context.Background()
		if _, err := pool.Exec(cleanupCtx, `DELETE FROM activity_media WHERE regency_id IN ($1,$2)`, fixture.inScopeRegencyID, fixture.outOfScopeRegencyID); err != nil {
			t.Logf("cleanup: delete activity_media failed: %v", err)
		}
		if _, err := pool.Exec(cleanupCtx, `DELETE FROM users WHERE id = $1`, fixture.actorUserID); err != nil {
			t.Logf("cleanup: delete users failed: %v", err)
		}
		if _, err := pool.Exec(cleanupCtx, `DELETE FROM regencies WHERE id IN ($1,$2)`, fixture.inScopeRegencyID, fixture.outOfScopeRegencyID); err != nil {
			t.Logf("cleanup: delete regencies failed: %v", err)
		}
	})
	return fixture
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestInsertAndListSlotsScopedByRegency(t *testing.T) {
	pool := activitiesIntegrationPool(t)
	repo := NewRepository(pool)
	ctx := context.Background()
	fixture := seedActivityFixture(t, pool)
	regencyAID, regencyBID := fixture.inScopeRegencyID, fixture.outOfScopeRegencyID
	unrestricted := auth.RegencyScope{Unrestricted: true}
	t.Cleanup(func() {
		cleanupCtx := context.Background()
		_, _ = pool.Exec(cleanupCtx, `DELETE FROM supporting_document_slots WHERE regency_id IN ($1,$2)`, regencyAID, regencyBID)
	})

	_, err := repo.InsertSlot(ctx, auth.Principal{}, regencyAID, "Surat Tugas", auth.ClientMeta{}, unrestricted)
	if err != nil {
		t.Fatalf("InsertSlot() error = %v", err)
	}
	slotB, err := repo.InsertSlot(ctx, auth.Principal{}, regencyBID, "SK Penetapan", auth.ClientMeta{}, unrestricted)
	if err != nil {
		t.Fatalf("InsertSlot() error = %v", err)
	}

	listA, err := repo.ListSlots(ctx, regencyAID, false, unrestricted)
	if err != nil {
		t.Fatalf("ListSlots() error = %v", err)
	}
	if len(listA) != 1 || listA[0].Name != "Surat Tugas" {
		t.Fatalf("listA = %+v, want exactly one slot named Surat Tugas", listA)
	}

	// Same name with other case/spacing is refused; a new name goes last;
	// a deactivated name stays listed for the set-up screens only.
	if _, err := repo.InsertSlot(ctx, auth.Principal{}, regencyAID, "  surat   TUGAS ", auth.ClientMeta{}, unrestricted); !errors.Is(err, ErrSlotDuplicate) {
		t.Fatalf("duplicate InsertSlot() err = %v, want ErrSlotDuplicate", err)
	}
	second, err := repo.InsertSlot(ctx, auth.Principal{}, regencyAID, "Berita Acara Gudang", auth.ClientMeta{}, unrestricted)
	if err != nil {
		t.Fatalf("InsertSlot() error = %v", err)
	}
	if second.SortOrder <= listA[0].SortOrder {
		t.Fatalf("new slot sort_order = %d, want after %d", second.SortOrder, listA[0].SortOrder)
	}
	off := false
	if _, err := repo.PatchSlotRow(ctx, auth.Principal{}, second.ID, nil, &off, auth.ClientMeta{}, unrestricted); err != nil {
		t.Fatalf("deactivate: %v", err)
	}
	if active, _ := repo.ListSlots(ctx, regencyAID, false, unrestricted); len(active) != 1 {
		t.Fatalf("active slots = %+v, want only Surat Tugas", active)
	}
	if all, _ := repo.ListSlots(ctx, regencyAID, true, unrestricted); len(all) != 2 || all[1].IsActive {
		t.Fatalf("all slots = %+v, want the deactivated one listed last", all)
	}
	renameToTaken := "SURAT TUGAS"
	if _, err := repo.PatchSlotRow(ctx, auth.Principal{}, second.ID, &renameToTaken, nil, auth.ClientMeta{}, unrestricted); !errors.Is(err, ErrSlotDuplicate) {
		t.Fatalf("rename to taken name err = %v, want ErrSlotDuplicate", err)
	}

	// Cross-regency IDOR check (security review finding): a caller scoped only to regency A must
	// not be able to list, create, or patch slots belonging to regency B.
	scopedToA := auth.RegencyScope{RegencyIDs: []string{regencyAID}}

	listBFromA, err := repo.ListSlots(ctx, regencyBID, false, scopedToA)
	if err != nil {
		t.Fatalf("ListSlots() out-of-scope error = %v, want nil (empty list, not an error)", err)
	}
	if len(listBFromA) != 0 {
		t.Fatalf("ListSlots() out-of-scope = %+v, want empty list", listBFromA)
	}

	if _, err := repo.InsertSlot(ctx, auth.Principal{}, regencyBID, "Should Not Insert", auth.ClientMeta{}, scopedToA); !errors.Is(err, ErrRegencyNotFound) {
		t.Fatalf("InsertSlot() out-of-scope err = %v, want ErrRegencyNotFound", err)
	}

	renamed := "Should Not Rename"
	if _, err := repo.PatchSlotRow(ctx, auth.Principal{}, slotB.ID, &renamed, nil, auth.ClientMeta{}, scopedToA); !errors.Is(err, ErrSlotNotFound) {
		t.Fatalf("PatchSlotRow() out-of-scope err = %v, want ErrSlotNotFound", err)
	}

	// Confirm slot B is genuinely untouched by the rejected patch attempt above.
	listB, err := repo.ListSlots(ctx, regencyBID, false, unrestricted)
	if err != nil {
		t.Fatalf("ListSlots() error = %v", err)
	}
	if len(listB) != 1 || listB[0].Name != "SK Penetapan" {
		t.Fatalf("listB = %+v, want slot B name unchanged by rejected out-of-scope patch", listB)
	}
}

func TestGetRegencyEnforcesScope(t *testing.T) {
	pool := activitiesIntegrationPool(t)
	fixture := seedActivityFixture(t, pool)
	repository := NewRepository(pool)
	ctx := context.Background()
	scope := auth.RegencyScope{RegencyIDs: []string{fixture.inScopeRegencyID}}

	info, err := repository.GetRegency(ctx, fixture.inScopeRegencyID, scope)
	if err != nil {
		t.Fatal(err)
	}
	if info.DocumentCode != "WAT" || info.Name != "Wajo Activities Test" {
		t.Fatalf("info = %+v", info)
	}

	if _, err := repository.GetRegency(ctx, fixture.outOfScopeRegencyID, scope); !errors.Is(err, ErrRegencyNotFound) {
		t.Fatalf("err = %v, want ErrRegencyNotFound", err)
	}
}

func TestInsertListGetByIDAndSoftDeleteRoundTrip(t *testing.T) {
	pool := activitiesIntegrationPool(t)
	fixture := seedActivityFixture(t, pool)
	repository := NewRepository(pool)
	ctx := context.Background()
	actor := auth.Principal{UserID: fixture.actorUserID}
	meta := auth.ClientMeta{IPAddress: "127.0.0.1", UserAgent: "test"}
	scope := auth.RegencyScope{RegencyIDs: []string{fixture.inScopeRegencyID}}

	created, err := repository.Insert(ctx, actor, insertInput{
		RegencyID: fixture.inScopeRegencyID, ActivityType: "rakor", StorageKey: "storage-key-1",
		DisplayName: "WAT-RAKOR-20260916-154500", OriginalFilename: "foto.jpg",
		MediaType: "image", MimeType: "image/jpeg", ByteSize: 100, Checksum: "checksum-1", Source: "gallery",
	}, meta)
	if err != nil {
		t.Fatal(err)
	}
	if created.RegencyName != "Wajo Activities Test" || created.Status != "active" || created.DisplayName != "WAT-RAKOR-20260916-154500" {
		t.Fatalf("created = %+v", created)
	}
	if created.ProgramID != nil {
		t.Fatalf("legacy row program_id=%v, want nil", created.ProgramID)
	}

	page, err := repository.List(ctx, Filter{RegencyID: fixture.inScopeRegencyID, ActivityType: "rakor", Page: 1, PageSize: 20}, scope)
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 1 || len(page.Items) != 1 || page.Items[0].ID != created.ID {
		t.Fatalf("page = %+v", page)
	}
	if page.Items[0].ProgramID != nil {
		t.Fatalf("legacy list must preserve nullable program_id, got %v", page.Items[0].ProgramID)
	}

	outOfScope := auth.RegencyScope{RegencyIDs: []string{fixture.outOfScopeRegencyID}}
	if _, err := repository.GetByID(ctx, created.ID, outOfScope); !errors.Is(err, ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound for out-of-scope access", err)
	}

	storageKey, err := repository.SoftDelete(ctx, actor, created.ID, meta, scope)
	if err != nil {
		t.Fatal(err)
	}
	if storageKey != "storage-key-1" {
		t.Fatalf("storageKey = %q", storageKey)
	}

	if _, err := repository.GetByID(ctx, created.ID, scope); !errors.Is(err, ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound after soft delete", err)
	}

	if err := repository.restoreAfterFailedStorageDelete(ctx, created.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := repository.GetByID(ctx, created.ID, scope); err != nil {
		t.Fatal(err)
	}
}

// TestInsertDokumenPendukungDocumentRow proves migrations 00066-00068 (which widened the
// activity_media CHECK constraints on activity_type, media_type, and mime_type to accept
// "dokumen_pendukung" / "document" / "application/pdf") actually compose with repository.Insert's
// real INSERT statement against the fully-migrated activity_media table. Each migration's own
// test only exercised its single CHECK constraint on a throwaway temp-table copy, and the
// pre-existing roundtrip test above only ever inserted with "rakor"/"image"/"image/jpeg" values —
// so nothing in the committed suite proved this exact combination round-trips end to end. This was
// previously only verified manually via a throwaway probe script during the end-to-end smoke pass.
func TestInsertDokumenPendukungDocumentRow(t *testing.T) {
	pool := activitiesIntegrationPool(t)
	fixture := seedActivityFixture(t, pool)
	repository := NewRepository(pool)
	ctx := context.Background()
	actor := auth.Principal{UserID: fixture.actorUserID}
	meta := auth.ClientMeta{IPAddress: "127.0.0.1", UserAgent: "test"}
	scope := auth.RegencyScope{RegencyIDs: []string{fixture.inScopeRegencyID}}

	created, err := repository.Insert(ctx, actor, insertInput{
		RegencyID: fixture.inScopeRegencyID, ActivityType: "dokumen_pendukung", StorageKey: "storage-key-dokumen-1",
		DisplayName: "WAT-DOKPEND-20260916-154500", OriginalFilename: "scan.pdf",
		MediaType: "document", MimeType: "application/pdf", ByteSize: 4096, Checksum: "checksum-dokumen-1", Source: "camera",
	}, meta)
	if err != nil {
		t.Fatalf("Insert() error = %v, want nil (migrations 00066-00068 should allow this combination)", err)
	}
	if created.ActivityType != "dokumen_pendukung" || created.MediaType != "document" || created.MimeType != "application/pdf" {
		t.Fatalf("created = %+v, want activity_type=dokumen_pendukung media_type=document mime_type=application/pdf", created)
	}
	if created.RegencyName != "Wajo Activities Test" || created.Status != "active" || created.DisplayName != "WAT-DOKPEND-20260916-154500" {
		t.Fatalf("created = %+v", created)
	}

	fetched, err := repository.GetByID(ctx, created.ID, scope)
	if err != nil {
		t.Fatalf("GetByID() error = %v", err)
	}
	if fetched.ID != created.ID || fetched.ActivityType != "dokumen_pendukung" || fetched.MediaType != "document" || fetched.MimeType != "application/pdf" {
		t.Fatalf("fetched = %+v, want round-trip of created row", fetched)
	}
}

func TestKnownFindsOnlyTheUploadersOwnActiveFile(t *testing.T) {
	pool := activitiesIntegrationPool(t)
	repo := NewRepository(pool)
	ctx := context.Background()
	fixture := seedActivityFixture(t, pool)
	actor := auth.Principal{UserID: fixture.actorUserID}
	all := auth.RegencyScope{Unrestricted: true}
	var program string
	must(t, pool.QueryRow(ctx, `INSERT INTO programs(code,name,program_type,fiscal_year,status) VALUES('KNOWN-TEST','Known Test','farmer',2099,'active') RETURNING id::text`).Scan(&program))
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM activity_media WHERE program_id = $1`, program)
		_, _ = pool.Exec(context.Background(), `DELETE FROM programs WHERE id = $1`, program)
	})
	created, err := repo.Insert(ctx, actor, insertInput{
		ProgramID: program, RegencyID: fixture.inScopeRegencyID, ActivityType: "rakor", StorageKey: "known-1", DisplayName: "known", OriginalFilename: "v.mp4",
		MediaType: "video", MimeType: "video/mp4", ByteSize: 10, Checksum: "known-checksum", Source: "camera",
	}, auth.ClientMeta{})
	must(t, err)
	find := func(user, kind, checksum string, scope auth.RegencyScope) error {
		item, err := repo.Known(ctx, auth.Principal{UserID: user}, program, fixture.inScopeRegencyID, kind, checksum, scope)
		if err == nil && item.ID != created.ID {
			t.Fatalf("found %s", item.ID)
		}
		return err
	}
	must(t, find(actor.UserID, "rakor", "known-checksum", all))
	for name, err := range map[string]error{
		"other user":    find("00000000-0000-0000-0000-000000000000", "rakor", "known-checksum", all),
		"other album":   find(actor.UserID, "training_100", "known-checksum", all),
		"other content": find(actor.UserID, "rakor", "x", all),
		"other scope":   find(actor.UserID, "rakor", "known-checksum", auth.RegencyScope{RegencyIDs: []string{fixture.outOfScopeRegencyID}}),
	} {
		if !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
	_, err = repo.SoftDelete(ctx, actor, created.ID, auth.ClientMeta{}, all)
	must(t, err)
	if err := find(actor.UserID, "rakor", "known-checksum", all); !errors.Is(err, ErrNotFound) {
		t.Errorf("deleted: err = %v", err)
	}
}
