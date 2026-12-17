package bast

import (
	"context"
	"encoding/json"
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

// gasInputRepositoryStub has a draft and a final for some dates.
type gasInputRepositoryStub struct {
	gasElpijiRepository
	drafts map[string]GasElpijiInput
	finals map[string]GasElpijiSnapshot
}

func (s *gasInputRepositoryStub) GetGasElpijiDraft(_ context.Context, _, date string) (GasElpijiInput, error) {
	if draft, ok := s.drafts[date]; ok {
		return draft, nil
	}
	return GasElpijiInput{}, ErrNotFound
}

func (s *gasInputRepositoryStub) GetGasElpijiFinalSnapshot(_ context.Context, _, date string, _ auth.RegencyScope) ([]byte, error) {
	if final, ok := s.finals[date]; ok {
		return json.Marshal(final)
	}
	return nil, ErrNotFound
}

// Finalizing deletes the draft: the input of a final BA must still be found
// when its scan is replaced.
func TestGasElpijiSavedInputFallsBackToTheFinal(t *testing.T) {
	repo := &gasInputRepositoryStub{
		drafts: map[string]GasElpijiInput{"2026-12-03": {CylinderCount: 5}},
		finals: map[string]GasElpijiSnapshot{
			"2026-12-03": sampleGasElpijiSnapshot("2026-12-03", 170),
			"2026-12-04": sampleGasElpijiSnapshot("2026-12-04", 128),
		},
	}
	service := NewGasElpijiService(repo, nil)
	scope := auth.RegencyScope{Unrestricted: true}
	for date, want := range map[string]int{"2026-12-03": 5, "2026-12-04": 128} {
		input, err := service.savedInput(context.Background(), "schedule-1", date, scope)
		if err != nil || input.CylinderCount != want || input.DocumentDate != date || input.ScheduleID != "schedule-1" {
			t.Fatalf("%s: input = %+v, err = %v", date, input, err)
		}
	}
	if input, _ := service.savedInput(context.Background(), "schedule-1", "2026-12-04", scope); !input.complete() {
		t.Fatalf("input of the final cannot be finalized: %+v", input)
	}
	if _, err := service.FinalizeDraft(context.Background(), auth.Principal{}, "schedule-1", "2026-12-05", scope, auth.ClientMeta{}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("no input err = %v", err)
	}
}

// gasMoveRepositoryStub adds what moving the input needs.
type gasMoveRepositoryStub struct {
	gasInputRepositoryStub
}

func (s *gasMoveRepositoryStub) GetDP3Context(context.Context, string, auth.RegencyScope) (DP3Context, error) {
	return DP3Context{ScheduleID: "schedule-1", ProgramType: "farmer", ZoneName: "Zona 1", HasActiveLogo: true}, nil
}

func (s *gasMoveRepositoryStub) GetScheduleSettings(context.Context, string, auth.RegencyScope) (ScheduleSettings, error) {
	return ScheduleSettings{}, nil
}

func (s *gasMoveRepositoryStub) ListActiveLogos(context.Context, string) ([]LogoSnapshot, error) {
	return []LogoSnapshot{{AssetID: "logo"}}, nil
}

func (s *gasMoveRepositoryStub) SaveGasElpijiDraft(_ context.Context, _ auth.Principal, input GasElpijiInput) error {
	s.drafts[input.DocumentDate] = input
	return nil
}

func (s *gasMoveRepositoryStub) DeleteGasElpijiDraft(_ context.Context, _, date string) error {
	delete(s.drafts, date)
	return nil
}

func TestGasElpijiMoveInput(t *testing.T) {
	const from, to = "2026-12-04", "2026-12-01"
	full := func(count int) GasElpijiInput {
		return GasElpijiInput{WarehouseLocation: "Balai Desa", WarehouseAddress: "Jalan Raya", PIC: "Budi", CylinderCount: count, ReceiverName: "Andi", PertaminaName: "Sari"}
	}
	unsigned := full(300)
	unsigned.PertaminaName = ""
	for name, tc := range map[string]struct {
		drafts  map[string]GasElpijiInput
		want    int
		wantErr error
	}{
		"input on the old date":            {map[string]GasElpijiInput{from: full(100)}, 100, nil},
		"old date wins when complete":      {map[string]GasElpijiInput{from: full(100), to: full(300)}, 100, nil},
		"input only on the target date":    {map[string]GasElpijiInput{to: full(300)}, 300, nil},
		"empty draft on the old date":      {map[string]GasElpijiInput{from: {}, to: full(300)}, 300, nil},
		"no input at all":                  {map[string]GasElpijiInput{}, 0, ErrGasElpijiInputMissing},
		"signatory missing on target date": {map[string]GasElpijiInput{to: unsigned}, 0, ErrGasElpijiIncomplete},
		"only an empty draft, on old date": {map[string]GasElpijiInput{from: {}}, 0, ErrGasElpijiIncomplete},
	} {
		t.Run(name, func(t *testing.T) {
			before := len(tc.drafts)
			repo := &gasMoveRepositoryStub{gasInputRepositoryStub{drafts: tc.drafts}}
			err := NewGasElpijiService(repo, nil).MoveInput(context.Background(), auth.Principal{}, "schedule-1", from, to, auth.RegencyScope{Unrestricted: true})
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("err = %v, want %v", err, tc.wantErr)
			}
			if tc.wantErr != nil {
				if len(repo.drafts) != before {
					t.Fatalf("refused move changed the drafts: %+v", repo.drafts)
				}
				return
			}
			if _, left := repo.drafts[from]; left || repo.drafts[to].CylinderCount != tc.want {
				t.Fatalf("drafts = %+v", repo.drafts)
			}
		})
	}
}
