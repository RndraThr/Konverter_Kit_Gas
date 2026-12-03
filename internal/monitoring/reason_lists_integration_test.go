package monitoring

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"konkit/internal/auth"
	"konkit/internal/distribution"
)

func TestQuickReasonsCanBeChangedAndReset(t *testing.T) {
	pool := testPool(t)
	f := seed(t, pool)
	ctx := context.Background()
	service := NewService(pool, distribution.NewRepository(pool), nil)
	admin := auth.Principal{UserID: f.admin}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM monitoring_reason_lists`) })

	got, err := service.Reasons(ctx)
	must(t, err)
	if !slices.Equal(got.Photo, RevisionReasons.Photo) || got.SlotLabels["ba"] != "BA" {
		t.Fatalf("built-in = %+v", got)
	}

	// A new reason for any photo and one for the KTP; data is left as it is.
	photo := append(slices.Clone(RevisionReasons.Photo), "  Foto   miring ", "", "Foto buram / gelap")
	got, err = service.SaveReasons(ctx, admin, QuickReasons{Photo: photo, BySlot: map[string][]string{"recipient_id_card": {"KTP kedaluwarsa"}}}, auth.ClientMeta{})
	must(t, err)
	if want := append(slices.Clone(RevisionReasons.Photo), "Foto miring"); !slices.Equal(got.Photo, want) {
		t.Fatalf("photo = %v", got.Photo)
	}
	if !slices.Equal(got.BySlot["recipient_id_card"], []string{"KTP kedaluwarsa"}) || !slices.Equal(got.Data, RevisionReasons.Data) || !slices.Equal(got.BySlot["ba"], RevisionReasons.BySlot["ba"]) {
		t.Fatalf("reasons = %+v", got)
	}

	// Back to the built-in list: nothing is kept for that group.
	_, err = service.SaveReasons(ctx, admin, QuickReasons{Photo: RevisionReasons.Photo}, auth.ClientMeta{})
	must(t, err)
	var stored []string
	must(t, func() error {
		rows, err := pool.Query(ctx, `SELECT scope FROM monitoring_reason_lists ORDER BY 1`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var scope string
			if err := rows.Scan(&scope); err != nil {
				return err
			}
			stored = append(stored, scope)
		}
		return rows.Err()
	}())
	if !slices.Equal(stored, []string{"slot:recipient_id_card"}) {
		t.Fatalf("stored = %v", stored)
	}

	for _, bad := range []QuickReasons{
		{BySlot: map[string][]string{"unknown_slot": {"x"}}},
		{Data: []string{strings.Repeat("a", maxReasonLength+1)}},
	} {
		if _, err := service.SaveReasons(ctx, admin, bad, auth.ClientMeta{}); !errors.Is(err, ErrReasonInvalid) {
			t.Fatalf("bad %+v err = %v", bad, err)
		}
	}
}
