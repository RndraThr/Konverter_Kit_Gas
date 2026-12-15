import { useQuery } from '@tanstack/react-query';
import { BookOpen, CalendarDays, ExternalLink, FileStack, Printer, Stamp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { DataState } from '@/components/DataState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { apiBlobRequest, ApiError, apiRequest } from '@/lib/api';
import { useCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';

type DataResponse<T> = { data: T };
type PrintDay = { date: string; items: { label: string; number: number; files: number }[] };
/** One part of the book: one BA kind, or the block of BA filed per date (per_date, its dates in days). */
export type PrintSection = { key: string; label: string; number: number; per_date: boolean; files: number; dates: { date: string; files: number }[]; days?: PrintDay[] };
export type PrintPlan = { regency_name: string; sections: PrintSection[] };
type PrintJob = { id: string; status: 'running' | 'done' | 'failed'; done: number; total: number; error?: string; filename: string };

/** What one request prints: the whole book, one section, or one date of a per-date section. */
type Target = { section?: PrintSection; date?: string };
/** What is printed: everything, the covers alone (on coloured paper), the BA alone, or the kabupaten cover. */
type Part = 'full' | 'covers' | 'content' | 'regency';
const parts: { value: Exclude<Part, 'regency'>; label: string; hint: string; icon: typeof Printer }[] = [
  { value: 'full', label: 'Lengkap', hint: 'Cover + isi BA', icon: BookOpen },
  { value: 'covers', label: 'Cover saja', hint: 'Untuk kertas berwarna', icon: Stamp },
  { value: 'content', label: 'Isi saja', hint: 'BA tanpa cover', icon: FileStack },
];
const formatDate = (value: string) => new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
const shortDate = (value: string) => new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
const fileCount = (files: number) => `${files} berkas`;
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
 * Cetak final per kabupaten: the book, one BA kind of it, the block of BA
 * filed per date (DP3, BA Perorangan, Training 100%, Rekap Harian) or one
 * date of that block. Each BA opens with its BA cover; each date of the
 * block with a date cover. The server makes the PDF (scans shrunk), then the browser print
 * dialog opens on it.
 */
export function PrintBookDialog({ scheduleID, regencyName, onClose }: { scheduleID: string; regencyName: string; onClose: () => void }) {
  const plan = useQuery({
    queryKey: ['bast', 'print', 'plan', scheduleID],
    queryFn: () => apiRequest<DataResponse<PrintPlan>>(`/api/v1/bast/print/plan?schedule_id=${encodeURIComponent(scheduleID)}`),
  });
  const [part, setPart] = useState<Exclude<Part, 'regency'>>('full');
  /** Covers stamped COPY, for the set kept apart from the original. */
  const [copy, setCopy] = useState(false);
  const [making, setMaking] = useState<{ target: Target; part: Part; copy: boolean; done: number; total: number } | null>(null);
  const [ready, setReady] = useState<{ target: Target; part: Part; copy: boolean; url: string; filename: string } | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => () => { if (ready) URL.revokeObjectURL(ready.url); }, [ready]);

  const print = async (target: Target, what: Part = part) => {
    if (making) return;
    setReady(null);
    setMaking({ target, part: what, copy, done: 0, total: 0 });
    try {
      const query = new URLSearchParams({ schedule_id: scheduleID });
      if (target.section) query.set('section', target.section.key);
      if (target.date) query.set('date', target.date);
      query.set('part', what);
      if (copy) query.set('copy', '1');
      let job = (await apiRequest<DataResponse<PrintJob>>(`/api/v1/bast/print?${query.toString()}`, { method: 'POST' })).data;
      while (job.status === 'running' && alive.current) {
        setMaking({ target, part: what, copy, done: job.done, total: job.total });
        await wait(1500);
        job = (await apiRequest<DataResponse<PrintJob>>(`/api/v1/bast/print/${job.id}`)).data;
      }
      if (!alive.current) return;
      if (job.status === 'failed') throw new Error(job.error || 'PDF cetak gagal dibuat.');
      const blob = await apiBlobRequest(`/api/v1/bast/print/${job.id}/file`);
      if (!alive.current) return;
      const url = URL.createObjectURL(blob);
      setReady({ target, part: what, copy, url, filename: job.filename });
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

  const sections = plan.data?.data.sections ?? [];
  const what = (value: Part) => ({ full: '', covers: 'cover ', content: 'isi ', regency: '' })[value];
  const targetLabel = (target: Target, value: Part, stamped: boolean) => {
    const name = value === 'regency' ? 'cover kabupaten'
      : `${what(value)}${!target.section ? 'semua BA' : target.date ? `${target.section.label} ${formatDate(target.date)}` : target.section.label}`;
    return stamped ? `${name} (COPY)` : name;
  };
  const current = parts.find((item) => item.value === part)!;
  const printLabel = part === 'full' ? 'Cetak' : `Cetak ${current.label.toLowerCase()}`;
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Cetak final {regencyName}</DialogTitle>
        <DialogDescription>Urut: Rakorda, BA Gas LPG, Sosialisasi, Training 10%, Closing Titik Serah, Closing Kabupaten, TKDN, BA Pemeriksaan Barang, Servis, BA per tanggal (DP3, BA Perorangan, Training 100%, Rekap Harian), Dokumen Pendukung. Cetak per bagian agar ringan; cover bisa dicetak terpisah.</DialogDescription>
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
        <Button variant="outline" disabled={making !== null} onClick={() => void print({}, 'regency')}><Stamp aria-hidden="true" />Cover kabupaten</Button>
      </div>
      <label className={cn('flex w-fit cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition', copy ? 'border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300' : 'hover:bg-muted/60')}>
        <Checkbox checked={copy} disabled={making !== null} onCheckedChange={(checked) => setCopy(checked === true)} aria-label="Copy" />
        <span><strong className="font-semibold">Copy</strong> <span className="text-muted-foreground">: cover diberi cap COPY</span></span>
      </label>
      {plan.isPending ? <DataState kind="loading" title="Memuat daftar BA" description="Mengumpulkan BA per jenis." />
        : plan.isError ? <DataState kind="error" title="Daftar BA belum dapat dimuat" description="Coba lagi." action={{ label: 'Coba lagi', onClick: () => plan.refetch() }} />
          : sections.length === 0 ? <DataState kind="empty" title="Belum ada BA final" description="BA yang sudah final dan arsip yang sudah diunggah muncul di sini." />
            : <ol className="grid max-h-[55vh] gap-2 overflow-y-auto pr-1" aria-label="Bagian BA">
              {sections.map((section) => <li key={section.key} className="grid gap-2 rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className={cn('grid size-7 shrink-0 place-items-center rounded-md text-xs font-bold text-white', section.per_date ? 'bg-[#16305c]' : 'bg-orange-500')} aria-hidden="true">{section.per_date ? <CalendarDays className="size-4" /> : section.number}</span>
                    <span className="grid min-w-0 gap-0.5">
                      <strong className="text-sm">{section.label}</strong>
                      <span className="text-xs text-muted-foreground">
                        {fileCount(section.files)}{section.per_date ? ` · ${section.dates.length} tanggal` : section.dates.length === 1 ? ` · ${formatDate(section.dates[0].date)}` : ` · ${shortDate(section.dates[0].date)} - ${shortDate(section.dates[section.dates.length - 1].date)}`}
                      </span>
                    </span>
                  </div>
                  <Button size="sm" variant="outline" aria-label={`${printLabel} ${section.label}`} disabled={making !== null} onClick={() => void print({ section })}><Printer aria-hidden="true" />{printLabel}</Button>
                </div>
                {section.per_date && <ul className="grid gap-1.5 border-l-2 border-[#16305c]/30 pl-3 sm:ml-3" aria-label={`Tanggal ${section.label}`}>
                  {(section.days ?? []).map((day) => <li key={day.date} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="grid min-w-0 gap-1">
                      <span className="font-medium">{formatDate(day.date)}</span>
                      <span className="flex flex-wrap gap-1">{day.items.map((item) => <Badge key={item.label} variant="secondary">{item.number}. {item.label}{item.files > 1 ? ` ×${item.files}` : ''}</Badge>)}</span>
                    </span>
                    <Button size="sm" variant="ghost" aria-label={`${printLabel} ${section.label} ${formatDate(day.date)}`} disabled={making !== null} onClick={() => void print({ section, date: day.date })}><Printer aria-hidden="true" />{printLabel}</Button>
                  </li>)}
                </ul>}
              </li>)}
            </ol>}
      {making && <div className="grid gap-1.5 rounded-lg border p-3" role="status">
        <span className="text-sm">Menyiapkan PDF {targetLabel(making.target, making.part, making.copy)}{making.total > 0 ? `: ${making.done} dari ${making.total} berkas` : '...'}</span>
        <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${making.total > 0 ? Math.round((making.done / making.total) * 100) : 5}%` }} /></div>
      </div>}
      {ready && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm dark:bg-emerald-950/20">
        <span>PDF {targetLabel(ready.target, ready.part, ready.copy)} siap.</span>
        <span className="flex gap-2">
          <Button size="sm" onClick={openPrint}><Printer aria-hidden="true" />Print</Button>
          <Button size="sm" variant="outline" nativeButton={false} render={<a href={ready.url} target="_blank" rel="noreferrer" download={ready.filename} />}><ExternalLink aria-hidden="true" />Buka PDF</Button>
        </span>
        <iframe ref={frame} title="PDF cetak" src={ready.url} className="pointer-events-none fixed -left-[10000px] top-0 h-10 w-10 opacity-0" aria-hidden="true" onLoad={openPrint} />
      </div>}
      {sections.length > 0 && <div className="flex justify-end border-t pt-3">
        <Button disabled={making !== null} onClick={() => void print({})}><Printer aria-hidden="true" />{part === 'full' ? 'Cetak semua' : `Cetak semua (${current.label.toLowerCase()})`}</Button>
      </div>}
    </DialogContent>
  </Dialog>;
}
