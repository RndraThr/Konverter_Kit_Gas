import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ComponentProps, useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { apiRequest } from '../../lib/api';
import { PermissionsProvider } from '../../lib/permissions';
import { SlotDokumenSection } from './SlotDokumenSection';
import type { DistributionSlot } from './types';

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

function Section({ slot, onChanged, ...rest }: Omit<ComponentProps<typeof SlotDokumenSection>, 'onDocument' | 'onOpenStepper'>) {
  const [current, setCurrent] = useState(slot);
  const publish = (next: DistributionSlot) => { setCurrent(next); onChanged(next); };
  return <SlotDokumenSection {...rest} slot={current} onChanged={publish} onOpenStepper={vi.fn()} onDocument={(doc) => publish({ ...current, documentation: current.documentation.map((d) => d.code === doc.code ? doc : d) })} />;
}

function renderSection(slot: DistributionSlot, permissions = ['distribution.pos_dokumen'], programType?: 'farmer' | 'fisherman') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onChanged = vi.fn();
  render(<QueryClientProvider client={client}><PermissionsProvider permissions={permissions}><Section slot={slot} programType={programType} machineOptions={[{ code: 'MSN-001', brand: 'SHARK', type: 'SPWP' }]} converterOptions={[{ code: 'CNV-001', brand: 'ERGAS' }]} hoseOptions={[{ code: 'HSE-001', brand: 'TRILIUN' }]} onChanged={onChanged} /></PermissionsProvider></QueryClientProvider>);
  return { onChanged };
}

afterEach(() => vi.clearAllMocks());

test('shows a locked placeholder when open without permission', () => {
  renderSection(openSlot, []);
  expect(screen.getByText('Menunggu penerima')).toBeVisible();
  expect(screen.queryByLabelText('NIK Penerima')).not.toBeInTheDocument();
});

test('can mount a recipient first and save the date afterward', async () => {
  const linked = { ...openSlot, status: 'linked' as const, full_name: candidate.full_name, nik: candidate.nik };
  vi.mocked(apiRequest).mockResolvedValue({ data: { ...linked, distribution_date: '2026-10-22' } });
  renderSection(linked);

  fireEvent.change(screen.getByLabelText('Tanggal distribusi'), { target: { value: '2026-10-22' } });

  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/distribution/slots/7/date?schedule_id=schedule-1', { method: 'PATCH', body: JSON.stringify({ distribution_date: '2026-10-22' }) }));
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

  await userEvent.click(await screen.findByText(/Riwayat penggantian penerima/));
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

test('equipment not chosen yet starts at the template defaults (Shark, ERGAS, Figo)', async () => {
  const linked = { ...openSlot, status: 'linked' as const, machine_option_code: undefined, hose_option_code: undefined, converter_option_code: undefined, full_name: candidate.full_name, nik: candidate.nik };
  vi.mocked(apiRequest).mockResolvedValue({ data: linked });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><PermissionsProvider permissions={['distribution.pos_dokumen']}><Section slot={linked}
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

test('a recipient is corrected with Ubah data; only the address is needed besides name and NIK', async () => {
  const linked = { ...openSlot, status: 'linked' as const, full_name: 'SITI AMINAH', nik: '7306014101900001', phone_number: '99' };
  vi.mocked(apiRequest).mockImplementation((path) => Promise.resolve({ data: path.includes('/replacements') ? [] : { ...linked, address: 'DUSUN 1' } }));
  renderSection(linked);
  await userEvent.click(screen.getByRole('button', { name: 'Ubah data' }));
  await userEvent.click(screen.getByRole('button', { name: 'Simpan data penerima' }));
  expect(screen.getByText('Alamat wajib diisi.')).toBeVisible();
  await userEvent.type(screen.getByLabelText('Alamat'), 'dusun 1');
  await userEvent.click(screen.getByRole('button', { name: 'Simpan data penerima' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const [, init] = vi.mocked(apiRequest).mock.calls.find(([path]) => path.includes('/recipient?'))!;
  // Name and NIK stay as they are, so they are not sent; the filler phone number does not block.
  expect(JSON.parse(String(init?.body))).toEqual({ address: 'DUSUN 1', village: '', district: '', sector_identifier: '', phone_number: '99' });
});
