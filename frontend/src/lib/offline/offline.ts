/**
 * Between the pages and the server: answers are kept, and without a connection
 * they are given again; changes to a number wait in line and are sent in
 * order. A page asks for nothing special, apiRequest comes through here.
 */
import { useSyncExternalStore } from 'react';
import type { CandidateLookup, CandidateMatch, DistributionSlot, SlotCatalogEntry } from '@/features/distribution/types';
import { editDistance, nikDistance } from '@/features/distribution/ktpText';
import * as db from './db';
import { practise } from './practice';
import { actionLabels, apply, blankSlot, compare, fieldsOf, merged, type Action, type Body, type Op } from './changes';

type Send = <T>(path: string, init?: RequestInit) => Promise<T>;
type Cached = { key: string; value: unknown; at: number };
type Kept = { key: string; schedule: string; number: number; slot: DistributionSlot; seen: number };
type Person = CandidateMatch & { schedule: string; linked: boolean; status: string };

const DAY = 24 * 3600_000;
/** Personal data leaves the device when it was not used online for this long. */
const KEEP = 3 * DAY;
const MAX_SLOTS = 50;
/** A weak signal must not hold the officer up. */
const PATIENCE = { GET: 12_000, change: 20_000 };

export class OfflineError extends Error {}
const needsConnection = () => new OfflineError('Butuh internet. Coba lagi saat ada sinyal.');

// ── State the pages show ────────────────────────────────────────────────
export type OfflineState = { offline: boolean; ops: Op[]; syncing: boolean; /** When the server was last heard. */ heard: number };
let state: OfflineState = { offline: false, ops: [], syncing: false, heard: 0 };
const listeners = new Set<() => void>();
function set(next: Partial<OfflineState>) {
  if (Object.entries(next).every(([key, value]) => state[key as keyof OfflineState] === value)) return;
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useOffline = () => useSyncExternalStore(subscribe, () => state, () => state);
export const offlineState = () => state;

const slotListeners = new Set<(slot: DistributionSlot) => void>();
/** A number changed by what was sent meanwhile. */
export const onSlotSynced = (listener: (slot: DistributionSlot) => void) => { slotListeners.add(listener); return () => { slotListeners.delete(listener); }; };

let owner = '';
const mine = (op: Op) => op.owner === owner;
async function refreshOps() { set({ ops: (await db.all<Op>('ops', 'created')).filter(mine) }); }
const opsOf = async (schedule: string, number: number) => (await db.all<Op>('ops', 'created')).filter((op) => mine(op) && op.schedule === schedule && op.number === number);

// ── What is kept ────────────────────────────────────────────────────────
const slotKey = (schedule: string, number: number) => `${schedule}/${number}`;
const keepAnswer = (key: string, value: unknown) => db.put('kv', { key: `${owner}|${key}`, value, at: Date.now() } satisfies Cached);
async function answer<T>(key: string): Promise<T | undefined> {
  const kept = await db.get<Cached>('kv', `${owner}|${key}`);
  return kept && Date.now() - kept.at < KEEP ? kept.value as T : undefined;
}
async function keepSlot(slot: DistributionSlot) {
  await db.put('slots', { key: slotKey(slot.schedule_id, slot.slot_number), schedule: slot.schedule_id, number: slot.slot_number, slot, seen: Date.now() } satisfies Kept);
  // The numbers opened longest ago make room, unless something of them waits.
  const keys: string[] = [];
  await db.walk<Kept>('slots', (kept) => { keys.push(kept.key); }, { index: 'seen' });
  const busy = new Set(state.ops.map((op) => slotKey(op.schedule, op.number)));
  for (const key of keys.filter((k) => !busy.has(k)).slice(0, Math.max(0, keys.length - MAX_SLOTS))) await db.remove('slots', key);
}
const keptSlot = async (schedule: string, number: number) => (await db.get<Kept>('slots', slotKey(schedule, number)))?.slot;

/** The server's number with what still waits here on top. */
const withWaiting = (slot: DistributionSlot, ops: Op[]) => ops.filter((op) => op.status === 'queued').reduce(apply, slot);

/** Everything personal but unsent work. */
export async function forgetData() {
  await db.clear('kv');
  await db.clear('people');
  const busy = new Set((await db.all<Op>('ops')).map((op) => slotKey(op.schedule, op.number)));
  await db.walk<Kept>('slots', (kept, cursor) => { if (!busy.has(kept.key)) cursor.delete(); }, { mode: 'readwrite' });
}

async function setOwner(id: string) {
  if (owner === id) return;
  const last = await db.get<Cached>('kv', 'owner');
  if (last && last.value !== id) await forgetData();
  owner = id;
  await db.put('kv', { key: 'owner', value: id, at: Date.now() } satisfies Cached);
  await refreshOps();
}

// ── People, searched on the device ──────────────────────────────────────
const receivable = (p: Person) => !p.linked && (p.status === 'candidate' || p.status === 'ready');
const match = ({ schedule: _s, linked: _l, status: _t, ...person }: Person): CandidateMatch => person;
const nikRange = (schedule: string, from: string, to: string) => IDBKeyRange.bound([schedule, from], [schedule, to]);

/** Fetches what changed in the list of a schedule, at most every half hour. */
export async function pullPeople(schedule: string, send: Send) {
  const key = `people|${schedule}`;
  const last = await answer<{ cursor: string; at: number }>(key);
  if (!owner || !(await db.available()) || (last && Date.now() - last.at < 30 * 60_000)) return;
  type Item = CandidateMatch & { linked: boolean; allocation_status: string };
  const { data } = await send<{ data: { items: Item[]; server_time: string; present_allocations?: string[] } }>(`/api/v1/distribution/sync/candidates?schedule_id=${encodeURIComponent(schedule)}${last ? `&since=${encodeURIComponent(last.cursor)}` : ''}`);
  if (!Array.isArray(data?.items)) return;
  const present = data.present_allocations ? new Set(data.present_allocations) : null;
  const gone: string[] = [];
  await db.walk<Person>('people', (p) => { if (p.schedule !== schedule || (present && !present.has(p.allocation_id))) gone.push(p.allocation_id); });
  await db.bulk('people', (function* () { for (const { allocation_status: status, ...p } of data.items) yield { ...p, schedule, status }; })(), gone);
  // Only one schedule at a time is kept.
  await db.walk<Cached>('kv', (kept, cursor) => { if (kept.key.startsWith(`${owner}|people|`) && kept.key !== `${owner}|${key}`) cursor.delete(); }, { mode: 'readwrite' });
  await keepAnswer(key, { cursor: data.server_time, at: Date.now() });
}

async function findPeople(schedule: string, query: string, kind: '' | 'similar' | 'inactive'): Promise<CandidateMatch[]> {
  const found: Person[] = [];
  const taken = new Set(state.ops.filter((op) => op.action === 'link').map((op) => String(op.body.allocation_id)));
  const letters = query.replace(/[^A-Z]/g, '');
  const keeps = (p: Person) => {
    if (kind === 'inactive') return (p.status === 'replaced' || p.status === 'cancelled') && (letters ? p.full_name.toUpperCase().includes(query) : p.nik.startsWith(query));
    if (!receivable(p) || taken.has(p.allocation_id)) return false;
    if (kind !== 'similar') return letters ? p.full_name.toUpperCase().includes(query) : p.nik.startsWith(query);
    if (!letters) return query.length >= 15 && (nikDistance(p.nik, query) <= 2 || editDistance(p.nik, query, 2) <= 2);
    const allowed = Math.min(4, Math.max(1, Math.ceil(letters.length / 5)));
    return letters.length >= 4 && editDistance(letters, p.full_name.toUpperCase().replace(/[^A-Z]/g, ''), allowed) <= allowed;
  };
  const exact = !letters && kind === '' ? nikRange(schedule, query, `${query}￿`) : nikRange(schedule, '', '￿');
  await db.walk<Person>('people', (p) => { if (keeps(p)) found.push(p); return found.length >= (kind ? 5 : 20); }, { index: 'nik', range: exact });
  return found.map((p) => ({ ...match(p), ...(kind === 'inactive' ? { allocation_status: p.status as 'replaced' } : {}) }));
}

async function lookup(schedule: string, nik: string): Promise<CandidateLookup> {
  let person: Person | undefined;
  await db.walk<Person>('people', (p) => { person = p; return true; }, { index: 'nik', range: nikRange(schedule, nik, nik) });
  if (!person) return { state: 'not_registered' };
  const op = state.ops.find((o) => o.action === 'link' && o.body.nik === nik);
  if (op) return { state: 'already_assigned', full_name: person.full_name, distribution_number: op.number };
  let number: number | undefined;
  await db.walk<Kept>('slots', (kept) => { if (kept.schedule === schedule && kept.slot.nik === nik) { number = kept.number; return true; } return false; });
  if (person.linked) return { state: 'already_assigned', full_name: person.full_name, distribution_number: number };
  return { state: receivable(person) ? 'receivable' : person.status === 'needs_review' ? 'needs_review' : 'not_available', full_name: person.full_name };
}

// ── Reading ─────────────────────────────────────────────────────────────
const plainReads = ['/api/v1/me', '/api/v1/program-setup/schedules', '/api/v1/program-setup/package-templates', '/api/v1/documentation-examples', '/api/v1/system/field-options', '/api/v1/distribution/handover-locations', '/api/v1/distribution/slots/catalog'];

function catalogWithWaiting(schedule: string, entries: SlotCatalogEntry[]): SlotCatalogEntry[] {
  const ops = state.ops.filter((op) => op.schedule === schedule && op.status === 'queued');
  const byNumber = new Map(entries.map((entry) => [entry.slot_number, entry]));
  for (const op of ops) {
    const before = byNumber.get(op.number) ?? { slot_number: op.number, status: 'open' as const, documentation_complete: false };
    byNumber.set(op.number, op.action === 'link' ? { ...before, status: 'linked', unlinked: false, pending: true } : { ...before, pending: true });
  }
  return [...byNumber.values()].sort((a, b) => a.slot_number - b.slot_number);
}

async function readSlot(schedule: string, query: string): Promise<DistributionSlot | undefined> {
  let slot = /^\d{1,6}$/.test(query) ? await keptSlot(schedule, Number(query)) : undefined;
  if (!slot && query.length === 16) await db.walk<Kept>('slots', (kept) => { if (kept.schedule === schedule && kept.slot.nik === query) slot = kept.slot; return slot !== undefined; });
  return slot;
}

/** Keeps the answer of the server, and gives it with what waits here on top. */
async function learn(url: URL, value: unknown): Promise<unknown> {
  const data = (value as { data?: unknown })?.data;
  const schedule = url.searchParams.get('schedule_id') ?? '';
  if (url.pathname === '/api/v1/me') {
    const id = (data as { id?: string } | undefined)?.id;
    if (id) await setOwner(id);
  }
  if (!owner) return value;
  if (plainReads.includes(url.pathname)) {
    void keepAnswer(url.pathname + url.search, value);
    if (url.pathname.endsWith('/catalog') && Array.isArray(data)) return { ...(value as object), data: catalogWithWaiting(schedule, data as SlotCatalogEntry[]) };
  } else if (url.pathname === '/api/v1/distribution/slots/search') {
    const slot = data as DistributionSlot | undefined;
    if (slot?.id && Array.isArray(slot.documentation)) {
      void keepSlot(slot);
      return { data: withWaiting(slot, await opsOf(slot.schedule_id, slot.slot_number)) };
    }
  }
  return value;
}

async function recall(url: URL): Promise<unknown> {
  const schedule = url.searchParams.get('schedule_id') ?? '';
  if (url.pathname === '/api/v1/me' && !owner) {
    const last = await db.get<Cached>('kv', 'owner');
    if (last && Date.now() - last.at < KEEP) { owner = String(last.value); await refreshOps(); }
  }
  if (!owner) return undefined;
  if (plainReads.includes(url.pathname)) {
    const kept = await answer<{ data: unknown }>(url.pathname + url.search);
    if (!kept && url.pathname.endsWith('handover-locations')) return { data: [] };
    return kept && url.pathname.endsWith('/catalog') ? { ...kept, data: catalogWithWaiting(schedule, kept.data as SlotCatalogEntry[]) } : kept;
  }
  switch (url.pathname) {
    case '/api/v1/distribution/slots/search': {
      const slot = await readSlot(schedule, url.searchParams.get('q') ?? '');
      return slot ? { data: withWaiting(slot, await opsOf(slot.schedule_id, slot.slot_number)) } : undefined;
    }
    case '/api/v1/distribution/candidate-suggestions': return { data: await findPeople(schedule, (url.searchParams.get('nik_prefix') ?? '').toUpperCase(), url.searchParams.has('similar') ? 'similar' : url.searchParams.has('inactive') ? 'inactive' : '') };
    case '/api/v1/distribution/candidate-lookup': return { data: await lookup(schedule, url.searchParams.get('nik') ?? '') };
    case '/api/v1/distribution/slots/serial-check': return { data: [] };
    default: return /\/slots\/\d+\/replacements$/.test(url.pathname) ? { data: [] } : undefined;
  }
}

// ── Changing ────────────────────────────────────────────────────────────
const actions: Record<string, Action> = { 'PATCH date': 'date', 'PATCH handover-location': 'handover-location', 'PATCH equipment': 'equipment', 'PATCH equipment-serials': 'equipment-serials', 'PATCH recipient': 'recipient', 'PUT confirmation': 'confirmation', 'POST link': 'link', 'PUT signature': 'signature', 'DELETE signature': 'signature' };

type Change = { schedule: string; number: number; action: Action; method: string; body: Body };
function changeOf(url: URL, method: string, init?: RequestInit): Change | null {
  let body: Body = {};
  try { body = typeof init?.body === 'string' ? JSON.parse(init.body) as Body : {}; } catch { return null; }
  if (method === 'POST' && url.pathname === '/api/v1/distribution/slots') return { schedule: String(body.schedule_id ?? ''), number: Number(body.slot_number), action: 'create', method, body };
  const parts = /^\/api\/v1\/distribution\/slots\/(\d+)\/([a-z-]+)$/.exec(url.pathname);
  const action = parts && actions[`${method} ${parts[2]}`];
  return action ? { schedule: url.searchParams.get('schedule_id') ?? '', number: Number(parts[1]), action, method, body } : null;
}

async function enqueue(change: Change): Promise<{ data: DistributionSlot }> {
  let slot = await keptSlot(change.schedule, change.number);
  const waiting = await opsOf(change.schedule, change.number);
  if (change.action === 'create') {
    if (slot) return { data: withWaiting(slot, waiting) };
    let sample: DistributionSlot | undefined;
    await db.walk<Kept>('slots', (kept) => { if (kept.schedule === change.schedule) sample = kept.slot; return sample !== undefined; });
    if (!sample) throw new OfflineError('Buka satu nomor bagi saat online dulu, supaya daftar fotonya ada di perangkat ini.');
    slot = blankSlot(change.schedule, change.number, sample);
    await keepSlot(slot);
  }
  if (!slot) throw needsConnection();
  const now = withWaiting(slot, waiting);
  const op: Op = {
    ...change, id: crypto.randomUUID(), owner, created: Math.max(Date.now(), ...waiting.map((o) => o.created + 1)), status: 'queued',
    base: fieldsOf(now, change.action, change.body), nik: change.action === 'link' ? '' : now.nik ?? '',
    person: change.action === 'link' ? await db.get<Person>('people', String(change.body.allocation_id)).then((p) => p && match(p)) : undefined,
  };
  const last = waiting.at(-1);
  const one = last ? merged(last, op) : null;
  if (!(await db.put('ops', one ?? op))) throw new OfflineError('Penyimpanan perangkat penuh. Isian belum tersimpan.');
  void askToStay();
  await refreshOps();
  return { data: apply(now, op) };
}

let asked = false;
/** Asks the browser not to clear what waits here when it needs room. */
export async function askToStay() {
  if (asked) return;
  asked = true;
  try { await navigator.storage?.persist?.(); } catch { /* Not every browser knows it. */ }
}

// ── Between page and server ─────────────────────────────────────────────
const unreachable = (error: unknown) => error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError') || [502, 503, 504].includes((error as { status?: number })?.status ?? 0);

async function patient<T>(path: string, init: RequestInit | undefined, send: Send, wait: number): Promise<T> {
  if (typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function' || init?.signal) return send<T>(path, init);
  return send<T>(path, { ...init, signal: AbortSignal.timeout(wait) });
}

/** Sends a request of a page, or answers it from this device. */
export async function through<T>(path: string, init: RequestInit | undefined, send: Send): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  if (path.startsWith('/api/v1/') && (path.includes('=latihan') || (typeof init?.body === 'string' && init.body.includes('"latihan"')))) {
    const played = practise(new URL(path, window.location.origin), method, typeof init?.body === 'string' ? JSON.parse(init.body) as Body : {});
    if (played && 'refused' in played) throw new OfflineError(played.refused);
    if (played) return played as T;
  }
  if (!path.startsWith('/api/v1/') || !(await db.available())) return send<T>(path, init);
  const url = new URL(path, window.location.origin);
  if (method === 'GET') {
    const known = plainReads.includes(url.pathname) || /^\/api\/v1\/distribution\/(slots\/(search|serial-check|\d+\/replacements)|candidate-(suggestions|lookup))$/.test(url.pathname);
    if (!known) return send<T>(path, init);
    try {
      const value = await patient<T>(path, init, send, PATIENCE.GET);
      heard();
      return await learn(url, value) as T;
    } catch (error) {
      if (!unreachable(error)) throw error;
      const kept = await recall(url);
      set({ offline: true });
      if (kept !== undefined) return kept as T;
      throw url.pathname === '/api/v1/distribution/slots/search' ? new OfflineError('Nomor bagi ini belum pernah dibuka di perangkat ini. Buka saat ada sinyal.') : error;
    }
  }
  const change = changeOf(url, method, init);
  if (!change || !owner) {
    const about = /^\/api\/v1\/distribution\/slots\/(\d+)\//.exec(url.pathname);
    const schedule = url.searchParams.get('schedule_id') ?? '';
    if (about && owner && (await opsOf(schedule, Number(about[1]))).length) {
      // Completing, moving or taking off needs what was filled in before it.
      await sync(send);
      if ((await opsOf(schedule, Number(about[1]))).length) throw new OfflineError('Masih ada isian nomor bagi ini yang belum terkirim. Coba lagi setelah terkirim.');
    }
    try {
      return await send<T>(path, init);
    } catch (error) {
      if (unreachable(error) && path.startsWith('/api/v1/distribution/')) { set({ offline: true }); throw needsConnection(); }
      throw error;
    }
  }
  // In order: what waits for this number goes first.
  const waiting = await opsOf(change.schedule, change.number);
  if (!waiting.length) {
    try {
      const value = await patient<{ data?: DistributionSlot }>(path, init, send, PATIENCE.change);
      heard();
      if (value?.data?.id && Array.isArray(value.data.documentation)) void keepSlot(value.data);
      return value as T;
    } catch (error) {
      if (!unreachable(error)) throw error;
      set({ offline: true });
    }
  }
  const result = await enqueue(change);
  if (!state.offline) void sync(send);
  return result as T;
}

function heard() { set({ offline: false, heard: Date.now() }); }

// ── Sending what waits ──────────────────────────────────────────────────
const pathOf = (op: Op) => op.action === 'create' ? '/api/v1/distribution/slots' : `/api/v1/distribution/slots/${op.number}/${op.action}?schedule_id=${encodeURIComponent(op.schedule)}`;
const searchPath = (op: Pick<Op, 'schedule' | 'number'>) => `/api/v1/distribution/slots/search?schedule_id=${encodeURIComponent(op.schedule)}&q=${op.number}`;

async function serverSlot(op: Op, send: Send): Promise<DistributionSlot | null> {
  try {
    return (await send<{ data: DistributionSlot }>(searchPath(op))).data;
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
}

/** Sends one; true when the next of its number may follow. */
async function sendOne(op: Op, send: Send): Promise<boolean> {
  let slot = await serverSlot(op, send);
  const verdict = slot ? (op.force ? 'clear' : compare(slot, op)) : op.action === 'create' ? 'clear' : 'Nomor bagi ini tidak ada di server.';
  if (verdict !== 'done' && verdict !== 'clear') {
    await db.put('ops', { ...op, status: 'conflict', message: verdict } satisfies Op);
    return false;
  }
  if (verdict === 'clear') {
    const body: Body = { ...op.body };
    if (op.action === 'handover-location' && body.handover_location_id === 'local') body.handover_location_id = '';
    try {
      slot = (await send<{ data: DistributionSlot }>(pathOf(op), { method: op.method, ...(op.method === 'DELETE' ? {} : { body: JSON.stringify(body) }) })).data;
    } catch (error) {
      if (unreachable(error) || (error as { status?: number }).status === 401) throw error;
      await db.put('ops', { ...op, status: 'failed', message: error instanceof Error ? error.message : 'Ditolak server.' } satisfies Op);
      return false;
    }
  }
  const kept = await db.get<Op>('ops', op.id);
  if (kept && slot && JSON.stringify(kept.body) !== JSON.stringify(op.body)) {
    // Changed again while it was on its way: that goes next, on top of this.
    await db.put('ops', { ...kept, base: fieldsOf(slot, kept.action, kept.body) } satisfies Op);
  } else await db.remove('ops', op.id);
  if (slot?.id && Array.isArray(slot.documentation)) {
    await keepSlot(slot);
    const shown = withWaiting(slot, await opsOf(op.schedule, op.number));
    slotListeners.forEach((listener) => listener(shown));
  }
  return true;
}

let running: Promise<void> | null = null;
/** Sends what waits, oldest first; a number with a problem does not hold the others up. */
export function sync(send: Send, renew?: () => Promise<unknown>): Promise<void> {
  running ??= (async () => {
    if (!owner || !(await db.available())) return;
    const work = async () => {
      const ops = (await db.all<Op>('ops', 'created')).filter(mine);
      if (!ops.some((op) => op.status === 'queued')) return;
      set({ syncing: true });
      const stuck = new Set(ops.filter((op) => op.status !== 'queued').map((op) => slotKey(op.schedule, op.number)));
      try {
        await renew?.();
        for (const listed of ops) {
          const key = slotKey(listed.schedule, listed.number);
          // Changed or dropped meanwhile.
          const op = await db.get<Op>('ops', listed.id);
          if (!op || op.status !== 'queued' || stuck.has(key)) continue;
          if (!(await sendOne(op, send))) stuck.add(key);
          heard();
        }
      } catch (error) {
        if (unreachable(error)) set({ offline: true });
      } finally {
        await refreshOps();
        set({ syncing: false });
      }
    };
    // Only one tab sends.
    if (navigator.locks) await navigator.locks.request('konkit-offline-sync', { ifAvailable: true }, (lock) => lock ? work() : undefined);
    else await work();
  })().catch(() => undefined).finally(() => { running = null; });
  return running;
}

/** The answer to a conflict or a refusal. */
export async function resolve(op: Op, choice: 'mine' | 'server' | 'retry', send: Send) {
  if (choice === 'server') {
    await db.remove('ops', op.id);
    // What was filled in for a recipient that is not linked has no meaning.
    if (op.action === 'link' || op.action === 'create') for (const later of await opsOf(op.schedule, op.number)) if (later.created > op.created) await db.remove('ops', later.id);
    await refreshOps();
    const slot = await serverSlot(op, send).catch(() => null);
    if (slot) { await keepSlot(slot); const shown = withWaiting(slot, await opsOf(op.schedule, op.number)); slotListeners.forEach((listener) => listener(shown)); }
  } else {
    await db.put('ops', { ...op, status: 'queued', message: undefined, force: choice === 'mine' } satisfies Op);
    await refreshOps();
  }
  await sync(send);
}

/** Looks for the document a photo belongs to once its number reached the server. */
export async function documentOnServer(schedule: string, number: number, code: string, send: Send) {
  if ((await opsOf(schedule, number)).length) return 'waiting' as const;
  const { data } = await send<{ data: DistributionSlot }>(searchPath({ schedule, number }));
  await keepSlot(data);
  return data.documentation.find((d) => d.code === code) ?? null;
}

export { actionLabels };
export type { Op };

/** For tests: as if the page was opened anew. */
export async function resetForTests() {
  for (const store of ['kv', 'slots', 'people', 'ops'] as const) await db.clear(store);
  owner = ''; asked = false; running = null;
  state = { offline: false, ops: [], syncing: false, heard: 0 };
}
