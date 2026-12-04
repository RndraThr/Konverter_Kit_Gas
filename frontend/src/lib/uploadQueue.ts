import { useEffect, useRef, useSyncExternalStore } from 'react';
import { ApiError } from './api';
import { documentOnServer, askToStay } from './offline/offline';
import { sendRequest } from './api';
import { PRACTICE, practisePhoto } from './offline/practice';
import { UNREADABLE_PHOTO_MESSAGE } from './imageBytes';
import { UPLOAD_STALLED_MESSAGE, uploadRequest } from './upload';

// Antrian unggah dokumentasi (foto/video) tingkat aplikasi. Berkas yang dipilih
// langsung disimpan di IndexedDB lalu diunggah satu per satu, jadi unggahan
// tetap berjalan saat pengguna pindah menu dan dilanjutkan setelah halaman
// dimuat ulang. Bila beberapa tab terbuka, hanya satu tab (pemegang Web Lock)
// yang mengunggah; tab lain melihat antrian yang sama lewat BroadcastChannel.
// Setiap pekerjaan terikat ke akun yang memilih berkasnya: di perangkat yang
// dipakai bergantian, berkas akun lain tidak pernah ditampilkan atau diunggah
// dengan sesi akun yang sedang masuk.

export type UploadPlace = { schedule: string; number: number; code: string };
const samePlace = (a?: UploadPlace, b?: UploadPlace) => Boolean(a && b) && a!.schedule === b!.schedule && a!.number === b!.number && a!.code === b!.code;

export type UploadTarget =
  | { kind: 'distribution-slot'; slotId: string; /** Where it belongs, also before the server made the slot. */ place?: UploadPlace }
  | { kind: 'activity'; programId: string; regencyId: string; activityType: string };

export type UploadJobStatus = 'queued' | 'uploading' | 'error';

export type UploadJob = {
  id: string;
  /** ID pengguna yang memilih berkas; hanya sesi pengguna ini yang mengunggahnya. */
  ownerId: string;
  target: UploadTarget;
  /** Nama tujuan yang dibaca manusia, mis. "Pendistribusian · BAST bertanda tangan". */
  label: string;
  /** Kolom form sesuai urutan; berkas selalu dikirim paling akhir. */
  fields: [string, string][];
  file: File;
  createdAt: number;
  status: UploadJobStatus;
  progress: number;
  errorMessage?: string;
  /** Kegagalan jaringan atau server sibuk: dicoba lagi otomatis. */
  autoRetry?: boolean;
  /** Pernah dikirim: jawabannya mungkin hilang di jalan. */
  tried?: boolean;
};

export type NewUploadJob = Pick<UploadJob, 'target' | 'label' | 'fields' | 'file'>;
export type UploadCompletion = { job: UploadJob; response: unknown };

// Bentuk yang disimpan: nama dan tipe berkas ikut disimpan terpisah agar File
// dapat disusun ulang utuh saat antrian dimuat kembali.
type StoredJob = Omit<UploadJob, 'file'> & { file: Blob; fileName: string; fileType: string; fileLastModified: number };

function toStored(job: UploadJob): StoredJob {
  return { ...job, progress: 0, file: job.file, fileName: job.file.name, fileType: job.file.type, fileLastModified: job.file.lastModified };
}

function fromStored(stored: StoredJob): UploadJob {
  const { fileName, fileType, fileLastModified, file, ...job } = stored;
  const restored = file instanceof File && file.name === fileName ? file : new File([file], fileName, { type: fileType, lastModified: fileLastModified });
  return { ...job, file: restored };
}

type ChannelMessage =
  | { type: 'changed' }
  | { type: 'progress'; id: string; progress: number }
  | { type: 'completed'; job: UploadJob; response: unknown };

const DB_NAME = 'konkit-upload-queue';
const STORE = 'jobs';
const LOCK_NAME = 'konkit-upload-queue';
/** Berkas yang menunggu tidak boleh memenuhi perangkat. */
export const MAX_QUEUE_BYTES = 300 * 1024 * 1024;
const MIN_FREE_BYTES = 50 * 1024 * 1024;
const AUTO_RETRY_MS = 15_000;
const LOOKUP_MS = 30_000;
/** A visible tab waits this long without any upload activity before it takes
 * the upload turn from a tab the phone put to sleep. */
export const IDLE_TAKEOVER_MS = 30_000;
const RETRYABLE_STATUSES = new Set([0, 408, 429, 502, 503, 504]);

export function uploadPath(target: UploadTarget) {
  return target.kind === 'distribution-slot'
    ? `/api/v1/distribution/slots/${encodeURIComponent(target.slotId)}/media`
    : '/api/v1/activities/media';
}

export function sameTarget(a: UploadTarget, b: UploadTarget) {
  if (a.kind === 'distribution-slot' && b.kind === 'distribution-slot') return a.slotId === b.slotId || samePlace(a.place, b.place);
  if (a.kind === 'activity' && b.kind === 'activity') return a.programId === b.programId && a.regencyId === b.regencyId && a.activityType === b.activityType;
  return false;
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => { request.result.createObjectStore(STORE, { keyPath: 'id' }); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function runStore<T>(db: IDBDatabase, mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      const transaction = db.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = () => resolve(undefined);
      transaction.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

/** Photos up to this size are copied into the page's own storage. */
const OWN_COPY_MAX_BYTES = 40 * 1024 * 1024;

/**
 * A copy of the photo that belongs to the page. On iPhones a file picked from
 * the camera is only a reference to a temporary file the system deletes later
 * (after a failed upload or once the page was left), and the queued photo then
 * reads as empty: every retry was refused as "Format unggahan tidak valid".
 */
async function ownCopy(file: File): Promise<File> {
  if (file.size === 0 || file.size > OWN_COPY_MAX_BYTES) return file;
  try {
    return new File([await file.arrayBuffer()], file.name, { type: file.type, lastModified: file.lastModified });
  } catch {
    return file;
  }
}

/** Whether the queued file can still be read (not emptied by the system). */
async function readable(file: Blob): Promise<boolean> {
  if (file.size === 0) return false;
  try {
    await file.slice(0, 16).arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

function isRetryable(error: unknown) {
  if (error instanceof ApiError && error.code === 'unreadable_file') return false;
  if (error instanceof ApiError) return RETRYABLE_STATUSES.has(error.status);
  return true; // Koneksi terputus atau galat tak dikenal dari XHR.
}

class UploadQueue {
  private jobs: UploadJob[] = [];
  private visible: UploadJob[] = [];
  private owner = '';
  private listeners = new Set<() => void>();
  private completionListeners = new Set<(completion: UploadCompletion) => void>();
  private active: { id: string; controller: AbortController } | null = null;
  private database: Promise<IDBDatabase | null> | null = null;
  private channel: BroadcastChannel | null = null;
  private started = false;
  private leader = false;
  private holding = false;
  /** Last sign that an upload moved, here or in another tab. */
  private lastActivity = Date.now();
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  // Perubahan yang belum selesai ditulis ke IndexedDB, agar muat ulang dari
  // tab lain tidak memunculkan kembali atau menghapus pekerjaan sebelum waktunya.
  private unsaved = new Set<string>();
  private removing = new Set<string>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    this.start();
    return () => { this.listeners.delete(listener); };
  };

  /** Antrian milik pengguna yang sedang masuk. */
  getSnapshot = () => this.visible;

  /** Menetapkan pengguna yang sedang masuk; pekerjaan akun lain ditahan. */
  setOwner(userId: string) {
    if (this.owner === userId) return;
    this.owner = userId;
    const active = this.active && this.jobs.find((item) => item.id === this.active?.id);
    if (this.active && active && active.ownerId !== userId) {
      // Unggahan akun sebelumnya tidak boleh selesai memakai sesi akun baru.
      this.active.controller.abort();
      this.active = null;
      this.jobs = this.jobs.map((item) => item.id === active.id ? { ...item, status: 'queued', progress: 0 } : item);
      void this.persist({ ...active, status: 'queued', progress: 0 });
    }
    this.setJobs(this.jobs);
    this.waitAgain();
    this.pump();
  }

  onComplete(listener: (completion: UploadCompletion) => void) {
    this.completionListeners.add(listener);
    return () => { this.completionListeners.delete(listener); };
  }

  /** Memuat antrian tersimpan dan mulai mengunggah. Aman dipanggil berkali-kali. */
  start() {
    if (this.started) return;
    this.started = true;
    const generation = this.generation;
    this.database = openDatabase();
    void this.database.then(async (db) => {
      if (generation !== this.generation) return;
      if (db && typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel(DB_NAME);
        this.channel.onmessage = (event: MessageEvent<ChannelMessage>) => this.handleMessage(event.data);
      }
      await this.reload();
      void this.measure();
      if (typeof window !== 'undefined') {
        window.addEventListener('online', this.retryWaiting);
        window.addEventListener('pageshow', this.takeOverIfIdle);
        document.addEventListener('visibilitychange', this.takeOverIfIdle);
        this.idleTimer = setInterval(this.takeOverIfIdle, 10_000);
      }
      this.acquireLeadership();
    });
  }

  enqueue(input: NewUploadJob): UploadJob {
    this.start();
    // createdAt selalu naik agar urutan antrian tetap sama setelah dimuat dari IndexedDB.
    const createdAt = Math.max(Date.now(), ...this.jobs.map((item) => item.createdAt + 1));
    const job: UploadJob = { ...input, id: crypto.randomUUID(), ownerId: this.owner, createdAt, status: 'queued', progress: 0 };
    if (input.target.kind === 'distribution-slot' && input.target.place?.schedule === PRACTICE) {
      const { code } = input.target.place;
      setTimeout(() => { const response = { data: practisePhoto(code, job.file) }; this.completionListeners.forEach((listener) => listener({ job, response })); }, 400);
      return job;
    }
    this.unsaved.add(job.id);
    this.setJobs([...this.jobs, job]);
    // Stored with its own copy of the photo, so a retry later still has it.
    void ownCopy(job.file).then((file) => {
      if (file !== job.file) this.setJobs(this.jobs.map((item) => item.id === job.id && this.active?.id !== job.id ? { ...item, file } : item));
      return this.persist({ ...job, file });
    }).then(() => { this.unsaved.delete(job.id); this.broadcast({ type: 'changed' }); this.pump(); });
    this.pump();
    void this.measure();
    void askToStay();
    return job;
  }

  private freeBytes = Infinity;
  private async measure() {
    try {
      const { quota = 0, usage = 0 } = await navigator.storage.estimate();
      this.freeBytes = quota ? quota - usage : Infinity;
    } catch { this.freeBytes = Infinity; }
  }

  /** Alasan berkas sebesar ini tidak bisa ditampung lagi; kosong bila bisa. */
  refuses(bytes: number): string {
    const waiting = this.jobs.reduce((sum, job) => sum + job.file.size, 0);
    if (waiting + bytes > MAX_QUEUE_BYTES) return 'Antrean foto sudah 300 MB. Cari sinyal dulu agar foto terkirim.';
    if (this.freeBytes - bytes < MIN_FREE_BYTES) return 'Penyimpanan HP hampir penuh. Kosongkan ruang atau cari sinyal dulu.';
    return '';
  }

  retry(id: string) {
    const job = this.jobs.find((item) => item.id === id);
    if (!job || job.status !== 'error') return;
    this.update(id, { status: 'queued', progress: 0, errorMessage: undefined, autoRetry: false });
    this.pump();
  }

  cancel(id: string) {
    if (this.active?.id === id) { this.active.controller.abort(); this.active = null; }
    this.setJobs(this.jobs.filter((item) => item.id !== id));
    void this.remove(id).then(() => this.broadcast({ type: 'changed' }));
    this.pump();
  }

  resetForTests() {
    this.generation += 1;
    this.active?.controller.abort();
    this.active = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.channel?.close();
    this.channel = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.retryWaiting);
      window.removeEventListener('pageshow', this.takeOverIfIdle);
      document.removeEventListener('visibilitychange', this.takeOverIfIdle);
    }
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = null;
    this.holding = false;
    this.lastActivity = Date.now();
    void this.database?.then((db) => db?.close());
    this.jobs = [];
    this.visible = [];
    this.owner = '';
    this.unsaved.clear();
    this.removing.clear();
    this.completionListeners.clear();
    this.database = null;
    this.started = false;
    this.leader = false;
  }

  private setJobs(next: UploadJob[]) {
    this.jobs = next;
    this.visible = next.filter((item) => item.ownerId === this.owner);
    this.listeners.forEach((listener) => listener());
  }

  private update(id: string, patch: Partial<UploadJob>, persist = true) {
    let changed: UploadJob | undefined;
    this.setJobs(this.jobs.map((item) => {
      if (item.id !== id) return item;
      changed = { ...item, ...patch };
      return changed;
    }));
    if (persist && changed) {
      const saved = changed;
      void this.persist(saved).then(() => this.broadcast({ type: 'changed' }));
    }
  }

  private async persist(job: UploadJob) {
    const db = await this.database;
    if (db) await runStore(db, 'readwrite', (store) => store.put(toStored(job)));
  }

  private async remove(id: string) {
    this.removing.add(id);
    const db = await this.database;
    if (db) await runStore(db, 'readwrite', (store) => store.delete(id));
    this.removing.delete(id);
  }

  // Menyamakan antrian di memori dengan IndexedDB. Unggahan yang sedang
  // berjalan di tab ini tetap memakai status dan progres di memori.
  private async reload() {
    const db = await this.database;
    if (!db) return;
    const stored = (await runStore<StoredJob[]>(db, 'readonly', (store) => store.getAll() as IDBRequest<StoredJob[]>)) ?? [];
    const current = new Map(this.jobs.map((item) => [item.id, item]));
    const merged = stored
      .filter((item) => !this.removing.has(item.id))
      .map((saved): UploadJob => {
        const local = current.get(saved.id);
        if (this.active?.id === saved.id && local) return local;
        // Berkas di memori dipakai bila ada; IndexedDB hanya menentukan status terbaru.
        const { file: _file, fileName: _name, fileType: _type, fileLastModified: _modified, ...state } = saved;
        const item = local ? { ...local, ...state, file: local.file } : fromStored(saved);
        // Status "uploading" yang tersimpan berasal dari tab yang ditutup atau dimuat ulang.
        if (item.status === 'uploading' && this.leader) return { ...item, status: 'queued', progress: 0 };
        return local && local.status === 'uploading' && !this.leader ? { ...item, progress: local.progress } : item;
      })
      .sort((a, b) => a.createdAt - b.createdAt);
    if (this.active && !merged.some((item) => item.id === this.active?.id)) {
      this.active.controller.abort();
      this.active = null;
    }
    const pendingLocal = this.jobs.filter((item) => this.unsaved.has(item.id) && !stored.some((saved) => saved.id === item.id));
    this.setJobs([...merged, ...pendingLocal].sort((a, b) => a.createdAt - b.createdAt));
  }

  private acquireLeadership(steal = false) {
    const generation = this.generation;
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (!locks || !this.channel) {
      this.becomeLeader();
      return;
    }
    void locks.request(LOCK_NAME, steal ? { steal: true } : {}, () => {
      if (generation !== this.generation || this.holding) return undefined;
      this.holding = true;
      this.becomeLeader();
      // Kunci dipegang selama tab ini terbuka.
      return new Promise<void>(() => undefined);
    }).catch((error: unknown) => {
      if (generation !== this.generation) return;
      if (error instanceof DOMException && error.name === 'AbortError') {
        // Tab lain yang terlihat mengambil giliran: berhenti mengunggah, antre lagi.
        this.holding = false;
        this.loseLeadership();
        this.acquireLeadership();
        return;
      }
      this.becomeLeader();
    });
  }

  private loseLeadership() {
    this.leader = false;
    const active = this.active;
    if (!active) return;
    this.active = null;
    active.controller.abort();
    this.update(active.id, { status: 'queued', progress: 0 });
  }

  /**
   * Di HP, tab yang memegang giliran bisa ditidurkan sistem sehingga tab yang
   * sedang dilihat hanya menampilkan "Antre". Tab yang terlihat mengambil
   * giliran bila lama tidak ada unggahan yang bergerak.
   */
  private takeOverIfIdle = () => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    this.retryWaiting();
    if (this.leader) { this.pump(); return; }
    const waiting = this.jobs.some((item) => item.ownerId === this.owner && item.status !== 'error');
    if (waiting && Date.now() - this.lastActivity > IDLE_TAKEOVER_MS) {
      this.lastActivity = Date.now();
      this.acquireLeadership(true);
    }
  };

  private becomeLeader() {
    this.leader = true;
    this.setJobs(this.jobs.map((item) => item.status === 'uploading' && this.active?.id !== item.id ? { ...item, status: 'queued', progress: 0 } : item));
    this.waitAgain();
    this.pump();
  }

  private handleMessage(message: ChannelMessage) {
    if (message.type !== 'changed') this.lastActivity = Date.now();
    if (message.type === 'changed') void this.reload().then(() => this.pump());
    else if (message.type === 'progress') this.update(message.id, { status: 'uploading', progress: message.progress }, false);
    else if (message.type === 'completed' && message.job.ownerId === this.owner) this.completionListeners.forEach((listener) => listener({ job: message.job, response: message.response }));
  }

  private broadcast(message: ChannelMessage) {
    try { this.channel?.postMessage(message); } catch { /* tab lain tidak wajib menerima */ }
  }

  /** Yang gagal karena sinyal sebelum halaman dimuat ulang tetap dicoba lagi. */
  private waitAgain() {
    if (this.jobs.some((item) => item.status === 'error' && item.autoRetry && item.ownerId === this.owner)) this.scheduleAutoRetry();
  }

  /** Sinyal kembali: tidak menunggu giliran berikutnya. */
  signalBack() { this.retryWaiting(); }

  private retryWaiting = () => {
    let requeued = false;
    this.jobs.forEach((item) => {
      if (item.status === 'error' && item.autoRetry && item.ownerId === this.owner) { requeued = true; this.update(item.id, { status: 'queued', progress: 0, errorMessage: undefined, autoRetry: false }); }
    });
    if (requeued) this.pump();
  };

  private scheduleAutoRetry() {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.retryWaiting(); }, AUTO_RETRY_MS);
  }

  // Tujuan sebenarnya. Slot yang dibuat tanpa sinyal dicari dulu di server, dan
  // berkas yang pernah dikirim tidak dikirim dua kali bila ternyata sudah sampai.
  private async destination(job: UploadJob, tried: boolean): Promise<{ target: UploadTarget } | { stored: unknown }> {
    const { target } = job;
    if (target.kind !== 'distribution-slot' || !target.place || (!tried && !target.slotId.startsWith('local:'))) return { target };
    const { schedule, number, code } = target.place;
    // The lookup gets the same limit as a stalled upload, so it cannot hold the queue.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const found = await Promise.race([
      documentOnServer(schedule, number, code, sendRequest),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ApiError(0, 'lookup_stalled', UPLOAD_STALLED_MESSAGE)), LOOKUP_MS); }),
    ]).finally(() => clearTimeout(timer));
    if (found === 'waiting') {
      if (target.slotId.startsWith('local:')) throw new ApiError(0, 'waiting', 'Menunggu isian nomor bagi terkirim.');
      return { target };
    }
    if (!found?.id) throw new ApiError(404, 'slot_missing', 'Slot foto ini sudah tidak ada.');
    const captured = job.fields.find(([key]) => key === 'captured_at')?.[1];
    const same = found.files?.find((file) => file.byte_size === job.file.size && file.original_filename === job.file.name && (!captured || !file.captured_at || Math.abs(Date.parse(file.captured_at) - Date.parse(captured)) < 1000));
    return same ? { stored: { data: same } } : { target: { ...target, slotId: found.id } };
  }

  private pump() {
    if (!this.leader || this.active) return;
    const next = this.jobs.find((item) => item.status === 'queued' && item.ownerId === this.owner);
    if (!next) return;
    const controller = new AbortController();
    const generation = this.generation;
    this.active = { id: next.id, controller };
    this.lastActivity = Date.now();
    const tried = next.tried === true;
    this.update(next.id, { status: 'uploading', progress: 0, errorMessage: undefined, tried: true });
    const body = new FormData();
    next.fields.forEach(([key, value]) => body.set(key, value));
    body.set('file', next.file);
    let lastBroadcast = 0;
    // A photo the system emptied is not sent again and again: the officer is
    // asked to take it again.
    readable(next.file).then((ok) => {
      if (!ok) throw new ApiError(0, 'unreadable_file', UNREADABLE_PHOTO_MESSAGE);
      return this.destination(next, tried);
    }).then((to) => 'stored' in to ? to.stored : uploadRequest<unknown>(uploadPath(to.target), body, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (this.active?.id !== next.id) return;
        this.lastActivity = Date.now();
        this.update(next.id, { progress }, false);
        const now = Date.now();
        if (now - lastBroadcast > 500 || progress === 100) { lastBroadcast = now; this.broadcast({ type: 'progress', id: next.id, progress }); }
      },
    })).then((response) => {
      if (generation !== this.generation || this.active?.id !== next.id) return;
      this.active = null;
      this.setJobs(this.jobs.filter((item) => item.id !== next.id));
      const completion = { job: next, response };
      this.completionListeners.forEach((listener) => listener(completion));
      void this.remove(next.id).then(() => { this.broadcast({ type: 'completed', ...completion }); this.broadcast({ type: 'changed' }); });
      this.pump();
    }, (error: unknown) => {
      if (generation !== this.generation) return;
      if (error instanceof DOMException && error.name === 'AbortError') return; // dibatalkan pengguna
      if (this.active?.id !== next.id) return;
      this.active = null;
      if (error instanceof ApiError && error.status === 401) {
        // Halaman dialihkan ke login; antrian dilanjutkan setelah masuk lagi.
        this.update(next.id, { status: 'queued', progress: 0 });
        return;
      }
      const autoRetry = isRetryable(error);
      const errorMessage = error instanceof Error ? error.message : 'Media belum dapat diunggah.';
      this.update(next.id, { status: 'error', progress: 0, errorMessage, autoRetry });
      if (autoRetry) this.scheduleAutoRetry();
      this.pump();
    });
  }
}

export const uploadQueue = new UploadQueue();

export function useUploadJobs(): UploadJob[] {
  return useSyncExternalStore(uploadQueue.subscribe, uploadQueue.getSnapshot, uploadQueue.getSnapshot);
}

/** Memanggil handler setiap kali sebuah unggahan selesai, termasuk dari tab lain. */
export function useUploadCompletions(handler: (completion: UploadCompletion) => void) {
  const handlerRef = useRef(handler);
  useEffect(() => { handlerRef.current = handler; });
  useEffect(() => uploadQueue.onComplete((completion) => handlerRef.current(completion)), []);
}
