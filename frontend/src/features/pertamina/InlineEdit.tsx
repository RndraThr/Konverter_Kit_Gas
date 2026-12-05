import { Check, Plus, X } from 'lucide-react';
import { type FormEvent, type InputHTMLAttributes, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { SearchableSelect } from '../../components/SearchableSelect';
import { Button } from '../../components/ui/button';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/utils';
import { usePertaminaMutations, useSources } from './api';
import { useMediaPreview } from './parts';
import type { ReportRow, ReportType, RowInput, Target } from './types';
import { formatDate } from './types';

export function rowInput(row: ReportRow): RowInput {
  return { regency_id: row.regency_id, event_date: row.event_date, document_number: row.document_number, quantity: row.quantity, note: row.note, reporter_name: row.reporter_name };
}

/** A cell that edits in place: saves on blur or Enter, Escape restores. */
export function InlineField({ value, onSave, disabled, className, ...input }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: string; onSave: (value: string) => void; disabled?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => { setDraft(value); }, [value]);
  const commit = () => { if (draft.trim() !== value.trim()) onSave(draft.trim()); };
  return <input {...input} value={draft} disabled={disabled}
    onChange={(event) => setDraft(event.target.value)}
    onBlur={commit}
    onKeyDown={(event) => {
      if (event.key === 'Enter') { event.currentTarget.blur(); }
      if (event.key === 'Escape') { setDraft(value); event.currentTarget.blur(); }
    }}
    className={cn('h-9 w-full min-w-0 rounded-md border border-transparent bg-transparent px-2 text-sm transition-colors hover:border-border focus:border-primary focus:bg-background focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:cursor-default disabled:hover:border-transparent', className)} />;
}

/** Hook: save one changed field of a row. */
export function useRowSaver(targetID: string, type: ReportType) {
  const { updateRow } = usePertaminaMutations(targetID, type);
  return (row: ReportRow, patch: Partial<RowInput>) => updateRow.mutate({ id: row.id, input: { ...rowInput(row), ...patch } }, {
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Perubahan belum tersimpan.'),
  });
}

/** DO/SJ scans of the row's Kab/Kota with what was read from them; "Pakai" adds the number to the row. */
export function DocumentScans({ targetID, row, onUse }: { targetID: string; row: ReportRow; onUse: (number: string) => void }) {
  const scans = useSources(targetID, { regency_id: row.regency_id, group: 'dokumen_pendukung', date: '', page: 1 });
  const items = (scans.data?.data.items ?? []).filter((item) => /(^|-)(DO|LO|SPP|SJ|SURAT-JALAN)-/i.test(item.name));
  const preview = useMediaPreview(items);
  const label = (name: string) => name.replace(/^[A-Z]{3}-/, '').replace(/-\d{8}-\d{6}(\.\w+)?$/, '').replace(/-/g, ' ');
  return <div className="space-y-2">
    {scans.isPending ? <p className="text-xs text-muted-foreground">Memuat scan…</p>
      : !items.length ? <p className="text-xs text-muted-foreground">Belum ada scan DO/SJ untuk Kab/Kota ini. Minta tim lapangan mengunggah di Dokumen Pendukung.</p>
        : <ul className="flex flex-wrap gap-2">{items.map((item) => {
          const used = Boolean(item.doc_number) && row.document_number.includes(item.doc_number!);
          return <li key={item.source_id} className="flex items-center gap-1 rounded-full border bg-background py-0.5 pr-1 pl-3 text-xs">
            <button type="button" onClick={() => preview.open(item)} className="max-w-48 truncate hover:text-primary" title="Lihat scan">{label(item.name)}</button>
            {item.doc_number ? <>
              <span className="text-muted-foreground">· {item.doc_number}{item.doc_date ? ` · ${formatDate(item.doc_date)}` : ''}</span>
              <button type="button" disabled={used} onClick={() => onUse(item.doc_number!)} className="rounded-full bg-primary/10 px-2 py-0.5 font-medium text-primary hover:bg-primary/20 disabled:opacity-50">{used ? 'Dipakai' : 'Pakai'}</button>
            </> : <span className="pr-2 text-muted-foreground">· nomor belum terbaca</span>}
          </li>;
        })}</ul>}
    {preview.element}
  </div>;
}

/** Inline "add row" strip above the table: Kab/Kota + date, the rest is edited in the table. */
export function NewRowStrip({ target, type, dateLabel, onDone }: { target: Target; type: ReportType; dateLabel: string; onDone: () => void }) {
  const { createRow } = usePertaminaMutations(target.id, type);
  const [regency, setRegency] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const regions = (target.regions ?? []).filter((region) => region.sheet_name);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    createRow.mutate({ regency_id: regency, event_date: date, document_number: '', quantity: null, note: '', reporter_name: '' }, {
      onSuccess: () => { toast.success('Baris ditambahkan. Lengkapi langsung di tabel.'); onDone(); },
      onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Baris belum dapat ditambahkan.'),
    });
  };
  return <form onSubmit={submit} className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-primary/40 bg-primary/5 p-2">
    <Plus className="ml-1 size-4 text-primary" aria-hidden="true" />
    <div className="min-w-56 flex-1 sm:flex-none"><SearchableSelect aria-label="Kab/Kota" value={regency} onValueChange={setRegency} placeholder="Pilih Kab/Kota"
      options={regions.map((region) => ({ value: region.regency_id, label: region.sheet_name }))} /></div>
    <input type="date" aria-label={dateLabel} min="2026-01-01" max="2027-12-31" value={date} onChange={(event) => setDate(event.target.value)} className="h-11 rounded-lg border bg-background px-3 text-sm" />
    <Button type="submit" disabled={!regency || !date || createRow.isPending}><Check aria-hidden="true" />{createRow.isPending ? 'Menambah…' : 'Tambah'}</Button>
    <Button type="button" variant="ghost" onClick={onDone} aria-label="Batal"><X aria-hidden="true" /></Button>
  </form>;
}
