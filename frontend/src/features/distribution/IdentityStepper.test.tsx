import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { apiRequest, ApiError } from '../../lib/api';
import { uploadRequest } from '../../lib/upload';
import { PermissionsProvider } from '../../lib/permissions';
import { dropDrafts } from './IdentityStepper';
import { SlotWorkspace } from './SlotWorkspace';
import type { CandidateMatch, Confirmation, DistributionSlot, SlotSummary } from './types';

const readKtp = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock('../../lib/upload', () => ({ uploadRequest: vi.fn() }));
// The fixtures are tiny text files labelled as photos; byte checks have their own tests.
vi.mock('../../lib/imageBytes', async (original) => ({ ...await original<typeof import('../../lib/imageBytes')>(), ensureSendableImage: async (file: File) => file }));
vi.mock('../camera/shrinkGalleryImage', () => ({ shrinkGalleryImage: async (file: File) => file }));
vi.mock('./ktpReader', () => ({ readKtp }));
vi.mock('../../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api')>('../../lib/api');
  return { ...actual, apiRequest: vi.fn() };
});

const blank: Confirmation = { ktp_farmer: null, ktp_occupation: '', name_differs: null, ktp_name: '', registered_name: '', represented: null, representative_relation: '', representative_name: '', substitute: null, land_owner: '', land_owner_relation: '' };
const doc = (code: string, files = 0, required = true): SlotSummary => ({
  id: code, code, label: code, stage: 'dokumen', status: files ? 'complete' : 'missing', required, min_files: 1, max_files: 1, media_kind: 'image', input_source: 'both',
  files: Array.from({ length: files }, (_, i) => ({ id: `${code}-${i}`, slot_id: code, original_filename: `${code}.jpg`, mime_type: 'image/jpeg', byte_size: 1, source: 'camera', status: 'accepted', content_url: `/media/${code}`, storage_state: 'final' })),
});
const open: DistributionSlot = { id: 'slot-1', schedule_id: 's1', slot_number: 7, distribution_date: '2026-12-01', handover_location_id: 'l1', handover_location_name: 'Balai', status: 'open', documentation: [doc('recipient_id_card', 1), doc('kk')], confirmation: blank, needs_recompletion: false, created_at: '', updated_at: '' };
const siti: CandidateMatch = { allocation_id: 'a1', full_name: 'SITI AMINAH', nik: '7306014101900001', sector_identifier: 'KP01', sector_identifier_type: 'farmer_card', address: 'DUSUN 1 RT 1', village: 'TEMPE', district: 'WAJO', phone_number: '99', program_type: 'farmer' };
const budi: CandidateMatch = { ...siti, allocation_id: 'a2', full_name: 'BUDI SANTOSO', nik: '7306010203900002' };
const linked: DistributionSlot = { ...open, status: 'linked', full_name: siti.full_name, nik: siti.nik, address: siti.address, village: siti.village, district: siti.district, sector_identifier: 'KP01', phone_number: '081234567890', confirmation: { ...blank, represented: false, substitute: false } };

type Call = { action: string; method: string; body: Record<string, unknown> };
let server: DistributionSlot;
let calls: Call[];
let answer: (call: Call) => DistributionSlot | undefined;
const lookups: Record<string, unknown> = {};

function start(slot: DistributionSlot, people: CandidateMatch[] = [siti, budi]) {
  server = slot;
  calls = [];
  answer = () => undefined;
  vi.mocked(apiRequest).mockImplementation(((path: string, init?: RequestInit) => {
    const url = new URL(path, 'http://x');
    const query = url.searchParams.get('nik_prefix') ?? '';
    if (path.includes('candidate-suggestions')) return Promise.resolve({ data: people.filter((p) => query && (p.nik.startsWith(query) || p.full_name.includes(query))) });
    if (path.includes('candidate-lookup')) return Promise.resolve({ data: lookups[url.searchParams.get('nik') ?? ''] ?? { state: 'not_registered' } });
    if (path.includes('/replacements') || path.includes('handover-locations')) return Promise.resolve({ data: [] });
    if (path === '/api/v1/recipients') { calls.push({ action: 'recipients', method: 'POST', body: JSON.parse(String(init?.body)) }); return Promise.resolve({ data: { ...siti, ...JSON.parse(String(init?.body)), allocation_id: 'new-1' } }); }
    if (path.includes('field-options')) return Promise.resolve({ data: { ktp_reading: true } });
    const action = url.pathname.split('/').at(-1)!;
    if (action === 'move-recipient' && !init?.method || init?.method === 'GET') return Promise.resolve({ data: { known: true, address: 'DUSUN BARU', village: '', district: '', phone_number: '', sector_identifier: '', signed: false } });
    const call = { action, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : {} };
    calls.push(call);
    server = answer(call) ?? (action === 'confirmation' ? { ...server, confirmation: { ...server.confirmation!, ...call.body } } : server);
    return Promise.resolve({ data: server });
  }) as typeof apiRequest);
  mount(slot);
}
function mount(slot: DistributionSlot) {
  function Page() {
    const [current, setCurrent] = useState(slot);
    return <SlotWorkspace slot={current} programType="farmer" machineOptions={[]} converterOptions={[]} hoseOptions={[]} onChanged={setCurrent} onBack={() => undefined} />;
  }
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><PermissionsProvider permissions={['distribution.pos_mesin', 'distribution.pos_dokumen', 'distribution.pos_penyerahan', 'recipients.manage']}><Page /></PermissionsProvider></QueryClientProvider>);
}
const body = (action: string) => calls.filter((c) => c.action === action).at(-1)?.body;
const panel = () => screen.getByRole('dialog', { name: 'Nomor bagi #7' });
const inPanel = () => within(panel());
const press = (name: string | RegExp) => userEvent.click(inPanel().getByRole('button', { name }));
const search = async (text: string) => { fireEvent.change(inPanel().getByRole('searchbox'), { target: { value: text } }); };

afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); dropDrafts(); vi.unstubAllGlobals(); readKtp.mockReset(); readKtp.mockResolvedValue([]); for (const k of Object.keys(lookups)) delete lookups[k]; });

test('found, linked, and on to the identity; a filler phone number does not block', async () => {
  start(open);
  answer = ({ action }) => action === 'link' ? { ...linked, confirmation: blank } : undefined;
  await userEvent.click(screen.getAllByRole('button', { name: 'Hubungkan penerima' })[0]);
  expect(inPanel().getByRole('button', { name: 'Pilih orangnya dulu' })).toBeDisabled();
  await search('SITI');
  await userEvent.click(await inPanel().findByRole('button', { name: /SITI AMINAH/ }));
  await press('Ya, hubungkan');
  expect(await inPanel().findByRole('region', { name: 'Data diri' })).toBeVisible();
  expect(body('link')).toEqual({ schedule_id: 's1', slot_number: 7, allocation_id: 'a1', full_name: 'SITI AMINAH', nik: siti.nik, address: 'DUSUN 1 RT 1', village: 'TEMPE', district: 'WAJO', phone_number: '', sector_identifier: 'KP01' });
  await waitFor(() => expect(body('confirmation')).toEqual({ represented: false, substitute: false }));
  expect(inPanel().getByRole('button', { name: 'Kurang: pekerjaan di KTP' })).toBeDisabled();
  await press('Petani');
  await press('Lanjut');
  // No letter is asked for: straight to the signature.
  expect(inPanel().getByText('Perlihatkan ke penerima sebelum tanda tangan')).toBeVisible();
  expect(inPanel().getByRole('button', { name: 'Tanda tangan' })).toBeEnabled();
  await press('Nanti');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

test('today and the place of today are filled in', async () => {
  localStorage.setItem('konkit.handover.last.s1', JSON.stringify({ id: 'l9', name: 'Balai', day: new Date().toLocaleDateString('sv-SE') }));
  start({ ...open, distribution_date: null, handover_location_id: null });
  answer = ({ action }) => action === 'link' ? { ...linked, distribution_date: null, handover_location_id: null } : undefined;
  await userEvent.click(screen.getAllByRole('button', { name: 'Hubungkan penerima' })[0]);
  await search('SITI');
  await userEvent.click(await inPanel().findByRole('button', { name: /SITI AMINAH/ }));
  await press('Ya, hubungkan');
  await waitFor(() => expect(body('handover-location')).toEqual({ handover_location_id: 'l9', handover_location_name: 'Balai' }));
  expect(body('date')).toEqual({ distribution_date: new Date().toLocaleDateString('sv-SE') });
});

const readsKtp = (...texts: { nik?: string; name?: string }[]) => {
  readKtp.mockResolvedValue(texts.map((t) => ({ nik: '', name: '', occupation: 'WIRASWASTA', address: 'JALAN SALAH', village: '', district: '', ...t })));
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob(['x']) })));
};
const openIt = () => userEvent.click(screen.getAllByRole('button', { name: 'Hubungkan penerima' })[0]);

test.each([['SITI AMINAH', 'NIK dan nama sesuai KTP'], ['S1TI AMINAN', 'NIK dan nama sesuai KTP'], ['BUDI SANTOSO', 'Cocokkan nama di KTP'], ['', 'Cocokkan nama di KTP']])('the very NIK on the photo finds them; the name %s tells %s', async (name, verdict) => {
  readsKtp({ nik: siti.nik, name });
  start(open);
  await openIt();
  expect(await inPanel().findByText(verdict)).toBeVisible();
  expect(inPanel().getByRole('button', { name: 'Ya, hubungkan' })).toBeEnabled();
});

test.each([
  ['a digit off', [{ nik: '7306014101900002', name: 'SITI AMINAH' }]], ['only a name', [{ name: 'SITI AMINAH' }]],
  ['two cards', [{ nik: siti.nik, name: 'SITI AMINAH' }, { nik: budi.nik, name: 'BUDI SANTOSO' }]], ['nothing', []],
])('%s: nothing is said, the officer searches', async (_what, texts) => {
  readsKtp(...texts);
  start(open);
  await openIt();
  await waitFor(() => expect(readKtp).toHaveBeenCalled());
  await new Promise((done) => setTimeout(done, 50));
  expect(inPanel().getByText('Cari penerimanya')).toBeVisible();
  expect(inPanel().queryByRole('button', { name: /SITI AMINAH/ })).not.toBeInTheDocument();
  expect(inPanel().queryByText(/Mencari penerima/)).not.toBeInTheDocument();
  // The KTP is there to type from.
  expect(inPanel().getByRole('img', { name: 'Foto KTP' })).toBeVisible();
});

test.each([['SITI AMINAH', true], ['ORANG LAIN', false]])('a number the NIK has already is told only when the name fits (%s)', async (name, told) => {
  readsKtp({ nik: '7306014101900055', name });
  lookups['7306014101900055'] = { state: 'already_assigned', distribution_number: 12, full_name: 'SITI AMINAH' };
  start(open);
  await openIt();
  await new Promise((done) => setTimeout(done, 80));
  expect(inPanel().queryByText('Penerima ini sudah di nomor bagi #12') !== null).toBe(told);
});

test('a photo read while the officer searches picks nobody', async () => {
  let finish: (texts: unknown[]) => void = () => undefined;
  readsKtp();
  readKtp.mockImplementation(() => new Promise((done) => { finish = done; }));
  start(open);
  await openIt();
  await waitFor(() => expect(readKtp).toHaveBeenCalled());
  await search('BUDI');
  finish([{ nik: siti.nik, name: siti.full_name, occupation: '', address: '', village: '', district: '' }]);
  expect(await inPanel().findByRole('button', { name: /BUDI SANTOSO/ })).toBeVisible();
  // Offered once the search is emptied, not forced.
  await press('Kosongkan pencarian');
  expect(await inPanel().findByText('Dari foto KTP')).toBeVisible();
});

test('a NIK typed by hand is compared digit by digit; a new recipient starts empty', async () => {
  readsKtp({ nik: '7306019999900001', name: 'SALAH BACA' });
  start(open, [{ ...siti, full_name: 'X' }]);
  const list = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(((path: string, init?: RequestInit) => path.includes('similar=1') ? Promise.resolve({ data: [siti] }) : list(path, init)) as typeof apiRequest);
  await openIt();
  await search('7306014101900009');
  const row = await inPanel().findByRole('button', { name: /SITI AMINAH/ });
  expect(row.querySelectorAll('b.text-destructive')).toHaveLength(1);
  await press('Tambah penerima baru');
  expect(inPanel().getByLabelText('Nama lengkap')).toHaveValue('');
  expect(inPanel().getByLabelText('NIK')).toHaveValue('7306014101900009');
  expect(inPanel().getByLabelText('Alamat sesuai KTP (wajib)')).toHaveValue('');
});

test('turned off in Pengaturan nothing is read at all', async () => {
  readsKtp({ nik: siti.nik, name: siti.full_name });
  start(open);
  const list = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(((path: string, init?: RequestInit) => path.includes('field-options') ? Promise.resolve({ data: { ktp_reading: false } }) : list(path, init)) as typeof apiRequest);
  cleanup();
  mount(open);
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/system/field-options'));
  await new Promise((done) => setTimeout(done, 20));
  await openIt();
  expect(inPanel().getByText('Cari penerimanya')).toBeVisible();
  expect(readKtp).not.toHaveBeenCalled();
});

test('someone who is not in the list is added and linked', async () => {
  start(open);
  answer = ({ action }) => action === 'link' ? { ...linked, full_name: 'ORANG BARU' } : undefined;
  await userEvent.click(screen.getAllByRole('button', { name: 'Hubungkan penerima' })[0]);
  await search('ORANG BARU');
  await press('Tambah penerima baru');
  await userEvent.type(inPanel().getByLabelText('NIK'), '7306014101900077');
  expect(inPanel().getByRole('button', { name: 'Kurang: alamat' })).toBeDisabled();
  await userEvent.type(inPanel().getByLabelText('Alamat sesuai KTP (wajib)'), 'dusun 3');
  await press('Ya, hubungkan');
  await waitFor(() => expect(body('link')).toMatchObject({ allocation_id: 'new-1' }));
  expect(body('recipients')).toMatchObject({ full_name: 'ORANG BARU', nik: '7306014101900077', address: 'DUSUN 3' });
});

test('leaving an unlinked number keeps a draft', async () => {
  start(open);
  await userEvent.click(screen.getAllByRole('button', { name: 'Hubungkan penerima' })[0]);
  await search('SITI');
  await userEvent.click(await inPanel().findByRole('button', { name: /SITI AMINAH/ }));
  await press('Tutup');
  await userEvent.click(await screen.findByRole('button', { name: 'Simpan draf, nanti' }));
  expect(await screen.findAllByRole('button', { name: 'Lanjutkan: SITI AMINAH' })).not.toHaveLength(0);
  // Nothing of it stays in the browser itself.
  expect(JSON.stringify({ ...localStorage })).not.toContain('SITI');
});

test('the wrong person: what was filled in is chosen and goes along', async () => {
  start(linked);
  answer = ({ action }) => action === 'move-recipient' ? { ...linked, full_name: budi.full_name, nik: budi.nik } : undefined;
  await userEvent.click(screen.getByRole('button', { name: 'Salah orang' }));
  await press('Cari orang lain');
  await search('BUDI');
  await userEvent.click(await inPanel().findByRole('button', { name: /BUDI SANTOSO/ }));
  expect(await inPanel().findByRole('checkbox', { name: /^Alamat/ })).toBeChecked();
  await press('Pindahkan');
  await waitFor(() => expect(body('move-recipient')).toEqual({ allocation_id: 'a2', from_nik: siti.nik, keep: ['address', 'answers'] }));
  expect(await inPanel().findByRole('region', { name: 'Data diri' })).toBeVisible();
});

test('a recipient is taken off, and the next one is looked for right there', async () => {
  start(linked);
  answer = ({ action }) => action === 'unlink-recipient' ? open : undefined;
  await userEvent.click(screen.getByRole('button', { name: 'Salah orang' }));
  await press('Lepas');
  expect(await screen.findByText(/Jawabannya dihapus, foto tetap ada/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Ya, lepas' }));
  expect(await inPanel().findByRole('searchbox')).toBeVisible();
});

test('a number under revision keeps its recipient', async () => {
  start({ ...linked, needs_recompletion: true });
  await userEvent.click(screen.getByRole('button', { name: 'Salah orang' }));
  expect(inPanel().queryByRole('button', { name: 'Lepas' })).not.toBeInTheDocument();
});

test('a field is saved when it is left; another person is refused', async () => {
  start({ ...linked, confirmation: { ...blank, ktp_farmer: true, represented: false, substitute: false } });
  answer = ({ action, body: b }) => action === 'recipient' ? { ...server, ...(b as Partial<DistributionSlot>) } : undefined;
  await userEvent.click(screen.getByRole('button', { name: 'Salah orang' }));
  await press('Lanjut');
  const address = inPanel().getByLabelText('Alamat sesuai KTP (wajib)');
  await userEvent.clear(address);
  expect(inPanel().getByRole('button', { name: 'Kurang: alamat' })).toBeDisabled();
  await userEvent.type(address, 'dusun 9');
  await userEvent.tab();
  await waitFor(() => expect(body('recipient')).toMatchObject({ address: 'DUSUN 9' }));
  expect(body('recipient')).not.toHaveProperty('nik');
  await userEvent.clear(inPanel().getByLabelText('NIK'));
  await userEvent.type(inPanel().getByLabelText('NIK'), budi.nik);
  expect(await inPanel().findByText('Milik BUDI SANTOSO di daftar')).toBeVisible();
  await press('Pindahkan nomor ini ke BUDI SANTOSO');
  expect(await inPanel().findByText('Ke: BUDI SANTOSO')).toBeVisible();
  expect(calls.some((c) => c.action === 'recipient' && c.body.nik === budi.nik)).toBe(false);
});

test('the letters an answer asks for have their own step and may follow', async () => {
  start({ ...linked, documentation: [...linked.documentation, doc('profession_certificate')], confirmation: { ...blank, ktp_farmer: false, represented: false, substitute: false } });
  await userEvent.click(screen.getByRole('button', { name: 'Salah orang' }));
  await press('Lanjut');
  await press('Lanjut');
  expect(inPanel().getByText('Karena: Bukan petani')).toBeVisible();
  expect(inPanel().getByRole('button', { name: 'Foto dulu' })).toBeDisabled();
  await press('Nanti');
  expect(inPanel().getByText('Perlihatkan ke penerima sebelum tanda tangan')).toBeVisible();
});

test('a substitute is typed, checked and recorded; the reason is optional', async () => {
  start(open);
  answer = ({ action }) => action === 'link-substitute' ? { ...linked, full_name: 'ANAK SITI', nik: '7306014101900055', confirmation: { ...blank, substitute: true }, substitute_for: { full_name: siti.full_name, nik: siti.nik, reason: '' } } : undefined;
  await userEvent.click(screen.getAllByRole('button', { name: 'Hubungkan penerima' })[0]);
  await press('Pengganti');
  await waitFor(() => expect(body('confirmation')).toEqual({ represented: false, substitute: true }));
  await search('SITI');
  await userEvent.click(await inPanel().findByRole('button', { name: /SITI AMINAH/ }));
  await userEvent.type(inPanel().getByLabelText('NIK pengganti'), '7306014101900055');
  await userEvent.type(inPanel().getByLabelText('Nama pengganti sesuai KTP'), 'anak siti');
  await userEvent.click(await inPanel().findByRole('button', { name: 'Pasang pengganti' }));
  await waitFor(() => expect(body('link-substitute')).toMatchObject({ original_nik: siti.nik, nik: '7306014101900055', full_name: 'ANAK SITI', reason: 'Tidak disebutkan' }));
  expect(await inPanel().findByRole('region', { name: 'Data diri' })).toBeVisible();
});

test('a substitute who already has a number is refused', async () => {
  lookups['7306014101900055'] = { state: 'already_assigned', distribution_number: 12 };
  start({ ...open, confirmation: { ...blank, substitute: true } });
  await userEvent.click(screen.getAllByRole('button', { name: 'Hubungkan penerima' })[0]);
  await userEvent.type(inPanel().getByLabelText('NIK pengganti'), '7306014101900055');
  expect(await inPanel().findByText('Sudah di nomor bagi #12.')).toBeVisible();
});

test('a refused link keeps everything that was filled in', async () => {
  start(open);
  answer = ({ action }) => { if (action === 'link') throw new ApiError(409, 'conflict', 'Sudah dipakai'); return undefined; };
  await userEvent.click(screen.getAllByRole('button', { name: 'Hubungkan penerima' })[0]);
  await search('SITI');
  await userEvent.click(await inPanel().findByRole('button', { name: /SITI AMINAH/ }));
  await press('Ya, hubungkan');
  await waitFor(() => expect(inPanel().getByRole('button', { name: 'Ya, hubungkan' })).toBeEnabled());
  expect(inPanel().getByText('Apakah ini orangnya?')).toBeVisible();
});

const inStep3 = async () => {
  start({ ...linked, documentation: [doc('recipient_id_card'), doc('kk')], confirmation: { ...blank, ktp_farmer: true, represented: false, substitute: false } });
  await userEvent.click(screen.getByRole('button', { name: 'Salah orang' }));
  await press('Lanjut');
  await press('Lanjut');
  expect(inPanel().getByText('Belum difoto')).toBeVisible();
  vi.mocked(uploadRequest).mockResolvedValue({ data: doc('recipient_id_card', 1).files![0] });
  await userEvent.upload(inPanel().getByLabelText('Pilih galeri'), new File(['x'], 'ktp.jpg', { type: 'image/jpeg' }));
  expect(await inPanel().findByText('Sudah difoto')).toBeVisible();
};

test('a KTP photographed in step 3 stays there, to be taken again or deleted', async () => {
  await inStep3();
  expect(inPanel().getByRole('button', { name: 'Foto ulang recipient_id_card' })).toBeVisible();
  await press('Lanjut');
  expect(inPanel().getByText('Perlihatkan ke penerima sebelum tanda tangan')).toBeVisible();
  // Back from there it can still be looked at.
  await press('Kembali');
  expect(inPanel().getByText('Sudah difoto')).toBeVisible();
  // Deleted: needed again, though it may follow.
  await press('Hapus recipient_id_card.jpg');
  await userEvent.click(await screen.findByRole('button', { name: 'Hapus' }));
  expect(await inPanel().findByText('Belum difoto')).toBeVisible();
  expect(inPanel().getByRole('button', { name: 'Foto dulu' })).toBeDisabled();
  expect(inPanel().getByRole('button', { name: 'Nanti' })).toBeEnabled();
});

test('a KTP photographed beforehand leaves nothing for step 3', async () => {
  start({ ...linked, confirmation: { ...blank, ktp_farmer: true, represented: false, substitute: false } });
  await userEvent.click(screen.getByRole('button', { name: 'Salah orang' }));
  await press('Lanjut');
  expect(inPanel().getByText('Tanpa foto')).toBeVisible();
  await press('Lanjut');
  expect(inPanel().getByText('Perlihatkan ke penerima sebelum tanda tangan')).toBeVisible();
});

test('the KTP of a linked recipient taken again is held against the data', async () => {
  start({ ...linked, documentation: [doc('recipient_id_card'), doc('kk')], confirmation: { ...blank, represented: false, substitute: false } });
  vi.mocked(uploadRequest).mockResolvedValue({ data: doc('recipient_id_card', 1).files![0] });
  await userEvent.upload(within(screen.getByRole('article', { name: 'recipient_id_card' })).getByLabelText('Pilih galeri'), new File(['x'], 'ktp.jpg', { type: 'image/jpeg' }));
  const check = within(await screen.findByRole('dialog', { name: 'Cek KTP · Nomor bagi #7' }));
  expect(check.getByText('7306 0141 0190 0001')).toBeVisible();
  expect(check.getByRole('button', { name: 'Pilih petani atau bukan' })).toBeDisabled();
  await userEvent.click(check.getByRole('button', { name: 'Petani' }));
  await userEvent.click(await check.findByRole('button', { name: 'Selesai' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

test('someone replaced or cancelled is found too and can be brought back', async () => {
  start(open, []);
  const list = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(((path: string, init?: RequestInit) => path.includes('inactive=1') ? Promise.resolve({ data: [{ ...siti, allocation_status: 'cancelled' }] }) : path.includes('/restore') ? Promise.resolve(undefined) : list(path, init)) as typeof apiRequest);
  await openIt();
  await search('SITI');
  expect(await inPanel().findByText('Dibatalkan')).toBeVisible();
  await press('Pulihkan');
  expect(await inPanel().findByRole('button', { name: 'Ya, hubungkan' })).toBeEnabled();
});
