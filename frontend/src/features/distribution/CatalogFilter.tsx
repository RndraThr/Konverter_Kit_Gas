import { Search, X } from 'lucide-react';
import type { SlotCatalogEntry } from './types';

export type CatalogView = { query: string; filter: string };
const filters: { id: string; label: string; counts?: boolean; keeps: (entry: SlotCatalogEntry | undefined, draft: boolean) => boolean }[] = [
  { id: '', label: 'Semua', keeps: () => true },
  { id: 'draft', label: 'Draf', counts: true, keeps: (e, draft) => e?.status === 'open' && draft },
  { id: 'unlinked', label: 'Belum terhubung', counts: true, keeps: (e, draft) => Boolean(e?.unlinked) && !draft },
  { id: 'unfinished', label: 'Belum lengkap', counts: true, keeps: (e) => Boolean(e) && (Boolean(e!.unlinked) || e!.status === 'linked') },
  { id: 'empty', label: 'Kosong', keeps: (e) => !e },
  { id: 'open', label: 'Menunggu penerima', keeps: (e) => e?.status === 'open' },
  { id: 'linked', label: 'Terhubung', keeps: (e) => e?.status === 'linked' },
  { id: 'completed', label: 'Selesai', keeps: (e) => e?.status === 'completed' },
  { id: 'photos', label: 'Foto belum lengkap', keeps: (e) => Boolean(e) && !e!.documentation_complete },
  { id: 'revision', label: 'Revisi pusat', counts: true, keeps: (e) => Boolean(e?.revision_open) },
];

/** Whether a number is shown: typed digits are the start of its number. */
export const keepsNumber = (view: CatalogView, number: number, entry: SlotCatalogEntry | undefined, draft: boolean) =>
  (filters.find((f) => f.id === view.filter) ?? filters[0]).keeps(entry, draft) && (view.query === '' || view.query.length === 16 || String(number).startsWith(view.query));

export function CatalogFilter({ view, onView, entries, drafts, onFindNik, finding }: { view: CatalogView; onView: (view: CatalogView) => void; entries: SlotCatalogEntry[]; drafts: ReadonlySet<number>; /** A whole NIK: the number its person has. */ onFindNik: (nik: string) => void; finding: boolean }) {
  return <div className="space-y-2 border-b p-3">
    <form role="search" className="flex items-center gap-2 rounded-full border border-input bg-background px-3 transition-shadow focus-within:border-primary focus-within:shadow-[0_6px_18px_-10px_#173d2b59]" onSubmit={(event) => { event.preventDefault(); if (view.query.length === 16) onFindNik(view.query); }}>
      <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <input type="search" inputMode="numeric" aria-label="Cari nomor bagi atau NIK" placeholder="Nomor bagi, atau NIK 16 digit" maxLength={16} value={view.query} className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none [&::-webkit-search-cancel-button]:hidden" onChange={(event) => onView({ ...view, query: event.target.value.replace(/\D/g, '') })} />
      {view.query ? <button type="button" aria-label="Kosongkan pencarian katalog" className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted" onClick={() => onView({ ...view, query: '' })}><X className="size-4" aria-hidden="true" /></button> : null}
    </form>
    {view.query.length === 16 ? <button type="button" disabled={finding} className="min-h-10 w-full rounded-full bg-primary text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-60" onClick={() => onFindNik(view.query)}>{finding ? 'Mencari...' : 'Cari nomor bagi dari NIK'}</button> : null}
    <div role="group" aria-label="Saring nomor bagi" className="-mx-3 flex gap-1.5 overflow-x-auto px-3 pb-0.5 [scrollbar-width:none]">{filters.map((f) => {
      const n = f.counts ? entries.filter((e) => f.keeps(e, drafts.has(e.slot_number))).length : 0;
      // What nobody needs now is not in the way.
      if (f.counts && n === 0 && view.filter !== f.id) return null;
      return <button key={f.id} type="button" aria-pressed={view.filter === f.id} className="min-h-9 shrink-0 cursor-pointer rounded-full border border-input px-3 text-xs font-semibold transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground" onClick={() => onView({ ...view, filter: view.filter === f.id ? '' : f.id })}>{f.label}{f.counts ? ` (${n})` : ''}</button>;
    })}</div>
  </div>;
}
