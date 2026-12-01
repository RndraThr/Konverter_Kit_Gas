package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"konkit/internal/auth"
	"konkit/internal/settings"
)

type fieldSettings struct{ value string }

func (f fieldSettings) List(context.Context) ([]settings.Setting, error) {
	if f.value == "" {
		return nil, nil
	}
	return []settings.Setting{{Key: "ktp_reading", Value: f.value}}, nil
}

func (f fieldSettings) Update(context.Context, auth.Principal, map[string]string, auth.ClientMeta) ([]settings.Setting, error) {
	return nil, nil
}

// Officers read the switch without access to the settings; a missing one is on.
func TestFieldOptionsTellTheKTPSwitch(t *testing.T) {
	for value, want := range map[string]string{"": `"ktp_reading":true`, "on": `"ktp_reading":true`, "off": `"ktp_reading":false`} {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/system/field-options", nil)
		req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: validSessionToken})
		rec := httptest.NewRecorder()
		NewHandler(Dependencies{Auth: &fakeAuthService{principal: auth.Principal{UserID: "user-1"}, allowed: true}, Settings: fieldSettings{value}}).ServeHTTP(rec, req)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), want) {
			t.Fatalf("value %q: status=%d body=%s", value, rec.Code, rec.Body.String())
		}
	}
}
