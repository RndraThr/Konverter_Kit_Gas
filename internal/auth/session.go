package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"time"
)

const sessionTokenBytes = 32

type sessionStore interface {
	FindUserByIdentity(ctx context.Context, identity string) (User, error)
	CreateSession(ctx context.Context, userID string, tokenHash []byte, expiresAt time.Time, meta ClientMeta) error
	PrincipalForSession(ctx context.Context, tokenHash []byte, now time.Time) (Principal, error)
	DeleteSession(ctx context.Context, tokenHash []byte) error
	HasPermission(ctx context.Context, principal Principal, permission string) (bool, error)
	PermissionsForPrincipal(ctx context.Context, principal Principal) ([]string, error)
	RegencyScopeForPrincipal(ctx context.Context, principal Principal) (RegencyScope, error)
}

type Service struct {
	store       sessionStore
	sessionTTL  time.Duration
	rememberTTL time.Duration
	now         func() time.Time
	random      io.Reader
}

type sessionToken struct {
	raw  string
	hash []byte
}

func NewService(store sessionStore, sessionTTL, rememberTTL time.Duration) *Service {
	return &Service{
		store:       store,
		sessionTTL:  sessionTTL,
		rememberTTL: rememberTTL,
		now:         time.Now,
		random:      rand.Reader,
	}
}

func (s *Service) Login(ctx context.Context, identity, password string, remember bool, meta ClientMeta) (string, error) {
	user, err := s.store.FindUserByIdentity(ctx, identity)
	if errors.Is(err, ErrUserNotFound) {
		return "", ErrInvalidCredentials
	}
	if err != nil {
		return "", err
	}
	if !user.IsActive {
		return "", ErrInvalidCredentials
	}

	valid, err := VerifyPassword(password, user.PasswordHash)
	if err != nil {
		return "", fmt.Errorf("verify stored password: %w", err)
	}
	if !valid {
		return "", ErrInvalidCredentials
	}

	token, err := s.newToken()
	if err != nil {
		return "", err
	}
	ttl := s.sessionTTL
	if remember {
		ttl = s.rememberTTL
	}
	if err := s.store.CreateSession(ctx, user.ID, token.hash, s.now().Add(ttl), meta); err != nil {
		return "", err
	}
	return token.raw, nil
}

// sessionRenewer renews a "remember me" session that is still in use.
type sessionRenewer interface {
	RenewSession(ctx context.Context, tokenHash []byte, now time.Time, ttl, shortTTL time.Duration) error
}

func (s *Service) Authenticate(ctx context.Context, rawToken string) (Principal, error) {
	hash, err := hashSessionToken(rawToken)
	if err != nil {
		return Principal{}, ErrSessionNotFound
	}
	now := s.now()
	principal, err := s.store.PrincipalForSession(ctx, hash, now)
	if err != nil {
		return Principal{}, err
	}
	// A remembered session (the field app) does not run out while it is used:
	// a phone offline for days must not land on the login page, which needs
	// internet. Renewal is at most once a day per session.
	if renewer, ok := s.store.(sessionRenewer); ok && s.rememberTTL > s.sessionTTL {
		if err := renewer.RenewSession(ctx, hash, now, s.rememberTTL, s.sessionTTL); err != nil {
			return Principal{}, err
		}
	}
	return principal, nil
}

func (s *Service) Logout(ctx context.Context, rawToken string) error {
	hash, err := hashSessionToken(rawToken)
	if err != nil {
		return nil
	}
	return s.store.DeleteSession(ctx, hash)
}

func (s *Service) Can(ctx context.Context, principal Principal, permission string) (bool, error) {
	return s.store.HasPermission(ctx, principal, permission)
}

func (s *Service) Permissions(ctx context.Context, principal Principal) ([]string, error) {
	return s.store.PermissionsForPrincipal(ctx, principal)
}

func (s *Service) RegencyScope(ctx context.Context, principal Principal) (RegencyScope, error) {
	return s.store.RegencyScopeForPrincipal(ctx, principal)
}

func (s *Service) newToken() (sessionToken, error) {
	rawBytes := make([]byte, sessionTokenBytes)
	if _, err := io.ReadFull(s.random, rawBytes); err != nil {
		return sessionToken{}, fmt.Errorf("generate session token: %w", err)
	}
	hash := sha256.Sum256(rawBytes)
	return sessionToken{
		raw:  base64.RawURLEncoding.EncodeToString(rawBytes),
		hash: hash[:],
	}, nil
}

func hashSessionToken(rawToken string) ([]byte, error) {
	rawBytes, err := base64.RawURLEncoding.DecodeString(rawToken)
	if err != nil || len(rawBytes) != sessionTokenBytes {
		return nil, ErrSessionNotFound
	}
	hash := sha256.Sum256(rawBytes)
	return hash[:], nil
}

func SessionTokenHash(rawToken string) ([]byte, error) {
	return hashSessionToken(rawToken)
}
