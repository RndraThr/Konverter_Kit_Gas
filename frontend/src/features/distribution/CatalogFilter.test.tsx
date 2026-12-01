import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { CatalogFilter, keepsNumber } from './CatalogFilter';
import { SlotCatalogGrid } from './SlotCatalogGrid';
import { RevisionBanner } from './RevisionBanner';
import type { DistributionSlot, SlotCatalogEntry } from './types';

const entry = (slot_number: number, more: Partial<SlotCatalogEntry> = {}): SlotCatalogEntry => ({ slot_number, status: 'open', documentation_complete: false, ...more });
const entries = [entry(1, { unlinked: true }), entry(2, { status: 'linked' }), entry(12, { status: 'completed', documentation_complete: true }), entry(13)];
const kept = (filter: string, query = '', drafts = new Set<number>()) => [...entries, entry(99)].map((e) => e.slot_number).filter((n) => keepsNumber({ filter, query }, n, entries.find((e) => e.slot_number === n), drafts.has(n)));

test('numbers are found by what they are and by how they start', () => {
  expect(kept('')).toEqual([1, 2, 12, 13, 99]);
  expect(kept('unlinked')).toEqual([1]);
  expect(kept('unfinished')).toEqual([1, 2]);
  expect(kept('completed')).toEqual([12]);
  expect(kept('empty')).toEqual([99]);
  expect(kept('', '1')).toEqual([1, 12, 13]);
  // A draft on this device is not "nobody knows whose".
  expect(kept('draft', '', new Set([1]))).toEqual([1]);
  expect(kept('unlinked', '', new Set([1]))).toEqual([]);
});

test('a whole NIK is looked up', async () => {
  const onFindNik = vi.fn();
  render(<CatalogFilter view={{ query: '7306014101900001', filter: '' }} onView={vi.fn()} entries={entries} drafts={new Set()} finding={false} onFindNik={onFindNik} />);
  await userEvent.click(screen.getByRole('button', { name: 'Cari nomor bagi dari NIK' }));
  expect(onFindNik).toHaveBeenCalledWith('7306014101900001');
  expect(screen.getByRole('button', { name: 'Belum terhubung (1)' })).toBeVisible();
  // Nothing to find there.
  expect(screen.queryByRole('button', { name: /Revisi pusat/ })).not.toBeInTheDocument();
});

test('the catalog marks photos without a recipient and drafts', () => {
  render(<SlotCatalogGrid entries={entries} drafts={new Set([13])} onSelect={vi.fn()} onCreate={vi.fn()} canCreate keeps={(n) => n !== 2} />);
  expect(screen.getByRole('button', { name: 'Nomor 1 - Terbuka · ada foto, belum terhubung' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Nomor 13 - Terbuka · draf' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /^Nomor 2 / })).not.toBeInTheDocument();
});

test('what the central monitoring sent back goes to its place', async () => {
  const slot = { status: 'completed', needs_recompletion: false, revision_flags: [{ media_id: 'm', slot_code: 'kk', label: 'Foto KK', stage: 'dokumen', reason: 'buram' }, { media_id: '', field: 'nik', slot_code: '', label: 'NIK', stage: '', reason: '' }] } as unknown as DistributionSlot;
  const scroll = vi.fn();
  render(<><div id="doc-kk" ref={(node) => { if (node) node.scrollIntoView = scroll; }} /><RevisionBanner slot={slot} /></>);
  expect(screen.getByText(/Tidak perlu diselesaikan ulang/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Foto KK: buram' }));
  await vi.waitFor(() => expect(scroll).toHaveBeenCalled());
  expect(screen.getByRole('button', { name: 'NIK' })).toBeVisible();
});
