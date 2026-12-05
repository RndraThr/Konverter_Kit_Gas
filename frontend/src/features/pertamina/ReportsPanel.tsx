import { ChevronDown, CircleAlert, CloudUpload, DatabaseZap, ExternalLink, FileSearch, FileSpreadsheet, Folder, ImagePlus, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { DataState } from '../../components/DataState';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../components/ui/alert-dialog';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { ApiError } from '../../lib/api';
import { useCan } from '../../lib/permissions';
import { type RowSort, useJobs, usePertaminaMutations, useRows, useTarget } from './api';
import { JobStatus } from './JobStatus';
import { Panel, Segmented } from './parts';
import { PhotoPickerDialog } from './PhotoPickerDialog';
import { DocumentScans, InlineField, NewRowStrip, useRowSaver } from './InlineEdit';
import { SourceThumb } from './SourceGrid';
import { SuggestionsDialog } from './SuggestionsDialog';
import type { ReportRow, ReportType, RowState } from './types';
import { formatDate, jobOpen, reportTypes, sheetFields } from './types';

const stateBadge: Record<RowState, { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }> = {
  incomplete: { label: 'Tidak bisa disinkron', variant: 'destructive' },
  pending: { label: 'Siap sinkron', variant: 'secondary' },
  synced: { label: 'Tersinkron', variant: 'default' },
  error: { label: 'Gagal', variant: 'destructive' },
};

function PhotoCell({ row, field, link, onPick, canManage }: { row: ReportRow; field: 'photo_1' | 'photo_2'; link: string; onPick: () => void; canManage: boolean }) {
  const photos = row.photos.filter((photo) => photo.field === field);
  return <div className="flex items-center gap-2">
    <button type="button" disabled={!canManage} onClick={onPick} className="flex items-center gap-1 rounded-md border border-dashed p-1 hover:bg-muted disabled:cursor-default" aria-label={`Pilih ${field === 'photo_1' ? sheetFields[row.report_type].photo1 : sheetFields[row.report_type].photo2}`}>
      {photos.length ? photos.slice(0, 2).map((photo) => <span key={photo.id} className="block size-9 overflow-hidden rounded" title={photo.filename}>{photo.source_type === 'konkit_folder'
        ? <span className="grid size-full place-items-center bg-primary/10 text-primary"><Folder className="size-4" aria-hidden="true" /></span>
        : <SourceThumb item={photo} />}</span>)
        : <ImagePlus className="m-2 size-4 text-muted-foreground" aria-hidden="true" />}
      {photos.length > 2 ? <span className="px-1 text-xs text-muted-foreground">+{photos.length - 2}</span> : null}
    </button>
    {link ? <a href={link} target="_blank" rel="noreferrer" className="text-primary" aria-label="Buka di Drive"><ExternalLink className="size-3.5" aria-hidden="true" /></a> : null}
  </div>;
}

const sortKey = 'konkit.pertamina.sort';

function savedSort(): RowSort {
  try {
    return localStorage.getItem(sortKey) === 'regency' ? 'regency' : 'date';
  } catch {
    return 'date';
  }
}

function sortRows(rows: ReportRow[], sort: RowSort) {
  const name = (row: ReportRow) => row.sheet_name || row.regency_name;
  return [...rows].sort((a, b) => sort === 'regency'
    ? name(a).localeCompare(name(b)) || a.event_date.localeCompare(b.event_date)
    : a.event_date.localeCompare(b.event_date) || name(a).localeCompare(name(b)));
}

function RowsTable({ targetID, type }: { targetID: string; type: ReportType }) {
  const canManage = useCan('pertamina.manage');
  const target = useTarget(targetID);
  const rows = useRows(targetID, type);
  const jobs = useJobs(targetID);
  const { deleteRow, sync } = usePertaminaMutations(targetID, type);
  const [adding, setAdding] = useState(false);
  const [scansOpen, setScansOpen] = useState<string | null>(null);
  const save = useRowSaver(targetID, type);
  const [picking, setPicking] = useState<{ row: ReportRow; field: 'photo_1' | 'photo_2' } | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [deleting, setDeleting] = useState<ReportRow | null>(null);
  const [sort, setSort] = useState<RowSort>(savedSort);
  const changeSort = (next: RowSort) => {
    setSort(next);
    try { localStorage.setItem(sortKey, next); } catch { /* the choice just is not remembered */ }
  };
  const fields = sheetFields[type];
  const syncing = (jobs.data?.data ?? []).some((job) => job.kind === 'sync_sheet' && jobOpen(job));

  if (target.isPending || rows.isPending) return <DataState kind="loading" title="Memuat laporan" description="Membaca baris laporan." />;
  if (target.isError || rows.isError || !target.data) return <DataState kind="error" title="Laporan belum dapat dimuat" description="Periksa koneksi lalu coba lagi." action={{ label: 'Coba lagi', onClick: () => { void target.refetch(); void rows.refetch(); } }} />;
  const data = sortRows(rows.data?.data ?? [], sort);
  const ready = data.filter((row) => row.state === 'pending' || row.state === 'error').length;
  const incomplete = data.filter((row) => row.problems.length > 0).length;

  const startSync = () => sync.mutate({ types: [type], sort }, {
    onSuccess: () => toast.success('Sinkron dimulai. Progres tampil di bawah.'),
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Sinkron belum dapat dimulai.'),
  });
  const remove = (keepSheet: boolean) => {
    if (!deleting) return;
    deleteRow.mutate({ id: deleting.id, keepSheet }, {
      onSuccess: () => { toast.success(keepSheet || deleting.sheet_row == null ? 'Baris dihapus.' : 'Baris dihapus dan dikosongkan di sheet.'); setDeleting(null); },
      onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Baris belum dapat dihapus.'),
    });
  };

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-muted-foreground">{data.length} baris · {ready} perlu sinkron · {incomplete} masih ada kekurangan</p>
        <Segmented label="Urutkan" value={sort} onChange={changeSort} options={[{ value: 'date', label: 'Urut tanggal' }, { value: 'regency', label: 'Urut Kab/Kota' }]} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={!canManage} onClick={() => setSuggesting(true)}><DatabaseZap aria-hidden="true" />Ambil dari sistem</Button>
        <Button variant="outline" disabled={!canManage} onClick={() => setAdding(true)}><Plus aria-hidden="true" />Tambah baris</Button>
        <Button disabled={!canManage || syncing || sync.isPending || !target.data.data.verified_at} onClick={startSync}><CloudUpload aria-hidden="true" />{syncing ? 'Sinkron berjalan…' : 'Sinkron ke sheet'}</Button>
      </div>
    </div>
    <JobStatus targetID={targetID} kind="sync_sheet" limit={1} />
    {adding ? <NewRowStrip target={target.data.data} type={type} dateLabel={fields.date} onDone={() => setAdding(false)} /> : null}
    {data.length ? <p className="text-xs text-muted-foreground">Klik isian di tabel untuk mengubah langsung; tersimpan saat pindah kolom atau tekan Enter.</p> : null}
    {!data.length ? <DataState kind="empty" title="Belum ada baris" description="Klik Ambil dari sistem untuk mengisi dari data Konkit, atau Tambah baris untuk mengisi manual." />
      : <div className="overflow-x-auto rounded-xl border bg-background">
        <Table>
          <TableHeader><TableRow>
            <TableHead className="min-w-44">Kab/Kota · catatan</TableHead><TableHead className="w-40">{fields.date}</TableHead>{fields.document ? <TableHead className="min-w-56">{fields.document}</TableHead> : null}
            <TableHead className="w-28">{fields.quantity}</TableHead><TableHead className="min-w-36">Pelapor</TableHead><TableHead>{fields.photo1}</TableHead><TableHead>{fields.photo2}</TableHead>
            <TableHead>Status</TableHead><TableHead><span className="sr-only">Aksi</span></TableHead>
          </TableRow></TableHeader>
          <TableBody>{data.map((row) => {
            const badge = stateBadge[row.state];
            return [<TableRow key={row.id} className="align-top">
              <TableCell><p className="px-2 font-medium">{row.sheet_name || row.regency_name}</p>
                <InlineField aria-label="Catatan" placeholder="Catatan…" value={row.note} disabled={!canManage} maxLength={500} className="text-xs text-muted-foreground" onSave={(note) => save(row, { note })} /></TableCell>
              <TableCell><InlineField aria-label={fields.date} type="date" min="2026-01-01" max="2027-12-31" value={row.event_date} disabled={!canManage} onSave={(event_date) => { if (event_date) save(row, { event_date }); }} /></TableCell>
              {fields.document ? <TableCell>
                <div className="flex items-center gap-1">
                  <InlineField aria-label={fields.document} placeholder="Belum diisi" value={row.document_number} disabled={!canManage} maxLength={300} className="text-xs" onSave={(document_number) => save(row, { document_number })} />
                  {type === 'pengiriman' ? <Button size="icon-sm" variant="ghost" aria-expanded={scansOpen === row.id} aria-label="Lihat scan DO/SJ" title="Lihat scan DO/SJ dan nomor yang terbaca" onClick={() => setScansOpen(scansOpen === row.id ? null : row.id)}>
                    {scansOpen === row.id ? <ChevronDown aria-hidden="true" /> : <FileSearch aria-hidden="true" />}</Button> : null}
                </div>
              </TableCell> : null}
              <TableCell><InlineField aria-label={fields.quantity} type="number" inputMode="numeric" min={1} max={100000} placeholder="—" className="text-right tabular-nums" value={row.quantity == null ? '' : String(row.quantity)} disabled={!canManage}
                onSave={(value) => save(row, { quantity: value === '' ? null : Math.trunc(Number(value)) })} /></TableCell>
              <TableCell><InlineField aria-label="Nama pelapor" placeholder="Pelapor" value={row.reporter_name} disabled={!canManage} maxLength={120} onSave={(reporter_name) => save(row, { reporter_name })} /></TableCell>
              <TableCell><PhotoCell row={row} field="photo_1" link={row.photo_1_link} canManage={canManage} onPick={() => setPicking({ row, field: 'photo_1' })} /></TableCell>
              <TableCell><PhotoCell row={row} field="photo_2" link={row.photo_2_link} canManage={canManage} onPick={() => setPicking({ row, field: 'photo_2' })} /></TableCell>
              <TableCell className="min-w-40 space-y-1">
                <Badge variant={badge.variant}>{badge.label}</Badge>
                {row.sheet_row ? <p className="text-xs text-muted-foreground">Baris sheet {row.sheet_row}</p> : null}
                {row.sheet_check && row.state === 'synced' ? <p className={row.sheet_check === 'Lengkap' ? 'text-xs text-primary' : 'text-xs text-destructive'}>Sheet: {row.sheet_check}</p> : null}
                {row.problems.length ? <ul className="list-disc pl-4 text-xs text-amber-700 dark:text-amber-400">{row.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul> : null}
                {row.last_error ? <p className="flex gap-1 text-xs text-destructive"><CircleAlert className="mt-0.5 size-3 shrink-0" aria-hidden="true" />{row.last_error}</p> : null}
              </TableCell>
              <TableCell>
                <Button size="icon" variant="ghost" disabled={!canManage} aria-label="Hapus baris" onClick={() => setDeleting(row)}><Trash2 aria-hidden="true" /></Button>
              </TableCell>
            </TableRow>, scansOpen === row.id ? <TableRow key={`${row.id}-scans`} className="bg-muted/30 hover:bg-muted/30">
              <TableCell colSpan={fields.document ? 9 : 8}>
                <DocumentScans targetID={targetID} row={row} onUse={(number) => save(row, { document_number: row.document_number ? `${row.document_number}; ${number}` : number })} />
              </TableCell>
            </TableRow> : null];
          })}</TableBody>
        </Table>
      </div>}

    {picking ? <PhotoPickerDialog row={data.find((row) => row.id === picking.row.id) ?? picking.row} field={picking.field} onClose={() => setPicking(null)} /> : null}
    {suggesting ? <SuggestionsDialog targetID={targetID} type={type} onClose={() => setSuggesting(false)} /> : null}
    <AlertDialog open={Boolean(deleting)} onOpenChange={(open) => { if (!open) setDeleting(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Hapus baris {deleting ? `${deleting.sheet_name || deleting.regency_name} ${formatDate(deleting.event_date)}` : ''}?</AlertDialogTitle>
          <AlertDialogDescription>{deleting?.sheet_row != null
            ? `Baris ini sudah ada di sheet (baris ${deleting.sheet_row}). Kolom isian baris itu akan dikosongkan di sheet; rumus tidak tersentuh.`
            : 'Baris ini belum pernah ditulis ke sheet.'}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleteRow.isPending}>Batal</AlertDialogCancel>
          {deleting?.sheet_row != null ? <Button variant="outline" disabled={deleteRow.isPending} onClick={() => remove(true)}>Hapus di Konkit saja</Button> : null}
          <AlertDialogAction disabled={deleteRow.isPending} onClick={() => remove(false)}>{deleteRow.isPending ? 'Menghapus…' : 'Hapus'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}

export function ReportsPanel({ targetID }: { targetID: string }) {
  const [type, setType] = useState<ReportType>('pengiriman');
  const sheet = reportTypes.find((item) => item.value === type)?.sheet;
  return <Panel labelledBy="pertamina-reports-title" icon={<FileSpreadsheet />} title="Laporan ke sheet Pertamina"
    description={`1 baris = 1 termin di ${sheet}. Hanya kolom isian yang ditulis; rumus dan kolom abu-abu tidak tersentuh.`}
    actions={<Segmented label="Jenis laporan" value={type} onChange={setType} options={reportTypes.map((item) => ({ value: item.value, label: item.label }))} />}>
    <RowsTable key={type} targetID={targetID} type={type} />
  </Panel>;
}
