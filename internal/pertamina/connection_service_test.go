package pertamina

import (
	"context"
	"errors"
	"net/url"
	"strings"
	"testing"
	"time"

	"konkit/internal/auth"

	"golang.org/x/oauth2"
)

type fakeConnectionStore struct {
	record connectionRecord
	states map[string]string // hash -> user id
}

func (f *fakeConnectionStore) loadConnection(context.Context) (connectionRecord, error) {
	return f.record, nil
}

func (f *fakeConnectionStore) saveClient(_ context.Context, _ auth.Principal, _ auth.ClientMeta, clientID, secretEnc string) error {
	if f.record.ClientID != clientID || secretEnc != "" {
		f.record.RefreshTokenEnc, f.record.AccountEmail = "", ""
	}
	f.record.ClientID = clientID
	if secretEnc != "" {
		f.record.ClientSecretEnc = secretEnc
	}
	return nil
}

func (f *fakeConnectionStore) createOAuthState(_ context.Context, userID, hash string, _ time.Time) error {
	if f.states == nil {
		f.states = map[string]string{}
	}
	f.states[hash] = userID
	return nil
}

func (f *fakeConnectionStore) consumeOAuthState(_ context.Context, userID, hash string) (bool, error) {
	owner, ok := f.states[hash]
	delete(f.states, hash)
	return ok && owner == userID, nil
}

func (f *fakeConnectionStore) saveToken(_ context.Context, _ auth.Principal, _ auth.ClientMeta, refreshEnc, email string, _ []string) error {
	f.record.RefreshTokenEnc, f.record.AccountEmail = refreshEnc, email
	return nil
}

func (f *fakeConnectionStore) clearToken(context.Context, auth.Principal, auth.ClientMeta) error {
	f.record.RefreshTokenEnc, f.record.AccountEmail = "", ""
	return nil
}

func (f *fakeConnectionStore) setConnectionError(_ context.Context, message string) error {
	f.record.LastError = message
	return nil
}

func newTestConnectionService(t *testing.T, store *fakeConnectionStore) *ConnectionService {
	t.Helper()
	s, err := newSealer(testSessionSecret)
	if err != nil {
		t.Fatal(err)
	}
	return &ConnectionService{
		store: store, sealer: s, redirectURI: "https://konkit.example" + CallbackPath, now: time.Now,
		exchange: func(_ context.Context, _ *oauth2.Config, code string) (*oauth2.Token, error) {
			if code == "no-refresh" {
				return &oauth2.Token{AccessToken: "a"}, nil
			}
			return &oauth2.Token{AccessToken: "a", RefreshToken: "refresh-" + code}, nil
		},
		lookupEmail: func(context.Context, *oauth2.Config, *oauth2.Token) (string, error) {
			return "akun@perusahaan.test", nil
		},
	}
}

const testClientID = "123-abc.apps.googleusercontent.com"

func TestSaveClientValidatesAndHidesSecret(t *testing.T) {
	store := &fakeConnectionStore{}
	service := newTestConnectionService(t, store)
	actor := auth.Principal{UserID: "u1"}
	if _, err := service.SaveClient(context.Background(), actor, auth.ClientMeta{}, "bukan-client-id", "s"); !errors.Is(err, ErrClientIDInvalid) {
		t.Fatalf("invalid client id: %v", err)
	}
	if _, err := service.SaveClient(context.Background(), actor, auth.ClientMeta{}, testClientID, ""); !errors.Is(err, ErrClientSecretRequired) {
		t.Fatalf("missing secret: %v", err)
	}
	status, err := service.SaveClient(context.Background(), actor, auth.ClientMeta{}, testClientID, "GOCSPX-secret")
	if err != nil {
		t.Fatal(err)
	}
	if !status.HasClientSecret || status.Connected || status.ClientID != testClientID {
		t.Fatalf("status = %+v", status)
	}
	if strings.Contains(store.record.ClientSecretEnc, "GOCSPX") {
		t.Fatal("client secret stored in plain text")
	}
	// Same client ID without a new secret keeps the stored one.
	if _, err := service.SaveClient(context.Background(), actor, auth.ClientMeta{}, testClientID, ""); err != nil {
		t.Fatalf("resave without secret: %v", err)
	}
}

func TestConnectFlow(t *testing.T) {
	store := &fakeConnectionStore{}
	service := newTestConnectionService(t, store)
	actor := auth.Principal{UserID: "u1"}
	ctx := context.Background()
	if _, err := service.AuthURL(ctx, actor); !errors.Is(err, ErrGoogleClientMissing) {
		t.Fatalf("auth url without client: %v", err)
	}
	if _, err := service.SaveClient(ctx, actor, auth.ClientMeta{}, testClientID, "GOCSPX-secret"); err != nil {
		t.Fatal(err)
	}
	authURL, err := service.AuthURL(ctx, actor)
	if err != nil {
		t.Fatal(err)
	}
	parsed, _ := url.Parse(authURL)
	query := parsed.Query()
	if query.Get("access_type") != "offline" || query.Get("prompt") != "consent" || query.Get("redirect_uri") != service.redirectURI {
		t.Fatalf("auth url query = %v", query)
	}
	if !strings.Contains(query.Get("scope"), "auth/drive") || !strings.Contains(query.Get("scope"), "auth/spreadsheets") {
		t.Fatalf("scopes = %q", query.Get("scope"))
	}
	state := query.Get("state")

	// Another user cannot use this state.
	if _, err := service.Callback(ctx, auth.Principal{UserID: "u2"}, auth.ClientMeta{}, state, "code"); !errors.Is(err, ErrOAuthStateInvalid) {
		t.Fatalf("callback by other user: %v", err)
	}
	// The state is single use: it was consumed by the failed attempt above.
	authURL, _ = service.AuthURL(ctx, actor)
	parsed, _ = url.Parse(authURL)
	state = parsed.Query().Get("state")
	status, err := service.Callback(ctx, actor, auth.ClientMeta{}, state, "code")
	if err != nil {
		t.Fatal(err)
	}
	if !status.Connected || status.AccountEmail != "akun@perusahaan.test" {
		t.Fatalf("status after callback = %+v", status)
	}
	if strings.Contains(store.record.RefreshTokenEnc, "refresh-code") {
		t.Fatal("refresh token stored in plain text")
	}
	if _, err := service.Callback(ctx, actor, auth.ClientMeta{}, state, "code"); !errors.Is(err, ErrOAuthStateInvalid) {
		t.Fatalf("reused state: %v", err)
	}

	authURL, _ = service.AuthURL(ctx, actor)
	parsed, _ = url.Parse(authURL)
	if _, err := service.Callback(ctx, actor, auth.ClientMeta{}, parsed.Query().Get("state"), "no-refresh"); !errors.Is(err, ErrNoRefreshToken) {
		t.Fatalf("callback without refresh token: %v", err)
	}

	status, err = service.Disconnect(ctx, actor, auth.ClientMeta{})
	if err != nil || status.Connected {
		t.Fatalf("disconnect = %+v, %v", status, err)
	}
}

func TestRevokedTokenError(t *testing.T) {
	if !isRevokedTokenError(&oauth2.RetrieveError{ErrorCode: "invalid_grant"}) {
		t.Fatal("invalid_grant must count as revoked")
	}
	if isRevokedTokenError(errors.New("dial tcp: timeout")) {
		t.Fatal("network errors are not revoked grants")
	}
}
