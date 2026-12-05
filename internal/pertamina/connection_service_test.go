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

type fakeState struct{ user, zone string }

type fakeConnectionStore struct {
	record connectionRecord
	zones  map[string]bool
	states map[string]fakeState // hash -> owner
}

func (f *fakeConnectionStore) loadConnection(context.Context) (connectionRecord, error) {
	copied := f.record
	copied.Accounts = append([]accountRecord(nil), f.record.Accounts...)
	return copied, nil
}

func (f *fakeConnectionStore) zoneExists(_ context.Context, zoneID string) (bool, error) {
	return f.zones[zoneID], nil
}

func (f *fakeConnectionStore) saveClient(_ context.Context, _ auth.Principal, _ auth.ClientMeta, clientID, secretEnc string) error {
	if f.record.ClientID != clientID || secretEnc != "" {
		for i := range f.record.Accounts {
			f.record.Accounts[i].RefreshTokenEnc, f.record.Accounts[i].AccountEmail = "", ""
		}
	}
	f.record.ClientID = clientID
	if secretEnc != "" {
		f.record.ClientSecretEnc = secretEnc
	}
	return nil
}

func (f *fakeConnectionStore) createOAuthState(_ context.Context, userID, zoneID, hash string, _ time.Time) error {
	if f.states == nil {
		f.states = map[string]fakeState{}
	}
	f.states[hash] = fakeState{user: userID, zone: zoneID}
	return nil
}

func (f *fakeConnectionStore) consumeOAuthState(_ context.Context, userID, hash string) (string, error) {
	owner, ok := f.states[hash]
	delete(f.states, hash)
	if !ok || owner.user != userID {
		return "", nil
	}
	return owner.zone, nil
}

func (f *fakeConnectionStore) saveToken(_ context.Context, _ auth.Principal, _ auth.ClientMeta, zoneID, refreshEnc, email string, _ []string) error {
	for i := range f.record.Accounts {
		if f.record.Accounts[i].ZoneID == zoneID {
			f.record.Accounts[i].RefreshTokenEnc, f.record.Accounts[i].AccountEmail = refreshEnc, email
			return nil
		}
	}
	f.record.Accounts = append(f.record.Accounts, accountRecord{ZoneID: zoneID, RefreshTokenEnc: refreshEnc, AccountEmail: email})
	return nil
}

func (f *fakeConnectionStore) clearToken(_ context.Context, _ auth.Principal, _ auth.ClientMeta, zoneID string) error {
	kept := f.record.Accounts[:0]
	for _, account := range f.record.Accounts {
		if account.ZoneID != zoneID {
			kept = append(kept, account)
		}
	}
	f.record.Accounts = kept
	return nil
}

func (f *fakeConnectionStore) setConnectionError(_ context.Context, zoneID, message string) error {
	for i := range f.record.Accounts {
		if f.record.Accounts[i].ZoneID == zoneID {
			f.record.Accounts[i].LastError = message
		}
	}
	return nil
}

func newTestConnectionService(t *testing.T, store *fakeConnectionStore) *ConnectionService {
	t.Helper()
	s, err := newSealer(testSessionSecret)
	if err != nil {
		t.Fatal(err)
	}
	if store.zones == nil {
		store.zones = map[string]bool{"zona-1": true, "zona-2": true}
	}
	return &ConnectionService{
		store: store, sealer: s, redirectURI: "https://konkit.example" + CallbackPath, now: time.Now,
		exchange: func(_ context.Context, _ *oauth2.Config, code string) (*oauth2.Token, error) {
			if code == "no-refresh" {
				return &oauth2.Token{AccessToken: "a"}, nil
			}
			return &oauth2.Token{AccessToken: "a", RefreshToken: "refresh-" + code}, nil
		},
		lookupEmail: func(_ context.Context, _ *oauth2.Config, token *oauth2.Token) (string, error) {
			return strings.TrimPrefix(token.RefreshToken, "refresh-") + "@perusahaan.test", nil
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
	if !status.HasClientSecret || len(status.Accounts) != 0 || status.ClientID != testClientID {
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

func connectZone(t *testing.T, service *ConnectionService, actor auth.Principal, zoneID, code string) ConnectionStatus {
	t.Helper()
	authURL, err := service.AuthURL(context.Background(), actor, zoneID)
	if err != nil {
		t.Fatal(err)
	}
	parsed, _ := url.Parse(authURL)
	status, err := service.Callback(context.Background(), actor, auth.ClientMeta{}, parsed.Query().Get("state"), code)
	if err != nil {
		t.Fatal(err)
	}
	return status
}

func TestConnectFlow(t *testing.T) {
	store := &fakeConnectionStore{}
	service := newTestConnectionService(t, store)
	actor := auth.Principal{UserID: "u1"}
	ctx := context.Background()
	if _, err := service.AuthURL(ctx, actor, "zona-1"); !errors.Is(err, ErrGoogleClientMissing) {
		t.Fatalf("auth url without client: %v", err)
	}
	if _, err := service.SaveClient(ctx, actor, auth.ClientMeta{}, testClientID, "GOCSPX-secret"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.AuthURL(ctx, actor, ""); !errors.Is(err, ErrZoneNotFound) {
		t.Fatalf("auth url without zone: %v", err)
	}
	if _, err := service.AuthURL(ctx, actor, "zona-9"); !errors.Is(err, ErrZoneNotFound) {
		t.Fatalf("auth url for unknown zone: %v", err)
	}
	authURL, err := service.AuthURL(ctx, actor, "zona-1")
	if err != nil {
		t.Fatal(err)
	}
	parsed, _ := url.Parse(authURL)
	query := parsed.Query()
	if query.Get("access_type") != "offline" || !strings.Contains(query.Get("prompt"), "consent") ||
		!strings.Contains(query.Get("prompt"), "select_account") || query.Get("redirect_uri") != service.redirectURI {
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
	if _, err := service.Callback(ctx, actor, auth.ClientMeta{}, state, "code"); !errors.Is(err, ErrOAuthStateInvalid) {
		t.Fatalf("reused state: %v", err)
	}

	status := connectZone(t, service, actor, "zona-1", "zona1")
	if account := status.Account("zona-1"); !account.Connected || account.AccountEmail != "zona1@perusahaan.test" {
		t.Fatalf("zona 1 after callback = %+v", account)
	}
	if status.Account("zona-2").Connected {
		t.Fatal("zona 2 must stay disconnected")
	}
	for _, account := range store.record.Accounts {
		if strings.Contains(account.RefreshTokenEnc, "refresh-") {
			t.Fatal("refresh token stored in plain text")
		}
	}

	// Each zone keeps its own account.
	status = connectZone(t, service, actor, "zona-2", "zona2")
	if status.Account("zona-1").AccountEmail != "zona1@perusahaan.test" || status.Account("zona-2").AccountEmail != "zona2@perusahaan.test" {
		t.Fatalf("accounts = %+v", status.Accounts)
	}
	if connected, _ := service.connected(ctx, "zona-2"); !connected {
		t.Fatal("zona 2 should be connected")
	}

	authURL, _ = service.AuthURL(ctx, actor, "zona-1")
	parsed, _ = url.Parse(authURL)
	if _, err := service.Callback(ctx, actor, auth.ClientMeta{}, parsed.Query().Get("state"), "no-refresh"); !errors.Is(err, ErrNoRefreshToken) {
		t.Fatalf("callback without refresh token: %v", err)
	}

	status, err = service.Disconnect(ctx, actor, auth.ClientMeta{}, "zona-2")
	if err != nil || status.Account("zona-2").Connected || !status.Account("zona-1").Connected {
		t.Fatalf("disconnect zona 2 = %+v, %v", status, err)
	}
	if _, err := service.clients(ctx, "zona-2"); !errors.Is(err, ErrGoogleNotConnected) {
		t.Fatalf("clients of a disconnected zone: %v", err)
	}

	// A new client secret drops every account (their tokens belong to the old client).
	status, err = service.SaveClient(ctx, actor, auth.ClientMeta{}, testClientID, "GOCSPX-new")
	if err != nil || status.Account("zona-1").Connected {
		t.Fatalf("after new secret = %+v, %v", status, err)
	}
}

func TestNoteGoogleErrorMarksTheZone(t *testing.T) {
	store := &fakeConnectionStore{record: connectionRecord{Accounts: []accountRecord{{ZoneID: "zona-1", RefreshTokenEnc: "x"}, {ZoneID: "zona-2", RefreshTokenEnc: "y"}}}}
	service := newTestConnectionService(t, store)
	err := service.noteGoogleError(context.Background(), "zona-2", &oauth2.RetrieveError{ErrorCode: "invalid_grant"})
	if !errors.Is(err, ErrGoogleReconnect) {
		t.Fatalf("err = %v", err)
	}
	if store.record.Accounts[0].LastError != "" || store.record.Accounts[1].LastError == "" {
		t.Fatalf("accounts = %+v", store.record.Accounts)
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
