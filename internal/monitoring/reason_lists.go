package monitoring

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"unicode/utf8"

	"konkit/internal/audit"
	"konkit/internal/auth"
)

// Limits of one reason group.
const (
	maxReasonsPerGroup = 30
	maxReasonLength    = 120
)

// ErrReasonInvalid: an unknown group, or a reason too long or too many.
var ErrReasonInvalid = errors.New("quick reason is invalid")

// Reason groups as stored: "photo", "data" or "slot:<code>".
const (
	reasonScopePhoto = "photo"
	reasonScopeData  = "data"
	reasonSlotPrefix = "slot:"
)

// reasonSlotLabels names the photo kinds of RevisionReasons.BySlot.
var reasonSlotLabels = map[string]string{
	"farmer_card_or_certificate":  "Kartu Tani / SK pengganti",
	"land_area_certificate":       "Surat keterangan luas lahan",
	"profession_certificate":      "Surat keterangan profesi",
	"power_of_attorney":           "Surat kuasa",
	"recipient_id_card":           "KTP penerima",
	"name_difference_certificate": "Suket beda nama",
	"substitute_certificate":      "Suket pengganti",
	"family_card":                 "Kartu Keluarga",
	"recipient_with_id_card":      "Penerima dengan KTP",
	"recipient_with_package":      "Penerima dengan paket",
	"recipient_with_technician":   "Penerima dengan teknisi",
	"recipient_with_old_machine":  "Penerima dengan mesin lama",
	"recipient_training":          "Pelatihan penerima",
	"ba":                          "BA",
}

func builtInReasons() QuickReasons {
	out := QuickReasons{BySlot: map[string][]string{}, Photo: slices.Clone(RevisionReasons.Photo), Data: slices.Clone(RevisionReasons.Data), SlotLabels: maps.Clone(reasonSlotLabels)}
	for code, list := range RevisionReasons.BySlot {
		out.BySlot[code] = slices.Clone(list)
	}
	return out
}

// Reasons gives the quick reasons in use: the built-in list with every group
// the central team changed put in its place.
func (s *Service) Reasons(ctx context.Context) (QuickReasons, error) {
	out := builtInReasons()
	rows, err := s.pool.Query(ctx, `SELECT scope, reasons FROM monitoring_reason_lists`)
	if err != nil {
		return out, fmt.Errorf("list quick reasons: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var scope string
		var list []string
		if err := rows.Scan(&scope, &list); err != nil {
			return out, fmt.Errorf("scan quick reasons: %w", err)
		}
		switch {
		case scope == reasonScopePhoto:
			out.Photo = list
		case scope == reasonScopeData:
			out.Data = list
		case strings.HasPrefix(scope, reasonSlotPrefix):
			if code := strings.TrimPrefix(scope, reasonSlotPrefix); reasonSlotLabels[code] != "" {
				out.BySlot[code] = list
			}
		}
	}
	return out, rows.Err()
}

// cleanReasons trims the reasons, drops empty and repeated ones and checks the limits.
func cleanReasons(list []string) ([]string, error) {
	out := []string{}
	for _, reason := range list {
		reason = strings.Join(strings.Fields(reason), " ")
		if reason == "" || slices.Contains(out, reason) {
			continue
		}
		if utf8.RuneCountInString(reason) > maxReasonLength {
			return nil, fmt.Errorf("%w: %q", ErrReasonInvalid, reason)
		}
		out = append(out, reason)
	}
	if len(out) > maxReasonsPerGroup {
		return nil, ErrReasonInvalid
	}
	return out, nil
}

// SaveReasons stores the quick reasons as the editor sends them, group by
// group; a group left out (null) stays as it is. A group equal to the
// built-in one is not stored, so later changes to the built-in list reach it.
func (s *Service) SaveReasons(ctx context.Context, actor auth.Principal, input QuickReasons, meta auth.ClientMeta) (QuickReasons, error) {
	groups := map[string][]string{reasonScopePhoto: input.Photo, reasonScopeData: input.Data}
	builtIn := map[string][]string{reasonScopePhoto: RevisionReasons.Photo, reasonScopeData: RevisionReasons.Data}
	for code, list := range input.BySlot {
		if reasonSlotLabels[code] == "" {
			return QuickReasons{}, fmt.Errorf("%w: %s", ErrReasonInvalid, code)
		}
		groups[reasonSlotPrefix+code] = list
		builtIn[reasonSlotPrefix+code] = RevisionReasons.BySlot[code]
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return QuickReasons{}, fmt.Errorf("begin save quick reasons: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	changed := []string{}
	for scope, list := range groups {
		if list == nil {
			continue
		}
		clean, err := cleanReasons(list)
		if err != nil {
			return QuickReasons{}, err
		}
		if slices.Equal(clean, builtIn[scope]) {
			if _, err := tx.Exec(ctx, `DELETE FROM monitoring_reason_lists WHERE scope = $1`, scope); err != nil {
				return QuickReasons{}, fmt.Errorf("reset quick reasons: %w", err)
			}
			continue
		}
		if _, err := tx.Exec(ctx, `INSERT INTO monitoring_reason_lists (scope, reasons, updated_by, updated_at) VALUES ($1, $2, $3::uuid, now())
			ON CONFLICT (scope) DO UPDATE SET reasons = EXCLUDED.reasons, updated_by = EXCLUDED.updated_by, updated_at = now()`, scope, clean, actor.UserID); err != nil {
			return QuickReasons{}, fmt.Errorf("save quick reasons: %w", err)
		}
		changed = append(changed, scope)
	}
	slices.Sort(changed)
	if err := audit.Record(ctx, tx, audit.Event{ActorUserID: actor.UserID, Action: "monitoring.reasons_saved", ResourceType: "monitoring_reasons", ResourceID: "quick",
		Metadata: map[string]any{"changed": changed}, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent}); err != nil {
		return QuickReasons{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return QuickReasons{}, fmt.Errorf("commit quick reasons: %w", err)
	}
	return s.Reasons(ctx)
}
