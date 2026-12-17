package bast

import (
	"context"
	"errors"
	"fmt"
	"log"
	"regexp"
	"strings"

	"konkit/internal/audit"
	"konkit/internal/auth"
	"konkit/internal/media"

	"github.com/jackc/pgx/v5"
)

// Moving a BA to another date. The date on a signed paper is the true date;
// a BA finalized on the wrong date is moved with its signed scan and made
// final again on the right date. DP3, Rekap Harian and BA Perorangan follow
// the distribution date of their recipients and cannot be moved.

// ErrDateTaken: the target date already has this BA; delete that one first.
var ErrDateTaken = errors.New("target date already has this document")

// datedByDistribution are BA whose date is the distribution date.
var datedByDistribution = map[string]bool{"dp3": true, "rekap-harian": true, "ba-perorangan": true}

// MovePrepare readies the data of a BA on the target date before its content
// code is computed there (Gas LPG: the receipt input moves with it).
type MovePrepare func(ctx context.Context, actor auth.Principal, scheduleID, from, to string, scope auth.RegencyScope) error

type fullScanMover interface {
	MoveFullScan(ctx context.Context, actor auth.Principal, scheduleID, documentKey, from, to, code string, scope auth.RegencyScope, meta auth.ClientMeta) error
}

// SetMover enables moving dates: finalize makes the BA final on the target
// date, prepare (per document) readies its data there first.
func (s *FullScanService) SetMover(finalize ScanFinalizer, prepare map[string]MovePrepare) {
	s.moveFinalize, s.movePrepare = finalize, prepare
}

// MoveResult: the BA is on the new date; Finalized false when making it
// final there failed (FinalError says why; it can be finalized by hand).
type MoveResult struct {
	Date       string `json:"date"`
	Finalized  bool   `json:"finalized"`
	FinalError string `json:"final_error,omitempty"`
}

// Move puts the BA of one date (its signed scan and its final) on another
// date and finalizes it there. The versions on the old date are retired and
// their files deleted.
func (s *FullScanService) Move(ctx context.Context, actor auth.Principal, documentKey, scheduleID, from, to string, scope auth.RegencyScope, meta auth.ClientMeta) (MoveResult, error) {
	err := s.move(ctx, actor, documentKey, scheduleID, from, to, scope, meta)
	var final *moveFinalError
	switch {
	case errors.As(err, &final):
		return MoveResult{Date: strings.TrimSpace(to), FinalError: final.Error()}, nil
	case err != nil:
		return MoveResult{}, err
	}
	return MoveResult{Date: strings.TrimSpace(to), Finalized: true}, nil
}

// moveFinalError: the move is done, only finalizing on the new date failed.
type moveFinalError struct{ err error }

func (e *moveFinalError) Error() string { return e.err.Error() }

func (s *FullScanService) move(ctx context.Context, actor auth.Principal, documentKey, scheduleID, from, to string, scope auth.RegencyScope, meta auth.ClientMeta) error {
	document, ok := s.document(documentKey)
	scheduleID, from, to = strings.TrimSpace(scheduleID), strings.TrimSpace(from), strings.TrimSpace(to)
	if !ok || datedByDistribution[documentKey] || !validWetInput(scheduleID, from) || !validWetInput(scheduleID, to) || from == to {
		return ErrInvalidInput
	}
	mover, ok := s.repository.(fullScanMover)
	if !ok || s.moveFinalize == nil {
		return ErrInvalidInput
	}
	key, err := s.scanKey(ctx, documentKey, scheduleID, scope)
	if err != nil {
		return err
	}
	meta0, err := s.repository.GetFullScan(ctx, scheduleID, key, from, scope)
	if err != nil {
		return err
	}
	if meta0 == nil {
		// A final without its signed scan (made before scans were required):
		// the final itself moves, its PDF renamed in the folder.
		finals, ok := s.repository.(aggregateMover)
		if !ok {
			return ErrNotFound
		}
		return finals.MoveAggregates(ctx, actor, scheduleID, key, from, to, scope, meta)
	}
	if prepare := s.movePrepare[documentKey]; prepare != nil {
		if err := prepare(ctx, actor, scheduleID, from, to, scope); err != nil {
			return err
		}
	}
	code, err := document.Code(ctx, scheduleID, to, scope)
	if err != nil {
		return err
	}
	if err := mover.MoveFullScan(ctx, actor, scheduleID, key, from, to, code, scope, meta); err != nil {
		return err
	}
	if err := s.moveFinalize(ctx, actor, scheduleID, key, to); err != nil {
		return &moveFinalError{err: err}
	}
	return nil
}

// MoveFullScan moves the signed scan of one date (and its pages) to another
// date with the content code of that date, and retires the finals of the old
// date. The files of those finals are deleted.
func (r *Repository) MoveFullScan(ctx context.Context, actor auth.Principal, scheduleID, documentKey, from, to, code string, scope auth.RegencyScope, meta auth.ClientMeta) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin move full scan: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := lockSchedule(ctx, tx, scheduleID, scope); err != nil {
		return err
	}
	exact, prefix := scanAggregateTypes(documentKey)
	var taken bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM bast_full_scans WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date)
		OR EXISTS (SELECT 1 FROM bast_aggregate_documents WHERE schedule_id::text=$1 AND document_date=$3::date AND status='active'
			AND (document_type=$4 OR ($5 <> '' AND document_type LIKE $5 || '%')))`, scheduleID, documentKey, to, exact, prefix).Scan(&taken); err != nil {
		return fmt.Errorf("check move target: %w", err)
	}
	if taken {
		return ErrDateTaken
	}
	tag, err := tx.Exec(ctx, `INSERT INTO bast_full_scans(schedule_id, document_key, document_date, content_code, page_count, pdf, byte_size, uploaded_by, uploaded_at, storage_key, pages_indexed)
		SELECT schedule_id, document_key, $4::date, $5, page_count, pdf, byte_size, uploaded_by, uploaded_at, storage_key, pages_indexed
		FROM bast_full_scans WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date`, scheduleID, documentKey, from, to, code)
	if err != nil {
		return fmt.Errorf("copy full scan: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	if _, err := tx.Exec(ctx, `UPDATE bast_full_scan_pages SET document_date=$4::date WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date`, scheduleID, documentKey, from, to); err != nil {
		return fmt.Errorf("move full scan pages: %w", err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM bast_full_scans WHERE schedule_id::text=$1 AND document_key=$2 AND document_date=$3::date`, scheduleID, documentKey, from); err != nil {
		return fmt.Errorf("remove moved full scan: %w", err)
	}
	var stored []string
	if exact != "" || prefix != "" {
		rows, err := tx.Query(ctx, `UPDATE bast_aggregate_documents SET status='superseded', updated_at=now()
			WHERE schedule_id::text=$1 AND document_date=$2::date AND status IN ('active','stale')
			AND (document_type=$3 OR ($4 <> '' AND document_type LIKE $4 || '%'))
			RETURNING COALESCE(storage_key,'')`, scheduleID, from, exact, prefix)
		if err != nil {
			return fmt.Errorf("retire finals of old date: %w", err)
		}
		if stored, err = pgx.CollectRows(rows, pgx.RowTo[string]); err != nil {
			return fmt.Errorf("retire finals of old date: %w", err)
		}
	}
	if err := audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: "bast.document_date_moved", ResourceType: "bast_full_scan", ResourceID: scheduleID, Metadata: map[string]any{"document_key": documentKey, "from": from, "to": to, "finals_retired": len(stored)}, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	r.deleteStored(ctx, stored)
	return nil
}

type aggregateMover interface {
	MoveAggregates(ctx context.Context, actor auth.Principal, scheduleID, documentKey, from, to string, scope auth.RegencyScope, meta auth.ClientMeta) error
}

// aggregateFolder: the BA subfolder of each final, to rename its PDF.
func aggregateFolder(documentType string) string {
	switch {
	case documentType == "dp3":
		return dp3Folder
	case documentType == "daily_recap":
		return dailyRecapFolder
	case strings.HasPrefix(documentType, "closing_titik_serah"):
		return closingFolder
	case documentType == "closing_kabupaten":
		return closingKabupatenFolder
	case documentType == AggregateDocumentServisBerkala:
		return servisBerkalaFolder
	case documentType == "tkdn":
		return tkdnFolder
	case strings.HasPrefix(documentType, "pemeriksaan"):
		return pemeriksaanFolder
	case documentType == AggregateDocumentGasElpiji:
		return gasElpijiFolder
	}
	return ""
}

var versionSuffix = regexp.MustCompile(` - V\d+(\.pdf)$`)

// MoveAggregates moves the active finals of a BA without a signed scan to
// another date: they take the next version there, their file name gets the
// new date, and their stale versions on the old date are retired.
func (r *Repository) MoveAggregates(ctx context.Context, actor auth.Principal, scheduleID, documentKey, from, to string, scope auth.RegencyScope, meta auth.ClientMeta) error {
	exact, prefix := scanAggregateTypes(documentKey)
	if exact == "" && prefix == "" {
		return ErrNotFound
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin move finals: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := lockSchedule(ctx, tx, scheduleID, scope); err != nil {
		return err
	}
	match := `schedule_id::text=$1 AND document_date=$2::date AND (document_type=$3 OR ($4 <> '' AND document_type LIKE $4 || '%'))`
	var taken bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM bast_aggregate_documents WHERE status='active' AND `+match+`)`, scheduleID, to, exact, prefix).Scan(&taken); err != nil {
		return fmt.Errorf("check move target: %w", err)
	}
	if taken {
		return ErrDateTaken
	}
	type final struct{ id, documentType, filename, storageKey string }
	rows, err := tx.Query(ctx, `SELECT id::text, document_type, filename, COALESCE(storage_key,'') FROM bast_aggregate_documents WHERE status='active' AND `+match, scheduleID, from, exact, prefix)
	if err != nil {
		return fmt.Errorf("list finals to move: %w", err)
	}
	finals, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (final, error) {
		var f final
		return f, row.Scan(&f.id, &f.documentType, &f.filename, &f.storageKey)
	})
	if err != nil {
		return fmt.Errorf("list finals to move: %w", err)
	}
	if len(finals) == 0 {
		return ErrNotFound
	}
	type rename struct{ key, folder, name string }
	var renames []rename
	for _, f := range finals {
		var version int
		if err := tx.QueryRow(ctx, `SELECT COALESCE(max(version),0)+1 FROM bast_aggregate_documents WHERE schedule_id::text=$1 AND document_type=$2 AND document_date=$3::date`, scheduleID, f.documentType, to).Scan(&version); err != nil {
			return fmt.Errorf("next version on new date: %w", err)
		}
		name := versionSuffix.ReplaceAllString(strings.ReplaceAll(f.filename, from, to), fmt.Sprintf(" - V%d$1", version))
		if _, err := tx.Exec(ctx, `UPDATE bast_aggregate_documents SET document_date=$2::date, version=$3, filename=$4, updated_at=now(),
			snapshot_json = CASE WHEN snapshot_json ? 'document_date' THEN jsonb_set(snapshot_json, '{document_date}', to_jsonb($2::text)) ELSE snapshot_json END
			WHERE id::text=$1`, f.id, to, version, name); err != nil {
			return fmt.Errorf("move final: %w", err)
		}
		if f.storageKey != "" && name != f.filename {
			renames = append(renames, rename{f.storageKey, aggregateFolder(f.documentType), name})
		}
	}
	staleRows, err := tx.Query(ctx, `UPDATE bast_aggregate_documents SET status='superseded', updated_at=now() WHERE status='stale' AND `+match+` RETURNING COALESCE(storage_key,'')`, scheduleID, from, exact, prefix)
	if err != nil {
		return fmt.Errorf("retire stale finals: %w", err)
	}
	stale, err := pgx.CollectRows(staleRows, pgx.RowTo[string])
	if err != nil {
		return fmt.Errorf("retire stale finals: %w", err)
	}
	if exact == AggregateDocumentGasElpiji {
		if _, err := tx.Exec(ctx, `UPDATE bast_aggregate_documents SET status='stale', updated_at=now() WHERE schedule_id::text=$1 AND document_type=$2 AND status='active'`, scheduleID, AggregateDocumentGasElpijiMerged); err != nil {
			return fmt.Errorf("mark merged gas stale: %w", err)
		}
	}
	if err := audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: "bast.document_date_moved", ResourceType: "bast_aggregate_document", ResourceID: scheduleID, Metadata: map[string]any{"document_key": documentKey, "from": from, "to": to, "finals_moved": len(finals)}, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	r.deleteStored(ctx, stale)
	// The name in the folder carries the date; a failed rename leaves the
	// record right and only the old name in the folder.
	if movable, ok := r.storage.(media.MovableStorage); ok {
		for _, item := range renames {
			folder := r.baFolder(ctx, scheduleID, item.folder)
			if err := movable.Move(ctx, item.key, folder, item.name); err != nil {
				log.Printf("move_final_rename key=%s err=%v", item.key, err)
			}
		}
	}
	return nil
}

// MoveInput puts the receipt input of one date on another date as a draft,
// so the BA there renders (and is finalized) with the same input.
func (s *GasElpijiService) MoveInput(ctx context.Context, actor auth.Principal, scheduleID, from, to string, scope auth.RegencyScope) error {
	input, err := s.moveInput(ctx, scheduleID, from, to, scope)
	if err != nil {
		return err
	}
	input.DocumentDate = to
	// Refuse before anything moves: a later edit of the input changes the
	// content code, and the signed scan would no longer match it.
	if _, _, err := s.snapshot(ctx, input, true, scope); err != nil {
		return err
	}
	if err := s.SaveDraft(ctx, actor, input, scope); err != nil {
		return err
	}
	return s.repository.DeleteGasElpijiDraft(ctx, scheduleID, from)
}

// moveInput picks the input for the target date: that of the old date, else
// the one already typed on the target date (the scan was uploaded on a wrong
// date, the input on the right one).
func (s *GasElpijiService) moveInput(ctx context.Context, scheduleID, from, to string, scope auth.RegencyScope) (GasElpijiInput, error) {
	input, err := s.savedInput(ctx, scheduleID, from, scope)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return GasElpijiInput{}, err
	}
	if err == nil && input.complete() {
		return input, nil
	}
	target, targetErr := s.savedInput(ctx, scheduleID, to, scope)
	switch {
	case targetErr == nil:
		return target, nil
	case !errors.Is(targetErr, ErrNotFound):
		return GasElpijiInput{}, targetErr
	case err != nil:
		return GasElpijiInput{}, ErrGasElpijiInputMissing
	}
	return input, nil
}
