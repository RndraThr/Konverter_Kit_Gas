import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { apiRequest } from '../../lib/api';
import { PermissionsProvider } from '../../lib/permissions';
import { TransferPanel } from './TransferPanel';

vi.mock('../../lib/api', () => ({ apiRequest: vi.fn(), ApiError: class ApiError extends Error {} }));

const regency = '8c64be93-d4ca-40c5-b6c9-116d85bf5309';
const image = { source_type: 'media_file', source_id: 'm1', name: 'a.jpg', label: 'Foto KTP', mime_type: 'image/jpeg', byte_size: 2048, date: '2026-11-20', regency_id: regency, content_url: '/x.jpg' };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    const url = String(path);
    if (url === '/api/v1/pertamina/targets/target-1') {
      return { data: {
        id: 'target-1', zone_name: 'ZONA 1', verified_at: '2026-12-05T03:00:00Z', verify_error: '', spreadsheet_url: '', default_reporter_name: '',
        workbook_map: { regions: [], root_folder_id: 'root', activity_folder_ids: { pendistribusian: 'c-root' } },
        regions: [{ regency_id: regency, regency_name: 'KAB. BIREUEN', sheet_name: 'Kab. Bireuen', sheet_target: 234, system_target: 234, leader_name: '', folder_ids: { pendistribusian: 'c-bireuen' } }],
      } };
    }
    if (url.startsWith('/api/v1/pertamina/targets/target-1/konkit?path=&')) {
      return { data: { path: '', breadcrumb: [{ path: '', name: 'ZONA 1' }], folders: [{ path: `r:${regency}`, name: 'Kab. Bireuen', count: 0 }], files: [], file_total: 0, page: 1, page_size: 60 } };
    }
    if (url.startsWith(`/api/v1/pertamina/targets/target-1/konkit?path=r%3A${regency}&`)) {
      return { data: {
        path: `r:${regency}`, breadcrumb: [{ path: '', name: 'ZONA 1' }, { path: `r:${regency}`, name: 'Kab. Bireuen' }],
        folders: [{ path: `r:${regency}/distribusi`, name: 'Pendistribusian', count: 2, hint: 'nomor bagi' }], files: [], file_total: 0, page: 1, page_size: 60,
      } };
    }
    if (url.startsWith('/api/v1/pertamina/targets/target-1/drive?')) {
      return { data: {
        folder: { id: 'c-root', name: 'C. Pendistribusian', is_folder: true }, root_id: 'root', next_page: '',
        breadcrumb: [{ id: 'root', name: 'Dokumentasi Lapangan Zona 1', is_folder: true }, { id: 'c-root', name: 'C. Pendistribusian', is_folder: true }], items: [],
      } };
    }
    if (url === '/api/v1/pertamina/targets/target-1/jobs') return { data: [] };
    if (url === '/api/v1/pertamina/targets/target-1/konkit/expand') return { data: [{ sub_path: ['Pendistribusian', '20 November 2026', 'NB 1 - A'], item: image }] };
    if (url === '/api/v1/pertamina/targets/target-1/drive/copy' && init?.method === 'POST') return { data: { id: 'job-1', kind: 'copy_files', status: 'pending' } };
    return { data: [] };
  });
});

test('selects a Konkit folder, previews the transfer and starts the copy', async () => {
  const user = userEvent.setup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><PermissionsProvider permissions={['pertamina.view', 'pertamina.manage']}><TransferPanel targetID="target-1" /></PermissionsProvider></QueryClientProvider>);

  await user.click(await screen.findByRole('button', { name: /Kab\. Bireuen/ }));
  await user.click(await screen.findByRole('checkbox', { name: 'Pilih folder Pendistribusian' }));
  expect(screen.getByText('1 folder')).toBeInTheDocument();

  const previewButton = screen.getByRole('button', { name: 'Pratinjau & salin' });
  await waitFor(() => expect(previewButton).toBeEnabled());
  await user.click(previewButton);
  expect(await screen.findByText('Pendistribusian / 20 November 2026 / NB 1 - A')).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: 'Salin 1 file' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/pertamina/targets/target-1/drive/copy', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ folder_id: 'c-root', paths: [`r:${regency}/distribusi`], files: [] }),
  })));
});
