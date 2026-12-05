package pertamina

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"golang.org/x/oauth2"
	"golang.org/x/oauth2/google"
	"google.golang.org/api/drive/v3"
	"google.golang.org/api/option"
	"google.golang.org/api/sheets/v4"
)

// Errors of the Google connection, mapped to Indonesian messages by the API layer.
var (
	ErrGoogleClientMissing  = errors.New("google oauth client is not configured")
	ErrGoogleNotConnected   = errors.New("google account is not connected")
	ErrGoogleReconnect      = errors.New("google access expired or was revoked; connect the account again")
	ErrOAuthStateInvalid    = errors.New("google sign-in request is invalid or expired")
	ErrNoRefreshToken       = errors.New("google did not return a refresh token")
	ErrClientIDInvalid      = errors.New("client id must end with .apps.googleusercontent.com")
	ErrClientSecretRequired = errors.New("client secret is required")
)

// googleScopes: full Drive (the Pertamina folders were not created by Konkit,
// so drive.file is not enough) and Sheets.
var googleScopes = []string{drive.DriveScope, sheets.SpreadsheetsScope}

const (
	purposeClientSecret = "client_secret"
	purposeRefreshToken = "refresh_token"
	oauthStateTTL       = 10 * time.Minute
	// CallbackPath is where Google sends the browser back after consent.
	CallbackPath = "/api/v1/pertamina/google/callback"
)

// ZoneAccount is the Google account one zone writes its workbook and Drive with.
type ZoneAccount struct {
	ZoneID       string     `json:"zone_id"`
	Connected    bool       `json:"connected"`
	AccountEmail string     `json:"account_email"`
	ConnectedAt  *time.Time `json:"connected_at,omitempty"`
	LastError    string     `json:"last_error"`
}

// ConnectionStatus is what the browser may see of the Google connection: the
// app-wide OAuth client and the account of every zone. Secrets never leave the
// server.
type ConnectionStatus struct {
	ClientID        string        `json:"client_id"`
	HasClientSecret bool          `json:"has_client_secret"`
	RedirectURI     string        `json:"redirect_uri"`
	Accounts        []ZoneAccount `json:"accounts"`
}

// Account returns the account of a zone (not connected when there is none).
func (s ConnectionStatus) Account(zoneID string) ZoneAccount {
	for _, account := range s.Accounts {
		if account.ZoneID == zoneID {
			return account
		}
	}
	return ZoneAccount{ZoneID: zoneID}
}

// connectionRecord is the OAuth client (pertamina_google_connection) with the
// stored accounts (pertamina_google_accounts).
type connectionRecord struct {
	ClientID        string
	ClientSecretEnc string
	Accounts        []accountRecord
}

// accountRecord is one row of pertamina_google_accounts.
type accountRecord struct {
	ZoneID          string
	RefreshTokenEnc string
	AccountEmail    string
	ConnectedAt     *time.Time
	LastError       string
}

func (r connectionRecord) account(zoneID string) accountRecord {
	for _, account := range r.Accounts {
		if account.ZoneID == zoneID {
			return account
		}
	}
	return accountRecord{ZoneID: zoneID}
}

func (r connectionRecord) status(redirectURI string) ConnectionStatus {
	status := ConnectionStatus{
		ClientID:        r.ClientID,
		HasClientSecret: r.ClientSecretEnc != "",
		RedirectURI:     redirectURI,
		Accounts:        make([]ZoneAccount, 0, len(r.Accounts)),
	}
	for _, account := range r.Accounts {
		status.Accounts = append(status.Accounts, ZoneAccount{
			ZoneID: account.ZoneID, Connected: account.RefreshTokenEnc != "", AccountEmail: account.AccountEmail,
			ConnectedAt: account.ConnectedAt, LastError: account.LastError,
		})
	}
	return status
}

// validateClientID accepts only the Web client ID format Google issues.
func validateClientID(clientID string) (string, error) {
	clientID = strings.TrimSpace(clientID)
	if !strings.HasSuffix(clientID, ".apps.googleusercontent.com") || strings.ContainsAny(clientID, " \t\r\n") {
		return "", ErrClientIDInvalid
	}
	return clientID, nil
}

func oauthConfig(clientID, clientSecret, redirectURI string) *oauth2.Config {
	return &oauth2.Config{
		ClientID:     clientID,
		ClientSecret: clientSecret,
		Endpoint:     google.Endpoint,
		RedirectURL:  redirectURI,
		Scopes:       googleScopes,
	}
}

// newOAuthState returns a random state for the consent URL and the hash that
// is stored (the raw state only travels through the browser).
func newOAuthState() (state, hash string, err error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", "", fmt.Errorf("generate oauth state: %w", err)
	}
	state = base64.RawURLEncoding.EncodeToString(raw)
	return state, hashOAuthState(state), nil
}

func hashOAuthState(state string) string {
	sum := sha256.Sum256([]byte(state))
	return hex.EncodeToString(sum[:])
}

// isRevokedTokenError reports whether a token refresh failed because the
// grant is gone (revoked, expired in Testing mode, or password change), as
// opposed to a temporary network problem.
func isRevokedTokenError(err error) bool {
	var retrieve *oauth2.RetrieveError
	if errors.As(err, &retrieve) {
		return retrieve.ErrorCode == "invalid_grant" || retrieve.ErrorCode == "unauthorized_client"
	}
	return false
}

// googleClients are the Drive and Sheets services for the connected account.
type googleClients struct {
	Drive  *drive.Service
	Sheets *sheets.Service
}

func newGoogleClients(ctx context.Context, config *oauth2.Config, refreshToken string) (googleClients, error) {
	source := config.TokenSource(context.WithoutCancel(ctx), &oauth2.Token{RefreshToken: refreshToken})
	driveService, err := drive.NewService(ctx, option.WithTokenSource(source))
	if err != nil {
		return googleClients{}, fmt.Errorf("create drive client: %w", err)
	}
	sheetsService, err := sheets.NewService(ctx, option.WithTokenSource(source))
	if err != nil {
		return googleClients{}, fmt.Errorf("create sheets client: %w", err)
	}
	return googleClients{Drive: driveService, Sheets: sheetsService}, nil
}
