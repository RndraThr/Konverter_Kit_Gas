package auth

import "testing"

func TestIsAdmin(t *testing.T) {
	for role, want := range map[string]bool{"admin": true, "super_admin": true, "admin_leader": false, "leader_tim_01": false, "": false} {
		if got := (Principal{Roles: []string{role}}).IsAdmin(); got != want {
			t.Errorf("%q: %v", role, got)
		}
	}
}
