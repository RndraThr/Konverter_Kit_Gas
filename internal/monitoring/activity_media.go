package monitoring

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"konkit/internal/audit"
	"konkit/internal/auth"

	"github.com/jackc/pgx/v5"
)

// ActivityMediaInput names a file of an activity album.
type ActivityMediaInput struct {
	ActivityRef
	MediaID string `json:"media_id"`
}

const (
	activityMediaRemoved  = "monitoring.activity_media_removed"
	activityMediaRestored = "monitoring.activity_media_restored"
)

// RemoveActivityMedia takes a file out of its album; RestoreActivityMedia puts
// it back. The stored file is kept. Copies of distribution photos follow the
// distribution and are not removed here.
func (s *Service) RemoveActivityMedia(ctx context.Context, actor auth.Principal, input ActivityMediaInput, scope auth.RegencyScope, meta auth.ClientMeta) (ActivityAlbum, error) {
	return s.setActivityMedia(ctx, actor, input, scope, meta, "active", "deleted", activityMediaRemoved)
}

// RestoreActivityMedia undoes RemoveActivityMedia, but never brings back a file
// the field deleted: its stored file is gone.
func (s *Service) RestoreActivityMedia(ctx context.Context, actor auth.Principal, input ActivityMediaInput, scope auth.RegencyScope, meta auth.ClientMeta) (ActivityAlbum, error) {
	return s.setActivityMedia(ctx, actor, input, scope, meta, "deleted", "active", activityMediaRestored)
}

func (s *Service) setActivityMedia(ctx context.Context, actor auth.Principal, input ActivityMediaInput, scope auth.RegencyScope, meta auth.ClientMeta, from, to, action string) (ActivityAlbum, error) {
	m, err := activityAlbumOf(ctx, s.pool, input.ActivityRef, scope)
	if err != nil {
		return ActivityAlbum{}, err
	}
	id := strings.TrimSpace(input.MediaID)
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var locked string
		err := tx.QueryRow(ctx, `SELECT id::text FROM activity_media
			WHERE id::text = $1 AND program_id::text = $2 AND regency_id::text = $3 AND activity_type = $4 AND status = $5 AND source <> 'distribution'
			FOR UPDATE`, id, m.programID, m.regencyID, input.ActivityType, from).Scan(&locked)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrActivityFlagUnknown
		}
		if err != nil {
			return fmt.Errorf("lock activity file: %w", err)
		}
		if action == activityMediaRestored {
			var last string
			if err := tx.QueryRow(ctx, `SELECT COALESCE((SELECT action FROM audit_logs WHERE resource_type = 'activity_media' AND resource_id = $1
				AND action IN ('activity_media.deleted', $2, $3) ORDER BY created_at DESC LIMIT 1), '')`, id, activityMediaRemoved, activityMediaRestored).Scan(&last); err != nil {
				return fmt.Errorf("find activity file removal: %w", err)
			}
			if last != activityMediaRemoved {
				return ErrActivityFlagUnknown
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE activity_media SET status = $2, updated_at = now() WHERE id::text = $1`, id, to); err != nil {
			return fmt.Errorf("change activity file: %w", err)
		}
		return audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: action, ResourceType: "activity_media", ResourceID: id,
			Metadata: map[string]any{"schedule_id": m.scheduleID, "activity_type": input.ActivityType}, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent})
	})
	if err != nil {
		return ActivityAlbum{}, err
	}
	return s.ActivityAlbum(ctx, input.ActivityRef, scope)
}
