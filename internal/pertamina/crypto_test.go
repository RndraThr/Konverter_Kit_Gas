package pertamina

import (
	"errors"
	"strings"
	"testing"
)

const testSessionSecret = "0123456789abcdef0123456789abcdef"

func TestSealerRoundTrip(t *testing.T) {
	s, err := newSealer(testSessionSecret)
	if err != nil {
		t.Fatal(err)
	}
	sealed, err := s.seal("refresh_token", "1//token-value")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(sealed, "token-value") {
		t.Fatalf("sealed value leaks the plain text: %q", sealed)
	}
	plain, err := s.open("refresh_token", sealed)
	if err != nil || plain != "1//token-value" {
		t.Fatalf("open = %q, %v", plain, err)
	}
}

func TestSealerRejectsOtherPurposeAndOtherKey(t *testing.T) {
	s, _ := newSealer(testSessionSecret)
	sealed, _ := s.seal("client_secret", "secret")
	if _, err := s.open("refresh_token", sealed); !errors.Is(err, ErrSecretUnreadable) {
		t.Fatalf("open with other purpose: %v", err)
	}
	other, _ := newSealer(strings.Repeat("z", 32))
	if _, err := other.open("client_secret", sealed); !errors.Is(err, ErrSecretUnreadable) {
		t.Fatalf("open with other key: %v", err)
	}
	if _, err := s.open("client_secret", "not base64 !!"); !errors.Is(err, ErrSecretUnreadable) {
		t.Fatalf("open garbage: %v", err)
	}
}

func TestSealerNeedsLongSecret(t *testing.T) {
	if _, err := newSealer("short"); err == nil {
		t.Fatal("expected an error for a short session secret")
	}
}
