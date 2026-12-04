package distribution

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"konkit/internal/audit"
	"konkit/internal/auth"
	"konkit/internal/media"
	"konkit/internal/programs"

	"github.com/jackc/pgx/v5"
)

// The central team completes a recipient's photos itself: it copies a photo
// to another documentation slot of the same recipient and removes a photo,
// also once the distribution is completed. A removed photo keeps its file,
// like a replaced one, so the removal can be undone.

var (
	// ErrCopySameSlot: the photo is already in that documentation slot.
	ErrCopySameSlot = errors.New("the photo is already in this documentation slot")
	// ErrCopyOtherRecipient: photos are copied within one recipient only.
	ErrCopyOtherRecipient = errors.New("photos can only be copied within the same recipient")
)

// centralMediaRepository is what the copy and removal need from the database.
type centralMediaRepository interface {
	DocumentationOwner(ctx context.Context, documentationSlotID string) (string, error)
	RemoveMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID string, meta auth.ClientMeta) error
	UndoRemoveMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID string, meta auth.ClientMeta) error
}

// CopyMedia copies a photo of the distribution slot to another of its
// documentation slots. The copy is a file of its own and keeps the time and
// place of the original; it is checked separately.
func (s *Service) CopyMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID, documentationSlotID string, meta auth.ClientMeta, scope auth.RegencyScope) (MediaFile, error) {
	repository, ok := s.mediaRepository.(centralMediaRepository)
	if s.storage == nil || !ok {
		return MediaFile{}, ErrMediaUnavailable
	}
	mediaID, documentationSlotID = strings.TrimSpace(mediaID), strings.TrimSpace(documentationSlotID)
	owner, err := repository.DocumentationOwner(ctx, documentationSlotID)
	if err != nil {
		return MediaFile{}, err
	}
	if owner != distributionSlotID {
		return MediaFile{}, ErrCopyOtherRecipient
	}
	source, err := s.mediaRepository.GetMedia(ctx, mediaID, scope)
	if err != nil {
		return MediaFile{}, err
	}
	if owner, err = repository.DocumentationOwner(ctx, source.SlotID); err != nil {
		return MediaFile{}, err
	}
	if owner != distributionSlotID {
		return MediaFile{}, ErrCopyOtherRecipient
	}
	target, err := s.mediaRepository.GetMediaSlot(ctx, documentationSlotID, scope)
	if err != nil {
		return MediaFile{}, err
	}
	if source.SlotID == target.ID {
		return MediaFile{}, ErrCopySameSlot
	}
	if target.AcceptedFiles >= target.MaxFiles {
		return MediaFile{}, ErrMediaLimitReached
	}
	kind := media.KindImage
	if strings.HasPrefix(source.MimeType, "video/") {
		kind = media.KindVideo
	}
	if !media.PolicyAllows(target.MediaKind, kind) {
		return MediaFile{}, ErrMediaPolicyInvalid
	}
	folderPath, storageState, err := mediaFolder(target)
	if err != nil {
		return MediaFile{}, err
	}
	key, err := newStorageKey()
	if err != nil {
		return MediaFile{}, err
	}
	reader, err := s.storage.Open(ctx, source.StorageKey)
	if err != nil {
		return MediaFile{}, fmt.Errorf("open photo to copy: %w", err)
	}
	defer func() { _ = reader.Close() }()
	filename := formatDistributionMediaFilename(target.Label, source.MimeType, target.AcceptedFiles+1, target.MaxFiles)
	storageKey, size, checksum, err := media.PutNamed(ctx, s.storage, key, filename, folderPath, reader)
	if err != nil {
		return MediaFile{}, err
	}
	stored, err := s.mediaRepository.SaveMedia(ctx, actor, MediaFileInput{
		SlotID: target.ID, StorageKey: storageKey, OriginalFilename: filename, MimeType: source.MimeType, Checksum: checksum,
		Source: source.Source, ByteSize: size, StorageState: storageState, CapturedAt: source.CapturedAt,
		Latitude: source.Latitude, Longitude: source.Longitude, CopiedFrom: source.ID, MaxFiles: target.MaxFiles,
	}, meta)
	if err != nil {
		_ = s.storage.Delete(context.Background(), storageKey)
		return MediaFile{}, err
	}
	stored.ContentURL = MediaContentURL(stored.ID, stored.ContentVersion)
	return stored, nil
}

// RemoveMedia removes a photo of the distribution slot; UndoRemoveMedia puts it back.
func (s *Service) RemoveMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID string, meta auth.ClientMeta) error {
	repository, ok := s.mediaRepository.(centralMediaRepository)
	if !ok {
		return ErrMediaUnavailable
	}
	return repository.RemoveMedia(ctx, actor, distributionSlotID, strings.TrimSpace(mediaID), meta)
}

// UndoRemoveMedia puts a photo removed with RemoveMedia back in its slot.
func (s *Service) UndoRemoveMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID string, meta auth.ClientMeta) error {
	repository, ok := s.mediaRepository.(centralMediaRepository)
	if !ok {
		return ErrMediaUnavailable
	}
	return repository.UndoRemoveMedia(ctx, actor, distributionSlotID, strings.TrimSpace(mediaID), meta)
}

// mediaFolder is where a new file of the slot goes: the final folder once the
// date and the recipient are known, else the staging folder.
func mediaFolder(slot MediaSlot) ([]string, string, error) {
	if strings.TrimSpace(slot.ZoneName) == "" {
		return nil, "", programs.ErrZoneNotConfigured
	}
	basePath, err := media.BuildFolderPath(media.FolderPathInput{
		ProgramType: slot.ProgramType, ZoneName: slot.ZoneName, RegencyName: slot.RegencyName,
		Category: media.FolderPhotos,
	})
	if err != nil {
		return nil, "", err
	}
	if slot.DistributionDate == nil || !slot.HasRecipient {
		path, err := media.BuildDistributionStagingPath(basePath, slot.ScheduleID, slot.SlotNumber)
		return path, "staging", err
	}
	date, err := time.Parse("2006-01-02", *slot.DistributionDate)
	if err != nil {
		return nil, "", ErrDistributionDateRequired
	}
	path, err := media.BuildDistributionFinalPath(basePath, date, slot.SlotNumber)
	return path, "final", err
}

// DocumentationOwner is the distribution slot a documentation slot belongs to.
func (r *Repository) DocumentationOwner(ctx context.Context, documentationSlotID string) (string, error) {
	var id string
	err := r.pool.QueryRow(ctx, `SELECT distribution_slot_id::text FROM documentation_slots WHERE id::text = $1`, documentationSlotID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrMediaNotFound
	}
	if err != nil {
		return "", fmt.Errorf("find documentation slot owner: %w", err)
	}
	return id, nil
}

type lockedMedia struct {
	slotID, storageState string
	maxFiles, accepted   int
}

// lockSlotMedia locks a file of the distribution slot, its documentation slot
// first so that copies and removals count the files one after the other.
func lockSlotMedia(ctx context.Context, tx pgx.Tx, distributionSlotID, mediaID, status string) (lockedMedia, error) {
	var out lockedMedia
	err := tx.QueryRow(ctx, `
		SELECT d.id::text, d.max_files FROM documentation_slots d
		WHERE d.distribution_slot_id = $1::uuid
			AND d.id = (SELECT documentation_slot_id FROM media_files WHERE id::text = $2)
		FOR UPDATE OF d`, distributionSlotID, mediaID).Scan(&out.slotID, &out.maxFiles)
	if err == nil {
		err = tx.QueryRow(ctx, `SELECT storage_state FROM media_files WHERE id::text = $1 AND status = $2 FOR UPDATE`, mediaID, status).Scan(&out.storageState)
	}
	if err == nil {
		err = tx.QueryRow(ctx, `SELECT count(*) FROM media_files WHERE documentation_slot_id = $1 AND status = 'accepted'`, out.slotID).Scan(&out.accepted)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return out, ErrMediaNotFound
	}
	if err != nil {
		return out, fmt.Errorf("lock photo: %w", err)
	}
	return out, nil
}

func recordCentralMedia(ctx context.Context, tx pgx.Tx, actor auth.Principal, action, distributionSlotID, slotID, mediaID string, meta auth.ClientMeta) error {
	return audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: action, ResourceType: "media_file", ResourceID: mediaID,
		Metadata: map[string]any{"slot_id": slotID, "distribution_slot_id": distributionSlotID}, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent})
}

// RemoveMedia takes a photo out of its slot and keeps the stored file.
func (r *Repository) RemoveMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID string, meta auth.ClientMeta) error {
	return pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		locked, err := lockSlotMedia(ctx, tx, distributionSlotID, mediaID, "accepted")
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE media_files SET status = 'deleted', updated_at = now() WHERE id::text = $1`, mediaID); err != nil {
			return fmt.Errorf("remove photo: %w", err)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM distribution_media_move_jobs WHERE media_file_id::text = $1`, mediaID); err != nil {
			return fmt.Errorf("remove photo move: %w", err)
		}
		if err := updateSlotStatus(ctx, tx, locked.slotID); err != nil {
			return err
		}
		return recordCentralMedia(ctx, tx, actor, "monitoring.media_removed", distributionSlotID, locked.slotID, mediaID, meta)
	})
}

// UndoRemoveMedia puts a photo taken out by RemoveMedia back. A photo the
// field deleted, or one that was replaced, is not brought back.
func (r *Repository) UndoRemoveMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID string, meta auth.ClientMeta) error {
	return pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		locked, err := lockSlotMedia(ctx, tx, distributionSlotID, mediaID, "deleted")
		if err != nil {
			return err
		}
		// The last change of the photo must be the removal made here.
		var last string
		if err := tx.QueryRow(ctx, `SELECT COALESCE((SELECT action FROM audit_logs
			WHERE resource_type = 'media_file' AND resource_id = $1
				AND action IN ('monitoring.media_removed', 'monitoring.media_restored', 'documentation.media_deleted')
			ORDER BY created_at DESC LIMIT 1), '')`, mediaID).Scan(&last); err != nil {
			return fmt.Errorf("find photo removal: %w", err)
		}
		if last != "monitoring.media_removed" {
			return ErrMediaNotFound
		}
		if locked.accepted >= locked.maxFiles {
			return ErrMediaLimitReached
		}
		if _, err := tx.Exec(ctx, `UPDATE media_files SET status = 'accepted', updated_at = now() WHERE id::text = $1`, mediaID); err != nil {
			return fmt.Errorf("put photo back: %w", err)
		}
		if locked.storageState != "final" {
			if err := r.queueMediaMove(ctx, tx, distributionSlotID, mediaID); err != nil {
				return err
			}
		}
		if err := updateSlotStatus(ctx, tx, locked.slotID); err != nil {
			return err
		}
		return recordCentralMedia(ctx, tx, actor, "monitoring.media_restored", distributionSlotID, locked.slotID, mediaID, meta)
	})
}

// ErrMoveSwapNotInTarget: the photo to trade places with is not in the
// documentation slot the photo goes to.
var ErrMoveSwapNotInTarget = errors.New("the photo to swap with is not in the target documentation slot")

// MoveMedia moves a photo of the distribution slot to another of its
// documentation slots. Into a full slot it trades places with SwapWithMediaID,
// a photo of that slot. The files and their checks stay with the photos.
func (s *Service) MoveMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID, documentationSlotID, swapWithMediaID string, meta auth.ClientMeta) error {
	repository, ok := s.mediaRepository.(mediaMover)
	if !ok {
		return ErrMediaUnavailable
	}
	return repository.MoveMedia(ctx, actor, distributionSlotID, strings.TrimSpace(mediaID), strings.TrimSpace(documentationSlotID), strings.TrimSpace(swapWithMediaID), meta)
}

type mediaMover interface {
	MoveMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID, documentationSlotID, swapWithMediaID string, meta auth.ClientMeta) error
}

type movableSlot struct {
	id, mediaKind      string
	maxFiles, accepted int
}

// MoveMedia moves (or swaps) photos between two documentation slots of one
// distribution slot. Both documentation slots are locked in id order so two
// moves in opposite directions cannot block each other.
func (r *Repository) MoveMedia(ctx context.Context, actor auth.Principal, distributionSlotID, mediaID, documentationSlotID, swapWithMediaID string, meta auth.ClientMeta) error {
	return pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		var sourceID, mime string
		err := tx.QueryRow(ctx, `SELECT m.documentation_slot_id::text, m.mime_type FROM media_files m JOIN documentation_slots d ON d.id = m.documentation_slot_id
			WHERE m.id::text = $1 AND m.status = 'accepted' AND d.distribution_slot_id = $2::uuid`, mediaID, distributionSlotID).Scan(&sourceID, &mime)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrMediaNotFound
		}
		if err != nil {
			return fmt.Errorf("find photo to move: %w", err)
		}
		var owner string
		err = tx.QueryRow(ctx, `SELECT distribution_slot_id::text FROM documentation_slots WHERE id::text = $1`, documentationSlotID).Scan(&owner)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrMediaNotFound
		}
		if err != nil {
			return fmt.Errorf("find target slot: %w", err)
		}
		if owner != distributionSlotID {
			return ErrCopyOtherRecipient
		}
		if sourceID == documentationSlotID {
			return ErrCopySameSlot
		}
		slots := map[string]*movableSlot{}
		rows, err := tx.Query(ctx, `SELECT d.id::text, d.media_kind, d.max_files,
				(SELECT count(*) FROM media_files m WHERE m.documentation_slot_id = d.id AND m.status = 'accepted')
			FROM documentation_slots d WHERE d.id::text = ANY($1) ORDER BY d.id FOR UPDATE OF d`, []string{sourceID, documentationSlotID})
		if err != nil {
			return fmt.Errorf("lock documentation slots: %w", err)
		}
		for rows.Next() {
			var sl movableSlot
			if err := rows.Scan(&sl.id, &sl.mediaKind, &sl.maxFiles, &sl.accepted); err != nil {
				rows.Close()
				return fmt.Errorf("scan documentation slot: %w", err)
			}
			slots[sl.id] = &sl
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return fmt.Errorf("lock documentation slots: %w", err)
		}
		source, target := slots[sourceID], slots[documentationSlotID]
		if source == nil || target == nil {
			return ErrMediaNotFound
		}
		kindOf := func(mime string) media.Kind {
			if strings.HasPrefix(mime, "video/") {
				return media.KindVideo
			}
			return media.KindImage
		}
		if !media.PolicyAllows(target.mediaKind, kindOf(mime)) {
			return ErrMediaPolicyInvalid
		}
		if swapWithMediaID == "" {
			if target.accepted >= target.maxFiles {
				return ErrMediaLimitReached
			}
		} else {
			var swapMime string
			err := tx.QueryRow(ctx, `SELECT mime_type FROM media_files WHERE id::text = $1 AND status = 'accepted' AND documentation_slot_id::text = $2 FOR UPDATE`,
				swapWithMediaID, documentationSlotID).Scan(&swapMime)
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrMoveSwapNotInTarget
			}
			if err != nil {
				return fmt.Errorf("find photo to swap: %w", err)
			}
			if !media.PolicyAllows(source.mediaKind, kindOf(swapMime)) {
				return ErrMediaPolicyInvalid
			}
			if _, err := tx.Exec(ctx, `UPDATE media_files SET documentation_slot_id = $2::uuid, updated_at = now() WHERE id::text = $1`, swapWithMediaID, sourceID); err != nil {
				return fmt.Errorf("swap photo: %w", err)
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE media_files SET documentation_slot_id = $2::uuid, updated_at = now() WHERE id::text = $1`, mediaID, documentationSlotID); err != nil {
			return fmt.Errorf("move photo: %w", err)
		}
		for _, id := range []string{sourceID, documentationSlotID} {
			if err := updateSlotStatus(ctx, tx, id); err != nil {
				return err
			}
		}
		return audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: "monitoring.media_moved", ResourceType: "media_file", ResourceID: mediaID,
			Metadata:  map[string]any{"from_slot_id": sourceID, "to_slot_id": documentationSlotID, "swap_with_media_id": swapWithMediaID, "distribution_slot_id": distributionSlotID},
			IPAddress: meta.IPAddress, UserAgent: meta.UserAgent})
	})
}
