package bast

import "strings"

// signatoryName is a signatory's name as the admin typed it (title and
// degrees included): printed as is, not turned into title case
// (user, 2026-12-08: "S.T.P." came out as "S.t.p").
func signatoryName(name string) string {
	return strings.TrimSpace(name)
}
