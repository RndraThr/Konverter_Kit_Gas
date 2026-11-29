package media

import (
	"bytes"
	"container/list"
	"context"
	"io"
	"sync"
)

// readCache keeps recently read files in memory, least recently used out
// first. Google Drive answers a download only after several seconds, even
// for a small PDF, so opening the same final BA again (every phone and every
// admin opens it) is served from here instead.
type readCache struct {
	mu       sync.Mutex
	maxBytes int64
	maxItem  int64
	used     int64
	order    *list.List // front = most recently used
	items    map[string]*list.Element
}

type readCacheEntry struct {
	key  string
	data []byte
}

func newReadCache(maxBytes, maxItem int64) *readCache {
	return &readCache{maxBytes: maxBytes, maxItem: maxItem, order: list.New(), items: map[string]*list.Element{}}
}

func (c *readCache) get(key string) ([]byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	element, ok := c.items[key]
	if !ok {
		return nil, false
	}
	c.order.MoveToFront(element)
	return element.Value.(*readCacheEntry).data, true
}

func (c *readCache) put(key string, data []byte) {
	size := int64(len(data))
	if key == "" || size == 0 || size > c.maxItem {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if element, ok := c.items[key]; ok {
		c.used -= int64(len(element.Value.(*readCacheEntry).data))
		c.order.Remove(element)
	}
	c.items[key] = c.order.PushFront(&readCacheEntry{key: key, data: data})
	c.used += size
	for c.used > c.maxBytes {
		oldest := c.order.Back()
		entry := oldest.Value.(*readCacheEntry)
		c.order.Remove(oldest)
		delete(c.items, entry.key)
		c.used -= int64(len(entry.data))
	}
}

func (c *readCache) drop(key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if element, ok := c.items[key]; ok {
		c.used -= int64(len(element.Value.(*readCacheEntry).data))
		c.order.Remove(element)
		delete(c.items, key)
	}
}

// CachedDriveStorage is GoogleDriveStorage with an in-memory read cache.
// Put, Move and EnsureFolders pass straight through; Open serves cached
// bytes; Replace and Delete forget the cached copy. A PDF stored through
// it (finalized BA) is cached right away, so its first open is fast too.
type CachedDriveStorage struct {
	*GoogleDriveStorage
	reads *readCache
}

// NewCachedDriveStorage keeps up to maxBytes of files, each at most maxItem
// bytes; larger files (videos) are streamed and never held.
func NewCachedDriveStorage(drive *GoogleDriveStorage, maxBytes, maxItem int64) *CachedDriveStorage {
	return &CachedDriveStorage{GoogleDriveStorage: drive, reads: newReadCache(maxBytes, maxItem)}
}

func (s *CachedDriveStorage) Open(ctx context.Context, storageKey string) (io.ReadCloser, error) {
	if data, ok := s.reads.get(storageKey); ok {
		return io.NopCloser(bytes.NewReader(data)), nil
	}
	reader, err := s.GoogleDriveStorage.Open(ctx, storageKey)
	if err != nil {
		return nil, err
	}
	head, err := io.ReadAll(io.LimitReader(reader, s.reads.maxItem+1))
	if err != nil {
		_ = reader.Close()
		return nil, err
	}
	if int64(len(head)) > s.reads.maxItem {
		// Too big to keep: hand back what was read plus the rest of the stream.
		return struct {
			io.Reader
			io.Closer
		}{io.MultiReader(bytes.NewReader(head), reader), reader}, nil
	}
	_ = reader.Close()
	s.reads.put(storageKey, head)
	return io.NopCloser(bytes.NewReader(head)), nil
}

func (s *CachedDriveStorage) Put(ctx context.Context, key string, folderPath []string, source io.Reader) (string, int64, string, error) {
	return s.PutNamed(ctx, key, key, folderPath, source)
}

func (s *CachedDriveStorage) PutNamed(ctx context.Context, key, filename string, folderPath []string, source io.Reader) (string, int64, string, error) {
	capture := &pdfCapture{limit: s.reads.maxItem}
	storageKey, size, checksum, err := s.GoogleDriveStorage.PutNamed(ctx, key, filename, folderPath, io.TeeReader(source, capture))
	if err == nil && capture.keep() && int64(capture.buf.Len()) == size {
		s.reads.put(storageKey, capture.buf.Bytes())
	}
	return storageKey, size, checksum, err
}

func (s *CachedDriveStorage) Replace(ctx context.Context, storageKey string, source io.Reader) (int64, string, error) {
	s.reads.drop(storageKey)
	size, checksum, err := s.GoogleDriveStorage.Replace(ctx, storageKey, source)
	s.reads.drop(storageKey)
	return size, checksum, err
}

func (s *CachedDriveStorage) Delete(ctx context.Context, storageKey string) error {
	s.reads.drop(storageKey)
	return s.GoogleDriveStorage.Delete(ctx, storageKey)
}

// pdfCapture copies an upload while it is a PDF no larger than limit. Photos
// are not kept on upload: during distribution they would push the BA out.
type pdfCapture struct {
	buf     bytes.Buffer
	limit   int64
	discard bool
}

func (p *pdfCapture) Write(data []byte) (int, error) {
	if p.discard {
		return len(data), nil
	}
	if int64(p.buf.Len()+len(data)) > p.limit {
		p.discard = true
		p.buf = bytes.Buffer{}
		return len(data), nil
	}
	p.buf.Write(data)
	if p.buf.Len() >= 4 && !bytes.HasPrefix(p.buf.Bytes(), []byte("%PDF")) {
		p.discard = true
		p.buf = bytes.Buffer{}
	}
	return len(data), nil
}

func (p *pdfCapture) keep() bool { return !p.discard && bytes.HasPrefix(p.buf.Bytes(), []byte("%PDF")) }
