import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { apiRequest } from '../../lib/api';
import { IdentityAnswers } from './KtpConfirmation';
import { presenceOf } from './Presence';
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
const body = () => JSON.parse(vi.mocked(apiRequest).mock.lastCall![1]!.body as string);

afterEach(() => vi.clearAllMocks());

test('who came is told by the answers', () => {
  expect(presenceOf(blank)).toBeNull();
  expect(presenceOf({ ...blank, represented: false, substitute: false })).toBe('self');
  expect(presenceOf({ ...blank, represented: true })).toBe('represented');
  expect(presenceOf({ ...blank, substitute: true })).toBe('substitute');
});

test('every answer is saved at once, by itself; nothing is picked beforehand', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ data: slot });
  wrap(<IdentityAnswers slot={slot} editable plain onSaved={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Petani' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('button', { name: 'Nama sama' })).toHaveAttribute('aria-pressed', 'true');
  // A substitute is told in step 1.
  expect(screen.queryByRole('button', { name: 'Pengganti' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Bukan petani' }));
  await waitFor(() => expect(body()).toEqual({ ktp_farmer: false }));
  await userEvent.click(screen.getByRole('button', { name: 'Diwakilkan' }));
  await waitFor(() => expect(body()).toEqual({ represented: true, substitute: false }));
});

test('another name on the KTP is asked for once it differs', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ data: slot });
  wrap(<IdentityAnswers slot={{ ...slot, confirmation: { ...blank, name_differs: true, registered_name: 'NETTY KOS ENDANG' } }} editable plain onSaved={vi.fn()} />);
  await userEvent.type(screen.getByLabelText('Nama persis seperti di KTP'), 'betty kos endang{Enter}');
  await waitFor(() => expect(body()).toEqual({ name_differs: true, ktp_name: 'BETTY KOS ENDANG' }));
});

test('on the page an answer is one line; choosing Pengganti goes to step 1', async () => {
  const onSubstitute = vi.fn();
  wrap(<IdentityAnswers slot={{ ...slot, confirmation: { ...blank, ktp_farmer: true, represented: false, substitute: false } }} editable onSaved={vi.fn()} onSubstitute={onSubstitute} letter={(code) => <p key={code}>{code}</p>} />);
  expect(screen.queryByRole('button', { name: 'Bukan petani' })).not.toBeInTheDocument();
  expect(screen.getByText('profession_certificate')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Ubah Hadir' }));
  await userEvent.click(screen.getByRole('button', { name: 'Pengganti' }));
  expect(onSubstitute).toHaveBeenCalled();
  expect(apiRequest).not.toHaveBeenCalled();
});
