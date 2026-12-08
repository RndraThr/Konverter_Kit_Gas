package bast

import (
	"context"
	"errors"
	"testing"

	"konkit/internal/auth"
)

func TestIntegrationFullScanStorageAndOverview(t *testing.T) {
	pool := bastIntegrationPool(t)
	ctx := context.Background()
	repository := NewRepository(pool)
	var scheduleID string
	if err := pool.QueryRow(ctx, `SELECT id::text FROM program_schedules ORDER BY created_at LIMIT 1`).Scan(&scheduleID); err != nil {
		t.Fatal(err)
	}
	date := "2026-10-07"
	scope := auth.RegencyScope{Unrestricted: true}
	meta := auth.ClientMeta{UserAgent: "full-scan-integration-test"}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM bast_full_scans WHERE schedule_id=$1`, scheduleID)
	})

	// No scan yet: the BA is made by the system as usual.
	if exists, _, _, err := repository.ResolveFullScan(ctx, scheduleID, "tkdn", date); err != nil || exists {
		t.Fatalf("exists=%v err=%v", exists, err)
	}

	if err := repository.PutFullScan(ctx, auth.Principal{}, scheduleID, "tkdn", date, "CODE1234", 2, []byte("%PDF-1.4 scan"), scope, meta); err != nil {
		t.Fatal(err)
	}
	exists, pdf, code, err := repository.ResolveFullScan(ctx, scheduleID, "tkdn", date)
	if err != nil || !exists || string(pdf) != "%PDF-1.4 scan" || code != "CODE1234" {
		t.Fatalf("resolve exists=%v pdf=%q code=%q err=%v", exists, pdf, code, err)
	}
	if scan, err := repository.GetFullScan(ctx, scheduleID, "tkdn", date, scope); err != nil || scan == nil || scan.PageCount != 2 {
		t.Fatalf("scan=%+v err=%v", scan, err)
	}

	overview, err := repository.Overview(ctx, scheduleID, scope)
	if err != nil {
		t.Fatal(err)
	}
	tkdn := overview.Types["tkdn"]
	if tkdn == nil || !tkdn.FullScanSupported || len(tkdn.FullScans) != 1 || tkdn.FullScans[0] != date {
		t.Fatalf("tkdn=%+v", tkdn)
	}
	if individual := overview.Types["individual"]; individual == nil || !individual.FullScanSupported {
		t.Fatalf("individual=%+v", individual)
	}

	if err := repository.DeleteFullScan(ctx, auth.Principal{}, scheduleID, "tkdn", date, scope, meta); err != nil {
		t.Fatal(err)
	}
	if exists, _, _, _ := repository.ResolveFullScan(ctx, scheduleID, "tkdn", date); exists {
		t.Fatal("scan still there after delete")
	}
}

func TestIntegrationFullScanPreviewIsReadWithoutRendering(t *testing.T) {
	pool := bastIntegrationPool(t)
	ctx := context.Background()
	repository := NewRepository(pool)
	var scheduleID string
	if err := pool.QueryRow(ctx, `SELECT id::text FROM program_schedules ORDER BY created_at LIMIT 1`).Scan(&scheduleID); err != nil {
		t.Fatal(err)
	}
	const date = "2026-10-08"
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM bast_full_scans WHERE schedule_id=$1`, scheduleID)
	})
	if _, err := pool.Exec(ctx, `INSERT INTO bast_full_scans(schedule_id, document_key, document_date, content_code, page_count, storage_key, byte_size) VALUES ($1, $2, $3, 'C', 4, 'k', 1)`, scheduleID, peroranganDocumentKey, date); err != nil {
		t.Fatal(err)
	}
	for page := 1; page <= 4; page++ {
		var thumb []byte
		if page%2 == 1 {
			thumb = []byte{0xFF, 0xD8, byte(page)}
		}
		if _, err := pool.Exec(ctx, `INSERT INTO bast_full_scan_pages(schedule_id, document_key, document_date, page_no, storage_key, byte_size, thumbnail, thumb_tried) VALUES ($1, $2, $3, $4, 'k', 1, $5, true)`, scheduleID, peroranganDocumentKey, date, page, thumb); err != nil {
			t.Fatal(err)
		}
	}

	// Before the pages are mapped: thumbnails only, no recipients.
	preview, err := repository.scanPreview(ctx, scheduleID, peroranganDocumentKey, date, 4)
	if err != nil || len(preview.Recipients) != 0 || len(preview.Thumbs) != 2 || preview.Thumbs[0] != 1 || preview.Thumbs[1] != 3 {
		t.Fatalf("preview=%+v err=%v", preview, err)
	}
	todo, err := repository.scanIndexTodo(ctx, 100)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, d := range todo {
		found = found || (d.ScheduleID == scheduleID && d.Date == date)
	}
	if !found {
		t.Fatalf("date not waiting to be mapped: %+v", todo)
	}

	if err := repository.setScanPageSlots(ctx, scheduleID, peroranganDocumentKey, date, []RenderedRecipientPages{{SlotNumber: 5, PageStart: 1, PageEnd: 3}, {SlotNumber: 6, PageStart: 4, PageEnd: 4}}); err != nil {
		t.Fatal(err)
	}
	repository.markScanIndexed(ctx, scheduleID, peroranganDocumentKey, date)
	preview, err = repository.scanPreview(ctx, scheduleID, peroranganDocumentKey, date, 4)
	if err != nil {
		t.Fatal(err)
	}
	want := []ScanRecipient{{SlotNumber: 5, PageStart: 1, PageEnd: 3}, {SlotNumber: 6, PageStart: 4, PageEnd: 4}}
	if len(preview.Recipients) != 2 {
		t.Fatalf("recipients=%+v", preview.Recipients)
	}
	for i, r := range preview.Recipients {
		if r.SlotNumber != want[i].SlotNumber || r.PageStart != want[i].PageStart || r.PageEnd != want[i].PageEnd {
			t.Fatalf("recipient %d = %+v, want %+v", i, r, want[i])
		}
	}
	if todo, _ := repository.scanIndexTodo(ctx, 100); len(todo) > 0 {
		for _, d := range todo {
			if d.ScheduleID == scheduleID && d.Date == date {
				t.Fatal("mapped date still waiting")
			}
		}
	}

	if thumb, err := repository.scanThumb(ctx, scheduleID, peroranganDocumentKey, date, 3); err != nil || thumb[2] != 3 {
		t.Fatalf("thumb=%v err=%v", thumb, err)
	}
	if _, err := repository.scanThumb(ctx, scheduleID, peroranganDocumentKey, date, 2); err != ErrNotFound {
		t.Fatalf("page without thumbnail: err=%v", err)
	}
}

func TestIntegrationDeleteFullScanCancelsItsFinal(t *testing.T) {
	pool := bastIntegrationPool(t)
	ctx := context.Background()
	repository := NewRepository(pool)
	var scheduleID string
	if err := pool.QueryRow(ctx, `SELECT id::text FROM program_schedules ORDER BY created_at LIMIT 1`).Scan(&scheduleID); err != nil {
		t.Fatal(err)
	}
	date := "2026-10-08"
	scope := auth.RegencyScope{Unrestricted: true}
	meta := auth.ClientMeta{UserAgent: "full-scan-integration-test"}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM bast_full_scans WHERE schedule_id=$1`, scheduleID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM bast_aggregate_documents WHERE schedule_id=$1 AND document_date=$2::date`, scheduleID, date)
	})
	insert := func(documentType string) string {
		var id string
		if err := pool.QueryRow(ctx, `INSERT INTO bast_aggregate_documents (schedule_id, program_id, regency_id, document_type, document_date, filename, recipient_count, page_count, version, status, checksum, snapshot_json)
			SELECT ps.id, ps.program_id, ps.regency_id, $2, $3::date, 'x.pdf', 1, 1, 1, 'active', repeat('a', 64), '{}'::jsonb FROM program_schedules ps WHERE ps.id::text=$1 RETURNING id::text`, scheduleID, documentType, date).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	tkdn, dp3 := insert("tkdn"), insert("dp3")
	if err := repository.PutFullScan(ctx, auth.Principal{}, scheduleID, "tkdn", date, "CODE1234", 2, []byte("%PDF-1.4 scan"), scope, meta); err != nil {
		t.Fatal(err)
	}
	if err := repository.DeleteFullScan(WithCancelFinal(ctx), auth.Principal{}, scheduleID, "tkdn", date, scope, meta); err != nil {
		t.Fatal(err)
	}
	status := func(id string) (s string) {
		_ = pool.QueryRow(ctx, `SELECT status FROM bast_aggregate_documents WHERE id::text=$1`, id).Scan(&s)
		return s
	}
	// Only the TKDN of that date goes back to not final.
	if status(tkdn) != "superseded" || status(dp3) != "active" {
		t.Fatalf("tkdn=%s dp3=%s", status(tkdn), status(dp3))
	}
}

func TestIntegrationCancelFinalDeletesItsScan(t *testing.T) {
	pool := bastIntegrationPool(t)
	ctx := context.Background()
	repository := NewRepository(pool)
	var scheduleID string
	if err := pool.QueryRow(ctx, `SELECT id::text FROM program_schedules ORDER BY created_at LIMIT 1`).Scan(&scheduleID); err != nil {
		t.Fatal(err)
	}
	date := "2026-10-09"
	scope := auth.RegencyScope{Unrestricted: true}
	meta := auth.ClientMeta{UserAgent: "full-scan-integration-test"}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM bast_full_scans WHERE schedule_id=$1`, scheduleID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM bast_aggregate_documents WHERE schedule_id=$1 AND document_date=$2::date`, scheduleID, date)
	})
	var id string
	if err := pool.QueryRow(ctx, `INSERT INTO bast_aggregate_documents (schedule_id, program_id, regency_id, document_type, document_date, filename, recipient_count, page_count, version, status, checksum, snapshot_json)
		SELECT ps.id, ps.program_id, ps.regency_id, 'closing_kabupaten', $2::date, 'x.pdf', 1, 1, 1, 'active', repeat('a', 64), '{}'::jsonb FROM program_schedules ps WHERE ps.id::text=$1 RETURNING id::text`, scheduleID, date).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if err := repository.PutFullScan(ctx, auth.Principal{}, scheduleID, "closing-kabupaten", date, "CODE1234", 2, []byte("%PDF-1.4 scan"), scope, meta); err != nil {
		t.Fatal(err)
	}
	if err := repository.CancelFinal(ctx, auth.Principal{}, id, scope, meta); err != nil {
		t.Fatal(err)
	}
	var status string
	_ = pool.QueryRow(ctx, `SELECT status FROM bast_aggregate_documents WHERE id::text=$1`, id).Scan(&status)
	if exists, _, _, _ := repository.ResolveFullScan(ctx, scheduleID, "closing-kabupaten", date); status != "superseded" || exists {
		t.Fatalf("status=%s scan still there=%v", status, exists)
	}
	// Cancelled once: a second cancel finds nothing.
	if err := repository.CancelFinal(ctx, auth.Principal{}, id, scope, meta); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second cancel err=%v", err)
	}
}
