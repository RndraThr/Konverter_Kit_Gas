import { useQuery } from '@tanstack/react-query';
import { BookOpen, ExternalLink, FileStack, Printer, Stamp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { DataState } from '@/components/DataState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { apiBlobRequest, ApiError, apiRequest } from '@/lib/api';
import { useCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';

type DataResponse<T> = { data: T };
export type PrintPlan = { regency_name: string; days: { date: string; items: { label: string; files: number }[] }[] };
type PrintJob = { id: string; status: 'running' | 'done' | 'failed'; done: number; total: number; error?: string; filename: string };

const ALL = 'all';
/** What is printed: everything, the covers alone (on coloured paper), the BA alone, or the kabupaten cover. */
type Part = 'full' | 'covers' | 'content' | 'regency';
const parts: { value: Exclude<Part, 'regency'>; label: string; hint: string; icon: typeof Printer }[] = [
  { value: 'full', label: 'Lengkap', hint: 'Cover + isi BA', icon: BookOpen },
  { value: 'covers', label: 'Cover saja', hint: 'Untuk kertas berwarna', icon: Stamp },
  { value: 'content', label: 'Isi saja', hint: 'BA tanpa cover', icon: FileStack },
];
const formatDate = (value: string) => new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** Button for the kabupaten header (compact: icon only, for a table row): opens the print dialog. */
export function PrintBookButton({ scheduleID, regencyName, compact = false }: { scheduleID: string; regencyName: string; compact?: boolean }) {
  const canView = useCan('bast.view');
  const [open, setOpen] = useState(false);
  if (!canView || scheduleID === '') return null;
  return <>
    {compact
      ? <button type="button" aria-label={`Cetak final ${regencyName}`} title={`Cetak final ${regencyName}`} onClick={() => setOpen(true)}
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-orange-300 bg-orange-50 px-2.5 text-xs font-semibold text-orange-700 shadow-sm transition hover:border-orange-400 hover:bg-orange-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 dark:border-orange-800 dark:bg-orange-950/40 dark:text-orange-300">
        <Printer className="size-3.5" aria-hidden="true" />Cetak
      </button>
      : <button type="button" onClick={() => setOpen(true)}
        className="group inline-flex h-9 shrink-0 items-center gap-2 rounded-full bg-gradient-to-r from-[#16305c] to-[#24497f] py-1 pr-4 pl-1 text-sm font-semibold text-white shadow-md shadow-[#16305c]/25 transition hover:shadow-lg hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#16305c]">
        <span className="grid size-7 place-items-center rounded-full bg-orange-500 transition group-hover:scale-105"><Printer className="size-4" aria-hidden="true" /></span>Cetak final
      </button>}
    {open && <PrintBookDialog scheduleID={scheduleID} regencyName={regencyName} onClose={() => setOpen(false)} />}
  </>;
}

/**
 * Cetak final per kabupaten: per date (or all dates) one PDF with a cover
 * per date and per BA, in the print order. The server makes the PDF (scans
 * shrunk), then the browser print dialog opens on it.
 */
export function PrintBookDialog({ scheduleID, regencyName, onClose }: { scheduleID: string; regencyName: string; onClose: () => void }) {
  const plan = useQuery({
    queryKey: ['bast', 'print', 'plan', scheduleID],
    queryFn: () => apiRequest<DataResponse<PrintPlan>>(`/api/v1/bast/print/plan?schedule_id=${encodeURIComponent(scheduleID)}`),
  });
  const [part, setPart] = useState<Exclude<Part, 'regency'>>('full');
  const [making, setMaking] = useState<{ date: string; part: Part; done: number; total: number } | null>(null);
  const [ready, setReady] = useState<{ date: string; part: Part; url: string; filename: string } | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => () => { if (ready) URL.revokeObjectURL(ready.url); }, [ready]);

  const print = async (date: string, what: Part = part) => {
    if (making) return;
    setReady(null);
    setMaking({ date, part: what, done: 0, total: 0 });
    try {
      let job = (await apiRequest<DataResponse<PrintJob>>(`/api/v1/bast/print?schedule_id=${encodeURIComponent(scheduleID)}&date=${date}&part=${what}`, { method: 'POST' })).data;
      while (job.status === 'running' && alive.current) {
        setMaking({ date, part: what, done: job.done, total: job.total });
        await wait(1500);
        job = (await apiRequest<DataResponse<PrintJob>>(`/api/v1/bast/print/${job.id}`)).data;
      }
      if (!alive.current) return;
      if (job.status === 'failed') throw new Error(job.error || 'PDF cetak gagal dibuat.');
      const blob = await apiBlobRequest(`/api/v1/bast/print/${job.id}/file`);
      if (!alive.current) return;
      const url = URL.createObjectURL(blob);
      setReady({ date, part: what, url, filename: job.filename });
    } catch (error) {
      toast.error(error instanceof ApiError || error instanceof Error ? error.message : 'PDF cetak gagal dibuat.');
    } finally {
      if (alive.current) setMaking(null);
    }
  };

  // The PDF loads in a hidden frame; once loaded the print dialog opens.
  const openPrint = () => {
    try {
      frame.current?.contentWindow?.focus();
      frame.current?.contentWindow?.print();
    } catch {
      if (ready) window.open(ready.url, '_blank');
    }
  };

  const days = plan.data?.data.days ?? [];
  const what = (value: Part) => ({ full: '', covers: 'cover ', content: 'isi ', regency: '' })[value];
  const dateLabel = (date: string, value: Part) => (value === 'regency' ? 'cover kabupaten' : `${what(value)}${date === ALL ? 'semua tanggal' : formatDate(date)}`);
  const current = parts.find((item) => item.value === part)!;
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Cetak final {regencyName}</DialogTitle>
        <DialogDescription>Urut: Rakorda, Sosialisasi, Training 10%, Training 100%, DP3, Rekap Harian, BA Perorangan, Closing Titik Serah, Closing Kabupaten, Servis, TKDN, BA Pemeriksaan Barang, BA Gas LPG, Dokumen Pendukung. Cetak per tanggal agar ringan; cover bisa dicetak terpisah.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <div className="grid gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Yang dicetak</span>
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1" role="radiogroup" aria-label="Yang dicetak">
            {parts.map((item) => {
              const Icon = item.icon;
              const active = item.value === part;
              return <button key={item.value} type="button" role="radio" aria-checked={active} disabled={making !== null} onClick={() => setPart(item.value)}
                className={cn('flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition disabled:opacity-60', active ? 'bg-background shadow-sm ring-1 ring-border' : 'text-muted-foreground hover:bg-background/60')}>
                <Icon className={cn('size-4 shrink-0', active && 'text-orange-600')} aria-hidden="true" />
                <span className="grid min-w-0"><span className="truncate text-sm font-medium">{item.label}</span><span className="truncate text-[11px] text-muted-foreground">{item.hint}</span></span>
              </button>;
            })}
          </div>
        </div>
        <Button variant="outline" disabled={making !== null} onClick={() => void print(ALL, 'regency')}><Stamp aria-hidden="true" />Cover kabupaten</Button>
      </div>
      {plan.isPending ? <DataState kind="loading" title="Memuat daftar BA" description="Mengumpulkan BA per tanggal." />
        : plan.isError ? <DataState kind="error" title="Daftar BA belum dapat dimuat" description="Coba lagi." action={{ label: 'Coba lagi', onClick: () => plan.refetch() }} />
          : days.length === 0 ? <DataState kind="empty" title="Belum ada BA final" description="BA yang sudah final dan arsip yang sudah diunggah muncul di sini." />
            : <div className="grid max-h-[55vh] gap-2 overflow-y-auto pr-1">
              {days.map((day) => <div key={day.date} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                <div className="grid min-w-0 gap-1.5">
                  <strong className="text-sm">{formatDate(day.date)}</strong>
                  <span className="flex flex-wrap gap-1">{day.items.map((item) => <Badge key={item.label} variant="secondary">{item.label}{item.files > 1 ? ` ×${item.files}` : ''}</Badge>)}</span>
                </div>
                <Button size="sm" variant="outline" disabled={making !== null} onClick={() => void print(day.date)}><Printer aria-hidden="true" />{part === 'full' ? 'Cetak' : `Cetak ${current.label.toLowerCase()}`}</Button>
              </div>)}
            </div>}
      {making && <div className="grid gap-1.5 rounded-lg border p-3" role="status">
        <span className="text-sm">Menyiapkan PDF {dateLabel(making.date, making.part)}{making.total > 0 ? `: ${making.done} dari ${making.total} berkas` : '...'}</span>
        <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${making.total > 0 ? Math.round((making.done / making.total) * 100) : 5}%` }} /></div>
      </div>}
      {ready && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm dark:bg-emerald-950/20">
        <span>PDF {dateLabel(ready.date, ready.part)} siap.</span>
        <span className="flex gap-2">
          <Button size="sm" onClick={openPrint}><Printer aria-hidden="true" />Print</Button>
          <Button size="sm" variant="outline" nativeButton={false} render={<a href={ready.url} target="_blank" rel="noreferrer" download={ready.filename} />}><ExternalLink aria-hidden="true" />Buka PDF</Button>
        </span>
        <iframe ref={frame} title="PDF cetak" src={ready.url} className="pointer-events-none fixed -left-[10000px] top-0 h-10 w-10 opacity-0" aria-hidden="true" onLoad={openPrint} />
      </div>}
      {days.length > 0 && <div className="flex justify-end border-t pt-3">
        <Button disabled={making !== null} onClick={() => void print(ALL)}><Printer aria-hidden="true" />{part === 'full' ? 'Cetak semua' : `Cetak semua (${current.label.toLowerCase()})`}</Button>
      </div>}
    </DialogContent>
  </Dialog>;
}
