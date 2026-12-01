package monitoring

import (
	"context"
	"errors"
	"strings"
	"testing"

	"konkit/internal/auth"
	"konkit/internal/distribution"
)

func TestActivityMediaRemoval(t *testing.T) {
	pool := testPool(t)
	f := seed(t, pool)
	ctx := context.Background()
	service := NewService(pool, distribution.NewRepository(pool), nil)
	admin := auth.Principal{UserID: f.admin}
	file := func(activityType, source string) string {
		var id string
		must(t, pool.QueryRow(ctx, `INSERT INTO activity_media(program_id,regency_id,activity_type,storage_key,display_name,original_filename,media_type,mime_type,byte_size,checksum,source,uploaded_by)
			VALUES($1,$2,$3,gen_random_uuid()::text,'foto','foto.jpg','image','image/jpeg',1024,$4,$5,$6) RETURNING id::text`,
			f.programID, f.regencyID, activityType, strings.Repeat("b", 64), source, f.field).Scan(&id))
		return id
	}
	first, second := file("rakor", "camera"), file("rakor", "camera")
	copied := file("training_100", "distribution")
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM activity_media WHERE regency_id = $1`, f.regencyID)
	})
	rakor := ActivityRef{ScheduleID: f.scheduleID, ActivityType: "rakor"}
	training := ActivityRef{ScheduleID: f.scheduleID, ActivityType: "training_100"}
	remove := func(ref ActivityRef, id string, scope auth.RegencyScope) (ActivityAlbum, error) {
		return service.RemoveActivityMedia(ctx, admin, ActivityMediaInput{ActivityRef: ref, MediaID: id}, scope, auth.ClientMeta{})
	}
	restore := func(id string) (ActivityAlbum, error) {
		return service.RestoreActivityMedia(ctx, admin, ActivityMediaInput{ActivityRef: rakor, MediaID: id}, all, auth.ClientMeta{})
	}
	refused := func(want, err error) {
		t.Helper()
		if !errors.Is(err, want) {
			t.Fatalf("err = %v, want %v", err, want)
		}
	}
	_, err := service.ApproveActivity(ctx, admin, ActivityApproveInput{ActivityRef: rakor, MediaIDs: []string{first}}, all, auth.ClientMeta{})
	must(t, err)
	// Another kabupaten, another album, a copy of a distribution photo.
	_, err = remove(rakor, first, auth.RegencyScope{RegencyIDs: []string{"00000000-0000-0000-0000-000000000000"}})
	refused(ErrScheduleNotFound, err)
	_, err = remove(training, first, all)
	refused(ErrActivityFlagUnknown, err)
	_, err = remove(training, copied, all)
	refused(ErrActivityFlagUnknown, err)
	_, err = restore(first)
	refused(ErrActivityFlagUnknown, err)

	album, err := remove(rakor, first, all)
	must(t, err)
	if len(album.Photos) != 1 || album.Photos[0].ID != second {
		t.Fatalf("after removal: %+v", album.Photos)
	}
	_, err = remove(rakor, first, all)
	refused(ErrActivityFlagUnknown, err)
	// Put back with its check.
	album, err = restore(first)
	must(t, err)
	approved := 0
	for _, p := range album.Photos {
		if p.ID == first && p.Review != nil && p.Review.Status == "approved" {
			approved++
		}
	}
	if len(album.Photos) != 2 || approved != 1 {
		t.Fatalf("after undo: %+v", album.Photos)
	}
	// A file the field deleted has no stored file any more.
	_, err = pool.Exec(ctx, `UPDATE activity_media SET status='deleted' WHERE id=$1`, second)
	must(t, err)
	_, err = pool.Exec(ctx, `INSERT INTO audit_logs(actor_user_id,action,resource_type,resource_id) VALUES($1,'activity_media.deleted','activity_media',$2)`, f.field, second)
	must(t, err)
	_, err = restore(second)
	refused(ErrActivityFlagUnknown, err)
}
