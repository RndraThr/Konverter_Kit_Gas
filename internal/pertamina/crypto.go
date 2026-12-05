package pertamina

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
)

// ErrSecretUnreadable means a stored Google secret can no longer be decrypted,
// usually because SESSION_SECRET changed. The fix is to connect the account again.
var ErrSecretUnreadable = errors.New("stored google secret cannot be decrypted")

const sealerInfo = "konkit pertamina google v1"

// sealer encrypts the Google OAuth client secret and refresh token at rest
// with AES-256-GCM. The key is derived from SESSION_SECRET, so no new
// configuration is needed. Each value is bound to its purpose through the
// additional data, so a ciphertext copied into another column does not open.
type sealer struct{ aead cipher.AEAD }

func newSealer(sessionSecret string) (*sealer, error) {
	if len(sessionSecret) < 32 {
		return nil, errors.New("session secret is too short to derive an encryption key")
	}
	key, err := hkdf.Key(sha256.New, []byte(sessionSecret), nil, sealerInfo, 32)
	if err != nil {
		return nil, fmt.Errorf("derive encryption key: %w", err)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("create cipher: %w", err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("create gcm: %w", err)
	}
	return &sealer{aead: aead}, nil
}

func (s *sealer) seal(purpose, plain string) (string, error) {
	nonce := make([]byte, s.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", fmt.Errorf("generate nonce: %w", err)
	}
	sealed := s.aead.Seal(nonce, nonce, []byte(plain), []byte(purpose))
	return base64.StdEncoding.EncodeToString(sealed), nil
}

func (s *sealer) open(purpose, sealed string) (string, error) {
	raw, err := base64.StdEncoding.DecodeString(sealed)
	if err != nil || len(raw) < s.aead.NonceSize() {
		return "", ErrSecretUnreadable
	}
	nonce, body := raw[:s.aead.NonceSize()], raw[s.aead.NonceSize():]
	plain, err := s.aead.Open(nil, nonce, body, []byte(purpose))
	if err != nil {
		return "", ErrSecretUnreadable
	}
	return string(plain), nil
}
