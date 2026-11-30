import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { apiRequest } from '../../lib/api';
import { PermissionsProvider } from '../../lib/permissions';
import { normalizePhoneInput, recipientErrors, SlotDokumenSection } from './SlotDokumenSection';
import type { DistributionSlot } from './types';

const readKtp = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock('./ktpReader', () => ({ readKtp }));
vi.mock('../../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api')>('../../lib/api');
  return { ...actual, apiRequest: vi.fn() };
});

// The camera scanner needs a real camera stream; the tests only care that opening it for a given
// serial field routes the decoded text back into that same field.
vi.mock('./BarcodeScanner', () => ({
  default: ({ onResult }: { onResult: (text: string) => void }) => <button type="button" onClick={() => onResult('sn-scanned-123')}>kirim hasil scan</button>,
}));

const openSlot: DistributionSlot = {
	id: 'slot-1', schedule_id: 'schedule-1', slot_number: 7, distribution_date: null, status: 'open',
  machine_option_code: 'MSN-001', machine_serial_number: 'SN-MSN-1', hose_option_code: 'HSE-001', hose_serial_number: 'SN-HSE-1', converter_serial_number: 'SN-CNV-1',
  documentation: [], needs_recompletion: false, created_at: '2026-09-20T00:00:00Z', updated_at: '2026-09-20T00:00:00Z',
};

const candidate = {
  allocation_id: 'allocation-1', full_name: 'Siti Aminah', nik: '7306014101900001',
  sector_identifier: 'KP01', sector_identifier_type: 'farmer_card',
  address: 'Jalan Sawah 10', village: 'Tempe', district: 'Sabbangparu', phone_number: '0812345678',
  program_type: 'farmer' as const,
};

function renderSection(slot: DistributionSlot, permissions = ['distribution.pos_dokumen'], programType?: 'farmer' | 'fisherman') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onChanged = vi.fn();
  render(<QueryClientProvider client={client}><PermissionsProvider permissions={permissions}><SlotDokumenSection slot={slot} programType={programType} machineOptions={[{ code: 'MSN-001', brand: 'SHARK', type: 'SPWP' }]} converterOptions={[{ code: 'CNV-001', brand: 'ERGAS' }]} hoseOptions={[{ code: 'HSE-001', brand: 'TRILIUN' }]} onChanged={onChanged} /></PermissionsProvider></QueryClientProvider>);
  return { onChanged };
}

afterEach(() => vi.clearAllMocks());

test('shows the NIK lookup form when open and permitted', () => {
  renderSection(openSlot);
  expect(screen.getByLabelText('POS Dokumen')).toBeVisible();
  expect(screen.getByText('Hubungkan penerima')).toBeVisible();
  expect(screen.getByLabelText('NIK Penerima')).toBeVisible();
  expect(screen.getByText('Ketik NIK atau nama, atau pilih dari daftar penerima.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Cari di DCP3' })).not.toBeInTheDocument();
});

test('shows a locked placeholder when open without permission', () => {
  renderSection(openSlot, []);
  expect(screen.getByText('Menunggu penerima')).toBeVisible();
  expect(screen.queryByLabelText('NIK Penerima')).not.toBeInTheDocument();
});

test('shows matching recipients while the NIK is being typed and selects one from the dropdown', async () => {
  vi.mocked(apiRequest).mockImplementation((path) => {
    if (path === '/api/v1/distribution/candidate-suggestions?schedule_id=schedule-1&nik_prefix=7306') {
      return Promise.resolve({ data: [candidate] });
    }
    return Promise.reject(new Error(`Unexpected request: ${path}`));
  });
  renderSection(openSlot);

  fireEvent.change(screen.getByLabelText('NIK Penerima'), { target: { value: '7306' } });

  const option = await screen.findByRole('option', { name: '7306014101900001 Siti Aminah' });
  fireEvent.click(option);

  expect(screen.getByLabelText('NIK Penerima')).toHaveValue('7306014101900001');
  expect(screen.getByDisplayValue('Siti Aminah')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Cari di DCP3' })).not.toBeInTheDocument();
});

test('selects a recipient suggestion with the keyboard', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ data: [candidate] });
  renderSection(openSlot);
  const input = screen.getByLabelText('NIK Penerima');

  fireEvent.change(input, { target: { value: '7306' } });
  await screen.findByRole('option', { name: '7306014101900001 Siti Aminah' });
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'Enter' });

  expect(input).toHaveValue('7306014101900001');
  expect(screen.getByDisplayValue('Siti Aminah')).toBeVisible();
});

test('links the candidate selected from NIK suggestions', async () => {
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    if (path === '/api/v1/distribution/candidate-suggestions?schedule_id=schedule-1&nik_prefix=7306014101900001') {
      return Promise.resolve({ data: [candidate] });
    }
    if (path === '/api/v1/distribution/slots/7/link?schedule_id=schedule-1' && init?.method === 'POST') {
      return Promise.resolve({ data: { ...openSlot, status: 'linked', full_name: candidate.full_name, nik: candidate.nik } });
    }
    return Promise.reject(new Error(`Unexpected request: ${path}`));
  });
  const { onChanged } = renderSection(openSlot);

  fireEvent.change(screen.getByLabelText('NIK Penerima'), { target: { value: '7306014101900001' } });
  fireEvent.click(await screen.findByRole('option', { name: '7306014101900001 Siti Aminah' }));

  await waitFor(() => expect(screen.getByDisplayValue('Siti Aminah')).toBeVisible());
  expect(screen.getByLabelText('Nomor kartu tani')).toHaveValue('KP01');
  expect(screen.getByLabelText('Nomor HP')).toHaveValue('0812345678');
  expect(screen.getByLabelText('Alamat')).toHaveValue('Jalan Sawah 10');

  fireEvent.change(screen.getByLabelText('Alamat'), { target: { value: 'Jl. Nelayan' } });
  fireEvent.change(screen.getByLabelText('Desa/kelurahan'), { target: { value: 'Desa Baru' } });
  fireEvent.change(screen.getByLabelText('Kecamatan'), { target: { value: 'Wajo' } });
  expect(screen.getByLabelText('Alamat')).toHaveValue('JL. NELAYAN');
  expect(screen.getByLabelText('Desa/kelurahan')).toHaveValue('DESA BARU');
  expect(screen.getByLabelText('Kecamatan')).toHaveValue('WAJO');

  fireEvent.click(screen.getByRole('button', { name: 'Hubungkan ke Nomor Bagi Ini' }));

  await waitFor(() => expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ status: 'linked', full_name: 'Siti Aminah' })));
  expect(apiRequest).toHaveBeenCalledWith('/api/v1/distribution/slots/7/link?schedule_id=schedule-1', expect.objectContaining({ method: 'POST' }));
});

test('renders a read-only recipient summary once linked', () => {
  const linkedSlot: DistributionSlot = { ...openSlot, status: 'linked', full_name: 'Siti Aminah', nik: '7306014101900001' };
  renderSection(linkedSlot);
  expect(screen.getByText('Siti Aminah')).toBeVisible();
  expect(screen.getByText('Terhubung')).toBeVisible();
  expect(screen.getByText('7306014101900001')).toBeVisible();
  expect(screen.queryByLabelText('NIK Penerima')).not.toBeInTheDocument();
});

test('saves the date before mounting a recipient and keeps both changes in the workflow', async () => {
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    if (path.includes('/date') && init?.method === 'PATCH') return Promise.resolve({ data: { ...openSlot, distribution_date: '2026-10-21' } });
    if (path.includes('candidate-suggestions')) return Promise.resolve({ data: [candidate] });
    if (path.includes('/link') && init?.method === 'POST') return Promise.resolve({ data: { ...openSlot, distribution_date: '2026-10-21', status: 'linked', full_name: candidate.full_name, nik: candidate.nik } });
    return Promise.reject(new Error(`Unexpected request: ${path}`));
  });
  renderSection(openSlot);

  fireEvent.change(screen.getByLabelText('Tanggal distribusi'), { target: { value: '2026-10-21' } });
  fireEvent.click(screen.getByRole('button', { name: 'Simpan tanggal distribusi' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/distribution/slots/7/date?schedule_id=schedule-1', { method: 'PATCH', body: JSON.stringify({ distribution_date: '2026-10-21' }) }));
  fireEvent.change(screen.getByLabelText('NIK Penerima'), { target: { value: candidate.nik } });
  fireEvent.click(await screen.findByRole('option', { name: `${candidate.nik} ${candidate.full_name}` }));
  fireEvent.click(screen.getByRole('button', { name: 'Hubungkan ke Nomor Bagi Ini' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/distribution/slots/7/link?schedule_id=schedule-1', expect.objectContaining({ method: 'POST' })));
});

test('can mount a recipient first and save the date afterward', async () => {
  const linked = { ...openSlot, status: 'linked' as const, full_name: candidate.full_name, nik: candidate.nik };
  vi.mocked(apiRequest).mockResolvedValue({ data: { ...linked, distribution_date: '2026-10-22' } });
  renderSection(linked);

  fireEvent.change(screen.getByLabelText('Tanggal distribusi'), { target: { value: '2026-10-22' } });
  fireEvent.click(screen.getByRole('button', { name: 'Simpan tanggal distribusi' }));

  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/distribution/slots/7/date?schedule_id=schedule-1', { method: 'PATCH', body: JSON.stringify({ distribution_date: '2026-10-22' }) }));
});

test('edits recipient details, name and NIK included, and supports replacement search', async () => {
  const linked = { ...openSlot, status: 'linked' as const, full_name: candidate.full_name, nik: candidate.nik, address: 'Alamat Lama', village: 'Tempe', district: 'Wajo', phone_number: '081234567890', sector_identifier: 'KP01' };
  vi.mocked(apiRequest).mockImplementation((path) => path.includes('candidate-suggestions') ? Promise.resolve({ data: [candidate] }) : Promise.resolve({ data: linked }));
  renderSection(linked);

  // A typo from DCP3 is corrected in place; another person is Ganti penerima.
  fireEvent.change(screen.getByLabelText('Nama lengkap'), { target: { value: 'nama diperbaiki' } });
  fireEvent.change(screen.getByLabelText('NIK terpasang'), { target: { value: '7306 0141 0190 0001' } });
  fireEvent.change(screen.getByLabelText('Alamat'), { target: { value: 'Alamat Baru' } });
  fireEvent.click(screen.getByRole('button', { name: 'Simpan data penerima' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/distribution/slots/7/recipient?schedule_id=schedule-1', expect.objectContaining({ method: 'PATCH' })));
  const patch = vi.mocked(apiRequest).mock.calls.find(([path]) => path.includes('/recipient?'))!
  expect(JSON.parse(String(patch[1]?.body))).toMatchObject({ full_name: 'NAMA DIPERBAIKI', nik: '7306014101900001' })

  await userEvent.click(screen.getByRole('button', { name: 'Ganti penerima' }));
  expect(screen.getByLabelText('NIK pengganti')).toBeVisible();
});

test('keeps the replacement submit disabled until a reason is given', async () => {
  const linked = { ...openSlot, status: 'linked' as const, full_name: candidate.full_name, nik: candidate.nik };
  vi.mocked(apiRequest).mockImplementation((path) => path.includes('candidate-suggestions') ? Promise.resolve({ data: [candidate] }) : Promise.resolve({ data: linked }));
  renderSection(linked);

  await userEvent.click(screen.getByRole('button', { name: 'Ganti penerima' }));
  fireEvent.change(screen.getByLabelText('NIK pengganti'), { target: { value: candidate.nik } });
  await userEvent.click(await screen.findByRole('option', { name: `${candidate.nik} ${candidate.full_name}` }));

  const submit = screen.getByRole('button', { name: 'Pasang penerima pengganti' });
  expect(submit).toBeDisabled();

  await userEvent.type(screen.getByLabelText('Alasan penggantian'), 'Penerima awal tidak dapat hadir');
  // A substitute or a correction: one of both must be said.
  expect(submit).toBeDisabled();
  await userEvent.click(screen.getByRole('radio', { name: 'Salah pilih penerima' }));
  expect(submit).toBeEnabled();
});

test('offers recipient creation for a substitute who is not registered in this schedule', async () => {
  const linked = { ...openSlot, status: 'linked' as const, full_name: candidate.full_name, nik: candidate.nik };
  vi.mocked(apiRequest).mockImplementation((path) => {
    if (path.includes('candidate-suggestions')) return Promise.resolve({ data: [] });
    if (path.includes('candidate-lookup')) return Promise.resolve({ data: { state: 'not_registered' } });
    return Promise.resolve({ data: { ...linked, nik: '7306014101900099', full_name: 'PENGGANTI KELUARGA' } });
  });
  renderSection(linked);

  await userEvent.click(screen.getByRole('button', { name: 'Ganti penerima' }));
  fireEvent.change(screen.getByLabelText('NIK pengganti'), { target: { value: '7306014101900099' } });

  expect(await screen.findByText('Pengganti belum terdaftar')).toBeVisible();
  await userEvent.type(screen.getByLabelText('Nama lengkap pengganti'), 'Pengganti Keluarga');
  // The mounted recipient form stays on screen, so target the replacement form's own fields.
  const replacementField = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  await userEvent.type(replacementField('phone_number'), '081298765432');
  await userEvent.type(replacementField('address'), 'Jl. Tani');
  await userEvent.type(replacementField('village'), 'Tempe');
  await userEvent.type(replacementField('district'), 'Wajo');
  await userEvent.click(screen.getByRole('radio', { name: 'Pengganti (hak pindah)' }));
  await userEvent.type(screen.getByLabelText('Alasan penggantian'), 'Penerima awal sakit');
  await userEvent.click(screen.getByRole('button', { name: 'Pasang penerima pengganti' }));

  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(
    '/api/v1/distribution/slots/7/replace-recipient?schedule_id=schedule-1',
    expect.objectContaining({ method: 'POST' }),
  ));
  const [, init] = vi.mocked(apiRequest).mock.calls.find(([path]) => path.includes('replace-recipient'))!;
  const body = JSON.parse(init!.body as string);
  expect(body).toMatchObject({ nik: '7306014101900099', full_name: 'PENGGANTI KELUARGA', reason: 'Penerima awal sakit', substitute: true });
});

test('blocks a substitute who is registered but flagged for review instead of offering creation', async () => {
  const linked = { ...openSlot, status: 'linked' as const, full_name: candidate.full_name, nik: candidate.nik };
  vi.mocked(apiRequest).mockImplementation((path) => {
    if (path.includes('candidate-suggestions')) return Promise.resolve({ data: [] });
    if (path.includes('candidate-lookup')) return Promise.resolve({ data: { state: 'needs_review', allocation_status: 'needs_review' } });
    return Promise.resolve({ data: linked });
  });
  renderSection(linked);

  await userEvent.click(screen.getByRole('button', { name: 'Ganti penerima' }));
  fireEvent.change(screen.getByLabelText('NIK pengganti'), { target: { value: '7306014101900088' } });

  expect(await screen.findByText(/perlu ditinjau/)).toBeVisible();
  expect(screen.queryByLabelText('Nama lengkap pengganti')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Pasang penerima pengganti' })).not.toBeInTheDocument();
});

test('shows the recorded replacement history for the slot', async () => {
  const linked = { ...openSlot, status: 'linked' as const, full_name: candidate.full_name, nik: candidate.nik };
  vi.mocked(apiRequest).mockImplementation((path) => {
    if (path.includes('/replacements')) {
      return Promise.resolve({ data: [{
        id: 'replacement-1', slot_number: 7, old_person_id: 'person-old', old_full_name: 'PENERIMA AWAL',
        new_person_id: 'person-new', new_full_name: 'PENGGANTI KELUARGA', origin: 'new_allocation',
        reason: 'Penerima awal sakit', replaced_by_name: 'Petugas Lapangan', replaced_at: '2026-10-08T02:00:00Z',
      }] });
    }
    return Promise.resolve({ data: linked });
  });
  renderSection(linked);

  expect(await screen.findByText('Riwayat penggantian penerima')).toBeVisible();
  expect(screen.getByText(/PENERIMA AWAL/)).toBeVisible();
  expect(screen.getByText('Alasan: Penerima awal sakit')).toBeVisible();
});

test('saves equipment and allows document media management', async () => {
  const documentation = [{ id: 'doc-1', code: 'document', label: 'Foto Dokumen', stage: 'dokumen' as const, status: 'missing', required: true, min_files: 1, max_files: 2, media_kind: 'image' as const, input_source: 'both' as const, files: [] }];
  const linked = { ...openSlot, status: 'linked' as const, full_name: candidate.full_name, nik: candidate.nik, documentation };
  vi.mocked(apiRequest).mockResolvedValue({ data: linked });
  renderSection(linked);

  await userEvent.click(screen.getByRole('combobox', { name: 'Merk/Tipe Mesin' }));
  // The popup opens a moment after the click; under a busy full run it is not there yet.
  await userEvent.click(await screen.findByRole('option', { name: 'SHARK SPWP' }));
  fireEvent.change(screen.getByLabelText('Serial Number Mesin'), { target: { value: 'sn-001' } });
  fireEvent.click(screen.getByRole('button', { name: 'Simpan data peralatan' }));

  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/distribution/slots/7/equipment?schedule_id=schedule-1', expect.objectContaining({ method: 'PATCH' })));
  expect(screen.getByRole('button', { name: 'Buka kamera' })).toBeVisible();
});

test('offers barcode scanning for the supported serial numbers while equipment is editable', () => {
  renderSection({ ...openSlot, status: 'linked', full_name: candidate.full_name, nik: candidate.nik });

  expect(screen.getByRole('button', { name: 'Scan Serial Number Mesin' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Scan Serial Number Konkit/Reducer' })).toBeVisible();
  expect(screen.queryByLabelText('Serial Number Selang')).not.toBeInTheDocument();
});

test('hides barcode scanning when the document POS is read-only', () => {
  renderSection({ ...openSlot, status: 'completed', full_name: candidate.full_name, nik: candidate.nik }, ['distribution.view']);

  expect(screen.queryByRole('button', { name: 'Scan Serial Number Mesin' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Scan Serial Number Selang' })).not.toBeInTheDocument();
});

test('fills the scanned barcode into the supported serial number field that opened the scanner', async () => {
  renderSection({ ...openSlot, status: 'linked', full_name: candidate.full_name, nik: candidate.nik });

  await userEvent.click(screen.getByRole('button', { name: 'Scan Serial Number Konkit/Reducer' }));
  await userEvent.click(await screen.findByRole('button', { name: 'kirim hasil scan' }));

  expect(screen.getByLabelText('Serial Number Konkit/Reducer')).toHaveValue('SN-SCANNED-123');
  expect(screen.getByLabelText('Serial Number Mesin')).toHaveValue('SN-MSN-1');
});

test('shows relocation state, failed retry, and keeps previews visible', () => {
  const documentation = [{ id: 'doc-1', code: 'document', label: 'Foto Dokumen', stage: 'dokumen' as const, status: 'complete', required: true, min_files: 1, max_files: 2, media_kind: 'image' as const, files: [
    { id: 'media-1', slot_id: 'doc-1', original_filename: 'pending.jpg', mime_type: 'image/jpeg', byte_size: 10, source: 'camera', status: 'accepted', content_url: '/media/1', storage_state: 'moving' as const },
    { id: 'media-2', slot_id: 'doc-1', original_filename: 'failed.jpg', mime_type: 'image/jpeg', byte_size: 10, source: 'camera', status: 'accepted', content_url: '/media/2', storage_state: 'move_failed' as const },
  ] }];
  renderSection({ ...openSlot, status: 'linked', full_name: candidate.full_name, nik: candidate.nik, documentation });

  expect(screen.getByRole('status')).toHaveTextContent('1 media sedang dipindahkan');
  expect(screen.getByRole('alert')).toHaveTextContent('1 pemindahan media gagal');
  expect(screen.getByRole('button', { name: 'Lihat pending.jpg' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Coba pindahkan lagi failed.jpg' })).toBeVisible();
});

test('retries failed machine media from POS Dokumen', async () => {
  const failed = { id: 'media-machine-failed', slot_id: 'machine-doc', original_filename: 'mesin-gagal.jpg', mime_type: 'image/jpeg', byte_size: 10, source: 'camera', status: 'accepted', content_url: '/media/machine-failed', storage_state: 'move_failed' as const };
  const documentation = [
    { id: 'machine-doc', code: 'machine', label: 'Foto Mesin', stage: 'mesin' as const, status: 'complete', required: true, min_files: 1, max_files: 2, media_kind: 'image' as const, files: [failed] },
    { id: 'document-doc', code: 'document', label: 'Foto Dokumen', stage: 'dokumen' as const, status: 'missing', required: true, min_files: 1, max_files: 2, media_kind: 'image' as const, files: [] },
  ];
  vi.mocked(apiRequest).mockResolvedValue({ data: { ...failed, storage_state: 'moving', storage_last_error: '' } });
  renderSection({ ...openSlot, status: 'linked', full_name: candidate.full_name, nik: candidate.nik, documentation });

  await userEvent.click(screen.getByRole('button', { name: 'Coba pindahkan lagi mesin-gagal.jpg' }));

  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/distribution/media/media-machine-failed/retry-move', { method: 'POST' }));
  expect(screen.getByRole('status')).toHaveTextContent('1 media sedang dipindahkan');
});

test('locks completed document POS until revision succeeds and refreshes automatically', async () => {
  const documentation = [{ id: 'doc-1', code: 'document', label: 'Foto Dokumen', stage: 'dokumen' as const, status: 'missing', required: true, min_files: 1, max_files: 2, media_kind: 'image' as const, files: [] }];
  const completed = { ...openSlot, status: 'completed' as const, distribution_date: '2026-10-20', full_name: candidate.full_name, nik: candidate.nik, documentation };
  vi.mocked(apiRequest).mockResolvedValue({ data: { ...completed, status: 'linked', needs_recompletion: true, reopened_stage: 'dokumen' } });
  renderSection(completed);

  expect(screen.queryByRole('button', { name: 'Buka kamera' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Buka revisi POS Dokumen' }));
  await userEvent.type(screen.getByLabelText('Alasan revisi'), 'Perbaiki dokumen');
  await userEvent.click(screen.getByRole('button', { name: 'Buka revisi' }));
  expect(await screen.findByRole('button', { name: 'Buka kamera' })).toBeVisible();
});

test('lists candidates as soon as the empty NIK field gets focus', async () => {
  vi.mocked(apiRequest).mockImplementation((path) => path === '/api/v1/distribution/candidate-suggestions?schedule_id=schedule-1&nik_prefix='
    ? Promise.resolve({ data: [candidate] })
    : Promise.reject(new Error(`Unexpected request: ${path}`)));
  renderSection(openSlot);

  fireEvent.focus(screen.getByLabelText('NIK Penerima'));
  expect(await screen.findByRole('option', { name: '7306014101900001 Siti Aminah' })).toBeVisible();

  fireEvent.change(screen.getByLabelText('NIK Penerima'), { target: { value: '7' } });
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/distribution/candidate-suggestions?schedule_id=schedule-1&nik_prefix=7'));
});

test('blocks linking until the mandatory recipient data and a valid mobile number are filled', async () => {
  vi.mocked(apiRequest).mockImplementation((path) => path.includes('candidate-suggestions')
    ? Promise.resolve({ data: [{ ...candidate, phone_number: '', village: '' }] })
    : Promise.reject(new Error(`Unexpected request: ${path}`)));
  renderSection(openSlot);

  fireEvent.change(screen.getByLabelText('NIK Penerima'), { target: { value: '7306' } });
  fireEvent.click(await screen.findByRole('option', { name: '7306014101900001 Siti Aminah' }));
  fireEvent.click(screen.getByRole('button', { name: 'Hubungkan ke Nomor Bagi Ini' }));

  expect(await screen.findByText('Nomor HP wajib diisi.')).toBeVisible();
  expect(screen.getByText('Desa/kelurahan wajib diisi.')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Nomor HP'), { target: { value: '0812' } });
  expect(screen.getByText('Nomor HP harus diawali 08 dan terdiri dari 10–13 digit.')).toBeVisible();
  expect(apiRequest).not.toHaveBeenCalledWith(expect.stringContaining('/link'), expect.anything());
});

test('normalizes phone input and validates the mandatory recipient fields', () => {
  expect(normalizePhoneInput('+62 812-3456-7890')).toBe('081234567890');
  expect(normalizePhoneInput('0812 3456 7890 1234')).toBe('0812345678901');
  const filled = { address: 'JL. A', village: 'DESA', district: 'KEC', sector_identifier: '', phone_number: '081234567890' };
  expect(recipientErrors(filled)).toEqual({});
  expect(recipientErrors({ ...filled, phone_number: '0212345678' }).phone_number).toMatch(/diawali 08/);
  expect(recipientErrors({ ...filled, phone_number: '081234567' }).phone_number).toMatch(/10–13 digit/);
  expect(recipientErrors(filled, 'farmer').sector_identifier).toBe('Nomor kartu tani wajib diisi.');
  expect(recipientErrors({ ...filled, sector_identifier: 'KP01' }, 'farmer')).toEqual({});
  expect(recipientErrors(filled, 'fisherman')).toEqual({});
});

test('requires the farmer card number on a farmer schedule before saving recipient data', async () => {
  const linked = { ...openSlot, status: 'linked' as const, full_name: candidate.full_name, nik: candidate.nik, address: 'Alamat', village: 'Tempe', district: 'Wajo', phone_number: '081234567890', sector_identifier: '' };
  vi.mocked(apiRequest).mockResolvedValue({ data: linked });
  renderSection(linked, ['distribution.pos_dokumen'], 'farmer');

  fireEvent.click(screen.getByRole('button', { name: 'Simpan data penerima' }));
  expect(await screen.findByText('Nomor kartu tani wajib diisi.')).toBeVisible();
  expect(apiRequest).not.toHaveBeenCalledWith(expect.stringContaining('/recipient'), expect.anything());

  fireEvent.change(screen.getByLabelText('Nomor kartu tani'), { target: { value: 'kp01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Simpan data penerima' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/distribution/slots/7/recipient?schedule_id=schedule-1', expect.objectContaining({ method: 'PATCH' })));
});

test('equipment not chosen yet starts at the template defaults (Shark, ERGAS, Figo)', async () => {
  const linked = { ...openSlot, status: 'linked' as const, machine_option_code: undefined, hose_option_code: undefined, converter_option_code: undefined, full_name: candidate.full_name, nik: candidate.nik };
  vi.mocked(apiRequest).mockResolvedValue({ data: linked });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><PermissionsProvider permissions={['distribution.pos_dokumen']}><SlotDokumenSection slot={linked}
    machineOptions={[{ code: 'shark', brand: 'Shark', type: 'SPWP', is_default: true }]}
    converterOptions={[{ code: 'ergas', brand: 'ERGAS' }]}
    hoseOptions={[{ code: 'triliunhose', brand: 'Triliunhose' }, { code: 'figo', brand: 'Figo', is_default: true }]}
    onChanged={vi.fn()} /></PermissionsProvider></QueryClientProvider>);

  expect(screen.getByRole('combobox', { name: 'Merk/Tipe Mesin' })).toHaveTextContent('Shark SPWP');
  expect(screen.getByRole('combobox', { name: 'Merk Konkit/Reducer' })).toHaveTextContent('ERGAS');
  expect(screen.getByRole('combobox', { name: 'Selang Hisap & Buang' })).toHaveTextContent('Figo');
  fireEvent.click(screen.getByRole('button', { name: 'Simpan data peralatan' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/distribution/slots/7/equipment?schedule_id=schedule-1', expect.objectContaining({
    body: expect.stringContaining('"hose_option_code":"figo"'),
  })));
});

test('adds a recipient missing from DCP3 and selects it for the slot', async () => {
  const created = { ...candidate, allocation_id: 'allocation-new', full_name: 'BARU SEKALI', nik: '7306014101909999', schedule_id: 'schedule-1' };
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    if (path.includes('candidate-suggestions')) return Promise.resolve({ data: [] });
    if (path === '/api/v1/recipients' && init?.method === 'POST') return Promise.resolve({ data: created });
    return Promise.reject(new Error(`Unexpected request: ${path}`));
  });
  renderSection(openSlot);

  fireEvent.change(screen.getByLabelText('NIK Penerima'), { target: { value: '7306014101909999' } });
  expect(await screen.findByText('Penerima dengan awalan NIK tersebut tidak ditemukan.')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Tambah penerima baru' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByDisplayValue('7306014101909999')).toBeVisible();
  fireEvent.change(within(dialog).getByRole('textbox', { name: /Nama lengkap/ }), { target: { value: 'baru sekali' } });
  await userEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }));

  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  expect(apiRequest).toHaveBeenCalledWith('/api/v1/recipients', expect.objectContaining({ method: 'POST', body: expect.stringContaining('"schedule_id":"schedule-1"') }));
  expect(screen.getByDisplayValue('BARU SEKALI')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Hubungkan ke Nomor Bagi Ini' })).toBeVisible();
});

const ktpSlot = { id: 'doc-ktp', code: 'recipient_id_card', label: 'Foto KTP dan Nomor Urut', stage: 'dokumen' as const, status: 'missing', required: true, min_files: 1, max_files: 1, media_kind: 'image' as const, input_source: 'both' as const, files: [] };
const kuasaSlot = { ...ktpSlot, id: 'doc-kuasa', code: 'power_of_attorney', label: 'Foto Surat Kuasa dan Nomor Urut', max_files: 2 };

test('a Surat Kuasa slot added by hand can be removed while it is empty and the KTP is not confirmed', async () => {
  const linked: DistributionSlot = { ...openSlot, status: 'linked', full_name: candidate.full_name, nik: candidate.nik, documentation: [ktpSlot, kuasaSlot] };
  vi.mocked(apiRequest).mockImplementation((path) => Promise.resolve({ data: path.includes('/extra-slots/') ? { ...linked, documentation: [ktpSlot] } : [] }));
  renderSection(linked);
  // New ones come from the KTP confirmation.
  expect(screen.queryByText(/Bila penerima diwakili/)).toBeNull();
  await userEvent.click(within(screen.getByRole('article', { name: 'Foto Surat Kuasa dan Nomor Urut' })).getByRole('button', { name: 'Hapus slot' }));
  await waitFor(() => expect(screen.queryByRole('article', { name: 'Foto Surat Kuasa dan Nomor Urut' })).not.toBeInTheDocument());
  expect(apiRequest).toHaveBeenCalledWith('/api/v1/distribution/slots/7/extra-slots/power_of_attorney?schedule_id=schedule-1', { method: 'DELETE' });
});

test('lists SK Profesi only when it is needed or already has a photo', () => {
  vi.mocked(apiRequest).mockResolvedValue({ data: [] });
  const sk = { ...ktpSlot, id: 'doc-sk', code: 'profession_certificate', label: 'SK Profesi', required: false, min_files: 0 };
  const photo = { id: 'media-1', original_filename: 'sk.jpg', mime_type: 'image/jpeg', content_url: '/media/1', storage_state: 'final' as const };
  const linked: DistributionSlot = { ...openSlot, status: 'linked', full_name: candidate.full_name, nik: candidate.nik };
  const shown = (documentation: unknown[]) => {
    renderSection({ ...linked, documentation: documentation as DistributionSlot['documentation'] });
    const found = screen.queryByRole('article', { name: 'SK Profesi' }) !== null;
    cleanup();
    return found;
  };
  expect(shown([ktpSlot, sk])).toBe(false);
  expect(shown([ktpSlot, { ...sk, required: true }])).toBe(true);
  expect(shown([ktpSlot, { ...sk, files: [photo] }])).toBe(true);
  // A template without the KTP has no confirmation: nothing is hidden.
  expect(shown([sk])).toBe(true);
});

test('keeps a Surat Kuasa slot that has a photo and hides the controls when read-only', () => {
  const photo = { id: 'media-1', original_filename: 'kuasa.jpg', mime_type: 'image/jpeg', content_url: '/media/1', storage_state: 'final' as const };
  const withPhoto = { ...kuasaSlot, files: [photo] } as unknown as DistributionSlot['documentation'][number];
  const linked: DistributionSlot = { ...openSlot, status: 'linked', full_name: candidate.full_name, nik: candidate.nik, documentation: [ktpSlot, withPhoto] };
  renderSection(linked);
  expect(within(screen.getByRole('article', { name: 'Foto Surat Kuasa dan Nomor Urut' })).queryByRole('button', { name: 'Hapus slot' })).not.toBeInTheDocument();
  cleanup();

  renderSection({ ...linked, documentation: [ktpSlot] }, ['distribution.view']);
  expect(screen.queryByRole('button', { name: 'Surat Kuasa' })).not.toBeInTheDocument();
});

test('opens the confirmation with the photo as soon as the KTP is picked', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ data: [] });
  const linked: DistributionSlot = { ...openSlot, status: 'linked', full_name: candidate.full_name, nik: candidate.nik, documentation: [ktpSlot, { ...ktpSlot, id: 'doc-kk', code: 'family_card', label: 'Foto KK dan Nomor Urut' }] };
  renderSection(linked);
  // A png/webp/jpeg that cannot be decoded here is sent as it is.
  const pick = (name: string) => fireEvent.change(within(screen.getByRole('article', { name })).getAllByLabelText('Pilih galeri')[0], { target: { files: [new File(['x'], 'foto.jpg', { type: 'image/jpeg' })] } });
  pick('Foto KK dan Nomor Urut');
  expect(screen.queryByRole('dialog', { name: /Cek KTP/ })).toBeNull();
  pick('Foto KTP dan Nomor Urut');
  const dialog = await screen.findByRole('dialog', { name: 'Cek KTP · Nomor bagi #7' });
  expect(within(dialog).getByRole('button', { name: 'Pilih petani atau bukan' })).toBeDisabled();
  // Ticking shows the slot in the dialog itself, ready to be photographed.
  const sk = { ...ktpSlot, id: 'doc-sk', code: 'profession_certificate', label: 'SK Profesi' };
  vi.mocked(apiRequest).mockResolvedValue({ data: { ...linked, confirmation: { ktp_farmer: false, name_differs: false, represented: false, substitute: false } as DistributionSlot['confirmation'], documentation: [...linked.documentation, sk] } });
  await userEvent.click(within(dialog).getByRole('button', { name: 'Bukan petani' }));
  expect(within(await within(dialog).findByRole('article', { name: 'SK Profesi' })).getAllByLabelText('Pilih galeri').length).toBeGreaterThan(0);
});

test('picking the recipient asks who comes; the answer follows the link', async () => {
  const open: DistributionSlot = { ...openSlot, documentation: [ktpSlot] };
  const linked: DistributionSlot = { ...open, status: 'linked', full_name: candidate.full_name, nik: candidate.nik };
  vi.mocked(apiRequest).mockImplementation((path) => Promise.resolve({ data: path.includes('candidate-suggestions') ? [candidate] : path.includes('/link') ? linked : { ...open, documentation: [ktpSlot, kuasaSlot], confirmation: { represented: true, substitute: false } } }));
  renderSection(open);
  await userEvent.click(screen.getByRole('button', { name: 'Diwakilkan' }));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('/confirmation'))).toBe(true));
  // Its slot shows right there, once, with nothing else to fill in.
  expect(await screen.findByRole('article', { name: 'Foto Surat Kuasa dan Nomor Urut' })).toBeVisible();
  expect(screen.queryByLabelText('Nama yang mewakili')).toBeNull();
  // Both KTP go on the one KTP photo.
  expect(within(screen.getByRole('article', { name: 'Foto KTP dan Nomor Urut' })).getByText(/satu foto berisi KTP penerima, KTP penerima kuasa/)).toBeVisible();
  expect(screen.queryByRole('article', { name: /Penerima Kuasa/ })).toBeNull();
  fireEvent.change(screen.getByLabelText('NIK Penerima'), { target: { value: candidate.nik } });
  await userEvent.click(await screen.findByRole('option', { name: `${candidate.nik} ${candidate.full_name}` }));
  await userEvent.click(screen.getByRole('button', { name: 'Hubungkan ke Nomor Bagi Ini' }));
  const answers = () => vi.mocked(apiRequest).mock.calls.filter(([path]) => path.includes('/confirmation')).map(([, init]) => JSON.parse(init!.body as string));
  await waitFor(() => expect(answers()).toEqual([{ represented: true, substitute: false }, { represented: true, substitute: false }]));
});

test('a substitute names whose place they take and is linked in one step', async () => {
  const open: DistributionSlot = { ...openSlot, documentation: [ktpSlot] };
  const originalCandidate = { ...candidate, allocation_id: 'allocation-2', nik: '7306014101900002', full_name: 'Penerima Asli' };
  vi.mocked(apiRequest).mockImplementation((path) => {
    if (path.includes('nik_prefix=asli')) return Promise.resolve({ data: [originalCandidate] });
    if (path.includes('candidate-suggestions')) return Promise.resolve({ data: [] });
    if (path.includes('candidate-lookup')) return Promise.resolve({ data: { state: 'not_registered' } });
    if (path.includes('/confirmation')) return Promise.resolve({ data: { ...open, confirmation: { represented: false, substitute: true }, documentation: [ktpSlot, { ...ktpSlot, id: 'doc-sp', code: 'substitute_certificate', label: 'Suket Pengganti' }] } });
    return Promise.resolve({ data: { ...open, status: 'linked' } });
  });
  renderSection(open);
  await userEvent.click(screen.getByRole('button', { name: 'Pengganti' }));
  // The letter's slot shows at once; the original is looked up first, by name.
  expect(await screen.findByRole('article', { name: 'Suket Pengganti' })).toBeVisible();
  expect(screen.queryByLabelText('NIK pengganti')).toBeNull();
  fireEvent.change(screen.getByLabelText('Nama atau NIK penerima asli'), { target: { value: 'asli' } });
  await userEvent.click(await screen.findByRole('button', { name: /Penerima Asli/ }));
  fireEvent.change(screen.getByLabelText('NIK pengganti'), { target: { value: '7306014101900099' } });
  await userEvent.type(await screen.findByLabelText('Nama lengkap pengganti'), 'Anak Pengganti');
  const field = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  for (const [name, value] of [['phone_number', '081298765432'], ['address', 'Jl. Tani'], ['village', 'Tempe'], ['district', 'Wajo']]) fireEvent.change(field(name), { target: { value } });
  const submit = screen.getByRole('button', { name: 'Pasang penerima pengganti' });
  expect(submit).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: 'Meninggal' }));
  await userEvent.click(submit);
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path === '/api/v1/distribution/slots/7/link-substitute?schedule_id=schedule-1')).toBe(true));
  const [, init] = vi.mocked(apiRequest).mock.calls.find(([path]) => path.includes('link-substitute'))!;
  expect(JSON.parse(init!.body as string)).toMatchObject({ original_nik: originalCandidate.nik, nik: '7306014101900099', full_name: 'ANAK PENGGANTI', reason: 'Meninggal' });
});

test('the KTP confirmation stands between its photo and the search', () => {
  vi.mocked(apiRequest).mockResolvedValue({ data: [] });
  renderSection({ ...openSlot, documentation: [ktpSlot] });
  const confirmation = screen.getByRole('region', { name: 'Konfirmasi KTP penerima' });
  expect(screen.getByRole('article', { name: 'Foto KTP dan Nomor Urut' }).compareDocumentPosition(confirmation)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(confirmation.compareDocumentPosition(screen.getByRole('combobox', { name: /NIK Penerima/ }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.queryByRole('button', { name: 'Lanjut pilih penerima' })).toBeNull();
});

test('a NIK with a wrong digit offers the recipient it may be', async () => {
  vi.mocked(apiRequest).mockImplementation((url) => Promise.resolve({ data: String(url).includes('similar=1') ? [candidate] : [] }) as never);
  renderSection(openSlot);
  const typo = candidate.nik.slice(0, 15) + (candidate.nik.endsWith('9') ? '8' : '9');
  fireEvent.change(screen.getByRole('combobox', { name: /NIK Penerima/ }), { target: { value: typo } });
  const group = await screen.findByRole('group', { name: 'Mungkin maksudnya' });
  await userEvent.click(within(group).getByRole('button', { name: new RegExp(candidate.full_name) }));
  expect(screen.getByRole('combobox', { name: /NIK Penerima/ })).toHaveValue(candidate.nik);
});

test('the KTP photo fills in the occupation, the search and a new recipient', async () => {
  const open: DistributionSlot = { ...openSlot, documentation: [ktpSlot] };
  readKtp.mockResolvedValueOnce([{ nik: '7306014101900001', name: 'BUDI CONTOH', occupation: 'WIRASWASTA', address: 'DUSUN KRAJAN RT 003 RW 012', village: 'SUKO MAJU', district: '' }]);
  vi.mocked(apiRequest).mockImplementation((url) => Promise.resolve({ data: String(url).includes('/confirmation') ? { ...open, confirmation: { ktp_farmer: false } } : [] }) as never);
  renderSection(open);
  fireEvent.change(within(screen.getByRole('article', { name: 'Foto KTP dan Nomor Urut' })).getAllByLabelText('Pilih galeri')[0], { target: { files: [new File(['x'], 'ktp.jpg', { type: 'image/jpeg' })] } });
  const dialog = await screen.findByRole('dialog', { name: 'Cek KTP · Nomor bagi #7' });
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Bukan petani' })).toHaveAttribute('aria-pressed', 'true'));
  expect(within(dialog).getByText(/Terbaca: 7306014101900001 · BUDI CONTOH · WIRASWASTA/)).toBeVisible();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Selesai' }));
  await waitFor(() => expect(screen.getByRole('combobox', { name: /NIK Penerima/ })).toHaveValue('7306014101900001'));
  await userEvent.click(screen.getByRole('button', { name: 'Tambah penerima baru' }));
  const add = await screen.findByRole('dialog');
  expect(within(add).getByDisplayValue('BUDI CONTOH')).toBeVisible();
  expect(within(add).getByDisplayValue('DUSUN KRAJAN RT 003 RW 012')).toBeVisible();
  expect(within(add).getByText(/Tidak terbaca, isi manual: kecamatan/)).toBeVisible();
});

test('the recipient is also found by name', async () => {
  vi.mocked(apiRequest).mockImplementation((url) => Promise.resolve({ data: String(url).includes('nik_prefix=SITI') ? [candidate] : [] }) as never);
  renderSection(openSlot);
  fireEvent.change(screen.getByRole('combobox', { name: /NIK Penerima/ }), { target: { value: 'siti' } });
  await userEvent.click(await screen.findByRole('option', { name: new RegExp(candidate.full_name) }));
  expect(screen.getByRole('combobox', { name: /NIK Penerima/ })).toHaveValue(candidate.nik);
});
