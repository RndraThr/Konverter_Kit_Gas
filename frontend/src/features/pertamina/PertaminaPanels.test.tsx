import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { apiRequest } from '../../lib/api';
import { PermissionsProvider } from '../../lib/permissions';
import { ReportsPanel } from './ReportsPanel';
import { SettingsPanel } from './SettingsPanel';
import type { ReportRow, Target } from './types';

vi.mock('../../lib/api', () => ({ apiRequest: vi.fn(), ApiError: class ApiError extends Error {} }));

const status = {
  client_id: '', has_client_secret: false, accounts: [] as { zone_id: string; connected: boolean; account_email: string; last_error: string }[],
  redirect_uri: 'https://konkit.example/api/v1/pertamina/google/callback',
};

const target: Target = {
  id: 'target-1', program_id: 'program-1', zone_id: 'zone-1', zone_name: 'ZONA 1', spreadsheet_id: 'sheet-1',
  spreadsheet_title: 'Monitoring Zona 1', spreadsheet_url: 'https://docs.google.com/spreadsheets/d/sheet-1/edit',
  default_reporter_name: 'Andi (Konsultan)', workbook_map: { regions: [], root_folder_id: 'root', activity_folder_ids: {} },
  verified_at: '2026-12-05T03:00:00Z', verify_error: '',
  regions: [{ regency_id: 'reg-1', regency_name: 'KAB. BIREUEN', sheet_name: 'Kab. Bireuen', sheet_target: 234, system_target: 234, leader_name: 'BAINOOR', folder_ids: {} }],
};

const row = (patch: Partial<ReportRow>): ReportRow => ({
  id: 'row-1', target_id: 'target-1', report_type: 'pengiriman', regency_id: 'reg-1', regency_name: 'KAB. BIREUEN', sheet_name: 'Kab. Bireuen',
  event_date: '2026-12-05', document_number: 'SJ/001', quantity: 117, note: '', reporter_name: 'Andi', source_ref: '', state: 'pending',
  problems: [], sheet_row: null, sheet_check: '', photo_1_link: '', photo_2_link: '', last_error: '', updated_at: '2026-12-05T03:00:00Z', photos: [],
  ...patch,
});

function renderWith(element: React.ReactNode, permissions = ['pertamina.view', 'pertamina.manage']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><PermissionsProvider permissions={permissions}>{element}</PermissionsProvider></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    const url = String(path);
    if (url === '/api/v1/pertamina/google' && !init?.method) return { data: status };
    if (url === '/api/v1/pertamina/google/client') return { data: { ...status, client_id: 'id.apps.googleusercontent.com', has_client_secret: true } };
    if (url === '/api/v1/pertamina/zones') return { data: [{ zone_id: 'zone-1', zone_name: 'ZONA 1', program_id: 'program-1', program_name: 'KONKIT 2026', regency_count: 23 }] };
    if (url === '/api/v1/pertamina/targets' && init?.method === 'PUT') return { data: { ...target, verified_at: undefined } };
    if (url === '/api/v1/pertamina/targets/target-1') return { data: target };
    if (url.startsWith('/api/v1/pertamina/targets/target-1/rows')) {
      return { data: [row({}), row({ id: 'row-2', state: 'pending', document_number: '', problems: ['No. Surat Jalan / DO belum diisi'] })] };
    }
    if (url === '/api/v1/pertamina/targets/target-1/jobs') return { data: [] };
    if (url === '/api/v1/pertamina/targets/target-1/sync') return { data: { id: 'job-1', kind: 'sync_sheet', status: 'pending' } };
    return { data: [] };
  });
});

test('settings show the redirect URI and save the client and the sheet link', async () => {
  const user = userEvent.setup();
  renderWith(<SettingsPanel />);
  expect(await screen.findByText(status.redirect_uri)).toBeInTheDocument();

  await user.type(screen.getByLabelText('Client ID'), 'id.apps.googleusercontent.com');
  await user.type(screen.getByLabelText('Client Secret'), 'GOCSPX-secret');
  await user.click(screen.getByRole('button', { name: 'Simpan client' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/pertamina/google/client', expect.objectContaining({
    method: 'PUT', body: JSON.stringify({ client_id: 'id.apps.googleusercontent.com', client_secret: 'GOCSPX-secret' }),
  })));

  await user.type(await screen.findByLabelText('Link Google Sheet monitoring Pertamina'), 'https://docs.google.com/spreadsheets/d/sheet-1/edit');
  await user.click(screen.getByRole('button', { name: 'Simpan sheet' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/pertamina/targets', expect.objectContaining({ method: 'PUT' })));
});

test('each zone connects and disconnects its own Google account', async () => {
  const user = userEvent.setup();
  const assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, assign });
  const connected = {
    ...status, client_id: 'id.apps.googleusercontent.com', has_client_secret: true,
    accounts: [{ zone_id: 'zone-1', connected: true, account_email: 'zona1@perusahaan.test', last_error: '' }],
  };
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    const url = String(path);
    if (url === '/api/v1/pertamina/google' && !init?.method) return { data: connected };
    if (url === '/api/v1/pertamina/google/connect') return { data: { auth_url: 'https://accounts.google.com/o/oauth2/auth?x=1' } };
    if (url.startsWith('/api/v1/pertamina/google?zone_id=')) return { data: { ...connected, accounts: [] } };
    if (url === '/api/v1/pertamina/zones') return { data: [
      { zone_id: 'zone-1', zone_name: 'ZONA 1', program_id: 'program-1', program_name: 'KONKIT 2026', regency_count: 23 },
      { zone_id: 'zone-2', zone_name: 'ZONA 2', program_id: 'program-1', program_name: 'KONKIT 2026', regency_count: 24 },
    ] };
    return { data: [] };
  });
  renderWith(<SettingsPanel />);
  expect(await screen.findByText('zona1@perusahaan.test')).toBeInTheDocument();
  expect(screen.getByText('Akun Google belum terhubung')).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: 'Hubungkan akun ZONA 2' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/pertamina/google/connect', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ zone_id: 'zone-2' }),
  })));
  await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/auth?x=1'));

  await user.click(screen.getByRole('button', { name: 'Putuskan' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/pertamina/google?zone_id=zone-1', expect.objectContaining({ method: 'DELETE' })));
  vi.unstubAllGlobals();
});

test('reports show the sheet columns and start a sync of the open sheet', async () => {
  const user = userEvent.setup();
  renderWith(<ReportsPanel targetID="target-1" />);
  expect((await screen.findAllByText('Perlu sinkron')).length).toBe(2);
  expect(screen.getByText('No. Surat Jalan / DO')).toBeInTheDocument();
  expect(screen.getByText('Termin')).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: 'Sinkron ke sheet' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/pertamina/targets/target-1/sync', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ types: ['pengiriman'], sort: 'date' }),
  })));
});

test('read-only users cannot change anything', async () => {
  renderWith(<ReportsPanel targetID="target-1" />, ['pertamina.view']);
  expect((await screen.findAllByText('Perlu sinkron')).length).toBe(2);
  expect(screen.getByRole('button', { name: 'Sinkron ke sheet' })).toBeDisabled();
  expect(screen.queryByLabelText('Tambah baris: pilih Kab/Kota')).not.toBeInTheDocument();
});

test('edits a cell like a spreadsheet and saves on Enter', async () => {
  const user = userEvent.setup();
  renderWith(<ReportsPanel targetID="target-1" />);
  const cell = (await screen.findAllByText('117'))[0].closest('td')!;
  await user.dblClick(cell);
  const input = cell.querySelector('input')!;
  await user.clear(input);
  await user.type(input, '200{Enter}');
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/pertamina/rows/row-1', expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ regency_id: 'reg-1', event_date: '2026-12-05', document_number: 'SJ/001', quantity: 200, note: '', reporter_name: 'Andi' }),
  })));
});

test('the SJ dropdown closes on Batal', async () => {
  const user = userEvent.setup();
  renderWith(<ReportsPanel targetID="target-1" />);
  const cell = (await screen.findByText('SJ/001')).closest('td')!;
  await user.click(cell);
  await user.click(cell);
  expect(await screen.findByText('Terbaca dari scan DO/SJ')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Batal' }));
  await waitFor(() => expect(screen.queryByText('Terbaca dari scan DO/SJ')).not.toBeInTheDocument());
});

test('the SJ dropdown closes on a click outside the table', async () => {
  const user = userEvent.setup();
  renderWith(<div><p>di luar</p><ReportsPanel targetID="target-1" /></div>);
  const cell = (await screen.findByText('SJ/001')).closest('td')!;
  await user.click(cell);
  await user.click(cell);
  expect(await screen.findByText('Terbaca dari scan DO/SJ')).toBeInTheDocument();
  await user.click(screen.getByText('di luar'));
  await waitFor(() => expect(screen.queryByText('Terbaca dari scan DO/SJ')).not.toBeInTheDocument());
});
