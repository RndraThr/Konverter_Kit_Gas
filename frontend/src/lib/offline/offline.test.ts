import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { DistributionSlot, SlotSummary } from '@/features/distribution/types';
import { compare, type Op } from './changes';
import * as db from './db';
import { forgetData, offlineState, onSlotSynced, OfflineError, pullPeople, resetForTests, resolve, sync, through } from './offline';

const doc = (code: string): SlotSummary => ({ id: `d-${code}`, code, label: code, stage: 'dokumen', status: 'missing', required: true, min_files: 1, max_files: 1, files: [] });
const base: DistributionSlot = { id: 's7', schedule_id: 'j', slot_number: 7, status: 'open', distribution_date: null, documentation: [doc('recipient_id_card'), { ...doc('profession_certificate'), required: false }], needs_recompletion: false, created_at: '', updated_at: '' };
const people = [{ allocation_id: 'a1', full_name: 'SITI AMINAH', nik: '7306014101900001', linked: false, allocation_status: 'ready' }, { allocation_id: 'a2', full_name: 'BUDI', nik: '7306010203900002', linked: false, allocation_status: 'cancelled' }, { allocation_id: 'a3', full_name: 'SITI LAIN', nik: '7306014101900009', linked: true, allocation_status: 'ready' }];
type Any = { data: DistributionSlot & Record<string, unknown> };

let server: DistributionSlot;
let online: boolean;
let sent: string[];
let user = 'u1';
class Refused extends Error { constructor(public status: number, message: string) { super(message); } }
const send = vi.fn(async (path: string, init?: RequestInit): Promise<unknown> => {
  if (!online) throw new TypeError('Failed to fetch');
  const method = init?.method ?? 'GET';
  if (method !== 'GET') sent.push(`${method} ${path.split('?')[0].split('/').at(-1)}`);
  if (path === '/api/v1/me') return { data: { id: user }, meta: { csrf_token: 'x' } };
  if (path.includes('sync/candidates')) return { data: { items: people, server_time: 't', present_allocations: people.map((p) => p.allocation_id) } };
  if (path.includes('/catalog')) return { data: [{ slot_number: 7, status: server.status, documentation_complete: false }] };
  if (path.includes('/slots/search')) return { data: server };
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (path.includes('/date')) server = { ...server, distribution_date: body.distribution_date };
  if (path.includes('/link')) server = { ...server, status: 'linked', full_name: 'SITI AMINAH', nik: body.nik };
  if (path.includes('/confirmation')) server = { ...server, confirmation: { ...server.confirmation!, ...body } };
  if (path.includes('/recipient')) { if (body.address === 'DITOLAK') throw new Refused(422, 'Alamat ditolak'); server = { ...server, ...body }; }
  if (path.includes('/signature')) server = { ...server, recipient_signed_at: '2026-12-02T00:00:00Z' };
  return { data: server };
}) as unknown as <T>(path: string, init?: RequestInit) => Promise<T>;
const get = <T = Any>(path: string) => through<T>(path, undefined, send);
const change = (action: string, method: string, body: object) => through<Any>(`/api/v1/distribution/slots/7/${action}?schedule_id=j`, { method, body: JSON.stringify(body) }, send);
const search = '/api/v1/distribution/slots/search?schedule_id=j&q=7';
const ops = () => offlineState().ops;

beforeEach(async () => {
  await resetForTests();
  server = base; online = true; sent = []; user = 'u1';
  await get('/api/v1/me');
  await get('/api/v1/distribution/slots/catalog?schedule_id=j');
  await get(search);
  await pullPeople('j', send);
  sent = [];
});
afterEach(() => vi.useRealTimers());

test('what was opened stays readable; what was not says so', async () => {
  online = false;
  expect((await get(search)).data.id).toBe('s7');
  expect((await get<{ data: { id: string } }>('/api/v1/me')).data.id).toBe('u1');
  expect(offlineState().offline).toBe(true);
  await expect(get('/api/v1/distribution/slots/search?schedule_id=j&q=8')).rejects.toThrow('belum pernah dibuka');
  // Other pages fail as ever.
  await expect(get('/api/v1/finance/requests')).rejects.toBeInstanceOf(TypeError);
});

test('people are searched on the device: only who can receive', async () => {
  online = false;
  const names = async (q: string, more = '') => (await get<{ data: { full_name: string }[] }>(`/api/v1/distribution/candidate-suggestions?schedule_id=j&nik_prefix=${q}${more}`)).data.map((p) => p.full_name);
  expect(await names('SITI')).toEqual(['SITI AMINAH']);
  expect(await names('7306014101')).toEqual(['SITI AMINAH']);
  expect(await names('7306014101900002', '&similar=1')).toEqual(['SITI AMINAH']);
  expect(await names('BUDI')).toEqual([]);
  expect(await names('BUDI', '&inactive=1')).toEqual(['BUDI']);
});

test('changes wait in order, show at once, and are sent when the signal is back', async () => {
  online = false;
  await change('link', 'POST', { allocation_id: 'a1', nik: '7306014101900001', full_name: 'SITI AMINAH' });
  await change('date', 'PATCH', { distribution_date: '2026-12-02' });
  const shown = await change('confirmation', 'PUT', { ktp_farmer: false, represented: true });
  expect(shown.data).toMatchObject({ status: 'linked', full_name: 'SITI AMINAH', distribution_date: '2026-12-02' });
  // The documents follow the answers.
  expect(shown.data.documentation.map((d) => [d.code, d.required])).toEqual([['recipient_id_card', true], ['profession_certificate', true], ['power_of_attorney', true]]);
  expect((await get(search)).data.nik).toBe('7306014101900001');
  expect((await get<{ data: { status: string; pending: boolean }[] }>('/api/v1/distribution/slots/catalog?schedule_id=j')).data[0]).toMatchObject({ status: 'linked', pending: true });
  // Nobody is linked twice from here.
  expect((await get<{ data: { state: string } }>('/api/v1/distribution/candidate-lookup?schedule_id=j&nik=7306014101900001')).data.state).toBe('already_assigned');
  expect(ops()).toHaveLength(3);
  const told = vi.fn();
  const stop = onSlotSynced(told);
  online = true;
  await sync(send);
  expect(sent).toEqual(['POST link', 'PATCH date', 'PUT confirmation']);
  expect(ops()).toHaveLength(0);
  expect(told).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'linked' }));
  stop();
});

test('the same kind of change in a row is sent once', async () => {
  online = false;
  for (const day of ['2026-12-01', '2026-12-02', '2026-12-03']) await change('date', 'PATCH', { distribution_date: day });
  expect(ops()).toHaveLength(1);
  online = true;
  await sync(send);
  expect(sent).toEqual(['PATCH date']);
  expect(server.distribution_date).toBe('2026-12-03');
});

test('a change whose answer got lost is not sent twice', async () => {
  online = false;
  await change('date', 'PATCH', { distribution_date: '2026-12-02' });
  server = { ...server, distribution_date: '2026-12-02' };
  online = true;
  await sync(send);
  expect(sent).toEqual([]);
  expect(ops()).toHaveLength(0);
});

test('somebody else changed the same: asked, and the rest of the number waits', async () => {
  online = false;
  await change('date', 'PATCH', { distribution_date: '2026-12-02' });
  await change('confirmation', 'PUT', { ktp_farmer: true });
  server = { ...server, distribution_date: '2026-12-09' };
  online = true;
  await sync(send);
  expect(ops().map((op) => [op.action, op.status])).toEqual([['date', 'conflict'], ['confirmation', 'queued']]);
  expect(sent).toEqual([]);
  await resolve(ops()[0], 'mine', send);
  expect(server.distribution_date).toBe('2026-12-02');
  expect(sent).toEqual(['PATCH date', 'PUT confirmation']);
});

test('another recipient was linked: the server keeps it, what belonged to the own one goes', async () => {
  online = false;
  await change('link', 'POST', { allocation_id: 'a1', nik: '7306014101900001', full_name: 'SITI AMINAH' });
  await change('confirmation', 'PUT', { ktp_farmer: true });
  server = { ...server, status: 'linked', nik: '7306010203900002', full_name: 'BUDI' };
  online = true;
  await sync(send);
  expect(ops()[0].message).toBe('Nomor bagi ini sudah dihubungkan ke BUDI.');
  await resolve(ops()[0], 'server', send);
  expect(ops()).toHaveLength(0);
  expect(sent).toEqual([]);
});

test('a refusal is told and holds only its own number', async () => {
  server = { ...server, status: 'linked', nik: 'n' };
  await get(search);
  online = false;
  await change('recipient', 'PATCH', { address: 'DITOLAK' });
  online = true;
  await sync(send);
  expect(ops()[0]).toMatchObject({ status: 'failed', message: 'Alamat ditolak' });
});

test('a new number takes its documents from another one; completing needs the signal', async () => {
  online = false;
  const { data } = await through<Any>('/api/v1/distribution/slots', { method: 'POST', body: JSON.stringify({ schedule_id: 'j', slot_number: 8 }) }, send);
  expect(data).toMatchObject({ id: 'local:j/8', status: 'open' });
  expect(data.documentation.every((d) => d.id?.startsWith('local:j/8/') && !d.files?.length)).toBe(true);
  await expect(change('complete', 'POST', {})).rejects.toBeInstanceOf(OfflineError);
});

test('an action that needs what waits is held until it is sent', async () => {
  online = false;
  await change('date', 'PATCH', { distribution_date: '2026-12-02' });
  server = { ...server, distribution_date: '2026-12-09' };
  online = true;
  await expect(change('complete', 'POST', {})).rejects.toThrow('belum terkirim');
});

test('another account sees nothing of it, but what was not sent stays its owner’s', async () => {
  online = false;
  await change('date', 'PATCH', { distribution_date: '2026-12-02' });
  online = true; user = 'u2';
  await get('/api/v1/me');
  expect(ops()).toHaveLength(0);
  expect(await db.all('people')).toHaveLength(0);
  user = 'u1';
  await get('/api/v1/me');
  expect(ops()).toHaveLength(1);
});

test('leaving clears the personal data, after three days it is not shown either', async () => {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + 4 * 24 * 3600_000);
  online = false;
  await expect(get('/api/v1/me')).rejects.toBeInstanceOf(TypeError);
  vi.restoreAllMocks();
  await forgetData();
  expect(await db.all('people')).toHaveLength(0);
  expect(await db.all('slots')).toHaveLength(0);
});

test('only the last fifty numbers are kept', async () => {
  for (let n = 100; n < 170; n++) { server = { ...base, id: `s${n}`, slot_number: n }; await get(`/api/v1/distribution/slots/search?schedule_id=j&q=${n}`); }
  await vi.waitFor(async () => expect((await db.all('slots')).length).toBeLessThanOrEqual(50));
});

test('what differs is only a conflict when it differs from both', () => {
  const op: Op = { id: '1', owner: 'u', schedule: 'j', number: 7, action: 'recipient', method: 'PATCH', body: { address: 'BARU', village: 'V' }, base: { address: 'LAMA', village: 'V' }, nik: 'n', created: 1, status: 'queued' };
  const at = (more: object) => compare({ ...base, status: 'linked', nik: 'n', village: 'V', ...more }, op);
  expect(at({ address: 'LAMA' })).toBe('clear');
  expect(at({ address: 'BARU' })).toBe('done');
  expect(at({ address: 'LAIN' })).toContain('diubah dari perangkat lain');
  expect(at({ address: 'LAMA', nik: 'x', full_name: 'BUDI' })).toContain('sekarang BUDI');
  expect(at({ address: 'LAMA', status: 'completed' })).toContain('sudah selesai');
});

test('practice never reaches the server', async () => {
  const { data } = await through<Any>('/api/v1/distribution/slots/999/link?schedule_id=latihan', { method: 'POST', body: JSON.stringify({ schedule_id: 'latihan', nik: '9900000101800001', full_name: 'SITI CONTOH' }) }, send);
  expect(data).toMatchObject({ status: 'linked', full_name: 'SITI CONTOH' });
  expect(sent).toEqual([]);
});
