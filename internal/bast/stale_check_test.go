package bast

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"konkit/internal/auth"
)

type staleStoreStub struct {
	items       []StaleAggregate
	reactivated []string
}

func (s *staleStoreStub) ListStaleAggregates(context.Context) ([]StaleAggregate, error) {
	return s.items, nil
}

func (s *staleStoreStub) ReactivateAggregate(_ context.Context, id string) (bool, error) {
	s.reactivated = append(s.reactivated, id)
	return true, nil
}

func TestStaleCheckerReactivatesUnchangedBA(t *testing.T) {
	// The final's snapshot: signature marks, version and number do not count.
	final := map[string]any{"regency_name": "KAB. X", "recipients": []any{"A", "B"}, "version": 1, "document_number": "1/BA"}
	same := map[string]any{"regency_name": "KAB. X", "recipients": []any{"A", "B"}, "version": 2, "document_number": "2/BA"}
	changed := map[string]any{"regency_name": "KAB. X", "recipients": []any{"A", "C"}}
	raw, _ := json.Marshal(final)
	now := time.Now()
	store := &staleStoreStub{items: []StaleAggregate{
		{ID: "closing", ScheduleID: "s1", DocumentType: "closing_kabupaten", DocumentDate: "2026-12-05", Snapshot: raw, UpdatedAt: now},
		{ID: "dp3", ScheduleID: "s1", DocumentType: "dp3", DocumentDate: "2026-12-05", Snapshot: raw, UpdatedAt: now},
		{ID: "titik", ScheduleID: "s1", DocumentType: "closing_titik_serah:loc-1", DocumentDate: "2026-12-05", Snapshot: raw, UpdatedAt: now},
		{ID: "form", ScheduleID: "s1", DocumentType: "pemeriksaan:mesin", DocumentDate: "2026-12-05", Snapshot: raw, UpdatedAt: now},
	}}
	code := func(key string, snapshot any) func(context.Context, string, string, auth.RegencyScope) (string, error) {
		return func(ctx context.Context, _, date string, _ auth.RegencyScope) (string, error) {
			if key == "closing-titik-serah" {
				if handoverLocationFrom(ctx) != "loc-1" {
					t.Errorf("titik serah code without its location")
				}
				return contentCode(closingWetKey("loc-1"), date, snapshot), nil
			}
			return contentCode(key, date, snapshot), nil
		}
	}
	checker := NewStaleChecker(store, map[string]FullScanDocument{
		"closing-kabupaten":   {Code: code("closing-kabupaten", same)},
		"dp3":                 {Code: code("dp3", changed)},
		"closing-titik-serah": {Code: code("closing-titik-serah", same)},
	})
	got, err := checker.Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got != 2 || len(store.reactivated) != 2 || store.reactivated[0] != "closing" || store.reactivated[1] != "titik" {
		t.Fatalf("reactivated %d %v, want closing and titik", got, store.reactivated)
	}
	// Checked once per change: a second pass does nothing.
	store.reactivated = nil
	if got, _ := checker.Check(context.Background()); got != 0 || len(store.reactivated) != 0 {
		t.Fatalf("second pass reactivated %d", got)
	}
}
