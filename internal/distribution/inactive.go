package distribution

import (
	"context"
	"strings"

	"konkit/internal/auth"
)

type inactiveRepository interface {
	InactiveCandidates(ctx context.Context, scheduleID, query string, limit int, scope auth.RegencyScope) ([]CandidateMatch, error)
}

// InactiveCandidates finds replaced and cancelled recipients, to bring one
// back. Short searches find nobody.
func (s *Service) InactiveCandidates(ctx context.Context, scheduleID, query string, scope auth.RegencyScope) ([]CandidateMatch, error) {
	repository, ok := s.posDokumenRecipient.(inactiveRepository)
	scheduleID, query = strings.TrimSpace(scheduleID), strings.ToUpper(strings.TrimSpace(query))
	if scheduleID == "" {
		return nil, ErrScheduleRequired
	}
	if !ok || len(query) < 4 {
		return []CandidateMatch{}, nil
	}
	return repository.InactiveCandidates(ctx, scheduleID, query, 5, scope)
}
