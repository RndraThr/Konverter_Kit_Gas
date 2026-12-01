// Package uploads keeps files that are being sent in pieces. A broken
// connection only costs the piece being sent: the sender asks how much
// arrived and continues from there.
package uploads

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	ErrOffset     = errors.New("bagian berkas tidak berurutan")
	ErrTooLarge   = errors.New("berkas melebihi batas unggahan")
	ErrFull       = errors.New("ruang unggahan server penuh, dicoba lagi otomatis")
	ErrBusy       = errors.New("berkas ini sedang diproses")
	ErrIncomplete = errors.New("berkas belum lengkap")
)

const (
	partSuffix   = ".part"
	resultSuffix = ".done"
	// keep is how long an unfinished file or a result stays; idle is when an
	// unfinished file may make room for another one.
	keep = 24 * time.Hour
	idle = 2 * time.Hour
)

// Store is safe for concurrent use.
type Store struct {
	dir      string
	capacity int64

	mu   sync.Mutex
	busy map[string]bool
}

// New keeps files in dir. The files admitted never exceed capacity together.
func New(dir string, capacity int64) (*Store, error) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, fmt.Errorf("create upload directory: %w", err)
	}
	return &Store{dir: dir, capacity: capacity, busy: map[string]bool{}}, nil
}

// Each user has their own keys: nobody can continue another user's file.
func (s *Store) name(userID, key string) string {
	sum := sha256.Sum256([]byte(userID + "\x00" + key))
	return hex.EncodeToString(sum[:])
}

func (s *Store) lock(name string) (func(), error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.busy[name] {
		return nil, ErrBusy
	}
	s.busy[name] = true
	return func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		delete(s.busy, name)
	}, nil
}

type part struct {
	path  string
	size  int64
	total int64
}

// find returns the unfinished file of name; the total is part of its file name.
func (s *Store) find(name string) (part, bool) {
	matches, _ := filepath.Glob(filepath.Join(s.dir, name+"_*"+partSuffix))
	for _, path := range matches {
		if p, ok := partOf(path); ok {
			return p, true
		}
	}
	return part{}, false
}

func partOf(path string) (part, bool) {
	_, rawTotal, ok := strings.Cut(strings.TrimSuffix(filepath.Base(path), partSuffix), "_")
	if !ok {
		return part{}, false
	}
	total, err := strconv.ParseInt(rawTotal, 10, 64)
	if err != nil {
		return part{}, false
	}
	info, err := os.Stat(path)
	if err != nil {
		return part{}, false
	}
	return part{path: path, size: info.Size(), total: total}, true
}

// Offset is how many bytes of the file arrived, and whether it was finished.
func (s *Store) Offset(userID, key string) (int64, bool) {
	name := s.name(userID, key)
	if _, err := os.Stat(filepath.Join(s.dir, name+resultSuffix)); err == nil {
		return 0, true
	}
	p, _ := s.find(name)
	return p.size, false
}

// Append adds the bytes starting at offset and returns how many arrived in
// all. What was read before a broken connection is kept.
func (s *Store) Append(userID, key string, offset, total, maxTotal int64, source io.Reader) (int64, error) {
	if total <= 0 || total > maxTotal {
		return 0, ErrTooLarge
	}
	name := s.name(userID, key)
	unlock, err := s.lock(name)
	if err != nil {
		return 0, err
	}
	defer unlock()
	p, ok := s.find(name)
	if ok && p.total != total {
		// The sender has a different file now (e.g. the compressed video).
		_ = os.Remove(p.path)
		ok = false
	}
	if !ok {
		if offset != 0 {
			return 0, ErrOffset
		}
		if p, err = s.admit(name, total); err != nil {
			return 0, err
		}
	}
	if offset != p.size {
		return p.size, ErrOffset
	}
	file, err := os.OpenFile(p.path, os.O_WRONLY|os.O_APPEND, 0o640)
	if err != nil {
		return p.size, fmt.Errorf("open upload: %w", err)
	}
	written, copyErr := io.Copy(file, io.LimitReader(source, total-offset))
	closeErr := file.Close()
	if copyErr != nil {
		return offset + written, copyErr
	}
	if closeErr != nil {
		return offset, fmt.Errorf("close upload: %w", closeErr)
	}
	return offset + written, nil
}

// admit reserves room for the whole file, so a file that was started can
// always be completed.
func (s *Store) admit(name string, total int64) (part, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweep(keep)
	if s.reserved()+total > s.capacity {
		s.sweep(idle)
		if s.reserved()+total > s.capacity {
			return part{}, ErrFull
		}
	}
	p := part{path: filepath.Join(s.dir, fmt.Sprintf("%s_%d%s", name, total, partSuffix)), total: total}
	file, err := os.OpenFile(p.path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
	if err != nil {
		return part{}, fmt.Errorf("create upload: %w", err)
	}
	return p, file.Close()
}

func (s *Store) reserved() (sum int64) {
	matches, _ := filepath.Glob(filepath.Join(s.dir, "*"+partSuffix))
	for _, path := range matches {
		if p, ok := partOf(path); ok {
			sum += p.total
		}
	}
	return sum
}

func (s *Store) sweep(partAge time.Duration) {
	entries, _ := os.ReadDir(s.dir)
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil {
			continue
		}
		age := partAge
		if strings.HasSuffix(entry.Name(), resultSuffix) {
			age = keep
		}
		name, _, _ := strings.Cut(strings.TrimSuffix(entry.Name(), resultSuffix), "_")
		if !s.busy[name] && time.Since(info.ModTime()) > age {
			_ = os.Remove(filepath.Join(s.dir, entry.Name()))
		}
	}
}

// Finish hands the complete file to store and remembers its answer, so asking
// again after a lost answer does not store the file twice. The file stays for
// another try when retry reports that the error may pass.
func (s *Store) Finish(userID, key string, store func(io.Reader, int64) (any, error), retry func(error) bool) (json.RawMessage, error) {
	name := s.name(userID, key)
	unlock, err := s.lock(name)
	if err != nil {
		return nil, err
	}
	defer unlock()
	resultPath := filepath.Join(s.dir, name+resultSuffix)
	if saved, err := os.ReadFile(resultPath); err == nil && json.Valid(saved) {
		return saved, nil
	}
	p, ok := s.find(name)
	if !ok || p.size != p.total {
		return nil, ErrIncomplete
	}
	file, err := os.Open(p.path)
	if err != nil {
		return nil, fmt.Errorf("open upload: %w", err)
	}
	result, err := store(file, p.total)
	_ = file.Close()
	if err != nil {
		if !retry(err) {
			_ = os.Remove(p.path)
		}
		return nil, err
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		return nil, fmt.Errorf("encode upload result: %w", err)
	}
	_ = os.WriteFile(resultPath, encoded, 0o640)
	_ = os.Remove(p.path)
	return encoded, nil
}
