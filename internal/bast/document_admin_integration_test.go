package bast

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"

	"konkit/internal/auth"
	"konkit/internal/media"

	"github.com/jackc/pgx/v5/pgxpool"
)

// recordingStorage records the files deleted from the folder.
type recordingStorage struct {
	media.Storage
	mu      sync.Mutex
	deleted []string
	renamed []string
}

func (s *recordingStorage) Move(_ context.Context, key string, _ []string, filename string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.renamed = append(s.renamed, key+"="+filename)
	return nil
}

func (s *recordingStorage) Delete(_ context.Context, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.deleted = append(s.deleted, key)
	return nil
}

func adminFixture(t *testing.T, dates ...string) (*pgxpool.Pool, *Repository, *recordingStorage, AggregateActivation) {
	t.Helper()
	pool := bastIntegrationPool(t)
	ctx := context.Background()
	var base AggregateActivation
	if err := pool.QueryRow(ctx, `SELECT id::text,program_id::text,regency_id::text FROM program_schedules ORDER BY created_at LIMIT 1`).Scan(&base.ScheduleID, &base.ProgramID, &base.RegencyID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, date := range dates {
			_, _ = pool.Exec(context.Background(), `DELETE FROM bast_aggregate_documents WHERE schedule_id=$1 AND document_date=$2`, base.ScheduleID, date)
			_, _ = pool.Exec(context.Background(), `DELETE FROM bast_full_scans WHERE schedule_id=$1 AND document_date=$2`, base.ScheduleID, date)
		}
	})
	storage := &recordingStorage{}
	repository := NewRepository(pool)
	repository.SetScanStorage(storage)
	base.RecipientCount, base.PageCount, base.Snapshot = 1, 1, []byte(`{}`)
	return pool, repository, storage, base
}

func activate(t *testing.T, repository *Repository, base AggregateActivation, documentType, date, key, checksum, activeID string, version int) AggregateActivationResult {
	t.Helper()
	base.DocumentType, base.DocumentDate, base.StorageKey, base.Filename = documentType, date, key, key+".pdf"
	base.Checksum, base.ExpectedActiveID, base.ExpectedVersion = strings.Repeat(checksum, 64), activeID, version
	result, err := repository.ActivateAggregate(context.Background(), auth.Principal{}, base, auth.ClientMeta{UserAgent: "admin-integration-test"})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func statusOf(t *testing.T, pool *pgxpool.Pool, id string) string {
	t.Helper()
	var status string
	if err := pool.QueryRow(context.Background(), `SELECT status FROM bast_aggregate_documents WHERE id=$1`, id).Scan(&status); err != nil {
		t.Fatal(err)
	}
	return status
}

func TestIntegrationFinalizingAgainRemovesStaleVersions(t *testing.T) {
	date := "2026-10-11"
	pool, repository, storage, base := adminFixture(t, date)
	first := activate(t, repository, base, AggregateDocumentTKDN, date, "stale-1", "a", "", 1)
	if _, err := pool.Exec(context.Background(), `UPDATE bast_aggregate_documents SET status='stale' WHERE id=$1`, first.Document.ID); err != nil {
		t.Fatal(err)
	}
	activate(t, repository, base, AggregateDocumentTKDN, date, "stale-2", "b", "", 2)
	if got := statusOf(t, pool, first.Document.ID); got != "superseded" {
		t.Fatalf("stale version status = %s, want superseded", got)
	}
	if !slices.Contains(storage.deleted, "stale-1") {
		t.Fatalf("deleted = %v, want stale-1", storage.deleted)
	}
}

func TestIntegrationCancelFinalRemovesEveryVersionAndFile(t *testing.T) {
	date := "2026-10-12"
	pool, repository, storage, base := adminFixture(t, date)
	first := activate(t, repository, base, AggregateDocumentTKDN, date, "cancel-1", "a", "", 1)
	second := activate(t, repository, base, AggregateDocumentTKDN, date, "cancel-2", "b", first.Document.ID, 2)
	// A version left stale by an older release, beside the active one.
	if _, err := pool.Exec(context.Background(), `UPDATE bast_aggregate_documents SET status='stale' WHERE id=$1`, first.Document.ID); err != nil {
		t.Fatal(err)
	}
	if err := repository.CancelFinal(context.Background(), auth.Principal{}, second.Document.ID, auth.RegencyScope{Unrestricted: true}, auth.ClientMeta{}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{first.Document.ID, second.Document.ID} {
		if got := statusOf(t, pool, id); got != "superseded" {
			t.Fatalf("version %s status = %s", id, got)
		}
	}
	if !slices.Contains(storage.deleted, "cancel-1") || !slices.Contains(storage.deleted, "cancel-2") {
		t.Fatalf("deleted = %v, want both files", storage.deleted)
	}
}

func TestIntegrationMoveFullScanToTheDateOnThePaper(t *testing.T) {
	from, to, other := "2026-10-13", "2026-10-14", "2026-10-15"
	pool, repository, storage, base := adminFixture(t, from, to, other)
	ctx := context.Background()
	scope := auth.RegencyScope{Unrestricted: true}
	final := activate(t, repository, base, AggregateDocumentTKDN, from, "move-1", "a", "", 1)
	for _, date := range []string{from, other} {
		if _, err := pool.Exec(ctx, `INSERT INTO bast_full_scans(schedule_id, document_key, document_date, content_code, page_count, pdf, byte_size) VALUES ($1,'tkdn',$2,'old',1,'%PDF',4)`, base.ScheduleID, date); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO bast_full_scan_pages(schedule_id, document_key, document_date, page_no, storage_key, byte_size) VALUES ($1,'tkdn',$2,1,'page-1',4)`, base.ScheduleID, from); err != nil {
		t.Fatal(err)
	}
	if err := repository.MoveFullScan(ctx, auth.Principal{}, base.ScheduleID, "tkdn", from, to, "new", scope, auth.ClientMeta{}); err != nil {
		t.Fatal(err)
	}
	var code string
	var pages int
	if err := pool.QueryRow(ctx, `SELECT s.content_code, (SELECT count(*) FROM bast_full_scan_pages p WHERE p.schedule_id=s.schedule_id AND p.document_key=s.document_key AND p.document_date=s.document_date)
		FROM bast_full_scans s WHERE s.schedule_id=$1 AND s.document_key='tkdn' AND s.document_date=$2`, base.ScheduleID, to).Scan(&code, &pages); err != nil {
		t.Fatal(err)
	}
	if code != "new" || pages != 1 {
		t.Fatalf("moved scan code=%s pages=%d", code, pages)
	}
	if meta, err := repository.GetFullScan(ctx, base.ScheduleID, "tkdn", from, scope); err != nil || meta != nil {
		t.Fatalf("scan still on old date: %+v %v", meta, err)
	}
	if got := statusOf(t, pool, final.Document.ID); got != "superseded" || !slices.Contains(storage.deleted, "move-1") {
		t.Fatalf("old final status=%s deleted=%v", got, storage.deleted)
	}
	// The target already has this BA: refused.
	if err := repository.MoveFullScan(ctx, auth.Principal{}, base.ScheduleID, "tkdn", other, to, "x", scope, auth.ClientMeta{}); !errors.Is(err, ErrDateTaken) {
		t.Fatalf("move onto a taken date err = %v, want ErrDateTaken", err)
	}
}

func TestIntegrationMoveFinalWithoutScan(t *testing.T) {
	from, to, other := "2026-10-16", "2026-10-17", "2026-10-18"
	pool, repository, storage, base := adminFixture(t, from, to, other)
	ctx := context.Background()
	scope := auth.RegencyScope{Unrestricted: true}
	first := activate(t, repository, base, AggregateDocumentTKDN, from, "nomove-1", "a", "", 1)
	final := activate(t, repository, base, AggregateDocumentTKDN, from, "nomove-2", "b", first.Document.ID, 2)
	if _, err := pool.Exec(ctx, `UPDATE bast_aggregate_documents SET status='stale' WHERE id=$1`, first.Document.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE bast_aggregate_documents SET filename='TKDN - KAB. X - 2026-10-16 - V2.pdf', snapshot_json='{"document_date":"2026-10-16"}' WHERE id=$1`, final.Document.ID); err != nil {
		t.Fatal(err)
	}
	// An older superseded version already on the target date sets the next version number.
	old := activate(t, repository, base, AggregateDocumentTKDN, to, "nomove-old", "c", "", 1)
	if _, err := pool.Exec(ctx, `UPDATE bast_aggregate_documents SET status='superseded' WHERE id=$1`, old.Document.ID); err != nil {
		t.Fatal(err)
	}
	if err := repository.MoveAggregates(ctx, auth.Principal{}, base.ScheduleID, "tkdn", from, to, scope, auth.ClientMeta{}); err != nil {
		t.Fatal(err)
	}
	var date, filename, status, snapshotDate string
	var version int
	if err := pool.QueryRow(ctx, `SELECT document_date::text, version, filename, status, COALESCE(snapshot_json->>'document_date','') FROM bast_aggregate_documents WHERE id=$1`, final.Document.ID).Scan(&date, &version, &filename, &status, &snapshotDate); err != nil {
		t.Fatal(err)
	}
	if date != to || version != 2 || filename != "TKDN - KAB. X - 2026-10-17 - V2.pdf" || status != "active" || snapshotDate != to {
		t.Fatalf("moved final date=%s version=%d filename=%q status=%s snapshot=%s", date, version, filename, status, snapshotDate)
	}
	if got := statusOf(t, pool, first.Document.ID); got != "superseded" || !slices.Contains(storage.deleted, "nomove-1") {
		t.Fatalf("stale version status=%s deleted=%v", got, storage.deleted)
	}
	if !slices.Contains(storage.renamed, "nomove-2="+filename) {
		t.Fatalf("renamed = %v", storage.renamed)
	}
	// The target already has a final: refused.
	activate(t, repository, base, AggregateDocumentTKDN, other, "nomove-3", "d", "", 1)
	if err := repository.MoveAggregates(ctx, auth.Principal{}, base.ScheduleID, "tkdn", other, to, scope, auth.ClientMeta{}); !errors.Is(err, ErrDateTaken) {
		t.Fatalf("move onto a taken date err = %v, want ErrDateTaken", err)
	}
}

func TestIntegrationFinalDatesListFinalsAndScans(t *testing.T) {
	finalDate, scanDate := "2026-10-19", "2026-10-20"
	pool, repository, _, base := adminFixture(t, finalDate, scanDate)
	ctx := context.Background()
	activate(t, repository, base, AggregateDocumentTKDN, finalDate, "dates-1", "a", "", 1)
	if _, err := pool.Exec(ctx, `INSERT INTO bast_full_scans(schedule_id, document_key, document_date, content_code, page_count, pdf, byte_size) VALUES ($1,'tkdn',$2,'c',1,'%PDF',4)`, base.ScheduleID, scanDate); err != nil {
		t.Fatal(err)
	}
	dates, err := repository.FinalDates(ctx, base.ScheduleID, "tkdn", auth.RegencyScope{Unrestricted: true})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(dates, finalDate) || !slices.Contains(dates, scanDate) {
		t.Fatalf("dates = %v, want %s and %s", dates, finalDate, scanDate)
	}
	if other, _ := repository.FinalDates(ctx, base.ScheduleID, "tkdn", auth.RegencyScope{RegencyIDs: []string{"00000000-0000-0000-0000-000000000000"}}); len(other) != 0 {
		t.Fatalf("out of scope dates = %v", other)
	}
}
