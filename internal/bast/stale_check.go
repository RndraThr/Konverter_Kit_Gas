package bast

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"konkit/internal/auth"
)

// A BA marked "perlu finalisasi ulang" is checked again here: when the BA
// made from the data now has the same content as the final (its content code
// without signatures, version and number), nothing it prints changed and it
// becomes active again. A closing that only counts recipients stays valid when
// a recipient's address changes; a DP3 with that recipient does not
// (user, 2026-12-08).

// StaleAggregate is one stale aggregate BA and the snapshot it was finalized
// with.
type StaleAggregate struct {
	ID           string
	ScheduleID   string
	DocumentType string
	DocumentDate string
	Snapshot     json.RawMessage
	UpdatedAt    time.Time
}

type staleStore interface {
	ListStaleAggregates(ctx context.Context) ([]StaleAggregate, error)
	ReactivateAggregate(ctx context.Context, id string) (bool, error)
}

// ListStaleAggregates lists the stale aggregate BA that have an active
// schedule.
func (r *Repository) ListStaleAggregates(ctx context.Context) ([]StaleAggregate, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT d.id::text, d.schedule_id::text, d.document_type, d.document_date::text, d.snapshot_json, d.updated_at
		FROM bast_aggregate_documents d
		JOIN program_schedules ps ON ps.id = d.schedule_id AND ps.status <> 'cancelled'
		WHERE d.status = 'stale'
		ORDER BY d.updated_at DESC`)
	if err != nil {
		return nil, fmt.Errorf("list stale aggregate BA: %w", err)
	}
	defer rows.Close()
	var out []StaleAggregate
	for rows.Next() {
		var item StaleAggregate
		if err := rows.Scan(&item.ID, &item.ScheduleID, &item.DocumentType, &item.DocumentDate, &item.Snapshot, &item.UpdatedAt); err != nil {
			return nil, fmt.Errorf("scan stale aggregate BA: %w", err)
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// ReactivateAggregate makes a stale BA active again, unless a newer version
// of the same document is active already.
func (r *Repository) ReactivateAggregate(ctx context.Context, id string) (bool, error) {
	tag, err := r.pool.Exec(ctx, `
		UPDATE bast_aggregate_documents d SET status = 'active', updated_at = now()
		WHERE d.id::text = $1 AND d.status = 'stale' AND NOT EXISTS (
			SELECT 1 FROM bast_aggregate_documents o
			WHERE o.schedule_id = d.schedule_id AND o.document_type = d.document_type AND o.document_date = d.document_date AND o.status = 'active')`, id)
	if err != nil {
		return false, fmt.Errorf("reactivate aggregate BA: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

// staleDocumentKeys maps an aggregate document type to the full-scan document
// whose Code makes its content code now, the key that code is made with, and
// the titik serah of a BA Serah Terima. ok is false for BA not checked
// (Pemeriksaan forms, the merged Gas LPG BA): they stay stale until finalized.
func staleDocumentKeys(documentType string) (document, codeKey, locationID string, ok bool) {
	switch documentType {
	case "dp3":
		return "dp3", "dp3", "", true
	case "daily_recap":
		return "rekap-harian", "rekap-harian", "", true
	case "closing_kabupaten":
		return "closing-kabupaten", "closing-kabupaten", "", true
	case "servis_berkala":
		return "servis-berkala", "servis-berkala", "", true
	case "tkdn":
		return "tkdn", "tkdn", "", true
	case "gas_elpiji":
		return "gas-elpiji", gasElpijiDocumentKey, "", true
	}
	if location, found := strings.CutPrefix(documentType, "closing_titik_serah:"); found && location != "" {
		return "closing-titik-serah", closingWetKey(location), location, true
	}
	return "", "", "", false
}

// StaleChecker checks stale BA again (see above). A BA is checked once per
// change: it is skipped while its updated_at is the one already checked.
type StaleChecker struct {
	store     staleStore
	documents map[string]FullScanDocument
	mu        sync.Mutex
	checked   map[string]time.Time
}

func NewStaleChecker(store staleStore, documents map[string]FullScanDocument) *StaleChecker {
	return &StaleChecker{store: store, documents: documents, checked: map[string]time.Time{}}
}

// Check goes over the stale BA once and returns how many became active again.
func (c *StaleChecker) Check(ctx context.Context) (int, error) {
	items, err := c.store.ListStaleAggregates(ctx)
	if err != nil {
		return 0, err
	}
	reactivated := 0
	for _, item := range items {
		if ctx.Err() != nil {
			return reactivated, ctx.Err()
		}
		c.mu.Lock()
		seen, done := c.checked[item.ID]
		c.mu.Unlock()
		if done && seen.Equal(item.UpdatedAt) {
			continue
		}
		same, err := c.unchanged(ctx, item)
		c.mu.Lock()
		c.checked[item.ID] = item.UpdatedAt
		c.mu.Unlock()
		if err != nil || !same {
			continue
		}
		if ok, err := c.store.ReactivateAggregate(ctx, item.ID); err != nil {
			return reactivated, err
		} else if ok {
			reactivated++
		}
	}
	return reactivated, nil
}

// unchanged reports whether the BA made from the data now has the content of
// the stale final.
func (c *StaleChecker) unchanged(ctx context.Context, item StaleAggregate) (bool, error) {
	document, codeKey, location, ok := staleDocumentKeys(item.DocumentType)
	if !ok {
		return false, nil
	}
	doc, found := c.documents[document]
	if !found || doc.Code == nil || len(item.Snapshot) == 0 {
		return false, nil
	}
	date := item.DocumentDate
	if len(date) > 10 {
		date = date[:10]
	}
	stored := contentCode(codeKey, date, item.Snapshot)
	if stored == "" {
		return false, nil
	}
	codeCtx := ctx
	if location != "" {
		codeCtx = WithHandoverLocation(ctx, location)
	}
	current, err := doc.Code(codeCtx, item.ScheduleID, date, auth.RegencyScope{Unrestricted: true})
	if err != nil {
		return false, err
	}
	return current != "" && current == stored, nil
}

// Run checks the stale BA every interval until ctx ends.
func (c *StaleChecker) Run(ctx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		_, _ = c.Check(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
