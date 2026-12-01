import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { apiRequest } from '../../lib/api';
import { PermissionsProvider } from '../../lib/permissions';
import { DistributionPage, exportFilename, mediaPollInterval } from './DistributionPage';
import type { DistributionSlot, MediaFile } from './types';

vi.mock('../../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api')>('../../lib/api');
  return { ...actual, apiRequest: vi.fn() };
});

async function chooseSchedule(name: string | RegExp) {
  await userEvent.click(screen.getByRole('combobox', { name: 'Jadwal distribusi' }));
  await userEvent.click(await screen.findByRole('option', { name }));
}

const slot = {
	id: 'slot-1', schedule_id: 'schedule-1', slot_number: 1, distribution_date: '2026-10-20', status: 'open',
  machine_option_code: '', machine_serial_number: '', hose_option_code: '', hose_serial_number: '', converter_serial_number: '',
  documentation: [], needs_recompletion: false, created_at: '2026-09-20T00:00:00Z', updated_at: '2026-09-20T00:00:00Z',
};

function renderPage(permissions = ['distribution.view', 'distribution.pos_mesin']) {
  vi.mocked(apiRequest).mockImplementation((path, _init) => {
    if (path === '/api/v1/program-setup/schedules') return Promise.resolve({ data: [{
      id: 'schedule-1', name: 'Wajo Tahap 1', status: 'active', start_date: '2026-09-01T00:00:00Z', end_date: '2026-09-30T00:00:00Z',
      program: { id: 'program-1', name: 'Program Petani 2026', program_type: 'farmer' }, regency: { id: 'regency-1', name: 'Wajo', document_code: 'WJO' },
      package_template_version_id: 'pkg-1',
    }] });
    if (path === '/api/v1/program-setup/package-templates') return Promise.resolve({ data: [{
      id: 'pkg-1', template_code: 'PETANI-LPG', version: 1, name: 'Paket Petani', program_type: 'farmer', status: 'published',
      values: {
        machine_options: [{ code: 'machine-1', brand: 'SHARK', type: 'SPWP 80-30' }],
        hose_options: [{ code: 'hose-1', brand: 'TRILIUNHOSE', spec: '6m / 10m' }],
      },
    }] });
    if (path.startsWith('/api/v1/distribution/slots/search')) return Promise.resolve({ data: slot });
    if (path.startsWith('/api/v1/distribution/slots/catalog')) return Promise.resolve({ data: [{ slot_number: 1, status: 'open', documentation_complete: false }] });
    return Promise.reject(new Error(`Unexpected request: ${path}`));
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><PermissionsProvider permissions={permissions}><DistributionPage /></PermissionsProvider></QueryClientProvider>);
}

afterEach(() => { vi.clearAllMocks(); localStorage.clear(); });

test('keeps the chosen schedule when the page is opened again', async () => {
  const first = renderPage();
  await chooseSchedule(/Wajo Tahap 1/);
  expect(localStorage.getItem('konkit.distribution.schedule')).toBe('schedule-1');
  first.unmount();

  renderPage();
  expect(await screen.findByRole('button', { name: /Nomor 1 - Terbuka/ })).toBeVisible();
});

test('forgets a remembered schedule that is no longer active', async () => {
  localStorage.setItem('konkit.distribution.schedule', 'schedule-closed');
  renderPage();
  await waitFor(() => expect(localStorage.getItem('konkit.distribution.schedule')).toBeNull());
  expect(screen.queryByLabelText('Katalog nomor bagi')).not.toBeInTheDocument();
});

test('clicking an existing catalog number shows the 3 POS sections', async () => {
  renderPage();
  await chooseSchedule(/Wajo Tahap 1/);
  await userEvent.click(await screen.findByRole('button', { name: /Nomor 1 - Terbuka/ }));
  await waitFor(() => expect(screen.getByRole('region', { name: 'POS Mesin' })).toBeVisible());
  expect(screen.getByRole('region', { name: 'POS Dokumen' })).toBeVisible();
  expect(screen.getByRole('region', { name: 'POS Penyerahan' })).toBeVisible();
});

test('clicking an empty catalog number opens the inline create form, not a dialog', async () => {
  renderPage();
  await chooseSchedule(/Wajo Tahap 1/);
  await userEvent.click(await screen.findByRole('button', { name: /Buat Nomor 2/ }));
  expect(screen.getByRole('region', { name: 'POS Mesin' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Mulai dokumentasi' })).toBeVisible();
  expect(screen.getByRole('region', { name: 'POS Dokumen' })).toBeVisible();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('the inline create form remains documentation-only', async () => {
  renderPage();
  await chooseSchedule(/Wajo Tahap 1/);
  await userEvent.click(await screen.findByRole('button', { name: /Buat Nomor 2/ }));
  expect(screen.queryByRole('combobox', { name: 'Merk/Tipe Mesin' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Tanggal distribusi')).not.toBeInTheDocument();
});

test('passes schedule equipment options to the existing slot document POS', async () => {
  renderPage(['distribution.view', 'distribution.pos_mesin', 'distribution.pos_dokumen']);
  await chooseSchedule(/Wajo Tahap 1/);
  await userEvent.click(await screen.findByRole('button', { name: /Nomor 1 - Terbuka/ }));

  await userEvent.click(await screen.findByRole('combobox', { name: 'Merk/Tipe Mesin' }));
  expect(await screen.findByRole('option', { name: /SHARK SPWP 80-30/ })).toBeVisible();
});

test('without distribution.pos_mesin the create boxes are disabled', async () => {
  renderPage(['distribution.view']);
  await chooseSchedule(/Wajo Tahap 1/);
  expect(await screen.findByRole('button', { name: /Buat Nomor 2/ })).toBeDisabled();
});

test('splits the catalog and distribution form into separate workspace regions', async () => {
  renderPage();
  await chooseSchedule(/Wajo Tahap 1/);

  const catalogPanel = await screen.findByRole('complementary', { name: 'Katalog nomor bagi' });
  expect(within(catalogPanel).getByRole('group', { name: 'Katalog nomor bagi' })).toBeVisible();
  expect(screen.getByRole('region', { name: 'Area kerja pendistribusian' })).toBeVisible();
  expect(screen.getByText('Pilih nomor bagi untuk mulai bekerja')).toBeVisible();
});

test('polls the slot only while photos are still on their way to the final folder', () => {
  const file = (storage_state: MediaFile['storage_state']): MediaFile => ({ id: storage_state, slot_id: 'ktp', original_filename: 'a.jpg', mime_type: 'image/jpeg', byte_size: 1, source: 'camera', status: 'accepted', content_url: '', storage_state });
  const withFiles = (status: DistributionSlot['status'], date: string | null, ...files: MediaFile[]) => ({
    ...slot, status, distribution_date: date,
    documentation: [{ code: 'ktp', label: 'KTP', stage: 'dokumen', required: true, files }],
  }) as unknown as DistributionSlot;

  expect(mediaPollInterval(null)).toBe(false);
  expect(mediaPollInterval(withFiles('open', '2026-10-20', file('staging')))).toBe(false);
  expect(mediaPollInterval(withFiles('linked', null, file('staging')))).toBe(false);
  expect(mediaPollInterval(withFiles('linked', '2026-10-20', file('staging')))).toBe(3000);
  expect(mediaPollInterval(withFiles('linked', '2026-10-20', file('final'), file('moving')))).toBe(3000);
  expect(mediaPollInterval(withFiles('linked', '2026-10-20', file('move_failed')))).toBe(15000);
  expect(mediaPollInterval(withFiles('linked', '2026-10-20', file('final')))).toBe(false);
});

test('export file is named after the regency and the WIB day', () => {
  // 18:30 UTC is already the next day in WIB.
  expect(exportFilename('WNG', new Date('2026-11-04T18:30:00Z'))).toBe('nomor-mesin-WNG-20261105.xlsx');
  expect(exportFilename(undefined, new Date('2026-11-04T01:00:00Z'))).toBe('nomor-mesin-20261104.xlsx');
});

test('back from the number returns to the catalog, and a number with unlinked photos asks first', async () => {
  renderPage(['distribution.view', 'distribution.pos_mesin', 'distribution.pos_dokumen']);
  await chooseSchedule(/Wajo Tahap 1/);
  await userEvent.click(await screen.findByRole('button', { name: /Nomor 1 - Terbuka/ }));
  await screen.findByRole('heading', { name: 'Nomor bagi #1' });
  expect(screen.getByRole('region', { name: 'Langkah berikutnya' })).toHaveTextContent('langkah lagi · berikutnya:Hubungkan penerima');
  await userEvent.click(screen.getByRole('button', { name: 'Kembali ke katalog' }));
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Nomor bagi #1' })).not.toBeInTheDocument());
});
