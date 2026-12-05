import { FormEvent, useState } from 'react';
import { toast } from 'sonner';
import { FormField } from '../../components/FormField';
import { SearchableSelect } from '../../components/SearchableSelect';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import { Label } from '../../components/ui/label';
import { ApiError } from '../../lib/api';
import { usePertaminaMutations, useSources } from './api';
import type { ReportRow, ReportType, RowInput, Target } from './types';
import { reportTypes, sheetFields } from './types';

/** The Kab/Kota's DO/SJ scans, to read the number while filling the row. */
function DocumentScans({ targetID, regencyID }: { targetID: string; regencyID: string }) {
  const scans = useSources(targetID, { regency_id: regencyID, group: 'dokumen_pendukung', date: '', page: 1 }, Boolean(regencyID));
  const items = (scans.data?.data.items ?? []).filter((item) => /-(DO|LO|SPP|SJ)-/i.test(item.name) || /surat jalan/i.test(item.name));
  if (!regencyID) return null;
  return <div className="space-y-2 rounded-xl border bg-muted/30 p-3 sm:col-span-2">
    <p className="text-sm font-semibold">Scan DO / SJ Kab/Kota ini</p>
    {scans.isPending ? <p className="text-xs text-muted-foreground">Memuat…</p>
      : !items.length ? <p className="text-xs text-muted-foreground">Belum ada scan DO/SJ di Dokumen Pendukung. Minta tim lapangan mengunggahnya.</p>
        : <ul className="flex flex-wrap gap-2">{items.map((item) => <li key={item.source_id}>
          <a href={item.content_url} target="_blank" rel="noreferrer" className="inline-flex max-w-64 items-center gap-1.5 rounded-full border bg-background px-3 py-1 text-xs hover:border-primary/50 hover:text-primary">
            <span className="truncate">{item.name.replace(/^[A-Z]{3}-/, '').replace(/-\d{8}-\d{6}(\.\w+)?$/, '').replace(/-/g, ' ')}</span>
          </a>
        </li>)}</ul>}
    <p className="text-xs text-muted-foreground">Klik untuk membuka scan, lalu salin nomor SJ/DO ke kolom di atas.</p>
  </div>;
}

export function RowDialog({ target, type, row, onClose }: { target: Target; type: ReportType; row?: ReportRow; onClose: () => void }) {
  const fields = sheetFields[type];
  const { createRow, updateRow } = usePertaminaMutations(target.id, type);
  const [input, setInput] = useState<RowInput>({
    regency_id: row?.regency_id ?? '',
    event_date: row?.event_date ?? new Date().toISOString().slice(0, 10),
    document_number: row?.document_number ?? '',
    quantity: row?.quantity ?? null,
    note: row?.note ?? '',
    reporter_name: row?.reporter_name ?? target.default_reporter_name,
  });
  const [error, setError] = useState('');
  const [reporterTouched, setReporterTouched] = useState(Boolean(row));
  const regions = (target.regions ?? []).filter((region) => region.sheet_name || region.regency_id === row?.regency_id);
  const pending = createRow.isPending || updateRow.isPending;
  const set = (patch: Partial<RowInput>) => setInput((current) => ({ ...current, ...patch }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    const options = {
      onSuccess: () => { toast.success(row ? 'Baris diperbarui.' : 'Baris ditambahkan. Pilih fotonya agar bisa disinkron.'); onClose(); },
      onError: (failure: Error) => setError(failure instanceof ApiError ? failure.message : 'Baris belum tersimpan.'),
    };
    if (row) updateRow.mutate({ id: row.id, input }, options);
    else createRow.mutate(input, options);
  };

  const label = reportTypes.find((item) => item.value === type)?.label;
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-2xl" aria-label={row ? 'Ubah baris' : 'Tambah baris'}>
      <DialogHeader>
        <DialogTitle>{row ? 'Ubah baris' : 'Tambah baris'} · {label}</DialogTitle>
        <DialogDescription>1 baris = 1 termin di sheet. Termin dihitung otomatis oleh sheet berdasarkan urutan baris Kab/Kota.</DialogDescription>
      </DialogHeader>
      <form className="grid items-start gap-4 sm:grid-cols-2" onSubmit={submit}>
        <div className="grid gap-2 sm:col-span-2">
          <Label id="row-regency-label">Kab/Kota</Label>
          <SearchableSelect aria-labelledby="row-regency-label" value={input.regency_id} onValueChange={(value) => set({
            regency_id: value,
            ...(reporterTouched ? {} : { reporter_name: regions.find((region) => region.regency_id === value)?.leader_name || target.default_reporter_name }),
          })}
            options={regions.map((region) => ({ value: region.regency_id, label: region.sheet_name || region.regency_name }))} placeholder="Pilih Kab/Kota" />
        </div>
        <FormField label={fields.date} name="event_date" type="date" min="2026-01-01" max="2027-12-31" value={input.event_date} onChange={(event) => set({ event_date: event.target.value })} required />
        {fields.document ? <FormField label={fields.document} name="document_number" value={input.document_number} maxLength={120} onChange={(event) => set({ document_number: event.target.value })} /> : null}
        {type === 'pengiriman' ? <DocumentScans targetID={target.id} regencyID={input.regency_id} /> : null}
        <FormField label={fields.quantity} name="quantity" type="number" inputMode="numeric" min={1} max={100000} value={input.quantity ?? ''}
          onChange={(event) => set({ quantity: event.target.value === '' ? null : Math.trunc(Number(event.target.value)) })} />
        <FormField label="Nama pelapor" name="reporter_name" value={input.reporter_name} maxLength={120} hint="Otomatis leader Kab/Kota (Monitoring > Jadwal > Pemeriksa)." onChange={(event) => { setReporterTouched(true); set({ reporter_name: event.target.value }); }} />
        <div className="grid gap-2 sm:col-span-2">
          <Label htmlFor="row-note">Catatan tambahan</Label>
          <textarea id="row-note" className="min-h-20 rounded-md border bg-background px-3 py-2 text-sm" maxLength={500} value={input.note} onChange={(event) => set({ note: event.target.value })} />
        </div>
        {error ? <p className="text-sm text-destructive sm:col-span-2" role="alert">{error}</p> : null}
        <DialogFooter className="sm:col-span-2">
          <Button type="button" variant="outline" onClick={onClose}>Batal</Button>
          <Button type="submit" disabled={pending || !input.regency_id || !input.event_date}>{pending ? 'Menyimpan…' : 'Simpan'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
