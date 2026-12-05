package pertamina

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"konkit/internal/auth"

	"golang.org/x/oauth2"
)

// connectionStore is the part of Repository the connection service needs.
type connectionStore interface {
	loadConnection(ctx context.Context) (connectionRecord, error)
	zoneExists(ctx context.Context, zoneID string) (bool, error)
	saveClient(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, clientID, secretEnc string) error
	createOAuthState(ctx context.Context, userID, zoneID, stateHash string, expiresAt time.Time) error
	consumeOAuthState(ctx context.Context, userID, stateHash string) (string, error)
	saveToken(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, zoneID, refreshTokenEnc, email string, scopes []string) error
	clearToken(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, zoneID string) error
	setConnectionError(ctx context.Context, zoneID, message string) error
}

// accountLookup reads the signed-in account's email after the code exchange.
// Replaced in tests.
type accountLookup func(ctx context.Context, config *oauth2.Config, token *oauth2.Token) (string, error)

// ConnectionService manages the app's OAuth client and the company Google
// account of every zone, used for that zone's Pertamina workbook and Drive folders.
type ConnectionService struct {
	store       connectionStore
	sealer      *sealer
	redirectURI string
	now         func() time.Time
	exchange    func(ctx context.Context, config *oauth2.Config, code string) (*oauth2.Token, error)
	lookupEmail accountLookup
}

// NewConnectionService needs the app base URL (for the OAuth redirect URI)
// and SESSION_SECRET (for encrypting the stored secrets).
func NewConnectionService(repository *Repository, appBaseURL, sessionSecret string) (*ConnectionService, error) {
	s, err := newSealer(sessionSecret)
	if err != nil {
		return nil, err
	}
	return &ConnectionService{
		store:       repository,
		sealer:      s,
		redirectURI: strings.TrimRight(appBaseURL, "/") + CallbackPath,
		now:         time.Now,
		exchange: func(ctx context.Context, config *oauth2.Config, code string) (*oauth2.Token, error) {
			return config.Exchange(ctx, code)
		},
		lookupEmail: driveAccountEmail,
	}, nil
}

func driveAccountEmail(ctx context.Context, config *oauth2.Config, token *oauth2.Token) (string, error) {
	clients, err := newGoogleClients(ctx, config, token.RefreshToken)
	if err != nil {
		return "", err
	}
	about, err := clients.Drive.About.Get().Fields("user(emailAddress)").Context(ctx).Do()
	if err != nil {
		return "", fmt.Errorf("read google account: %w", err)
	}
	if about.User == nil {
		return "", nil
	}
	return about.User.EmailAddress, nil
}

// Status returns the connection as the browser may see it.
func (s *ConnectionService) Status(ctx context.Context) (ConnectionStatus, error) {
	record, err := s.store.loadConnection(ctx)
	if err != nil {
		return ConnectionStatus{}, err
	}
	return record.status(s.redirectURI), nil
}

// SaveClient stores the OAuth client ID and, when given, a new secret.
func (s *ConnectionService) SaveClient(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, clientID, clientSecret string) (ConnectionStatus, error) {
	clientID, err := validateClientID(clientID)
	if err != nil {
		return ConnectionStatus{}, err
	}
	record, err := s.store.loadConnection(ctx)
	if err != nil {
		return ConnectionStatus{}, err
	}
	clientSecret = strings.TrimSpace(clientSecret)
	if clientSecret == "" && (record.ClientSecretEnc == "" || record.ClientID != clientID) {
		return ConnectionStatus{}, ErrClientSecretRequired
	}
	secretEnc := ""
	if clientSecret != "" {
		if secretEnc, err = s.sealer.seal(purposeClientSecret, clientSecret); err != nil {
			return ConnectionStatus{}, err
		}
	}
	if err := s.store.saveClient(ctx, actor, meta, clientID, secretEnc); err != nil {
		return ConnectionStatus{}, err
	}
	return s.Status(ctx)
}

func (s *ConnectionService) config(record connectionRecord) (*oauth2.Config, error) {
	if record.ClientID == "" || record.ClientSecretEnc == "" {
		return nil, ErrGoogleClientMissing
	}
	secret, err := s.sealer.open(purposeClientSecret, record.ClientSecretEnc)
	if err != nil {
		return nil, err
	}
	return oauthConfig(record.ClientID, secret, s.redirectURI), nil
}

// AuthURL starts the consent flow for the signed-in user, for one zone's account.
func (s *ConnectionService) AuthURL(ctx context.Context, actor auth.Principal, zoneID string) (string, error) {
	zoneID = strings.TrimSpace(zoneID)
	if zoneID == "" {
		return "", ErrZoneNotFound
	}
	exists, err := s.store.zoneExists(ctx, zoneID)
	if err != nil {
		return "", err
	}
	if !exists {
		return "", ErrZoneNotFound
	}
	record, err := s.store.loadConnection(ctx)
	if err != nil {
		return "", err
	}
	config, err := s.config(record)
	if err != nil {
		return "", err
	}
	state, hash, err := newOAuthState()
	if err != nil {
		return "", err
	}
	if err := s.store.createOAuthState(ctx, actor.UserID, zoneID, hash, s.now().Add(oauthStateTTL)); err != nil {
		return "", err
	}
	// select_account: the browser is often signed in to another zone's account.
	return config.AuthCodeURL(state, oauth2.AccessTypeOffline, oauth2.SetAuthURLParam("prompt", "select_account consent")), nil
}

// Callback finishes the consent flow: checks the state, exchanges the code and
// stores the encrypted refresh token with the account email for the zone the
// flow was started for.
func (s *ConnectionService) Callback(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, state, code string) (ConnectionStatus, error) {
	if state == "" || code == "" {
		return ConnectionStatus{}, ErrOAuthStateInvalid
	}
	zoneID, err := s.store.consumeOAuthState(ctx, actor.UserID, hashOAuthState(state))
	if err != nil {
		return ConnectionStatus{}, err
	}
	if zoneID == "" {
		return ConnectionStatus{}, ErrOAuthStateInvalid
	}
	record, err := s.store.loadConnection(ctx)
	if err != nil {
		return ConnectionStatus{}, err
	}
	config, err := s.config(record)
	if err != nil {
		return ConnectionStatus{}, err
	}
	token, err := s.exchange(ctx, config, code)
	if err != nil {
		return ConnectionStatus{}, fmt.Errorf("exchange google code: %w", err)
	}
	if token.RefreshToken == "" {
		return ConnectionStatus{}, ErrNoRefreshToken
	}
	email, err := s.lookupEmail(ctx, config, token)
	if err != nil {
		return ConnectionStatus{}, err
	}
	refreshEnc, err := s.sealer.seal(purposeRefreshToken, token.RefreshToken)
	if err != nil {
		return ConnectionStatus{}, err
	}
	if err := s.store.saveToken(ctx, actor, meta, zoneID, refreshEnc, email, googleScopes); err != nil {
		return ConnectionStatus{}, err
	}
	return s.Status(ctx)
}

// Disconnect forgets one zone's account (the client ID and secret stay).
func (s *ConnectionService) Disconnect(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, zoneID string) (ConnectionStatus, error) {
	zoneID = strings.TrimSpace(zoneID)
	if zoneID == "" {
		return ConnectionStatus{}, ErrZoneNotFound
	}
	if err := s.store.clearToken(ctx, actor, meta, zoneID); err != nil {
		return ConnectionStatus{}, err
	}
	return s.Status(ctx)
}

// connected reports whether a zone has an account.
func (s *ConnectionService) connected(ctx context.Context, zoneID string) (bool, error) {
	record, err := s.store.loadConnection(ctx)
	if err != nil {
		return false, err
	}
	return record.account(zoneID).RefreshTokenEnc != "", nil
}

// clients returns Drive and Sheets services for a zone's account.
func (s *ConnectionService) clients(ctx context.Context, zoneID string) (googleClients, error) {
	record, err := s.store.loadConnection(ctx)
	if err != nil {
		return googleClients{}, err
	}
	account := record.account(zoneID)
	if account.RefreshTokenEnc == "" {
		return googleClients{}, ErrGoogleNotConnected
	}
	config, err := s.config(record)
	if err != nil {
		return googleClients{}, err
	}
	refreshToken, err := s.sealer.open(purposeRefreshToken, account.RefreshTokenEnc)
	if err != nil {
		return googleClients{}, err
	}
	return newGoogleClients(ctx, config, refreshToken)
}

// noteGoogleError keeps the latest Google failure of a zone for the UI and
// turns a revoked grant into ErrGoogleReconnect.
func (s *ConnectionService) noteGoogleError(ctx context.Context, zoneID string, err error) error {
	if err == nil {
		return nil
	}
	if isRevokedTokenError(err) {
		_ = s.store.setConnectionError(context.WithoutCancel(ctx), zoneID, "Akses Google dicabut atau kedaluwarsa. Hubungkan ulang akun Google zona ini.")
		return errors.Join(ErrGoogleReconnect, err)
	}
	return err
}
