import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { uploadRequest } from './upload';
import type { UploadTarget } from './uploadQueue';

vi.mock('./upload', () => ({ uploadRequest: vi.fn(), UPLOAD_STALLED_MESSAGE: 'Unggahan berhenti tanpa kabar, dicoba lagi' }));

const slot: UploadTarget = { kind: 'distribution-slot', slotId: 'slot-1' };
const activity: UploadTarget = { kind: 'activity', programId: 'program-1', regencyId: 'regency-1', activityType: 'rakor' };

async function freshQueue() {
  const module = await import('./uploadQueue');
  module.uploadQueue.start();
  return module.uploadQueue;
}

const JPEG_START = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

function photo(name: string) {
  return new File([JPEG_START, `bytes-${name}`], name, { type: 'image/jpeg' });
}

async function clearDatabase() {
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase('konkit-upload-queue');
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  vi.mocked(uploadRequest).mockReset();
  vi.resetModules();
  await clearDatabase();
});

afterEach(async () => {
  const { uploadQueue } = await import('./uploadQueue');
  uploadQueue.resetForTests();
});

test('uploads queued files one at a time, in order, with their form fields before the file', async () => {
  const resolvers: (() => void)[] = [];
  vi.mocked(uploadRequest).mockImplementation((_path, body) => new Promise((resolve) => { resolvers.push(() => resolve({ data: { id: (body.get('file') as File).name } })); }));
  const queue = await freshQueue();
  const completed: string[] = [];
  queue.onComplete(({ response }) => completed.push((response as { data: { id: string } }).data.id));

  queue.enqueue({ target: slot, label: 'Slot', fields: [['source', 'camera'], ['file_size', '9']], file: photo('first.jpg') });
  queue.enqueue({ target: activity, label: 'Rakor', fields: [['program_id', 'program-1']], file: photo('second.jpg') });

  await vi.waitFor(() => expect(uploadRequest).toHaveBeenCalledTimes(1));
  const [path, body] = vi.mocked(uploadRequest).mock.calls[0];
  expect(path).toBe('/api/v1/distribution/slots/slot-1/media');
  expect(Array.from(body.keys())).toEqual(['source', 'file_size', 'file']);
  expect(queue.getSnapshot().map((job) => job.status)).toEqual(['uploading', 'queued']);

  resolvers[0]();
  await vi.waitFor(() => expect(uploadRequest).toHaveBeenCalledTimes(2));
  expect(vi.mocked(uploadRequest).mock.calls[1][0]).toBe('/api/v1/activities/media');
  resolvers[1]();
  await vi.waitFor(() => expect(queue.getSnapshot()).toHaveLength(0));
  expect(completed).toEqual(['first.jpg', 'second.jpg']);
});

test('resumes an interrupted upload after the page is reloaded', async () => {
  vi.mocked(uploadRequest).mockImplementation(() => new Promise(() => undefined));
  const firstTab = await freshQueue();
  firstTab.enqueue({ target: slot, label: 'Slot', fields: [['source', 'gallery']], file: photo('bast.jpg') });
  await vi.waitFor(() => expect(uploadRequest).toHaveBeenCalledTimes(1));
  // Wait until the job has been written to IndexedDB, as it would be before a real reload.
  await vi.waitFor(async () => {
    const stored = await new Promise<number>((resolve) => {
      const open = indexedDB.open('konkit-upload-queue', 1);
      open.onsuccess = () => { const count = open.result.transaction('jobs').objectStore('jobs').count(); count.onsuccess = () => { resolve(count.result); open.result.close(); }; };
    });
    expect(stored).toBe(1);
  });

  // "Reload": the old page is gone and a new module instance starts from storage.
  firstTab.resetForTests();
  vi.resetModules();
  vi.mocked(uploadRequest).mockReset();
  vi.mocked(uploadRequest).mockResolvedValue({ data: { id: 'media-1' } });
  const reloaded = await freshQueue();

  await vi.waitFor(() => expect(uploadRequest).toHaveBeenCalledTimes(1));
  const [path, body] = vi.mocked(uploadRequest).mock.calls[0];
  expect(path).toBe('/api/v1/distribution/slots/slot-1/media');
  expect(body.get('source')).toBe('gallery');
  expect((body.get('file') as File).name).toBe('bast.jpg');
  await vi.waitFor(() => expect(reloaded.getSnapshot()).toHaveLength(0));
});

test('cancelling the active upload aborts it and moves on to the next file', async () => {
  const signals: AbortSignal[] = [];
  vi.mocked(uploadRequest).mockImplementation((_path, _body, options) => {
    signals.push(options!.signal!);
    return new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError'))));
  });
  const queue = await freshQueue();
  const first = queue.enqueue({ target: slot, label: 'Slot', fields: [], file: photo('a.jpg') });
  queue.enqueue({ target: slot, label: 'Slot', fields: [], file: photo('b.jpg') });
  await vi.waitFor(() => expect(uploadRequest).toHaveBeenCalledTimes(1));

  queue.cancel(first.id);

  expect(signals[0].aborted).toBe(true);
  await vi.waitFor(() => expect(uploadRequest).toHaveBeenCalledTimes(2));
  expect(queue.getSnapshot().map((job) => job.file.name)).toEqual(['b.jpg']);
});

test('a rejected upload waits for a manual retry while a dropped connection retries by itself', async () => {
  const { ApiError } = await import('./api');
  vi.mocked(uploadRequest)
    .mockRejectedValueOnce(new ApiError(409, 'slot_full', 'Slot sudah penuh'))
    .mockRejectedValueOnce(new Error('Koneksi terputus saat mengunggah berkas'))
    .mockResolvedValue({ data: {} });
  const queue = await freshQueue();
  const rejected = queue.enqueue({ target: slot, label: 'Slot', fields: [], file: photo('a.jpg') });
  queue.enqueue({ target: slot, label: 'Slot', fields: [], file: photo('b.jpg') });

  await vi.waitFor(() => expect(queue.getSnapshot().every((job) => job.status === 'error')).toBe(true));
  expect(queue.getSnapshot().map((job) => [job.errorMessage, job.autoRetry])).toEqual([['Slot sudah penuh', false], ['Koneksi terputus saat mengunggah berkas', true]]);

  // Coming back online retries only the connection failure.
  window.dispatchEvent(new Event('online'));
  await vi.waitFor(() => expect(queue.getSnapshot().map((job) => job.file.name)).toEqual(['a.jpg']));

  queue.retry(rejected.id);
  await vi.waitFor(() => expect(queue.getSnapshot()).toHaveLength(0));
  expect(uploadRequest).toHaveBeenCalledTimes(4);
});

test('the tab on screen takes the upload turn from a tab the phone put to sleep', async () => {
  // Another tab holds the lock and never uploads; only a steal is granted.
  const requests: { steal: boolean }[] = [];
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), {
    locks: {
      request: (_name: string, options: { steal?: boolean }, callback: () => Promise<void>) => {
        requests.push({ steal: Boolean(options.steal) });
        return options.steal ? Promise.resolve().then(callback) : new Promise(() => undefined);
      },
    },
  }));
  vi.mocked(uploadRequest).mockResolvedValue({ data: {} });
  const { uploadQueue, IDLE_TAKEOVER_MS } = await import('./uploadQueue');
  uploadQueue.start();
  await vi.waitFor(() => expect(requests).toEqual([{ steal: false }]));
  uploadQueue.enqueue({ target: slot, label: 'Slot', fields: [], file: photo('kk.jpg') });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(uploadRequest).not.toHaveBeenCalled();

  // Nothing moved for a while and the page is on screen: take over and upload.
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + IDLE_TAKEOVER_MS + 1);
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.waitFor(() => expect(uploadRequest).toHaveBeenCalledTimes(1));
  expect(requests).toEqual([{ steal: false }, { steal: true }]);
  await vi.waitFor(() => expect(uploadQueue.getSnapshot()).toHaveLength(0));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('an expired session keeps the file queued instead of failing it', async () => {
  const { ApiError } = await import('./api');
  vi.mocked(uploadRequest).mockRejectedValue(new ApiError(401, 'unauthorized', 'Sesi login telah berakhir'));
  const queue = await freshQueue();
  queue.enqueue({ target: slot, label: 'Slot', fields: [], file: photo('a.jpg') });

  await vi.waitFor(() => expect(uploadRequest).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(queue.getSnapshot()[0].status).toBe('queued'));
});

test('never shows or uploads files of another account on a shared device', async () => {
  const signals: AbortSignal[] = [];
  vi.mocked(uploadRequest).mockImplementation((_path, _body, options) => {
    signals.push(options!.signal!);
    return new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError'))));
  });
  const queue = await freshQueue();
  queue.setOwner('petugas-a');
  queue.enqueue({ target: slot, label: 'Slot', fields: [], file: photo('a.jpg') });
  await vi.waitFor(() => expect(uploadRequest).toHaveBeenCalledTimes(1));

  // Petugas B signs in on the same phone while A's photo is still uploading.
  queue.setOwner('petugas-b');

  expect(signals[0].aborted).toBe(true);
  expect(queue.getSnapshot()).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(uploadRequest).toHaveBeenCalledTimes(1);

  // Back as petugas A, the held photo uploads under A's own session.
  queue.setOwner('petugas-a');
  expect(queue.getSnapshot().map((job) => job.file.name)).toEqual(['a.jpg']);
  await vi.waitFor(() => expect(uploadRequest).toHaveBeenCalledTimes(2));
});

test('a photo the phone emptied is not sent; the officer is asked to take it again', async () => {
  const queue = await freshQueue();
  // An iPhone camera file whose temporary copy the system already deleted.
  const emptied = new File([], 'image.jpg', { type: 'image/jpeg' });
  queue.enqueue({ target: slot, label: 'Slot', fields: [['source', 'camera']], file: emptied });
  await vi.waitFor(() => expect(queue.getSnapshot()[0]?.status).toBe('error'));
  const [job] = queue.getSnapshot();
  expect(job.errorMessage).toMatch(/ambil ulang/);
  expect(job.autoRetry).toBe(false);
  expect(uploadRequest).not.toHaveBeenCalled();
});

test('a queued photo is kept as the page own copy, so a retry later still sends it', async () => {
  let reads = 0;
  vi.mocked(uploadRequest).mockImplementation(() => new Promise(() => undefined));
  const queue = await freshQueue();
  const original = photo('kamera.jpg');
  // The original stops being readable after it was copied once (as iOS does).
  const fragile = Object.assign(original, {
    arrayBuffer: () => (reads++ === 0 ? Blob.prototype.arrayBuffer.call(original) : Promise.reject(new DOMException('gone', 'NotReadableError'))),
  });
  queue.enqueue({ target: slot, label: 'Slot', fields: [['source', 'camera']], file: fragile });
  await vi.waitFor(() => expect(queue.getSnapshot()[0]?.file).not.toBe(fragile));
  const kept = queue.getSnapshot()[0].file;
  expect(kept.name).toBe('kamera.jpg');
  expect(new Uint8Array(await kept.arrayBuffer()).slice(0, 4)).toEqual(JPEG_START);
});
