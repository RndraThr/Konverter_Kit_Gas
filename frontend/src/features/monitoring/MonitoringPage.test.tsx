import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { apiRequest } from '../../lib/api';
import { PermissionsProvider } from '../../lib/permissions';
import { webLink } from '../finance/NotificationBell';
import { addDays, blocksOf, clearRange, dayNumbers, moveBlock, moveRange, resizeBlock, shiftAll } from './calendarBlocks';
import { format, parseISO } from 'date-fns';
import { id } from 'date-fns/locale';
import { todayWIB } from './api';
import { MonitoringPage } from './MonitoringPage';
import { zoomAt } from './ZoomableImage';
import { duplicatesMessage } from './DuplicatesPanel';
import { nextOpenIndex } from './nextOpen';
import { activityCellState, activityTypes, duplicatesBySchedule, type BACell, type BAItem, type SerialDuplicate, type ActivityAlbum, type ActivityCell, type MediaReview, type Overview, type QueueItem, type ScheduleRow, type SlotDetail } from './types';

vi.mock('../../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api')>('../../lib/api');
  return { ...actual, apiRequest: vi.fn(), getBootstrap: vi.fn().mockResolvedValue({ data: { id: 'me' }, meta: { csrf_token: '' } }) };
});
vi.mock('@/lib/realtime', () => ({ useRealtimeSignals: vi.fn(), subscribeRealtime: vi.fn(() => () => undefined) }));

const row = (overrides: Partial<ScheduleRow>): ScheduleRow => ({
  schedule_id: 's1', name: 'KAB. MALANG', regency_id: 'r1', regency_name: 'KAB. MALANG', province_name: 'JAWA TIMUR', zone_name: 'Zona II', zone_sort: 2,
  start_date: '2026-11-21', end_date: '2026-12-01', quota: 320, sheet_no: 20, days: [{ day: '2026-11-20', phase: 'distribusi' }], reviewers: [{ id: 'me', name: 'Rendra' }], leaders: [],
  today_phase: 'distribusi', distribution_day: 1, distribution_of: 3, live: true, completed: 40, completed_today: 12, approved: 30, pending: 10, revision: 2, pending_photos: 14, last_activity_at: null,
  ...overrides,
});

const overview: Overview = {
  programs: [{ id: 'p1', name: 'Konkit 2026', fiscal_year: 2026, status: 'active' }], program_id: 'p1', date: '2026-11-20', rakornas: ['2026-11-23'],
  rows: [row({}), row({ schedule_id: 's2', regency_name: 'KAB. TUBAN', today_phase: 'material', live: false, days: [{ day: '2026-11-20', phase: 'material' }], reviewers: [], completed: 0, approved: 0, pending: 0, revision: 0, pending_photos: 0, quota: 220 })],
  reviewers: [{ id: 'me', name: 'Rendra' }], users: [{ id: 'me', name: 'Rendra' }, { id: 'u2', name: 'Leader Malang' }],
};

const item = (slot_number: number, full_name: string, state: QueueItem['state'], approved: number, upload: string): QueueItem => ({
  slot_number, full_name, nik: `350${slot_number}`, village: 'Sukamaju', machine_serial: `SN-${slot_number}`, distribution_date: '2026-11-20',
  status: 'completed', completed_at: '2026-11-20T02:00:00Z', completed_by: 'Petugas',
  photos: 2, approved_photos: approved, rejected_photos: 0, pending_photos: 2 - approved, state, last_upload_at: upload, reviewed_by: '', reviewed_at: null,
});
const queue: QueueItem[] = [item(7, 'Budi', 'pending', 0, '2026-11-20T01:00:00Z'), item(9, 'Siti', 'pending', 0, '2026-11-20T02:00:00Z'), item(3, 'Ani', 'approved', 2, '2026-11-19T01:00:00Z')];

const detail = (slot: number, reviews: Record<string, MediaReview> = {}): SlotDetail => ({
  slot: {
    id: `slot-${slot}`, schedule_id: 's1', slot_number: slot, status: 'completed', distribution_date: '2026-11-20', full_name: slot === 7 ? 'Budi' : 'Siti', nik: '3507',
    machine_serial_number: `SN-${slot}`, needs_recompletion: false, created_at: '', updated_at: '',
    documentation: [
      { code: 'ktp', label: 'Foto KTP', stage: 'dokumen', status: 'complete', files: [{ id: `ktp-${slot}`, slot_id: 'ktp', original_filename: 'k.jpg', mime_type: 'image/jpeg', byte_size: 1, source: 'camera', status: 'accepted', content_url: `/media/ktp-${slot}`, storage_state: 'final' }] },
      { code: 'mesin', label: 'Foto Mesin', stage: 'mesin', status: 'complete', files: [{ id: `mesin-${slot}`, slot_id: 'mesin', original_filename: 'm.jpg', mime_type: 'image/jpeg', byte_size: 1, source: 'camera', status: 'accepted', content_url: `/media/mesin-${slot}`, storage_state: 'final' }] },
    ],
  },
  schedule_name: 'KAB. MALANG', regency_name: 'KAB. MALANG', completed_at: '2026-11-20T02:00:00Z', completed_by: 'Petugas', state: 'pending', reviews,
});

// Malang has 2 new rakor photos; Tuban's materials arrived (its unloading phase is over) without photos.
const activityCells: ActivityCell[] = [
  { schedule_id: 's1', regency_id: 'r1', activity_type: 'rakor', photos: 2, approved: 0, rejected: 0, pending: 2, last_upload_at: null },
  { schedule_id: 's1', regency_id: 'r1', activity_type: 'training_100', photos: 3, approved: 3, rejected: 0, pending: 0, last_upload_at: null },
];
const album: ActivityAlbum = {
  schedule_id: 's1', regency_id: 'r1', regency_name: 'KAB. MALANG', activity_type: 'rakor',
  photos: ['rk1', 'rk2'].map((id) => ({ id, content_url: `/media/${id}`, mime_type: 'image/jpeg', display_name: `RAKOR ${id}`, source: 'camera', uploaded_at: '2026-11-26T03:00:00Z', uploaded_by: 'Petugas', review: null })),
};

// Malang #35 and Tuban #157 recorded the same reducer.
const serialDuplicates: SerialDuplicate[] = [{ field: 'converter', serial: '0626001192', entries: [
  { schedule_id: 's1', regency_name: 'KAB. MALANG', slot_number: 35, status: 'open', entered_by: 'Reza', entered_at: '2026-11-25T08:29:00Z' },
  { schedule_id: 's2', regency_name: 'KAB. TUBAN', slot_number: 157, status: 'open', entered_by: 'Saefi', entered_at: '2026-11-25T12:49:00Z' },
] }];

// Malang uploaded the wet-signed DP3 of two days.
const baCells: BACell[] = [{ schedule_id: 's1', type: 'dp3', items: 2, approved: 0, rejected: 0, pending: 2 }];
const baItems: BAItem[] = ['2026-11-28', '2026-11-29'].map((date) => ({
  key: `wet:dp3:${date}`, type: 'dp3', label: 'DP3', date, source: 'wet', content_url: `/scan/${date}`, mime_type: 'image/png', uploaded_by: 'Reza', uploaded_at: '2026-11-28T09:00:00Z', review: null,
}));

// The BA Perorangan of Malang's recipients #1 (checked), #2 and #10.
const individualItems: BAItem[] = [1, 2, 10].map((n) => ({
  key: `individual:slot-${n}`, type: 'individual', label: 'BA Perorangan', date: '2026-11-28', source: 'digital', content_url: '/api/v1/bast/individual/bundles/preview', mime_type: 'application/pdf',
  uploaded_by: 'Reza', uploaded_at: '2026-11-28T09:00:00Z', recipient: `PETANI ${n}`, individual: { program_id: 'p1', regency_id: 'r1', local_date: '2026-11-28', slot_id: `slot-${n}`, slot_number: n },
  review: n === 1 ? { status: 'approved', reason: '', reviewed_by: 'Rendra', reviewed_at: '2026-11-28T05:00:00Z' } : null,
}));

afterEach(() => vi.clearAllMocks());

function renderPage(path: string, permissions = ['monitoring.view', 'monitoring.review', 'monitoring.manage'], emptySlot = false) {
  const copies = new Set<string>();
  // Photos moved to another slot of #7: photo -> documentation slot.
  const moved: Record<string, string> = {};
  const calls: { path: string; init?: RequestInit }[] = [];
  // The photo checks made during the test, by slot, as the server would keep them.
  const reviews: Record<number, Record<string, MediaReview>> = {};
  const activityReviews: Record<string, MediaReview> = {};
  const removedActivity = new Set<string>();
  const baReviews: Record<string, MediaReview> = {};
  const check = (slot: number, ids: string[], status: MediaReview['status']) => {
    reviews[slot] = { ...reviews[slot], ...Object.fromEntries(ids.map((id) => [id, { status, reason: '', reviewed_by: 'Rendra', reviewed_at: '2026-11-20T05:00:00Z' }])) };
  };
  vi.mocked(apiRequest).mockImplementation((url, init) => {
    calls.push({ path: url, init });
    if (url.startsWith('/api/v1/monitoring/overview')) return Promise.resolve({ data: overview });
    if (url === '/api/v1/monitoring/queue?schedule_id=s1') return Promise.resolve({ data: queue.map((item) => {
      // Both photos approved during the test: no longer among the ones to check.
      const done = Object.values(reviews[item.slot_number] ?? {}).filter((r) => r.status === 'approved').length >= 2;
      return done ? { ...item, state: 'approved' as const } : item;
    }) });
    const slot = /slots\/(\d+)(\/[\w-]+)?\?/.exec(url);
    if (slot) {
      const n = Number(slot[1]);
      const body = init?.body ? JSON.parse(init.body as string) : {};
      if (slot[2] === '/approve') check(n, body.media_ids, 'approved');
      if (slot[2] === '/revision') check(n, body.flags.map((f: { media_id: string }) => f.media_id), 'rejected');
      const result = detail(n, reviews[n]);
      // An SK Profesi slot of #7, without a photo until one is copied to it.
      if (n === 7 && emptySlot) {
        if (slot[2] === '/media-copy') copies.add(body.media_id);
        if (slot[2] === '/media-remove') copies.clear();
        if (slot[2] === '/media-restore') copies.add(body.media_id);
        result.slot.documentation.push({ id: 'doc-sk', code: 'profession_certificate', label: 'SK Profesi', stage: 'dokumen', status: 'missing', required: true, min_files: 1, max_files: 1, media_kind: 'image',
          files: copies.size ? [{ ...result.slot.documentation[0].files![0], id: 'copy-7', content_url: '/media/copy-7' }] : [] });
        result.slot.documentation[0] = { ...result.slot.documentation[0], id: 'doc-ktp', max_files: 1, media_kind: 'image' };
        result.slot.documentation[1] = { ...result.slot.documentation[1], id: 'doc-mesin', max_files: 1, media_kind: 'image' };
        const docs = result.slot.documentation;
        const place = () => {
          const files = docs.flatMap((d) => d.files ?? []);
          docs.forEach((d) => { d.files = (d.files ?? []).filter((f) => !moved[f.id] || moved[f.id] === d.id); });
          Object.entries(moved).forEach(([id, docId]) => {
            const doc = docs.find((d) => d.id === docId);
            const file = files.find((f) => f.id === id);
            if (doc && file && !doc.files!.some((f) => f.id === id)) doc.files!.push(file);
          });
        };
        place();
        if (slot[2] === '/media-move') {
          const from = docs.find((d) => d.files?.some((f) => f.id === body.media_id))?.id;
          moved[body.media_id] = body.documentation_slot_id;
          if (body.swap_with_media_id && from) moved[body.swap_with_media_id] = from;
          place();
        }
      }
      return Promise.resolve({ data: result });
    }
    if (url === '/api/v1/monitoring/calendar') return Promise.resolve({ data: { saved: true } });
    if (url === '/api/v1/monitoring/reasons') return Promise.resolve({ data: { by_slot: { ktp: ['Bukan orang yang bersangkutan'] }, photo: ['Foto buram / gelap'], data: ['Salah ketik'] } });
    if (url === '/api/v1/monitoring/activities?program_id=p1') return Promise.resolve({ data: activityCells });
    if (url === '/api/v1/monitoring/serial-duplicates?program_id=p1') return Promise.resolve({ data: serialDuplicates });
    if (url === '/api/v1/monitoring/ba?program_id=p1') return Promise.resolve({ data: baCells });
    if (url === '/api/v1/monitoring/ba/items?schedule_id=s1&type=individual') return Promise.resolve({ data: individualItems.map((item) => ({ ...item, review: baReviews[item.key] ?? item.review })) });
    if (url.startsWith('/api/v1/monitoring/ba/items')) return Promise.resolve({ data: baItems.map((item) => ({ ...item, review: baReviews[item.key] ?? null })) });
    if (url === '/api/v1/monitoring/ba/approve' || url === '/api/v1/monitoring/ba/revision') {
      const body = JSON.parse(init!.body as string);
      const keys: string[] = body.keys ?? body.flags.map((f: { key: string }) => f.key);
      keys.forEach((key) => { baReviews[key] = { status: body.keys ? 'approved' : 'rejected', reason: '', reviewed_by: 'Rendra', reviewed_at: '2026-11-28T05:00:00Z' }; });
      return Promise.resolve({ data: { saved: true } });
    }
    if (url.startsWith('/api/v1/monitoring/activities/album')) return Promise.resolve({ data: { ...album, photos: album.photos.filter((p) => !removedActivity.has(p.id)).map((p) => ({ ...p, review: activityReviews[p.id] ?? null })) } });
    if (url === '/api/v1/monitoring/activities/approve' || url === '/api/v1/monitoring/activities/revision') {
      const body = JSON.parse(init!.body as string);
      const ids: string[] = body.media_ids ?? body.flags.map((f: { media_id: string }) => f.media_id);
      ids.forEach((id) => { activityReviews[id] = { status: body.flags ? 'rejected' : 'approved', reason: '', reviewed_by: 'Rendra', reviewed_at: '2026-11-20T05:00:00Z' }; });
      return Promise.resolve({ data: { ...album, photos: album.photos.filter((p) => !removedActivity.has(p.id)).map((p) => ({ ...p, review: activityReviews[p.id] ?? null })) } });
    }
    const change = /activities\/media-(remove|restore)$/.exec(url);
    if (change) {
      const { media_id } = JSON.parse(init!.body as string);
      if (change[1] === 'remove') removedActivity.add(media_id); else removedActivity.delete(media_id);
      return Promise.resolve({ data: { ...album, photos: album.photos.filter((p) => !removedActivity.has(p.id)) } });
    }
    return Promise.reject(new Error(`Unexpected request: ${url}`));
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><PermissionsProvider permissions={permissions}><MemoryRouter initialEntries={[path]}><MonitoringPage /></MemoryRouter></PermissionsProvider></QueryClientProvider>);
  return calls;
}

beforeEach(() => localStorage.clear());

test('day numbers count each phase separately and dates move across months', () => {
  expect(dayNumbers({ '2026-11-19': 'material', '2026-11-18': 'material', '2026-11-30': 'distribusi', '2026-12-01': 'distribusi' }))
    .toEqual({ '2026-11-18': 1, '2026-11-19': 2, '2026-11-30': 1, '2026-12-01': 2 });
  expect(addDays('2026-11-30', 2)).toBe('2026-12-02');
});

test('rows keep the schedule order (earliest closing first); only a kabupaten with all data in is green', async () => {
  const saved = overview.rows;
  overview.rows = [
    // Closes first by schedule but its data is not all in yet: first and still white.
    row({ schedule_id: 's1', regency_name: 'KAB. TUTUP HARI INI', finished_at: null, days: [{ day: '2026-11-28', phase: 'penutupan' }] }),
    row({ schedule_id: 's2', regency_name: 'KAB. TUTUP KEDUA', finished_at: '2026-11-27T09:00:00Z', days: [{ day: '2026-11-29', phase: 'penutupan' }] }),
    row({ schedule_id: 's3', regency_name: 'KAB. TUTUP KETIGA', finished_at: '2026-11-26T09:00:00Z', days: [{ day: '2026-11-30', phase: 'penutupan' }] }),
  ];
  try {
    renderPage('/monitoring-distribusi?tab=jadwal');
    const table = (await screen.findAllByRole('table'))[0];
    const names = Array.from(table.querySelectorAll('tbody tr td:nth-child(3)')).map((td) => td.textContent ?? '').filter((t) => t.startsWith('KAB.'));
    expect(names).toEqual(['KAB. TUTUP HARI INI', 'KAB. TUTUP KEDUASelesai', 'KAB. TUTUP KETIGASelesai']);
    expect(table.querySelectorAll('tr[data-done="true"]')).toHaveLength(2);
  } finally {
    overview.rows = saved;
  }
});

test('opens on the whole schedule range; the month view rolls 3 days back and 27 days ahead', async () => {
  renderPage('/monitoring-distribusi?tab=jadwal');
  await screen.findAllByRole('table');
  expect(screen.getByRole('radio', { name: 'Jadwal' })).toHaveAttribute('aria-checked', 'true');
  await userEvent.click(screen.getByRole('radio', { name: 'Bulan' }));
  const today = todayWIB();
  const show = (day: string) => format(parseISO(day), 'd MMM', { locale: id });
  expect(screen.getByRole('button', { name: 'Pilih tanggal mulai' })).toHaveTextContent(`${show(addDays(today, -3))} – ${show(addDays(today, 27))}`);
  // Each month header plus 31 day columns.
  const dayHeaders = screen.getAllByRole('table')[0].querySelectorAll('thead tr:nth-child(3) th');
  expect(dayHeaders).toHaveLength(31);
});

test('blocks move, stretch and shift like bars on the sheet', () => {
  const days = { '2026-11-20': 'material', '2026-11-21': 'material', '2026-11-23': 'distribusi', '2026-11-24': 'distribusi' } as const;
  const [material, distribusi] = blocksOf(days);
  expect(material).toEqual({ phase: 'material', start: '2026-11-20', end: '2026-11-21' });
  expect(moveBlock(days, distribusi, 2)).toEqual({ '2026-11-20': 'material', '2026-11-21': 'material', '2026-11-25': 'distribusi', '2026-11-26': 'distribusi' });
  expect(resizeBlock(days, material, 'end', '2026-11-22')).toMatchObject({ '2026-11-22': 'material' });
  expect(Object.keys(resizeBlock(days, material, 'start', '2026-11-25'))).not.toContain('2026-11-20');
  expect(moveRange(days, '2026-11-21', '2026-11-23', 1)).toEqual({ '2026-11-20': 'material', '2026-11-22': 'material', '2026-11-24': 'distribusi' });
  expect(clearRange(days, '2026-11-21', '2026-11-23')).toEqual({ '2026-11-20': 'material', '2026-11-24': 'distribusi' });
  expect(shiftAll(days, -1)).toEqual({ '2026-11-19': 'material', '2026-11-20': 'material', '2026-11-22': 'distribusi', '2026-11-23': 'distribusi' });
});

test('the central team edits the quick reasons for everyone', async () => {
  const calls = renderPage('/monitoring-distribusi');
  await userEvent.click(await screen.findByRole('button', { name: 'Alasan cepat' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByDisplayValue('Foto buram / gelap')).toBeVisible();
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Tambah alasan Semua foto' }), 'Foto miring{Enter}');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Hapus Salah ketik' }));
  await userEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/reasons' && c.init?.method === 'PUT')).toBe(true));
  const body = JSON.parse(calls.find((c) => c.init?.method === 'PUT')!.init!.body as string);
  expect(body).toMatchObject({ photo: ['Foto buram / gelap', 'Foto miring'], data: [], by_slot: { ktp: ['Bukan orang yang bersangkutan'] } });
});

test('only the central team managers see the quick reason editor', async () => {
  renderPage('/monitoring-distribusi', ['monitoring.view', 'monitoring.review']);
  expect(await screen.findByText('KAB. MALANG')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Alasan cepat' })).toBeNull();
});

test('zoom keeps the point under the cursor in place', () => {
  const view = zoomAt({ scale: 1, x: 0, y: 0 }, 2, 100, 50);
  expect(view).toEqual({ scale: 2, x: -100, y: -50 });
  // The cursor point maps to the same image point before and after.
  expect((100 - view.x) / view.scale).toBe(100);
  expect(zoomAt(view, 0.1, 10, 10)).toEqual({ scale: 1, x: 0, y: 0 });
  expect(zoomAt({ scale: 8, x: 0, y: 0 }, 2, 0, 0).scale).toBe(8);
});

test('after a check the next photo to check comes after the one checked, skipped ones last', () => {
  const open = (todo: number[]) => (i: number) => todo.includes(i);
  // Photo 0 was skipped, photo 1 just approved: on to 2, not back to 0.
  expect(nextOpenIndex(4, 1, open([0, 2, 3]))).toBe(2);
  // Nothing after the end: back to the skipped one.
  expect(nextOpenIndex(4, 3, open([0]))).toBe(0);
  expect(nextOpenIndex(4, 1, open([]))).toBe(-1);
});

test('a revision notification opens the slot in the monitoring, or the distribution page for the field', () => {
  expect(webLink('/nomor-bagi/12?schedule=s1&revisi=1', true)).toBe('/monitoring-distribusi?tab=antrean&schedule=s1&slot=12');
  expect(webLink('/nomor-bagi/12?schedule=s1&revisi=1', false)).toBe('/dokumentasi/pendistribusian');
  expect(webLink('/keuangan/5', true)).toBe('/keuangan/5');
});

test('live shows only the kabupaten in the field today, all on request', async () => {
  renderPage('/monitoring-distribusi');
  expect(await screen.findByText('KAB. MALANG')).toBeVisible();
  expect(screen.getByText(/1 kabupaten di lapangan hari ini/)).toBeVisible();
  expect(screen.queryByRole('button', { name: /KAB. TUBAN/ })).toBeNull();
  expect(screen.getByText(/KAB. TUBAN · Material/)).toBeVisible();
  await userEvent.click(screen.getByRole('checkbox', { name: 'Tampilkan semua kabupaten' }));
  expect(await screen.findByRole('button', { name: /KAB. TUBAN/ })).toBeVisible();
});

test('checks photos one by one, sends a marked photo back, then approves every new photo of the next recipient', async () => {
  const calls = renderPage('/monitoring-distribusi?tab=antrean&schedule=s1');
  const table = await screen.findByRole('table');
  expect(within(table).getByText('Budi')).toBeVisible();
  expect(within(table).queryByText('Ani')).toBeNull();
  await userEvent.click(within(table).getByRole('button', { name: 'Budi' }));

  const dialog = await screen.findByRole('dialog');
  // Photos follow the POS order: POS Mesin first. A approves the photo shown and moves to the next new one.
  expect(await within(dialog).findByAltText('Foto Mesin')).toBeVisible();
  fireEvent.keyDown(window, { key: 'a' });
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/slots/7/approve?schedule_id=s1')).toBe(true));
  expect(JSON.parse(calls.find((c) => c.path.includes('/7/approve'))!.init!.body as string)).toEqual({ media_ids: ['mesin-7'] });
  expect(await within(dialog).findByAltText('Foto KTP')).toBeVisible();

  // R marks the photo shown; the arrows pick a quick reason and Space ticks it, the note can still be typed.
  fireEvent.keyDown(window, { key: 'r' });
  fireEvent.keyUp(window, { key: 'r' });
  expect(await within(dialog).findByRole('button', { name: 'Bukan orang yang bersangkutan' })).toBeVisible();
  fireEvent.keyDown(window, { key: 'ArrowDown' });
  fireEvent.keyDown(window, { key: ' ' });
  expect(within(dialog).getByRole('button', { name: 'Foto buram / gelap' })).toHaveAttribute('aria-pressed', 'true');
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Alasan revisi foto' }), '; KTP terpotong');
  expect(within(dialog).getByRole('button', { name: 'Semua sudah dicek' })).toBeDisabled();
  // A completed recipient stays completed: the marks are fixed in place. One click sends it, no second confirmation.
  expect(within(dialog).getByText(/Nomor bagi tetap selesai/)).toBeVisible();
  await userEvent.click(within(dialog).getByRole('button', { name: /Kirim revisi \(1\)/ }));
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/slots/7/revision?schedule_id=s1')).toBe(true));
  expect(JSON.parse(calls.find((c) => c.path.includes('/revision'))!.init!.body as string)).toEqual({ flags: [{ media_id: 'ktp-7', reason: 'Foto buram / gelap; KTP terpotong' }], note: '' });

  // Every photo of Budi is checked: on to the next recipient with new photos, all approved with Shift + A.
  expect(await within(await screen.findByRole('dialog')).findByText('#9 · Siti')).toBeVisible();
  // A key held down must not go on to the next recipient.
  fireEvent.keyDown(window, { key: 'A', shiftKey: true, repeat: true });
  expect(calls.some((c) => c.path.includes('/9/approve'))).toBe(false);
  // At once, without a second key.
  fireEvent.keyDown(window, { key: 'A', shiftKey: true });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  // The photos are framed per POS.
  expect(within(screen.getByRole('group', { name: 'POS Mesin' })).getAllByRole('button')).toHaveLength(1);
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/slots/9/approve?schedule_id=s1')).toBe(true));
  expect(JSON.parse(calls.find((c) => c.path.includes('/9/approve'))!.init!.body as string).media_ids.sort()).toEqual(['ktp-9', 'mesin-9']);
});

test('going back reaches the recipient just approved, though it left the list', async () => {
  const calls = renderPage('/monitoring-distribusi?tab=antrean&schedule=s1');
  await userEvent.click(within(await screen.findByRole('table')).getByRole('button', { name: 'Budi' }));
  expect(await screen.findByAltText('Foto Mesin')).toBeVisible();
  fireEvent.keyDown(window, { key: 'A', shiftKey: true });
  expect(await screen.findByText('#9 · Siti')).toBeVisible();
  await waitFor(() => expect(within(screen.getByRole('table', { hidden: true })).queryByRole('button', { name: 'Budi', hidden: true })).toBeNull());
  expect(calls.some((c) => c.path.includes('/7/approve'))).toBe(true);
  await userEvent.click(screen.getByRole('button', { name: 'Pelanggan sebelumnya' }));
  expect(await screen.findByText('#7 · Budi')).toBeVisible();
  // And forward again.
  fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true });
  expect(await screen.findByText('#9 · Siti')).toBeVisible();
  fireEvent.keyDown(window, { key: 'ArrowLeft', shiftKey: true });
  expect(await screen.findByText('#7 · Budi')).toBeVisible();
});

test('shows a slot without a photo, copies one to it by drag and drop, removes it and undoes that', async () => {
  const calls = renderPage('/monitoring-distribusi?tab=antrean&schedule=s1', undefined, true);
  const sent = (action: string) => calls.filter((c) => c.path === `/api/v1/monitoring/slots/7/media-${action}?schedule_id=s1`).map((c) => JSON.parse(c.init!.body as string));
  await userEvent.click(within(await screen.findByRole('table')).getByRole('button', { name: 'Budi' }));
  const dialog = await screen.findByRole('dialog');
  // It opens on a photo; the empty slot is listed and counted.
  expect(await within(dialog).findByAltText('Foto Mesin')).toBeVisible();
  expect(within(dialog).getByText(/1 slot wajib kosong/)).toBeVisible();
  // The empty slot offers the photos that fit, to be copied.
  await userEvent.click(within(dialog).getByTitle('SK Profesi: belum ada foto'));
  await userEvent.click(within(dialog).getByRole('button', { name: 'Salin Foto KTP' }));
  await waitFor(() => expect(sent('copy')).toEqual([{ media_id: 'ktp-7', documentation_slot_id: 'doc-sk' }]));
  // The copy is shown, to be checked on its own.
  expect(await within(dialog).findByAltText('SK Profesi')).toBeVisible();
  expect(within(dialog).queryByText(/slot wajib kosong/)).toBeNull();
  expect(sent('move')).toEqual([]);

  // Del asks first; Esc cancels, Enter removes.
  fireEvent.keyDown(window, { key: 'Delete' });
  expect(await within(dialog).findByRole('alertdialog', { name: 'Konfirmasi hapus foto' })).toBeVisible();
  fireEvent.keyDown(window, { key: 'Escape' });
  await waitFor(() => expect(within(dialog).queryByRole('alertdialog')).toBeNull());
  expect(sent('remove')).toEqual([]);
  fireEvent.keyDown(window, { key: 'Delete' });
  fireEvent.keyDown(window, { key: 'Enter' });
  await waitFor(() => expect(sent('remove')).toEqual([{ media_id: 'copy-7' }]));
  expect(await within(dialog).findByText('Belum ada foto, slot ini wajib diisi.')).toBeVisible();
  // An empty slot is not approved or marked.
  fireEvent.keyDown(window, { key: 'a' });
  fireEvent.keyDown(window, { key: 'r' });
  fireEvent.keyUp(window, { key: 'r' });
  expect(calls.some((c) => c.path.includes('/7/approve'))).toBe(false);
  expect(within(dialog).queryByRole('textbox', { name: 'Alasan revisi foto' })).toBeNull();
  // Without dragging: the photos that fit are offered in the empty slot.
  await userEvent.click(within(dialog).getByRole('button', { name: 'Salin Foto Mesin' }));
  await waitFor(() => expect(sent('copy')[1]).toEqual({ media_id: 'mesin-7', documentation_slot_id: 'doc-sk' }));
});

test('drag and drop moves a photo to an empty slot and swaps it with the photo of a full one', async () => {
  const calls = renderPage('/monitoring-distribusi?tab=antrean&schedule=s1', undefined, true);
  const sent = () => calls.filter((c) => c.path === '/api/v1/monitoring/slots/7/media-move?schedule_id=s1').map((c) => JSON.parse(c.init!.body as string));
  await userEvent.click(within(await screen.findByRole('table')).getByRole('button', { name: 'Budi' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByAltText('Foto Mesin')).toBeVisible();
  const dataTransfer = { setData: () => undefined, effectAllowed: '', dropEffect: '' };
  // On an empty slot: the photo moves there, its own slot is empty again.
  fireEvent.dragStart(within(dialog).getByTitle('Foto KTP'), { dataTransfer });
  fireEvent.dragOver(within(dialog).getByTitle('SK Profesi: belum ada foto'), { dataTransfer });
  fireEvent.drop(within(dialog).getByTitle('SK Profesi: belum ada foto'), { dataTransfer });
  await waitFor(() => expect(sent()).toEqual([{ media_id: 'ktp-7', documentation_slot_id: 'doc-sk' }]));
  expect(await within(dialog).findByTitle('Foto KTP: belum ada foto')).toBeVisible();
  // On the photo of a full slot: the two trade places.
  fireEvent.dragStart(within(dialog).getByTitle('Foto Mesin'), { dataTransfer });
  fireEvent.drop(within(dialog).getByTitle('SK Profesi'), { dataTransfer });
  await waitFor(() => expect(sent()[1]).toEqual({ media_id: 'mesin-7', documentation_slot_id: 'doc-sk', swap_with_media_id: 'ktp-7' }));
  // Without dragging: the menu next to the photo.
  await userEvent.click(within(dialog).getByTitle('SK Profesi'));
  await userEvent.selectOptions(await within(dialog).findByRole('combobox', { name: 'Pindah SK Profesi ke slot lain' }), 'Pindah ke Foto KTP');
  await waitFor(() => expect(sent()[2]).toEqual({ media_id: 'mesin-7', documentation_slot_id: 'doc-ktp' }));
});

test('without the review permission photos are neither copied nor removed', async () => {
  renderPage('/monitoring-distribusi?tab=antrean&schedule=s1', ['monitoring.view'], true);
  await userEvent.click(within(await screen.findByRole('table')).getByRole('button', { name: 'Budi' }));
  const dialog = await screen.findByRole('dialog');
  await userEvent.click(await within(dialog).findByTitle('SK Profesi: belum ada foto'));
  expect(await within(dialog).findByText('Belum ada foto, slot ini wajib diisi.')).toBeVisible();
  expect(within(dialog).queryByRole('button', { name: /^Salin/ })).toBeNull();
  expect(within(dialog).getByTitle('Foto KTP')).not.toHaveAttribute('draggable', 'true');
});

test('Shift with the arrows goes to the next and previous recipient, the arrows alone to the photo', async () => {
  renderPage('/monitoring-distribusi?tab=antrean&schedule=s1');
  await userEvent.click(within(await screen.findByRole('table')).getByRole('button', { name: 'Budi' }));
  expect(await screen.findByAltText('Foto Mesin')).toBeVisible();
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(await screen.findByAltText('Foto KTP')).toBeVisible();
  fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true });
  expect(await screen.findByText('#9 · Siti')).toBeVisible();
  fireEvent.keyDown(window, { key: 'ArrowLeft', shiftKey: true });
  expect(await screen.findByText('#7 · Budi')).toBeVisible();
});

test('corrects the recipient data in the review without asking the field', async () => {
  const calls = renderPage('/monitoring-distribusi?tab=antrean&schedule=s1');
  await userEvent.click(within(await screen.findByRole('table')).getByRole('button', { name: 'Budi' }));
  const dialog = await screen.findByRole('dialog');
  await userEvent.click(await within(dialog).findByRole('button', { name: 'Ubah NIK' }));
  const input = within(dialog).getByRole('textbox', { name: 'Ubah NIK' });
  await userEvent.clear(input);
  await userEvent.type(input, '3507010101010001');
  await userEvent.click(within(dialog).getByRole('button', { name: /Simpan/ }));
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/slots/7/data?schedule_id=s1')).toBe(true));
  expect(JSON.parse(calls.find((c) => c.path.includes('/7/data'))!.init!.body as string)).toEqual({ field: 'nik', value: '3507010101010001' });
  await waitFor(() => expect(within(dialog).queryByRole('textbox', { name: 'Ubah NIK' })).toBeNull());
});

test('drags a block to new dates, paints a day, and saves the calendar', async () => {
  const calls = renderPage('/monitoring-distribusi?tab=jadwal');
  await screen.findAllByRole('table');
  // The month view follows today's date; the sheet view is fixed by the data.
  await userEvent.click(screen.getByRole('radio', { name: 'Jadwal' }));
  const malang = screen.getByText('KAB. MALANG').closest('tr')!;
  // The sheet range starts a day before the first phase day (20 Nov).
  const day = (date: number) => within(malang).getAllByRole('cell')[5 + (date - 19)];
  // Geser: the distribution block of 20 Nov moves to 22 Nov (grabbed in the middle, not at an edge).
  day(20).getBoundingClientRect = () => ({ left: 0, width: 28, top: 0, height: 24, right: 28, bottom: 24, x: 0, y: 0, toJSON: () => ({}) });
  fireEvent.pointerDown(day(20), { button: 0, clientX: 14 });
  fireEvent.pointerEnter(day(22));
  fireEvent.pointerUp(window);
  await userEvent.click(screen.getByRole('radio', { name: /Penutupan/ }));
  fireEvent.pointerDown(day(23), { button: 0 });
  fireEvent.pointerUp(window);
  await userEvent.click(screen.getByRole('button', { name: /Simpan jadwal/ }));
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/calendar')).toBe(true));
  const body = JSON.parse(calls.find((c) => c.path === '/api/v1/monitoring/calendar')!.init!.body as string);
  expect(body).toEqual({ program_id: 'p1', rows: [{ schedule_id: 's1', days: [
    { day: '2026-11-22', phase: 'distribusi' }, { day: '2026-11-23', phase: 'penutupan' },
  ] }] });
});

test('selects dates of several kabupaten and moves them together with the arrow keys', async () => {
  const calls = renderPage('/monitoring-distribusi?tab=jadwal');
  await screen.findAllByRole('table');
  // The month view follows today's date; the sheet view is fixed by the data.
  await userEvent.click(screen.getByRole('radio', { name: 'Jadwal' }));
  await userEvent.click(screen.getByRole('button', { name: 'Pengiriman material' }));
  const cellOf = (name: string, date: number) => within(screen.getByText(name).closest('tr')!).getAllByRole('cell')[5 + (date - 19)];
  // From an empty cell of Malang to an empty cell of Tuban: both rows, 19-21 Nov.
  fireEvent.pointerDown(cellOf('KAB. MALANG', 21), { button: 0 });
  fireEvent.pointerEnter(cellOf('KAB. TUBAN', 19));
  fireEvent.pointerUp(window);
  // A pop-up next to the pointer offers the moves; the arrow keys work too.
  expect(screen.getByRole('dialog', { name: 'Pilihan tanggal' })).toHaveTextContent('2 kab · 3 hari');
  await userEvent.click(screen.getByRole('button', { name: 'Geser pilihan 1 hari lebih lambat' }));
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  await userEvent.click(screen.getByRole('button', { name: /Simpan jadwal/ }));
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/calendar')).toBe(true));
  const body = JSON.parse(calls.find((c) => c.path === '/api/v1/monitoring/calendar')!.init!.body as string);
  expect(body.rows).toEqual(expect.arrayContaining([
    { schedule_id: 's1', days: [{ day: '2026-11-22', phase: 'distribusi' }] },
    { schedule_id: 's2', days: [{ day: '2026-11-22', phase: 'material' }] },
  ]));
});

test('the delivery of materials is hidden, and kept when the row is saved', async () => {
  const calls = renderPage('/monitoring-distribusi?tab=jadwal');
  await screen.findAllByRole('table');
  await userEvent.click(screen.getByRole('radio', { name: 'Jadwal' }));
  expect(screen.queryByRole('radio', { name: /Material/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Pengiriman material' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByTitle(/^Pengiriman material/)).toBeNull();
  const tuban = within(screen.getByText('KAB. TUBAN').closest('tr')!).getAllByRole('cell');
  await userEvent.click(screen.getByRole('radio', { name: /Penutupan/ }));
  // 22 Nov: the material day of 20 Nov is not touched.
  fireEvent.pointerDown(tuban[5 + 3], { button: 0 });
  fireEvent.pointerUp(window);
  // The view cannot change under unsaved edits.
  expect(screen.getByRole('button', { name: 'Pengiriman material' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: /Simpan jadwal/ }));
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/calendar')).toBe(true));
  const body = JSON.parse(calls.find((c) => c.path === '/api/v1/monitoring/calendar')!.init!.body as string);
  expect(body.rows).toEqual([{ schedule_id: 's2', days: [{ day: '2026-11-20', phase: 'material' }, { day: '2026-11-22', phase: 'penutupan' }] }]);
});

test('the legend switches a phase off and on, remembered on this device', async () => {
  renderPage('/monitoring-distribusi?tab=jadwal');
  await screen.findAllByRole('table');
  await userEvent.click(screen.getByRole('radio', { name: 'Jadwal' }));
  const legend = (name: string) => screen.getByRole('button', { name });
  expect(screen.getByTitle(/^Pendistribusian/)).toBeVisible();
  await userEvent.click(legend('Pendistribusian'));
  expect(screen.queryByTitle(/^Pendistribusian/)).toBeNull();
  expect(screen.queryByRole('radio', { name: 'Distribusi' })).toBeNull();
  await userEvent.click(legend('Pengiriman material'));
  expect(screen.getByTitle(/^Pengiriman material/)).toBeVisible();
  expect(JSON.parse(localStorage.getItem('konkit.jadwal.hidden')!)).toEqual(['distribusi']);
  cleanup();
  renderPage('/monitoring-distribusi?tab=jadwal');
  await screen.findAllByRole('table');
  expect(legend('Pendistribusian')).toHaveAttribute('aria-pressed', 'false');
  expect(legend('Pengiriman material')).toHaveAttribute('aria-pressed', 'true');
});

test('the kabupaten list can be searched and shows the photos to check', async () => {
  renderPage('/monitoring-distribusi?tab=antrean&schedule=s1');
  const list = await screen.findByRole('listbox', { name: 'Kabupaten' });
  const malang = within(list).getByRole('option', { name: /KAB. MALANG/ });
  expect(malang).toHaveAttribute('aria-selected', 'true');
  expect(within(malang).getByTitle('14 foto belum dicek')).toHaveTextContent('14');
  await userEvent.type(screen.getByRole('textbox', { name: 'Cari kabupaten' }), 'tuban');
  expect(within(list).queryByRole('option', { name: /KAB. MALANG/ })).toBeNull();
  expect(within(list).getByText('Tidak ada kabupaten.')).toBeVisible();
});

test('an activity type is missing once its phase is over, and checked or fixed first', () => {
  const rakor = activityTypes.find((t) => t.code === 'rakor')!;
  const days = [{ day: '2026-11-26', phase: 'rakor' as const }];
  expect(activityCellState(undefined, rakor, days, '2026-11-26')).toBe('empty');
  expect(activityCellState(undefined, rakor, days, '2026-11-27')).toBe('missing');
  expect(activityCellState(undefined, activityTypes.find((t) => t.code === 'kegiatan')!, days, '2026-12-30')).toBe('empty');
  const cell = { schedule_id: 's1', regency_id: 'r1', activity_type: 'rakor', photos: 3, approved: 1, rejected: 1, pending: 1, last_upload_at: null };
  expect(activityCellState(cell, rakor, days, '2026-11-27')).toBe('revision');
  expect(activityCellState({ ...cell, rejected: 0 }, rakor, days, '2026-11-27')).toBe('pending');
  expect(activityCellState({ ...cell, rejected: 0, pending: 0 }, rakor, days, '2026-11-27')).toBe('approved');
  const docs = activityTypes.find((t) => t.code === 'dokumen_pendukung')!;
  expect(activityCellState({ ...cell, activity_type: 'dokumen_pendukung', rejected: 0, pending: 0, missing: 2 }, docs, days, '2026-11-27')).toBe('missing');
  expect(activityCellState({ ...cell, activity_type: 'dokumen_pendukung', rejected: 0, pending: 0, missing: 0 }, docs, days, '2026-11-27')).toBe('approved');
});

test('an activity revision notification opens the album, or the activity page for the field', () => {
  expect(webLink('/kegiatan/rakor?schedule=s1&revisi=1', true)).toBe('/monitoring-distribusi?tab=kegiatan&schedule=s1&activity=rakor');
  expect(webLink('/kegiatan/unloading_oli?schedule=s1&revisi=1', false)).toBe('/dokumentasi/unloading?type=unloading_oli');
  expect(webLink('/kegiatan/kegiatan_distribusi?schedule=s1&revisi=1', false)).toBe('/dokumentasi/kegiatan-pendistribusian');
  expect(webLink('/kegiatan/training_10?schedule=s1&revisi=1', false)).toBe('/dokumentasi/training-10');
  expect(webLink('/ba/dp3/2026-11-28?schedule=s1&revisi=1', true)).toBe('/monitoring-distribusi?tab=ba&schedule=s1&ba=dp3');
  expect(webLink('/ba/dp3/2026-11-28?schedule=s1&revisi=1', false)).toBe('/berita-acara');
  expect(webLink('/dokumen-pendukung?schedule=s1&revisi=1', true)).toBe('/monitoring-distribusi?tab=ba&schedule=s1&activity=dokumen_pendukung');
  expect(webLink('/dokumen-pendukung?schedule=s1&revisi=1', false)).toBe('/dokumen-pendukung');
});

test('checks the activity photos of a kabupaten: approves one, sends one back', async () => {
  const calls = renderPage('/monitoring-distribusi?tab=kegiatan');
  await waitFor(() => expect(screen.getByRole('tab', { name: /Kegiatan/ })).toHaveTextContent(/2$/));
  await userEvent.click(await screen.findByRole('checkbox', { name: /Hanya kabupaten saya/ }));
  await userEvent.click(await screen.findByRole('button', { name: 'Rakor KAB. MALANG' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByAltText('RAKOR rk1')).toBeVisible();
  fireEvent.keyDown(window, { key: 'a' });
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/activities/approve')).toBe(true));
  expect(JSON.parse(calls.find((c) => c.path === '/api/v1/monitoring/activities/approve')!.init!.body as string)).toEqual({ schedule_id: 's1', activity_type: 'rakor', media_ids: ['rk1'] });
  expect(await within(dialog).findByAltText('RAKOR rk2')).toBeVisible();
  await userEvent.click(within(dialog).getByRole('checkbox', { name: /Tandai salah/ }));
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Alasan revisi foto' }), 'Bukan rakor');
  await userEvent.click(within(dialog).getByRole('button', { name: /Kirim revisi \(1\)/ }));
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/activities/revision')).toBe(true));
  expect(JSON.parse(calls.find((c) => c.path === '/api/v1/monitoring/activities/revision')!.init!.body as string))
    .toEqual({ schedule_id: 's1', activity_type: 'rakor', flags: [{ media_id: 'rk2', reason: 'Bukan rakor' }], note: '' });
});

test('lists serials recorded twice, copies them for the group, and opens a slot', async () => {
  expect(duplicatesBySchedule(serialDuplicates)).toEqual({ s1: 1, s2: 1 });
  expect(duplicatesMessage(serialDuplicates)).toContain('1. Konkit/Reducer 0626001192: MALANG #35 (Reza) dan TUBAN #157 (Saefi)');
  renderPage('/monitoring-distribusi?tab=dobel');
  await waitFor(() => expect(screen.getByRole('tab', { name: /Serial dobel/ })).toHaveTextContent(/1$/));
  expect(await screen.findByText('0626001192')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Nomor bagi 157 KAB. TUBAN' }));
  expect(await screen.findByRole('dialog')).toBeVisible();
});

test('live marks a kabupaten with a serial recorded twice', async () => {
  renderPage('/monitoring-distribusi');
  expect(await screen.findByText('1 serial dobel')).toBeVisible();
});

test('checks BA Perorangan one recipient after the other in the BA tab, by slot number', async () => {
  baCells.push({ schedule_id: 's1', type: 'individual', items: 3, approved: 1, rejected: 0, pending: 2 });
  try {
    const calls = renderPage('/monitoring-distribusi?tab=ba');
    await userEvent.click(await screen.findByRole('button', { name: 'BA Perorangan KAB. MALANG' }));
    const dialog = await screen.findByRole('dialog');
    const rows = within(await within(dialog).findByRole('list', { name: 'Dokumen BA' })).getAllByRole('button');
    expect(rows.map((row) => row.textContent?.match(/#\d+ PETANI \d+/)?.[0])).toEqual(['#1 PETANI 1', '#2 PETANI 2', '#10 PETANI 10']);
    // It opens on the first one not checked yet, and A goes on to the next number.
    await waitFor(() => expect(rows[1]).toHaveAttribute('aria-current', 'true'));
    fireEvent.keyDown(window, { key: 'a' });
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/ba/approve')).toBe(true));
    expect(JSON.parse(calls.find((c) => c.path === '/api/v1/monitoring/ba/approve')!.init!.body as string)).toEqual({ schedule_id: 's1', keys: ['individual:slot-2'] });
    await waitFor(() => expect(within(dialog).getByText('BA Perorangan · #10 PETANI 10')).toBeVisible());
    // Still in the BA tab, not in the queue.
    expect(screen.getByRole('tab', { name: /^BA/, hidden: true })).toHaveAttribute('aria-selected', 'true');
  } finally {
    baCells.pop();
  }
});

test('checks the signed BA of a kabupaten: approves one day, sends the other back', async () => {
  const calls = renderPage('/monitoring-distribusi?tab=ba');
  await waitFor(() => expect(screen.getByRole('tab', { name: /^BA/ })).toHaveTextContent(/2$/));
  await userEvent.click(await screen.findByRole('button', { name: 'DP3 KAB. MALANG' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByAltText('DP3 2026-11-28')).toBeVisible();
  fireEvent.keyDown(window, { key: 'a' });
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/ba/approve')).toBe(true));
  expect(JSON.parse(calls.find((c) => c.path === '/api/v1/monitoring/ba/approve')!.init!.body as string)).toEqual({ schedule_id: 's1', keys: ['wet:dp3:2026-11-28'] });
  expect(await within(dialog).findByAltText('DP3 2026-11-29')).toBeVisible();
  await userEvent.click(within(dialog).getByRole('button', { name: /Minta revisi/ }));
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Alasan revisi BA' }), 'Stempel belum ada');
  await userEvent.click(within(dialog).getByRole('button', { name: /^Kirim revisi$/ }));
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/monitoring/ba/revision')).toBe(true));
  expect(JSON.parse(calls.find((c) => c.path === '/api/v1/monitoring/ba/revision')!.init!.body as string))
    .toEqual({ schedule_id: 's1', flags: [{ key: 'wet:dp3:2026-11-29', reason: 'Stempel belum ada' }], note: '' });
});

test('an admin removes an activity photo after a question, and can undo it', async () => {
  const said = vi.spyOn(toast, 'success');
  const calls = renderPage('/monitoring-distribusi?tab=kegiatan&schedule=s1&activity=rakor');
  const sent = (action: string) => calls.filter((c) => c.path === `/api/v1/monitoring/activities/media-${action}`).map((c) => JSON.parse(c.init!.body as string));
  const body = { schedule_id: 's1', activity_type: 'rakor', media_id: 'rk1' };
  expect(await screen.findByAltText('RAKOR rk1')).toBeVisible();
  // Asked first; Esc leaves it.
  fireEvent.keyDown(window, { key: 'Delete' });
  expect(screen.getByRole('alertdialog', { name: 'Konfirmasi hapus foto' })).toBeVisible();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(sent('remove')).toEqual([]);
  await userEvent.click(screen.getByRole('button', { name: 'Hapus foto' }));
  await userEvent.click(screen.getByRole('button', { name: /^Hapus Enter$/ }));
  await waitFor(() => expect(sent('remove')).toEqual([body]));
  expect(await screen.findByAltText('RAKOR rk2')).toBeVisible();
  expect(screen.queryByAltText('RAKOR rk1')).toBeNull();
  const last = said.mock.calls.at(-1)!;
  expect(last[0]).toBe('Foto dihapus');
  act(() => { (last[1] as unknown as { action: { onClick: () => void } }).action.onClick(); });
  await waitFor(() => expect(sent('restore')).toEqual([body]));
  expect(await screen.findByAltText('RAKOR rk1')).toBeVisible();
});

test('a reviewer who is not an admin cannot remove an activity photo', async () => {
  const calls = renderPage('/monitoring-distribusi?tab=kegiatan&schedule=s1&activity=rakor', ['monitoring.view', 'monitoring.review']);
  expect(await screen.findByAltText('RAKOR rk1')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Hapus foto' })).toBeNull();
  fireEvent.keyDown(window, { key: 'Delete' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(calls.some((c) => c.path.includes('media-remove'))).toBe(false);
});
