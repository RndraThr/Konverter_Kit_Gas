package monitoring

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"

	"konkit/internal/auth"
	"konkit/internal/distribution"
	"konkit/internal/media"
)

// The central team copies a photo to an empty slot of the same recipient and
// removes one, also once completed; the removal can be undone.
func TestCentralCopiesAndRemovesPhotos(t *testing.T) {
	pool := testPool(t)
	f := seed(t, pool)
	other := seed(t, pool)
	ctx := context.Background()
	storage, err := media.NewLocalStorage(t.TempDir())
	must(t, err)
	repo := distribution.NewRepository(pool)
	service := NewService(pool, repo, nil).WithEditor(distribution.NewService(repo, storage, nil))
	admin := auth.Principal{UserID: f.admin}
	key := newUUID(t, pool)
	_, _, _, err = storage.Put(ctx, key, nil, strings.NewReader("ktp-bytes"))
	must(t, err)
	_, err = pool.Exec(ctx, `UPDATE media_files SET storage_key=$2, captured_at='2026-11-20T02:00:00Z' WHERE id::text=$1`, f.dokumenMedia, key)
	must(t, err)
	var empty, video, filled string
	insert := `INSERT INTO documentation_slots(distribution_slot_id,slot_code,label_snapshot,stage,is_required,min_files,max_files,input_source,status,media_kind)
		VALUES($1,$2,$3,'dokumen',true,1,1,'camera','missing',$4) RETURNING id::text`
	must(t, pool.QueryRow(ctx, insert, f.slotID, "kartu", "Kartu Tani", "image").Scan(&empty))
	must(t, pool.QueryRow(ctx, insert, f.slotID, "video", "Video", "video").Scan(&video))
	must(t, pool.QueryRow(ctx, `SELECT documentation_slot_id::text FROM media_files WHERE id::text=$1`, f.mesinMedia).Scan(&filled))

	change := func(action, mediaID, target string, scope auth.RegencyScope) (SlotDetail, error) {
		return service.ChangeMedia(ctx, admin, f.scheduleID, 1, action, MediaActionInput{MediaID: mediaID, DocumentationSlotID: target}, scope, auth.ClientMeta{})
	}
	fails := func(want error, action, mediaID, target string, scope auth.RegencyScope) {
		t.Helper()
		if _, err := change(action, mediaID, target, scope); !errors.Is(err, want) {
			t.Fatalf("%s err = %v, want %v", action, err, want)
		}
	}
	docOf := func(d SlotDetail) distribution.SlotSummary {
		t.Helper()
		for _, doc := range d.Slot.Documentation {
			if doc.ID == empty {
				return doc
			}
		}
		t.Fatal("a slot without photos must stay listed")
		return distribution.SlotSummary{}
	}

	detail, err := service.Slot(ctx, f.scheduleID, 1, all)
	must(t, err)
	if files := docOf(detail).Files; len(files) != 0 {
		t.Fatalf("empty slot files = %v", files)
	}
	outside := auth.RegencyScope{RegencyIDs: []string{"00000000-0000-0000-0000-000000000000"}}
	fails(distribution.ErrSlotNotFound, MediaCopy, f.dokumenMedia, empty, outside)
	fails(distribution.ErrSlotNotFound, MediaRemove, f.dokumenMedia, "", outside)
	fails(distribution.ErrMediaLimitReached, MediaCopy, f.dokumenMedia, filled, all)
	fails(distribution.ErrMediaPolicyInvalid, MediaCopy, f.dokumenMedia, video, all)
	fails(distribution.ErrCopyOtherRecipient, MediaCopy, other.dokumenMedia, empty, all)
	fails(distribution.ErrMediaNotFound, MediaRemove, other.dokumenMedia, "", all)

	detail, err = change(MediaCopy, f.dokumenMedia, empty, all)
	must(t, err)
	doc := docOf(detail)
	if detail.Slot.Status != "completed" || doc.Status != "complete" || len(doc.Files) != 1 || doc.Files[0].CapturedAt == nil {
		t.Fatalf("after copy: %+v", doc)
	}
	copied := doc.Files[0]
	if _, checked := detail.Reviews[copied.ID]; checked || copied.StorageKey == key {
		t.Fatalf("the copy must be a file of its own, not checked yet: %+v", copied)
	}
	reader, err := storage.Open(ctx, copied.StorageKey)
	must(t, err)
	content, err := io.ReadAll(reader)
	_ = reader.Close()
	must(t, err)
	if string(content) != "ktp-bytes" {
		t.Fatalf("copy content = %q", content)
	}

	_, err = service.Approve(ctx, admin, f.scheduleID, 1, ApproveInput{MediaIDs: []string{copied.ID}}, all, auth.ClientMeta{})
	must(t, err)
	detail, err = change(MediaRemove, copied.ID, "", all)
	must(t, err)
	if doc = docOf(detail); detail.Slot.Status != "completed" || doc.Status != "missing" || len(doc.Files) != 0 {
		t.Fatalf("after removal: %+v", doc)
	}
	fails(distribution.ErrMediaNotFound, MediaRemove, copied.ID, "", all)
	kept, err := storage.Open(ctx, copied.StorageKey)
	must(t, err)
	_ = kept.Close()
	detail, err = change(MediaRestore, copied.ID, "", all)
	must(t, err)
	if doc = docOf(detail); len(doc.Files) != 1 || detail.Reviews[copied.ID].Status != "approved" {
		t.Fatalf("after undo: %+v %+v", doc, detail.Reviews)
	}
	fails(distribution.ErrMediaNotFound, MediaRestore, copied.ID, "", all)
	// Once another photo took the place, the removal cannot be undone.
	_, err = change(MediaRemove, copied.ID, "", all)
	must(t, err)
	_, err = change(MediaCopy, f.dokumenMedia, empty, all)
	must(t, err)
	fails(distribution.ErrMediaLimitReached, MediaRestore, copied.ID, "", all)
	var audited int
	must(t, pool.QueryRow(ctx, `SELECT count(*) FROM audit_logs WHERE resource_id=$1 AND action IN ('monitoring.media_removed','monitoring.media_restored')`, copied.ID).Scan(&audited))
	if audited != 3 {
		t.Fatalf("audited = %d, want 3", audited)
	}
}

// SK Profesi always follows the KTP, and the kartu tani comes before the KK.
func TestDocumentationOrder(t *testing.T) {
	pool := testPool(t)
	f := seed(t, pool)
	ctx := context.Background()
	_, err := pool.Exec(ctx, `UPDATE documentation_slots SET sort_order=0 WHERE distribution_slot_id=$1`, f.slotID)
	must(t, err)
	for i, code := range []string{"recipient_id_card", "family_card", "farmer_card_or_certificate", "profession_certificate"} {
		_, err := pool.Exec(ctx, `INSERT INTO documentation_slots(distribution_slot_id,slot_code,label_snapshot,stage,is_required,min_files,max_files,input_source,status,sort_order)
			VALUES($1,$2,$2,'dokumen',false,1,1,'both','missing',$3)`, f.slotID, code, 10*(i+1))
		must(t, err)
	}
	order := func() string {
		t.Helper()
		slot, err := distribution.NewRepository(pool).SearchSlot(ctx, f.scheduleID, "1", all)
		must(t, err)
		var codes []string
		for _, doc := range slot.Documentation {
			if doc.Code == "recipient_id_card" || doc.Code == "family_card" || doc.Code == "farmer_card_or_certificate" || doc.Code == "profession_certificate" {
				codes = append(codes, doc.Code)
			}
		}
		return strings.Join(codes, " ")
	}
	const want = "recipient_id_card profession_certificate farmer_card_or_certificate family_card"
	if got := order(); got != want {
		t.Fatalf("unanswered: %s", got)
	}
	_, err = pool.Exec(ctx, `INSERT INTO media_files(documentation_slot_id,storage_key,original_filename,mime_type,byte_size,checksum,source)
		SELECT id,gen_random_uuid(),'x.jpg','image/jpeg',1,repeat('a',64),'camera' FROM documentation_slots WHERE distribution_slot_id=$1 AND slot_code='profession_certificate'`, f.slotID)
	must(t, err)
	if got := order(); got != want {
		t.Fatalf("unanswered with SK Profesi: %s", got)
	}
	_, err = pool.Exec(ctx, `UPDATE distribution_slots SET ktp_farmer=true WHERE id=$1`, f.slotID)
	must(t, err)
	if got := order(); got != want {
		t.Fatalf("farmer: %s", got)
	}
	_, err = pool.Exec(ctx, `UPDATE distribution_slots SET ktp_farmer=false, ktp_occupation='Buruh' WHERE id=$1`, f.slotID)
	must(t, err)
	if got := order(); got != want {
		t.Fatalf("not a farmer: %s", got)
	}
}

// The central team moves a photo to another slot of the same recipient, and
// into a full slot it swaps two photos; the checks stay with the photos.
func TestCentralMovesAndSwapsPhotos(t *testing.T) {
	pool := testPool(t)
	f := seed(t, pool)
	other := seed(t, pool)
	ctx := context.Background()
	storage, err := media.NewLocalStorage(t.TempDir())
	must(t, err)
	repo := distribution.NewRepository(pool)
	service := NewService(pool, repo, nil).WithEditor(distribution.NewService(repo, storage, nil))
	admin := auth.Principal{UserID: f.admin}
	var empty, video, source, filled string
	insert := `INSERT INTO documentation_slots(distribution_slot_id,slot_code,label_snapshot,stage,is_required,min_files,max_files,input_source,status,media_kind)
		VALUES($1,$2,$3,'dokumen',true,1,1,'camera','missing',$4) RETURNING id::text`
	must(t, pool.QueryRow(ctx, insert, f.slotID, "kartu", "Kartu Tani", "image").Scan(&empty))
	must(t, pool.QueryRow(ctx, insert, f.slotID, "video", "Video", "video").Scan(&video))
	must(t, pool.QueryRow(ctx, `SELECT documentation_slot_id::text FROM media_files WHERE id::text=$1`, f.dokumenMedia).Scan(&source))
	must(t, pool.QueryRow(ctx, `SELECT documentation_slot_id::text FROM media_files WHERE id::text=$1`, f.mesinMedia).Scan(&filled))

	move := func(mediaID, target, swap string) (SlotDetail, error) {
		return service.ChangeMedia(ctx, admin, f.scheduleID, 1, MediaMove, MediaActionInput{MediaID: mediaID, DocumentationSlotID: target, SwapWithMediaID: swap}, all, auth.ClientMeta{})
	}
	fails := func(want error, mediaID, target, swap string) {
		t.Helper()
		if _, err := move(mediaID, target, swap); !errors.Is(err, want) {
			t.Fatalf("move err = %v, want %v", err, want)
		}
	}
	slotOf := func(mediaID string) string {
		t.Helper()
		var id string
		must(t, pool.QueryRow(ctx, `SELECT documentation_slot_id::text FROM media_files WHERE id::text=$1`, mediaID).Scan(&id))
		return id
	}
	statusOf := func(slotID string) string {
		t.Helper()
		var s string
		must(t, pool.QueryRow(ctx, `SELECT status FROM documentation_slots WHERE id::text=$1`, slotID).Scan(&s))
		return s
	}

	var otherSlot string
	must(t, pool.QueryRow(ctx, `SELECT documentation_slot_id::text FROM media_files WHERE id::text=$1`, other.dokumenMedia).Scan(&otherSlot))
	fails(distribution.ErrCopyOtherRecipient, f.dokumenMedia, otherSlot, "")
	fails(distribution.ErrMediaNotFound, other.dokumenMedia, empty, "")
	fails(distribution.ErrMediaNotFound, newUUID(t, pool), empty, "")
	fails(distribution.ErrCopySameSlot, f.dokumenMedia, source, "")
	fails(distribution.ErrMediaPolicyInvalid, f.dokumenMedia, video, "")
	fails(distribution.ErrMediaLimitReached, f.dokumenMedia, filled, "")
	fails(distribution.ErrMoveSwapNotInTarget, f.dokumenMedia, filled, f.dokumenMedia)

	_, err = service.Approve(ctx, admin, f.scheduleID, 1, ApproveInput{MediaIDs: []string{f.dokumenMedia}}, all, auth.ClientMeta{})
	must(t, err)
	detail, err := move(f.dokumenMedia, empty, "")
	must(t, err)
	if slotOf(f.dokumenMedia) != empty || statusOf(empty) != "complete" || statusOf(source) != "missing" {
		t.Fatalf("after move: in %s, target %s, source %s", slotOf(f.dokumenMedia), statusOf(empty), statusOf(source))
	}
	if detail.Reviews[f.dokumenMedia].Status != "approved" {
		t.Fatalf("the check must stay with the photo: %+v", detail.Reviews)
	}
	_, err = move(f.dokumenMedia, filled, f.mesinMedia)
	must(t, err)
	if slotOf(f.dokumenMedia) != filled || slotOf(f.mesinMedia) != empty || statusOf(filled) != "complete" || statusOf(empty) != "complete" {
		t.Fatalf("after swap: photo in %s, other in %s", slotOf(f.dokumenMedia), slotOf(f.mesinMedia))
	}
	var audited int
	must(t, pool.QueryRow(ctx, `SELECT count(*) FROM audit_logs WHERE resource_id=$1 AND action='monitoring.media_moved'`, f.dokumenMedia).Scan(&audited))
	if audited != 2 {
		t.Fatalf("audited = %d, want 2", audited)
	}
}
