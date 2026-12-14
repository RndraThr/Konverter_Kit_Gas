import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download, Eye, FileStack, FileUp, Printer, ScanLine, Trash2 } from 'lucide-react';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { DataState } from '@/components/DataState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { apiBlobRequest, ApiError, apiRequest } from '@/lib/api';
import { useCan } from '@/lib/permissions';
import { uploadRequest } from '@/lib/upload';
import { datedByDistribution, MoveDateButton, moveFinal } from './MoveDateButton';
import { ALL_DATES, fullScanBusy, fullScanDocuments, fullScanKey, fullScanPath, type FullScanStatus } from './fullScan';

type DataResponse<T> = { data: T };

// The camera scanner loads OpenCV.js: only when a scan opens.
const DocumentScanner = lazy(() => import('../activities/DocumentScanner'));
const PdfCanvasPreview = lazy(() => import('./PdfCanvasPreview'));

/** A large PDF goes up for minutes, and the server checks and stores it before answering. */
const UPLOAD_ANSWER_MS = 30 * 60_000;

export function useFullScanStatus(scheduleID: string, document: string, date: string) {
  return useQuery({
    queryKey: fullScanKey(scheduleID, document, date),
    queryFn: () => apiRequest<DataResponse<FullScanStatus>>(fullScanPath(scheduleID, document, date)),
    enabled: scheduleID !== '' && date !== '' && fullScanDocuments.has(document.split('@')[0]),
    // While the server splits an upload, its progress is shown.
    refetchInterval: (query) => (fullScanBusy(query.state.data?.data) ? 3000 : false),
  });
}

/** onMoved: the BA was moved to another date (the panel can follow it). */
type Props = { scheduleID: string; document: string; date: string; label: string; onMoved?: (to: string) => void };

/**
 * Kartu "Pindai lengkap" sebuah BA, seperti kartu arsip Training: BA lengkap
 * dicetak, ditandatangani dan diparaf di kertas, lalu semua halamannya
 * dipindai dengan kamera atau PDF hasil pindai diunggah. Selama ada
 * pindaian, pindaian itulah preview dan PDF final BA; hapus pindaian untuk
 * kembali ke BA buatan sistem (digital atau tanda tangan basah).
 *
 * PDF besar (BA Perorangan ratusan halaman) diunggah apa adanya, tanpa
 * dikompres, lalu server memecahnya per tanggal dan per halaman di latar
 * belakang; pindaian dilihat halaman demi halaman.
 */
export function FullScanCard({ scheduleID, document, date, label, onMoved }: Props) {
  const canManage = useCan('bast.manage');
  const queryClient = useQueryClient();
  const inputID = useId();
  const allInputID = useId();
  const [printing, setPrinting] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const status = useFullScanStatus(scheduleID, document, date);

  const refresh = () => queryClient.invalidateQueries({ predicate: (query) => ['preview', 'overview', 'signatures'].some((key) => query.queryKey.includes(key)) });
  const upload = useMutation({
    mutationFn: ({ form, allDates }: { form: FormData; allDates: boolean }) => {
      setSent(0);
      const path = allDates ? `${fullScanPath(scheduleID, document, ALL_DATES, 'scan')}&status_date=${encodeURIComponent(date)}` : fullScanPath(scheduleID, document, date, 'scan');
      return uploadRequest<DataResponse<FullScanStatus>>(path, form, { method: 'PUT', onProgress: setSent, answerMs: UPLOAD_ANSWER_MS });
    },
    onSuccess: (response) => {
      refresh();
      toast.success(fullScanBusy(response?.data)
        ? `Pindaian ${label} terunggah. Server sedang memecahnya per halaman; hasilnya muncul sendiri.`
        : `Pindaian ${label} tersimpan dan menjadi PDF final.`);
    },
    onError: (error) => toast.error(errorMessage(error)),
    onSettled: () => setSent(null),
  });
  const remove = useMutation({
    mutationFn: () => apiRequest(fullScanPath(scheduleID, document, date, 'scan'), { method: 'DELETE' }),
    onSuccess: () => { refresh(); toast.success('Pindaian dihapus.'); },
    onError: (error) => toast.error(errorMessage(error)),
  });

  // Splitting just finished: the BA preview now comes from the scan.
  const busyNow = fullScanBusy(status.data?.data);
  const wasBusy = useRef(busyNow);
  useEffect(() => {
    if (wasBusy.current && !busyNow) void queryClient.invalidateQueries({ predicate: (query) => ['preview', 'overview'].some((key) => query.queryKey.includes(key)) });
    wasBusy.current = busyNow;
  }, [busyNow, queryClient]);

  const data = status.data?.data;
  if (!data?.supported) return null;

  // Tab dibuka lebih dulu (masih dalam klik pengguna) agar tidak diblokir
  // pemblokir pop-up, lalu diarahkan ke PDF setelah selesai dibuat.
  const openPDF = async (suffix: string) => {
    const tab = window.open('', '_blank');
    setPrinting(suffix === 'print');
    try {
      const blob = await apiBlobRequest(fullScanPath(scheduleID, document, date, suffix));
      const url = URL.createObjectURL(blob);
      if (tab) tab.location.href = url;
      else window.location.assign(url);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      tab?.close();
      toast.error(errorMessage(error));
    } finally {
      setPrinting(false);
    }
  };
  const uploadPDF = (file: File, allDates = false) => {
    const form = new FormData();
    form.append('file', file, file.name);
    upload.mutate({ form, allDates });
  };

  const scan = data.scan;
  const processing = data.processing;
  const busy = upload.isPending || remove.isPending || busyNow;
  const pages = data.page_count ?? 0;
  const pickFile = (id: string, allDates: boolean) => (
    <input id={id} type="file" accept="application/pdf" className="sr-only" disabled={busy} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) uploadPDF(file, allDates); }} />
  );
  return <>
    <Card>
      <CardHeader className="border-b">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-base"><ScanLine className="size-4 text-primary" aria-hidden="true" />Pindai lengkap</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">Untuk BA yang ditandatangani dan diparaf di kertas: cetak, lalu pindai semua {pages > 0 ? `${pages} ` : ''}halamannya atau unggah PDF-nya (hingga 500 MB, tanpa dikompres). Setelah pindaian selesai diproses, {label} otomatis difinalisasi dengan pindaian itu.</p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
              {/* A scanned or final BA (also a final without scan) moves to the date on its paper. */}
              {(scan || data.final) && !datedByDistribution.has(document.split('@')[0]) && <MoveDateButton date={date} label={label} onMoved={onMoved} move={moveFinal(scheduleID, document, date)} />}
              <Button variant="outline" disabled={printing} onClick={() => void openPDF('print')}><Printer aria-hidden="true" />{printing ? 'Menyiapkan...' : 'Cetak untuk TTD basah'}</Button>
              {canManage && <>
                {pickFile(inputID, false)}
                <Button variant="outline" disabled={busy} nativeButton={false} render={<label htmlFor={inputID} />}><FileUp aria-hidden="true" />Unggah PDF</Button>
                {data.multi_date && <>
                  {pickFile(allInputID, true)}
                  <Button variant="outline" disabled={busy} nativeButton={false} render={<label htmlFor={allInputID} />}><FileStack aria-hidden="true" />Unggah PDF semua tanggal</Button>
                </>}
                <Button disabled={busy} onClick={() => setScanning(true)}><ScanLine aria-hidden="true" />{scan ? 'Pindai ulang' : 'Pindai'}</Button>
              </>}
          </div>
        </div>
      </CardHeader>
      <CardContent className="grid gap-3 pt-5">
        {sent !== null && <ProgressRow label={sent < 100 ? `Mengunggah PDF... ${sent}%` : 'Terunggah, server memeriksa jumlah halaman dan menyimpannya...'} value={sent} />}
        {processing && fullScanBusy(data) && <ProgressRow
          label={`Server memecah pindaian per halaman: ${processing.pages_done} dari ${processing.total_pages} halaman${processing.dates.length > 1 ? ` · ${processing.dates.length} tanggal` : ''}. Halaman ini boleh ditutup.`}
          value={processing.total_pages > 0 ? Math.round((processing.pages_done / processing.total_pages) * 100) : 0}
        />}
        {processing?.status === 'failed' && <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">Pindaian gagal diproses: {processing.error || 'coba unggah ulang.'}</p>}
        {data.multi_date && canManage && !scan && !busyNow && <p className="text-xs text-muted-foreground">Punya satu PDF berisi BA semua tanggal (urut seperti dicetak)? Pakai <strong>Unggah PDF semua tanggal</strong>: server membaginya ke setiap tanggal dan setiap penerima.</p>}
        {!scan
          ? !busyNow && <DataState kind="empty" title="Belum ada pindaian" description={`Tanpa pindaian, PDF final ${label} dibuat sistem: tanda tangan digital, atau halaman tanda tangan basah bila dipilih di Penandatangan.`} />
          : <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
            <div className="min-w-0">
              <span className="flex flex-wrap items-center gap-2">
                <strong className="text-sm">Pindaian {label}</strong>
                {scan.valid ? <Badge className="bg-emerald-600 text-white">Dipakai sebagai PDF final</Badge> : <Badge variant="destructive">Perlu dipindai ulang</Badge>}
              </span>
              <span className="text-xs text-muted-foreground">{scan.page_count} halaman{scan.byte_size ? ` · ${formatSize(scan.byte_size)}` : ''} · {new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(scan.uploaded_at))}{data.code ? ` · Kode ${data.code}` : ''}</span>
              {!scan.valid && <span className="block text-xs text-destructive">Isi {label} berubah setelah dipindai. Cetak ulang dan pindai lagi, atau hapus pindaian agar BA dibuat sistem.</span>}
            </div>
            <div className="flex flex-wrap justify-end gap-1">
              <Button variant="ghost" size="sm" onClick={() => setViewing(true)}><Eye aria-hidden="true" />Lihat</Button>
              <Button variant="ghost" size="sm" onClick={() => void openPDF('scan')}><Download aria-hidden="true" />PDF utuh</Button>
              {canManage && <Button variant="ghost" size="icon-sm" aria-label={`Hapus pindaian ${label}`} disabled={busy} onClick={() => remove.mutate()}><Trash2 /></Button>}
            </div>
          </div>}
      </CardContent>
    </Card>
    {viewing && scan && <ScanPagesDialog scheduleID={scheduleID} document={document} date={date} label={label} pageCount={scan.page_count} onClose={() => setViewing(false)} />}
    {scanning && <Suspense fallback={null}>
      <DocumentScanner
        title={`Pindai ${label}`}
        description={`Pindai semua ${pages > 0 ? `${pages} ` : ''}halaman ${label} yang sudah ditandatangani, berurutan.`}
        onSubmit={async (blobs) => {
          const form = new FormData();
          blobs.forEach((blob, index) => form.append('page', blob, `page-${index + 1}.jpg`));
          await upload.mutateAsync({ form, allDates: false });
          setScanning(false);
        }}
        onClose={() => setScanning(false)}
      />
    </Suspense>}
  </>;
}

function ProgressRow({ label, value }: { label: string; value: number }) {
  return <div className="grid gap-1.5 rounded-lg border p-3">
    <span className="text-sm">{label}</span>
    <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
      <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${value}%` }} />
    </div>
  </div>;
}

type PagesProps = {
  scheduleID: string; document: string; date: string; label: string; pageCount: number; onClose: () => void;
  /** Halaman satu penerima saja (BA Perorangan): firstPage..lastPage. Bawaan semua halaman. */
  firstPage?: number; lastPage?: number; startPage?: number;
};

/** Pindaian dilihat satu halaman sekali muat: PDF ratusan halaman tidak diunduh utuh. Halaman berikutnya dimuat lebih dulu di latar. */
export function ScanPagesDialog({ scheduleID, document, date, label, pageCount, onClose, firstPage = 1, lastPage = pageCount, startPage }: PagesProps) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(startPage ?? firstPage);
  const pageQuery = (n: number) => ({
    queryKey: ['bast', 'full-scan', 'page', scheduleID, document, date, n],
    queryFn: () => apiBlobRequest(`${fullScanPath(scheduleID, document, date, 'page')}&page=${n}`),
    staleTime: 5 * 60_000,
  });
  const blob = useQuery(pageQuery(page));
  useEffect(() => {
    if (blob.data && page < lastPage) void queryClient.prefetchQuery(pageQuery(page + 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- prefetch follows the page shown
  }, [blob.data, page, lastPage]);
  const go = (next: number) => setPage(Math.min(lastPage, Math.max(firstPage, next)));
  const total = lastPage - firstPage + 1;
  // The dialog is modal: ← → turn its pages wherever the pointer is.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const turn = { ArrowRight: 1, PageDown: 1, ArrowLeft: -1, PageUp: -1 }[event.key];
      if (event.key === 'Home') setPage(firstPage);
      else if (event.key === 'End') setPage(lastPage);
      else if (turn) setPage((value) => Math.min(lastPage, Math.max(firstPage, value + turn)));
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [firstPage, lastPage]);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-3xl" aria-label={`Pindaian ${label}`}>
      <DialogHeader><DialogTitle>Pindaian {label}</DialogTitle></DialogHeader>
      <div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="sm" disabled={page <= firstPage} onClick={() => go(page - 1)}><ChevronLeft aria-hidden="true" />Sebelumnya</Button>
        <span className="text-sm tabular-nums" aria-live="polite">Halaman {page - firstPage + 1} dari {total}{total !== pageCount ? ` · hal. ${page} pindaian` : ''}</span>
        <Button variant="outline" size="sm" disabled={page >= lastPage} onClick={() => go(page + 1)}>Berikutnya<ChevronRight aria-hidden="true" /></Button>
      </div>
      {blob.isError
        ? <DataState kind="error" title="Halaman belum dapat dimuat" description={errorMessage(blob.error)} />
        : !blob.data
          ? <div className="grid h-[60vh] place-items-center text-sm text-muted-foreground">Memuat halaman {page}...</div>
          : <Suspense fallback={null}><PdfCanvasPreview blob={blob.data} label={`Pindaian ${label} halaman ${page}`} fit="contain" className="grid h-[65vh] overflow-hidden rounded-lg border bg-muted/30 p-2" /></Suspense>}
    </DialogContent>
  </Dialog>;
}

function formatSize(bytes: number) {
  return bytes >= 1 << 20 ? `${(bytes / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function errorMessage(error: unknown) {
  return error instanceof ApiError || error instanceof Error ? error.message : 'Permintaan belum dapat diproses.';
}
