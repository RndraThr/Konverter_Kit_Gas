import { CloudUpload, DatabaseZap, FileSpreadsheet } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { DataState } from '../../components/DataState';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../components/ui/alert-dialog';
import { Button } from '../../components/ui/button';
import { ApiError } from '../../lib/api';
import { useCan } from '../../lib/permissions';
import { type RowSort, useJobs, usePertaminaMutations, useRows, useTarget } from './api';
import { JobStatus } from './JobStatus';
import { Panel, Segmented } from './parts';
import { SheetGrid } from './SheetGrid';
import { SuggestionsDialog } from './SuggestionsDialog';
import type { ReportRow, ReportType } from './types';
import { formatDate, jobOpen, reportTypes } from './types';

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
  const [suggesting, setSuggesting] = useState(false);
  const [deleting, setDeleting] = useState<ReportRow | null>(null);
  const [sort, setSort] = useState<RowSort>(savedSort);
  const changeSort = (next: RowSort) => {
    setSort(next);
    try { localStorage.setItem(sortKey, next); } catch { /* the choice just is not remembered */ }
  };
  const syncing = (jobs.data?.data ?? []).some((job) => job.kind === 'sync_sheet' && jobOpen(job));

  if (target.isPending || rows.isPending) return <DataState kind="loading" title="Memuat laporan" description="Membaca baris laporan." />;
  if (target.isError || rows.isError || !target.data) return <DataState kind="error" title="Laporan belum dapat dimuat" description="Periksa koneksi lalu coba lagi." action={{ label: 'Coba lagi', onClick: () => { void target.refetch(); void rows.refetch(); } }} />;
  const data = sortRows(rows.data?.data ?? [], sort);
  const heldRow = (row: ReportRow) => type !== 'pengiriman' && row.sheet_row == null && !row.distribution_done;
  const ready = data.filter((row) => (row.state === 'pending' || row.state === 'error') && !heldRow(row)).length;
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
        <p className="text-sm text-muted-foreground">{data.length} baris · {ready} perlu sinkron · {incomplete} masih ada kekurangan{type === 'pengiriman' ? '' : ` (${data.filter(heldRow).length} ditahan)`}</p>
        <Segmented label="Urutkan" value={sort} onChange={changeSort} options={[{ value: 'date', label: 'Urut tanggal' }, { value: 'regency', label: 'Urut Kab/Kota' }]} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={!canManage} onClick={() => setSuggesting(true)}><DatabaseZap aria-hidden="true" />Ambil dari sistem</Button>
        <Button disabled={!canManage || syncing || sync.isPending || !target.data.data.verified_at} onClick={startSync}><CloudUpload aria-hidden="true" />{syncing ? 'Sinkron berjalan…' : 'Sinkron ke sheet'}</Button>
      </div>
    </div>
    <JobStatus targetID={targetID} kind="sync_sheet" limit={1} />
    <SheetGrid target={target.data.data} type={type} rows={data} canManage={canManage} onDelete={setDeleting} />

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
    description={`1 baris = 1 termin di ${sheet}. Hanya kolom isian yang ditulis; rumus dan kolom abu-abu tidak tersentuh.${type === 'pengiriman' ? '' : ' Baris Kab/Kota yang distribusinya belum selesai ditahan dan baru dikirim setelah selesai.'}`}
    actions={<Segmented label="Jenis laporan" value={type} onChange={setType} options={reportTypes.map((item) => ({ value: item.value, label: item.label }))} />}>
    <RowsTable key={type} targetID={targetID} type={type} />
  </Panel>;
}
