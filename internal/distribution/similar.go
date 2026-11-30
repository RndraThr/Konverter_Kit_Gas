package distribution

import (
	"context"
	"slices"
	"strings"
	"unicode"

	"konkit/internal/auth"
)

// More candidates than any schedule has.
const similarPool = 20000

// SimilarCandidates lists receivable recipients close to the one searched, the closest first: at most
// two wrong digits in a NIK, or about one wrong letter in five of a name. Asked when the search itself
// finds nobody.
func (s *Service) SimilarCandidates(ctx context.Context, scheduleID, query string, scope auth.RegencyScope) ([]CandidateMatch, error) {
	scheduleID = strings.TrimSpace(scheduleID)
	if scheduleID == "" {
		return nil, ErrScheduleRequired
	}
	wanted, allowed := stripNonDigits.ReplaceAllString(query, ""), 2
	value := func(c CandidateMatch) string { return c.NIK }
	if strings.ContainsFunc(query, unicode.IsLetter) {
		wanted = plainLetters(query)
		allowed = min(4, (len(wanted)+4)/5)
		value = func(c CandidateMatch) string { return plainLetters(c.FullName) }
		if len(wanted) < 4 {
			return []CandidateMatch{}, nil
		}
	} else if len(wanted) < 15 || len(wanted) > 16 {
		return []CandidateMatch{}, nil
	}
	all, err := s.posDokumenRepository.SuggestCandidates(ctx, scheduleID, "", similarPool, scope)
	if err != nil {
		return nil, err
	}
	found := []CandidateMatch{}
	distance := map[string]int{}
	for _, item := range all {
		if d := editDistance(wanted, value(item), allowed); d <= allowed {
			distance[item.AllocationID] = d
			found = append(found, item)
		}
	}
	slices.SortStableFunc(found, func(a, b CandidateMatch) int { return distance[a.AllocationID] - distance[b.AllocationID] })
	return found[:min(5, len(found))], nil
}

// plainLetters keeps what two spellings of a name share.
func plainLetters(name string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' {
			return r
		}
		return -1
	}, strings.ToUpper(name))
}

// editDistance counts the single changes that turn a into b; two swapped neighbours count as one;
// more than most for lengths too far apart.
func editDistance(a, b string, most int) int {
	if len(a) > len(b)+most || len(b) > len(a)+most {
		return most + 1
	}
	var before []int
	previous := make([]int, len(b)+1)
	for j := range previous {
		previous[j] = j
	}
	for i := 1; i <= len(a); i++ {
		row := make([]int, len(b)+1)
		row[0] = i
		for j := 1; j <= len(b); j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			row[j] = min(previous[j-1]+cost, previous[j]+1, row[j-1]+1)
			if i > 1 && j > 1 && a[i-1] == b[j-2] && a[i-2] == b[j-1] {
				row[j] = min(row[j], before[j-2]+1)
			}
		}
		before, previous = previous, row
	}
	return previous[len(b)]
}
