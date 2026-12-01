package uploads

import (
	"errors"
	"io"
	"os"
	"strings"
	"testing"
	"testing/iotest"
	"time"
)

func TestStoreContinuesAfterBrokenConnection(t *testing.T) {
	s, err := New(t.TempDir(), 100)
	if err != nil {
		t.Fatal(err)
	}
	broken := io.MultiReader(strings.NewReader("abcd"), iotest.ErrReader(io.ErrUnexpectedEOF))
	if n, err := s.Append("u", "k", 0, 10, 50, broken); n != 4 || err == nil {
		t.Fatalf("broken piece = %d, %v", n, err)
	}
	if n, done := s.Offset("u", "k"); n != 4 || done {
		t.Fatalf("offset = %d %v", n, done)
	}
	if n, _ := s.Offset("other", "k"); n != 0 {
		t.Fatal("another user sees the file")
	}
	if n, err := s.Append("u", "k", 2, 10, 50, strings.NewReader("x")); n != 4 || !errors.Is(err, ErrOffset) {
		t.Fatalf("wrong offset = %d, %v", n, err)
	}
	always := func(error) bool { return true }
	stored := 0
	store := func(r io.Reader, _ int64) (any, error) {
		stored++
		b, _ := io.ReadAll(r)
		return map[string]string{"content": string(b)}, nil
	}
	if _, err := s.Finish("u", "k", store, always); !errors.Is(err, ErrIncomplete) {
		t.Fatalf("finish early = %v", err)
	}
	if n, err := s.Append("u", "k", 4, 10, 50, strings.NewReader("efghijEXTRA")); n != 10 || err != nil {
		t.Fatalf("rest = %d, %v", n, err)
	}
	busy := errors.New("busy")
	if _, err := s.Finish("u", "k", func(io.Reader, int64) (any, error) { return nil, busy }, always); !errors.Is(err, busy) {
		t.Fatal(err)
	}
	for range 2 { // the answer of the first one may be lost
		got, err := s.Finish("u", "k", store, always)
		if err != nil || string(got) != `{"content":"abcdefghij"}` {
			t.Fatalf("finish = %s, %v", got, err)
		}
	}
	if stored != 1 {
		t.Fatalf("stored %d times", stored)
	}
	if _, done := s.Offset("u", "k"); !done {
		t.Fatal("not reported as finished")
	}
	if left := s.reserved(); left != 0 {
		t.Fatalf("%d bytes left", left)
	}
}

func TestStoreLimits(t *testing.T) {
	s, _ := New(t.TempDir(), 100)
	put := func(key string, total int64) error {
		_, err := s.Append("u", key, 0, total, 80, strings.NewReader("x"))
		return err
	}
	if err := put("big", 81); !errors.Is(err, ErrTooLarge) {
		t.Fatal(err)
	}
	if err := put("a", 80); err != nil {
		t.Fatal(err)
	}
	if err := put("b", 30); !errors.Is(err, ErrFull) {
		t.Fatal(err)
	}
	// Left alone long enough, the first one makes room.
	p, _ := s.find(s.name("u", "a"))
	old := time.Now().Add(-3 * time.Hour)
	if err := os.Chtimes(p.path, old, old); err != nil {
		t.Fatal(err)
	}
	if err := put("b", 30); err != nil {
		t.Fatal(err)
	}
	// Another file under the key starts over; a refused file is dropped.
	if err := put("b", 1); err != nil {
		t.Fatal(err)
	}
	refused := errors.New("refused")
	_, err := s.Finish("u", "b", func(io.Reader, int64) (any, error) { return nil, refused }, func(error) bool { return false })
	if !errors.Is(err, refused) || s.reserved() != 0 {
		t.Fatalf("%v, %d left", err, s.reserved())
	}
	unlock, _ := s.lock(s.name("u", "c"))
	if err := put("c", 5); !errors.Is(err, ErrBusy) {
		t.Fatal(err)
	}
	unlock()
}
