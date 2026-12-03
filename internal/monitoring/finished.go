package monitoring

import (
	"context"
	"fmt"
	"sync"
	"time"
)

// finishedTTL: how long the finished times of a program are reused. The query
// reads every required photo of the program (about half a second on prod),
// while the overview is refreshed on every saved slot on every open page.
const finishedTTL = 60 * time.Second

type finishedEntry struct {
	at    time.Time
	times map[string]time.Time
}

// finishedCache keeps the last answer per program. One lock: callers that
// arrive while it is computed wait and take the fresh answer.
type finishedCache struct {
	mu      sync.Mutex
	entries map[string]finishedEntry
}

// FinishedTimes: per schedule of the program, when its field work was done,
// that is when the n-th recipient (n = target) had every required photo.
// A schedule below target is absent. Reused for finishedTTL.
func (s *Service) FinishedTimes(ctx context.Context, programID string) (map[string]time.Time, error) {
	c := &s.finished
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.entries[programID]; ok && time.Since(e.at) < finishedTTL {
		return e.times, nil
	}
	times, err := s.finishedTimes(ctx, programID)
	if err != nil {
		return nil, err
	}
	if c.entries == nil {
		c.entries = map[string]finishedEntry{}
	}
	c.entries[programID] = finishedEntry{at: time.Now(), times: times}
	return times, nil
}

func (s *Service) finishedTimes(ctx context.Context, programID string) (map[string]time.Time, error) {
	rows, err := s.pool.Query(ctx, `
		WITH need AS (
			SELECT ds.schedule_id, ds.id AS slot_id, d.id AS doc_id, GREATEST(d.min_files, 1) AS min_files
			FROM distribution_slots ds
			JOIN documentation_slots d ON d.distribution_slot_id = ds.id AND d.is_required
			WHERE ds.recipient_person_id IS NOT NULL
				AND ds.schedule_id IN (SELECT id FROM program_schedules WHERE program_id = $1 AND status <> 'cancelled')
		), got AS (
			SELECT n.schedule_id, n.slot_id, n.min_files, count(m.id) AS files, max(m.uploaded_at) AS last_at
			FROM need n LEFT JOIN media_files m ON m.documentation_slot_id = n.doc_id AND m.status = 'accepted'
			GROUP BY n.schedule_id, n.slot_id, n.doc_id, n.min_files
		), slot_done AS (
			-- A recipient is done once every required photo is there; done at the last one.
			SELECT schedule_id, slot_id, max(last_at) AS done_at FROM got GROUP BY schedule_id, slot_id HAVING bool_and(files >= min_files)
		), ranked AS (
			SELECT schedule_id, done_at, row_number() OVER (PARTITION BY schedule_id ORDER BY done_at, slot_id) AS n FROM slot_done
		)
		SELECT r.schedule_id::text, r.done_at FROM ranked r JOIN program_schedules q ON q.id = r.schedule_id
		WHERE q.slot_quota > 0 AND r.n = q.slot_quota`, programID)
	if err != nil {
		return nil, fmt.Errorf("list finished schedules: %w", err)
	}
	defer rows.Close()
	times := map[string]time.Time{}
	for rows.Next() {
		var id string
		var at time.Time
		if err := rows.Scan(&id, &at); err != nil {
			return nil, fmt.Errorf("scan finished schedule: %w", err)
		}
		times[id] = at
	}
	return times, rows.Err()
}
