package bast

import (
	"context"
	"errors"
	"testing"

	"konkit/internal/auth"
)

// gasDraftRepositoryStub records the draft deleted; the other methods of the
// repository are not used by DeleteDraft.
type gasDraftRepositoryStub struct {
	gasElpijiRepository
	deleted [2]string
}

func (s *gasDraftRepositoryStub) GetDP3Context(_ context.Context, scheduleID string, _ auth.RegencyScope) (DP3Context, error) {
	if scheduleID != "schedule-1" {
		return DP3Context{}, ErrNotFound
	}
	return DP3Context{ScheduleID: scheduleID}, nil
}

func (s *gasDraftRepositoryStub) DeleteGasElpijiDraft(_ context.Context, scheduleID, date string) error {
	s.deleted = [2]string{scheduleID, date}
	return nil
}

func TestGasElpijiDeleteDraft(t *testing.T) {
	repo := &gasDraftRepositoryStub{}
	service := NewGasElpijiService(repo, nil)
	if err := service.DeleteDraft(context.Background(), "schedule-1", " 2026-12-03 ", auth.RegencyScope{Unrestricted: true}); err != nil {
		t.Fatalf("DeleteDraft: %v", err)
	}
	if repo.deleted != [2]string{"schedule-1", "2026-12-03"} {
		t.Fatalf("deleted = %v", repo.deleted)
	}
	if err := service.DeleteDraft(context.Background(), "schedule-1", "03-12-2026", auth.RegencyScope{Unrestricted: true}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("bad date error = %v", err)
	}
	if err := service.DeleteDraft(context.Background(), "other", "2026-12-03", auth.RegencyScope{}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("outside scope error = %v", err)
	}
}
