import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { apiRequest } from '../../lib/api';
import { ConfirmationForm, ConfirmationSection, KtpConfirmationDialog } from './KtpConfirmation';
import { OriginalPicker, presenceOf, PresenceSection } from './Presence';
import type { Confirmation, DistributionSlot } from './types';

vi.mock('../../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api')>('../../lib/api');
  return { ...actual, apiRequest: vi.fn() };
});

const blank: Confirmation = { ktp_farmer: null, ktp_occupation: '', name_differs: null, ktp_name: '', registered_name: '', represented: null, representative_relation: '', representative_name: '', substitute: null, land_owner: '', land_owner_relation: '' };
const slot: DistributionSlot = {
  id: 'slot-1', schedule_id: 's1', slot_number: 7, distribution_date: null, status: 'linked', full_name: 'NETTY KOS ENDANG', nik: '1304047103820001', documentation: [],
  needs_recompletion: false, created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-20T00:00:00Z', confirmation: blank,
};
const wrap = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{node}</QueryClientProvider>);
const body = () => JSON.parse(vi.mocked(apiRequest).mock.calls[0][1]!.body as string);

afterEach(() => vi.clearAllMocks());

test('farmer or not is empty at first and must be picked', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ data: slot });
  const onSaved = vi.fn();
  wrap(<ConfirmationForm slot={slot} onSaved={onSaved} />);
  expect(screen.getByRole('button', { name: 'Petani' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('button', { name: 'Bukan petani' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('button', { name: 'Pilih petani atau bukan' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: 'Petani' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(slot, false));
  expect(vi.mocked(apiRequest).mock.calls[0][0]).toBe('/api/v1/distribution/slots/7/confirmation?schedule_id=s1');
  // Who came is asked elsewhere: not sent, so not touched.
  expect(body()).toEqual({ ktp_farmer: true, name_differs: false, ktp_name: '' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Selesai' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Selesai' }));
  await waitFor(() => expect(onSaved).toHaveBeenLastCalledWith(slot, true));
});

test('an answer is saved at once; the name follows', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ data: slot });
  const onSaved = vi.fn();
  wrap(<ConfirmationForm slot={slot} onSaved={onSaved}><p>slot di sini</p></ConfirmationForm>);
  const bodies = () => vi.mocked(apiRequest).mock.calls.map((call) => JSON.parse(call[1]!.body as string));
  await userEvent.click(screen.getByRole('button', { name: 'Bukan petani' }));
  expect(screen.getByText('slot di sini')).toBeVisible();
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Nama di data beda dengan KTP' })).toBeEnabled());
  await userEvent.click(screen.getByRole('checkbox', { name: 'Nama di data beda dengan KTP' }));
  await waitFor(() => expect(bodies().at(-1)).toEqual({ ktp_farmer: false, name_differs: true, ktp_name: '' }));
  await userEvent.type(screen.getByRole('textbox', { name: 'Nama sesuai KTP' }), 'betty kos endang');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Selesai' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Selesai' }));
  await waitFor(() => expect(onSaved).toHaveBeenLastCalledWith(slot, true));
  expect(bodies().at(-1)).toMatchObject({ ktp_name: 'BETTY KOS ENDANG' });
});

test('before a recipient is linked only the occupation is asked', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ data: slot });
  wrap(<ConfirmationForm slot={{ ...slot, status: 'open', full_name: undefined, nik: undefined }} onSaved={vi.fn()} />);
  expect(screen.queryByRole('checkbox')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Bukan petani' }));
  await waitFor(() => expect(body()).toEqual({ ktp_farmer: false }));
  expect(await screen.findByRole('button', { name: 'Selesai' })).toBeVisible();
});

test('in the recipient section the answers stay open and need no button', async () => {
  const c: Confirmation = { ...blank, ktp_farmer: true, name_differs: true, ktp_name: 'BETTY', registered_name: 'NETTY', represented: true, representative_relation: 'Anak', substitute: false };
  vi.mocked(apiRequest).mockResolvedValue({ data: slot });
  const view = wrap(<ConfirmationSection slot={{ ...slot, confirmation: c }} editable onSaved={vi.fn()} />);
  expect(screen.queryByRole('button', { name: /Selesai|Lanjut|Ubah/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Petani' })).toHaveAttribute('aria-pressed', 'true');
  // The name is kept when the field is left.
  const name = screen.getByRole('textbox', { name: 'Nama sesuai KTP' });
  await userEvent.clear(name);
  await userEvent.type(name, 'betty kos');
  await userEvent.tab();
  await waitFor(() => expect(body()).toMatchObject({ ktp_name: 'BETTY KOS' }));
  view.unmount();
  wrap(<ConfirmationSection slot={{ ...slot, confirmation: c }} editable={false} onSaved={vi.fn()} />);
  expect(screen.getByText(/Data NETTY, KTP BETTY/)).toBeVisible();
  expect(screen.queryByText(/Surat Kuasa/)).toBeNull();
});

test('who came: alone, represented (details optional), or a substitute that is the original or stands in for one', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ data: slot });
  const onReplace = vi.fn(), onNoted = vi.fn();
  const bodies = () => vi.mocked(apiRequest).mock.calls.map((call) => JSON.parse(call[1]!.body as string));
  expect(presenceOf(blank)).toBeNull();
  expect(presenceOf({ ...blank, represented: false, substitute: false })).toBe('self');
  wrap(<PresenceSection slot={slot} editable onSaved={vi.fn()} onReplace={onReplace} onNoted={onNoted} />);
  await userEvent.click(screen.getByRole('button', { name: 'Diwakilkan' }));
  await waitFor(() => expect(bodies()).toEqual([{ represented: true, substitute: false }]));
  expect(screen.queryByRole('button', { name: 'Anak' })).toBeNull();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Pengganti' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Pengganti' }));
  await userEvent.click(screen.getByRole('button', { name: 'Penerima asli' }));
  expect(onReplace).toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Pengganti' }));
  await userEvent.click(screen.getByRole('button', { name: 'Penggantinya' }));
  expect(onNoted).toHaveBeenCalled();
  // Only asking changes nothing on the server.
  expect(bodies()).toHaveLength(1);
});

test('the photo just taken is shown next to the questions', async () => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:ktp', revokeObjectURL: () => undefined }));
  vi.mocked(apiRequest).mockResolvedValue({ data: slot });
  const onClose = vi.fn(), onSaved = vi.fn();
  wrap(<KtpConfirmationDialog slot={slot} photo={new File(['x'], 'ktp.jpg', { type: 'image/jpeg' })} onClose={onClose} onSaved={onSaved} />);
  expect(await screen.findByAltText('KTP yang baru difoto')).toHaveAttribute('src', 'blob:ktp');
  await userEvent.click(screen.getByRole('button', { name: 'Petani' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Selesai' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Selesai' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(onSaved).toHaveBeenCalledWith(slot);
});

test('a misspelled original is offered by a close name', async () => {
  const betty = { allocation_id: 'a1', full_name: 'BETTY KOS', nik: '3507010506820001', sector_identifier: '', address: '', village: '', district: '', phone_number: '', program_type: 'farmer' };
  vi.mocked(apiRequest).mockImplementation((url) => Promise.resolve({ data: String(url).includes('similar=1') ? [betty] : [] }) as never);
  const onPick = vi.fn();
  wrap(<OriginalPicker scheduleId="s1" value={null} onPick={onPick} />);
  await userEvent.type(screen.getByRole('textbox', { name: 'Nama atau NIK penerima asli' }), 'BETI KOS');
  expect(await screen.findByText(/Mungkin maksudnya/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: /BETTY KOS/ }));
  expect(onPick).toHaveBeenCalledWith(betty);
});
