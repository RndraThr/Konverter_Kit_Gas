import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { apiRequest } from '../../lib/api';
import { PermissionsProvider } from '../../lib/permissions';
import { SlotPenyerahanSection } from './SlotPenyerahanSection';
import type { DistributionSlot, SlotSummary } from './types';

vi.mock('../../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api')>('../../lib/api');
  return { ...actual, apiRequest: vi.fn() };
});

const penyerahanDoc = (status: string, storageState: 'staging' | 'moving' | 'final' | 'move_failed' = 'final'): SlotSummary => ({
  id: 'doc-1', code: 'handover_photo', label: 'Foto serah terima', stage: 'penyerahan', status, required: true, min_files: 1, max_files: 2,
  media_kind: 'image', input_source: 'both', files: status === 'complete' ? [{ id: `media-${storageState}`, slot_id: 'doc-1', original_filename: `${storageState}.jpg`, mime_type: 'image/jpeg', byte_size: 10, source: 'camera', status: 'accepted', content_url: `/media/${storageState}.jpg`, storage_state: storageState }] : [],
});

const linkedSlot: DistributionSlot = {
  handover_location_id: 'loc-1',
  handover_location_name: 'Balai Desa Tempe',
	id: 'slot-1', schedule_id: 'schedule-1', slot_number: 7, distribution_date: '2026-10-20', status: 'linked',
  full_name: 'Siti Aminah', nik: '7306014101900001',
  machine_option_code: 'MSN-001', machine_serial_number: 'SN-MSN-1', hose_option_code: 'HSE-001', hose_serial_number: 'SN-HSE-1', converter_option_code: 'CNV-1', converter_serial_number: 'SN-CNV-1',
  documentation: [penyerahanDoc('complete')], needs_recompletion: false, recipient_signed_at: '2026-09-20T08:00:00Z', created_at: '2026-09-20T00:00:00Z', updated_at: '2026-09-20T00:00:00Z',
};

function renderSection(slot: DistributionSlot, permissions = ['distribution.pos_penyerahan']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onChanged = vi.fn();
  render(<QueryClientProvider client={client}><PermissionsProvider permissions={permissions}><SlotPenyerahanSection slot={slot} onChanged={onChanged} /></PermissionsProvider></QueryClientProvider>);
  return { onChanged };
}

afterEach(() => vi.clearAllMocks());

test('enables Selesaikan Distribusi when all required documentation is complete', () => {
  renderSection(linkedSlot);
  expect(screen.getByLabelText('POS Penyerahan')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Selesaikan Distribusi' })).toBeEnabled();
});

test('the signature is required, and the checklist says so', () => {
  renderSection({ ...linkedSlot, recipient_signed_at: undefined });
  expect(screen.getByRole('button', { name: 'Selesaikan Distribusi' })).toBeDisabled();
  expect(screen.getByText('Tanda tangan penerima').closest('li')).toHaveTextContent('belum');
  expect(screen.getByRole('region', { name: 'Syarat penyerahan' })).toHaveTextContent('6 dari 7');
});

test('disables Selesaikan Distribusi when a required item is not complete', () => {
  renderSection({ ...linkedSlot, documentation: [penyerahanDoc('missing')] });
  expect(screen.getByRole('button', { name: 'Selesaikan Distribusi' })).toBeDisabled();
});

test('takes the photos before a recipient is linked, but is not completed', () => {
  renderSection({ ...linkedSlot, status: 'open', documentation: [{ ...penyerahanDoc('missing'), id: 'doc-p' }] });
  expect(screen.getByRole('button', { name: 'Buka kamera' })).toBeEnabled();
  expect(screen.getAllByLabelText('Pilih galeri').length).toBeGreaterThan(0);
  expect(screen.getByText(/Foto penyerahan boleh diambil dulu/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Selesaikan Distribusi' })).toBeDisabled();
});

test('renders the read-only completed view once completed', () => {
  renderSection({ ...linkedSlot, status: 'completed', distributed_at: '2026-09-21T08:00:00Z' });
  expect(screen.getByText('Distribusi selesai')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Selesaikan Distribusi' })).not.toBeInTheDocument();
});

test('confirms and completes the distribution through the dialog', async () => {
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    if (path === '/api/v1/distribution/slots/7/complete?schedule_id=schedule-1' && init?.method === 'POST') {
      return Promise.resolve({ data: { ...linkedSlot, status: 'completed', distributed_at: '2026-09-22T10:00:00Z' } });
    }
    return Promise.reject(new Error(`Unexpected request: ${path}`));
  });
  const { onChanged } = renderSection(linkedSlot);

  await userEvent.click(screen.getByRole('button', { name: 'Selesaikan Distribusi' }));
  const dialog = await screen.findByLabelText('Konfirmasi distribusi');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Konfirmasi Penyerahan' }));

  await waitFor(() => expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' })));
});

test.each([
  ['moving', 'Foto masih dipindahkan ke folder final setelah tanggal dan penerima diatur. Tunggu sebentar.'],
  ['move_failed', 'Pemindahan foto gagal. Coba lagi dari foto terkait di POS Dokumen.'],
] as const)('blocks completion and explains %s media', (storageState, message) => {
  renderSection({ ...linkedSlot, documentation: [penyerahanDoc('complete', storageState)] });

  expect(screen.getByRole('button', { name: 'Selesaikan Distribusi' })).toBeDisabled();
  expect(screen.getByText(message)).toBeVisible();
  expect(screen.getByRole('button', { name: `Lihat ${storageState}.jpg` })).toBeVisible();
});

test('only grants media controls to handover documentation', () => {
  const machineDoc: SlotSummary = { ...penyerahanDoc('missing'), id: 'machine-doc', code: 'machine', label: 'Foto Mesin', stage: 'mesin' };
  renderSection({ ...linkedSlot, documentation: [machineDoc, penyerahanDoc('missing')] });

  expect(screen.getByRole('article', { name: 'Foto serah terima' })).toHaveTextContent('Belum lengkap');
  expect(screen.getByRole('button', { name: 'Buka kamera' })).toBeVisible();
  expect(screen.queryByRole('article', { name: 'Foto Mesin' })).not.toBeInTheDocument();
});

test('shows recompletion attention and reopens a completed slot for handover edits', async () => {
  const completed = { ...linkedSlot, status: 'completed' as const, needs_recompletion: true, distributed_at: '2026-09-21T08:00:00Z' };
  vi.mocked(apiRequest).mockResolvedValue({ data: { ...completed, status: 'linked', reopened_stage: 'penyerahan' } });
  const { onChanged } = renderSection(completed);

  expect(screen.getByText('Perlu diselesaikan ulang')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Buka kamera' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Buka revisi POS Penyerahan' }));
  await userEvent.type(screen.getByLabelText('Alasan revisi'), 'Perbaiki foto serah terima');
  await userEvent.click(screen.getByRole('button', { name: 'Buka revisi' }));

  await waitFor(() => expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ status: 'linked', reopened_stage: 'penyerahan' })));
  expect(await screen.findByRole('button', { name: 'Buka kamera' })).toBeVisible();
});

test('cannot be completed before petani or bukan petani is picked', () => {
  const ktp = { id: 'd1', code: 'recipient_id_card', label: 'KTP', stage: 'dokumen' as const, status: 'complete', required: true, files: [{ id: 'm', slot_id: 'd1', original_filename: 'k.jpg', mime_type: 'image/jpeg', byte_size: 1, source: 'camera', status: 'accepted', content_url: '', storage_state: 'final' as const }] };
  const base = { ...linkedSlot, id: 'slot-1', schedule_id: 's1', slot_number: 7, distribution_date: '2026-11-30', status: 'linked' as const, handover_location_id: 'h', documentation: [ktp], needs_recompletion: false, created_at: '', updated_at: '' };
  const answered = { ktp_farmer: false, ktp_occupation: '', ktp_name: '', registered_name: '', represented: null, representative_relation: '', representative_name: '', land_owner: '' as const, land_owner_relation: '' };
  const { rerender } = render(<KtpRule slot={base} />);
  expect(screen.getByRole('button', { name: 'Selesaikan Distribusi' })).toBeDisabled();
  expect(screen.getByText('Konfirmasi KTP: petani atau bukan').closest('li')).toHaveTextContent('belum');
  rerender(<KtpRule slot={{ ...base, confirmation: answered }} />);
  expect(screen.getByRole('button', { name: 'Selesaikan Distribusi' })).toBeEnabled();
});

const ktpRuleClient = new QueryClient();
function KtpRule({ slot }: { slot: DistributionSlot }) {
  return <QueryClientProvider client={ktpRuleClient}><PermissionsProvider permissions={['distribution.pos_penyerahan']}><SlotPenyerahanSection slot={slot} onChanged={() => undefined} /></PermissionsProvider></QueryClientProvider>;
}
