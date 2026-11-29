package media

import (
	"bytes"
	"context"
	"io"
	"testing"
)

type countingDriveAPI struct {
	driveFilesAPI
	downloads int
}

func (c *countingDriveAPI) downloadFile(ctx context.Context, id string) (io.ReadCloser, error) {
	c.downloads++
	return c.driveFilesAPI.downloadFile(ctx, id)
}

func newCachedTestStorage(maxBytes, maxItem int64) (*CachedDriveStorage, *countingDriveAPI) {
	api := &countingDriveAPI{driveFilesAPI: newFakeDriveFilesAPI()}
	drive := &GoogleDriveStorage{api: api, cache: newFakeFolderCache(), rootFolderID: "root-1"}
	return NewCachedDriveStorage(drive, maxBytes, maxItem), api
}

func readAll(t *testing.T, s Storage, key string) string {
	t.Helper()
	reader, err := s.Open(context.Background(), key)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	data, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestCachedDriveStorageServesPDFFromMemoryAfterPut(t *testing.T) {
	storage, api := newCachedTestStorage(1<<20, 1<<10)
	key, _, _, err := storage.Put(context.Background(), "ba", []string{"BA"}, bytes.NewBufferString("%PDF-1.7 final"))
	if err != nil {
		t.Fatal(err)
	}
	if got := readAll(t, storage, key); got != "%PDF-1.7 final" || api.downloads != 0 {
		t.Fatalf("got %q after %d downloads, want cached PDF and no download", got, api.downloads)
	}
}

func TestCachedDriveStorageCachesPhotosOnFirstOpenOnly(t *testing.T) {
	storage, api := newCachedTestStorage(1<<20, 1<<10)
	key, _, _, err := storage.Put(context.Background(), "photo", []string{"FOTO"}, bytes.NewBufferString("\xff\xd8 jpeg"))
	if err != nil {
		t.Fatal(err)
	}
	readAll(t, storage, key)
	readAll(t, storage, key)
	if api.downloads != 1 {
		t.Fatalf("downloads=%d, want 1 (photo not kept on upload, kept after first open)", api.downloads)
	}
}

func TestCachedDriveStorageStreamsLargeFilesWithoutKeeping(t *testing.T) {
	storage, api := newCachedTestStorage(1<<20, 8)
	large := "%PDF-much-longer-than-eight-bytes"
	key, _, _, err := storage.Put(context.Background(), "big", []string{"BA"}, bytes.NewBufferString(large))
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if got := readAll(t, storage, key); got != large {
			t.Fatalf("got %q, want %q", got, large)
		}
	}
	if api.downloads != 2 {
		t.Fatalf("downloads=%d, want 2 (too large to cache)", api.downloads)
	}
}

func TestCachedDriveStorageForgetsReplacedAndDeletedContent(t *testing.T) {
	storage, _ := newCachedTestStorage(1<<20, 1<<10)
	key, _, _, err := storage.Put(context.Background(), "scan", []string{"BA"}, bytes.NewBufferString("%PDF old"))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := Replace(context.Background(), storage, key, bytes.NewBufferString("%PDF new")); err != nil {
		t.Fatal(err)
	}
	if got := readAll(t, storage, key); got != "%PDF new" {
		t.Fatalf("got %q after replace, want new content", got)
	}
	if err := storage.Delete(context.Background(), key); err != nil {
		t.Fatal(err)
	}
	if _, err := storage.Open(context.Background(), key); err == nil {
		t.Fatal("open after delete served a stale cached copy")
	}
}

func TestReadCacheEvictsLeastRecentlyUsed(t *testing.T) {
	cache := newReadCache(10, 10)
	cache.put("a", []byte("aaaa"))
	cache.put("b", []byte("bbbb"))
	cache.get("a")
	cache.put("c", []byte("cccc"))
	if _, ok := cache.get("b"); ok {
		t.Fatal("b should be evicted as least recently used")
	}
	if _, ok := cache.get("a"); !ok {
		t.Fatal("a was used recently and should stay")
	}
	if cache.used != 8 {
		t.Fatalf("used=%d, want 8", cache.used)
	}
}

var _ MovableStorage = (*CachedDriveStorage)(nil)
var _ ReplaceableStorage = (*CachedDriveStorage)(nil)
var _ namedStorage = (*CachedDriveStorage)(nil)
