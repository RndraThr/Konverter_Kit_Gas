import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCheck, CircleCheck, Flag, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { PrintBookButton } from '../berita-acara/PrintBookDialog';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { approveBA, monitoringKey, requestBARevision, useBAItems, useQuickReasons } from './api';
import { ApproveAllConfirm, ReasonChips, ShortcutHelp, togglePhrase } from './QuickActions';
import { BADocument } from './BADocument';
import { BAItemActions } from './BAItemActions';
import { prefetchPdfPages } from './pdfPages';
import { useRotateFile } from './useRotateFile';
import type { ZoomHandle } from './ZoomableImage';
import { baLabel, baSourceLabels, type BAItem } from './types';
import { nextOpenIndex } from './nextOpen';

const formatDate = (day: string) => new Date(`${day}T00:00:00`).toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const formatTime = (value: string) => new Date(value).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function StateBadge({ item }: { item: BAItem }) {
  if (!item.review) return <span className="rounded bg-amber-400 px-1.5 text-[11px] font-semibold text-neutral-900">Baru</span>;
  return item.review.status === 'approved'
    ? <span className="rounded bg-emerald-500 px-1.5 text-[11px] font-semibold text-white">Disetujui</span>
    : <span className="rounded bg-destructive px-1.5 text-[11px] font-semibold text-white">Revisi</span>;
}

/** What names an item in the list: its date, or the recipient of a BA Perorangan. */
const itemTitle = (item: BAItem) => (item.individual ? `#${item.individual.slot_number} ${item.recipient ?? ''}`.trim() : formatDate(item.date));
/** A BA checked in another type's column (the Training 10% recap) says which BA it is. */
const itemKind = (item: BAItem) => (item.archive && item.archive !== item.type ? `${item.label} · ` : '');

/**
 * Check of one BA type of a kabupaten: its uploads (per date; BA Perorangan
 * per recipient, from slot 1 to the last) on the left,
 * the document in the middle, the check on the right. A approves the shown
 * BA; a revision tells the uploader and the kabupaten's leaders.
 */
export function BAReviewDialog({ scheduleId, type, regencyName, onClose }: { scheduleId: string; type: string; regencyName: string; onClose: () => void }) {
  const open = scheduleId !== '' && type !== '';
  const items = useBAItems(scheduleId, type);
  const canReview = useCan('monitoring.review');
  const queryClient = useQueryClient();
  const [index, setIndex] = useState(0);
  const [reason, setReason] = useState('');
  const [flagging, setFlagging] = useState(false);
  const reasonData = useQuickReasons().data;
  const baReasons = [...new Set([...(reasonData?.by_slot.ba ?? []), ...(reasonData?.photo ?? [])])];
  const [cursor, setCursor] = useState(0);
  const [confirmAll, setConfirmAll] = useState(false);
  const [help, setHelp] = useState(false);
  const rotation = useRotateFile(scheduleId);
  const zoom = useRef<ZoomHandle>(null);
  useEffect(() => { setIndex(0); setReason(''); setFlagging(false); setConfirmAll(false); }, [scheduleId, type]);
  // Page of the shown document: ← → turn pages, then go on to the next document.
  const [page, setPage] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  useEffect(() => { setReason(''); setFlagging(false); setPage(0); setPageCount(1); }, [index]);

  const list = items.data ?? [];
  const current = list[Math.min(index, Math.max(list.length - 1, 0))];
  // Leaving a rotated file shows its rotated version when coming back.
  const focusRotation = rotation.focus;
  useEffect(() => focusRotation('ba', current?.key), [focusRotation, current?.key]);
  const fresh = list.filter((item) => !item.review);
  // A BA Perorangan run opens on the first one still to check.
  const individual = type === 'individual';
  const loaded = items.isSuccess;
  useEffect(() => {
    if (individual && loaded) setIndex(Math.max(list.findIndex((item) => !item.review), 0));
    // Only once the list is there, not after each check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [individual, loaded, scheduleId]);
  // The next recipient's page is drawn ahead, so moving on is instant.
  const following = individual ? list[index + 1] : undefined;
  useEffect(() => {
    if (following?.individual) void prefetchPdfPages(queryClient, following.content_url, following.individual);
  }, [queryClient, following?.key, following?.content_url, following?.individual]);
  const currentRow = useRef<HTMLButtonElement>(null);
  useEffect(() => { currentRow.current?.scrollIntoView?.({ block: 'nearest' }); }, [index, current?.key]);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: [...monitoringKey] });
  // On to the next BA still to check after this one (skipped ones come last).
  const next = () => { const i = nextOpenIndex(list.length, index, (j) => j !== index && !list[j].review); if (i >= 0) setIndex(i); };
  const approve = useMutation({
    mutationFn: (keys: string[]) => approveBA(scheduleId, keys),
    onSuccess: () => { setConfirmAll(false); refresh(); next(); },
    onError: (e) => toast.error(e.message),
  });
  const revise = useMutation({
    mutationFn: () => requestBARevision(scheduleId, [{ key: current.key, reason: reason.trim() }]),
    onSuccess: () => { toast.success('BA dikirim untuk revisi'); setReason(''); setFlagging(false); refresh(); next(); },
    onError: (e) => toast.error(e.message),
  });
  const busy = approve.isPending || revise.isPending;
  const canApprove = canReview && !!current && current.review?.status !== 'approved';
  // Uploaded scans and sheets turn (saved to the file); BA Perorangan is drawn from the BA.
  const canRotate = canReview && !!current && !current.individual;

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      // Browser shortcuts (Ctrl+R, Ctrl+A) stay the browser's.
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const kind = current?.mime_type.startsWith('image/') ? 'image' : 'pdf';
      if (confirmAll) {
        if (key === 'Enter' && !busy) approve.mutate(fresh.map((item) => item.key));
        else if (key === 'Escape') setConfirmAll(false);
        else return;
      } else if (help && (key === 'Escape' || key === '?')) setHelp(false);
      else if (flagging && key === 'Escape') setFlagging(false);
      else if (flagging && (key === 'ArrowUp' || key === 'ArrowDown') && baReasons.length) setCursor((c) => (c + (key === 'ArrowDown' ? 1 : baReasons.length - 1)) % baReasons.length);
      else if (flagging && key === ' ' && baReasons[cursor]) setReason((value) => togglePhrase(value, baReasons[cursor]));
      else if (flagging && key === 'Enter' && event.shiftKey && reason.trim() && !busy) revise.mutate();
      else if ((key === 'ArrowRight' || key === 'PageDown') && page < pageCount - 1) setPage(page + 1);
      else if ((key === 'ArrowLeft' || key === 'PageUp') && page > 0) setPage(page - 1);
      else if (key === 'Home' && pageCount > 1) setPage(0);
      else if (key === 'End' && pageCount > 1) setPage(pageCount - 1);
      else if (key === 'ArrowDown' || key === 'ArrowRight' || key === 'PageDown') setIndex((i) => Math.min(i + 1, list.length - 1));
      else if (key === 'ArrowUp' || key === 'ArrowLeft' || key === 'PageUp') setIndex((i) => Math.max(i - 1, 0));
      else if (key === 'a' && event.shiftKey) { if (!event.repeat && canReview && fresh.length > 0 && !busy) approve.mutate(fresh.map((item) => item.key)); }
      else if (key === 'a' && canApprove && !busy) approve.mutate([current.key]);
      else if (key === 'q' && canRotate) rotation.rotate('ba', current.key, -90, kind);
      else if (key === 'e' && canRotate) rotation.rotate('ba', current.key, 90, kind);
      else if (key === 'r' && !event.repeat && canReview && current) { setFlagging((on) => !on); setCursor(0); }
      else if (key === '?') setHelp(true);
      else if (key === '+' || key === '=') zoom.current?.zoomIn();
      else if (key === '-') zoom.current?.zoomOut();
      else if (key === '0') zoom.current?.reset();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  return <Dialog open={open} onOpenChange={(value) => { if (!value) onClose(); }}>
    <DialogContent className="flex h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 ring-0 sm:max-w-none">
      <div className="flex items-center gap-3 border-b px-4 py-2.5 pr-12">
        <div className="min-w-0 flex-1">
          <DialogTitle className="truncate">{baLabel(type)} · {regencyName}</DialogTitle>
          <DialogDescription className="text-xs">{items.data ? `${list.length} dokumen · ${fresh.length} belum dicek` : ' '}</DialogDescription>
        </div>
        <PrintBookButton scheduleID={scheduleId} regencyName={regencyName} />
      </div>
      {items.isPending ? <p className="m-auto text-sm text-muted-foreground">Memuat BA…</p>
        : items.isError ? <p className="m-auto text-sm text-destructive">{items.error.message}</p>
        : list.length === 0 ? <p className="m-auto text-sm text-muted-foreground">Belum ada BA yang diunggah.</p>
        : <div className="grid min-h-0 flex-1 lg:grid-cols-[15rem_minmax(0,1fr)_20rem]">
          <ul className="min-h-0 overflow-y-auto border-r p-2" aria-label="Dokumen BA">
            {list.map((item, i) => <li key={item.key}>
              <button ref={i === index ? currentRow : undefined} type="button" onClick={() => setIndex(i)} aria-current={i === index} className={cn('mb-1 w-full rounded-md px-2.5 py-2 text-left text-sm hover:bg-muted', i === index && 'bg-muted ring-1 ring-primary/40')}>
                <span className="flex items-center justify-between gap-2"><span className="min-w-0 truncate font-medium">{itemTitle(item)}</span><StateBadge item={item} /></span>
                <span className="block truncate text-xs text-muted-foreground">{itemKind(item)}{item.individual ? `${formatDate(item.date)} · ` : ''}{baSourceLabels[item.source]}</span>
              </button>
            </li>)}
          </ul>
          <div className="relative flex min-h-0 bg-neutral-900"><ShortcutHelp open={help} onClose={() => setHelp(false)} />{current ? <>
            <BADocument ref={zoom} key={current.key} item={{ ...current, content_url: rotation.src('ba', current.key, current.content_url) }}
              rotation={rotation.angle('ba', current.key)} rotating={rotation.saving('ba', current.key)}
              page={page} onPage={setPage} onPageCount={setPageCount}
              onRotate={canRotate ? (delta) => rotation.rotate('ba', current.key, delta, current.mime_type.startsWith('image/') ? 'image' : 'pdf') : undefined} />
          </> : null}</div>
          <aside className="flex min-h-0 flex-col border-l">
            {current ? <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-sm">
              <div>
                <p className="font-medium">{current.label} · {itemTitle(current)}</p>
                {current.individual ? <p className="text-xs text-muted-foreground">{formatDate(current.date)} · {index + 1} dari {list.length}</p> : null}
                <p className="text-xs text-muted-foreground">{baSourceLabels[current.source]} · diunggah {current.uploaded_by || '-'}, {formatTime(current.uploaded_at)}</p>
              </div>
              {current.review ? <p className={cn('rounded-md px-2 py-1 text-xs', current.review.status === 'approved' ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200' : 'bg-destructive/10 text-destructive')}>
                {current.review.status === 'approved' ? 'Disetujui' : `Revisi${current.review.reason ? `: ${current.review.reason}` : ''}`} · {current.review.reviewed_by} · {formatTime(current.review.reviewed_at)}
              </p> : null}
              <p className="text-xs text-muted-foreground">Periksa tanda tangan, stempel, tanggal, dan isi. Dokumen yang diganti lapangan perlu dicek ulang.</p>
              <BAItemActions scheduleID={scheduleId} item={current} />
            </div> : null}
            {canReview && current ? <div className="space-y-2 border-t p-3">
              {confirmAll ? <ApproveAllConfirm count={fresh.length} what="BA baru" busy={busy} onCancel={() => setConfirmAll(false)} onConfirm={() => approve.mutate(fresh.map((item) => item.key))} />
              : flagging ? <div className="space-y-2 rounded-lg bg-destructive/5 p-2.5">
                <ReasonChips options={baReasons} value={reason} cursor={cursor} onChange={setReason} />
                <Input value={reason} maxLength={300} placeholder="Alasan lain, mis. stempel dinas belum ada" aria-label="Alasan revisi BA" onChange={(e) => setReason(e.target.value)} />
                <p className="text-xs">Pengunggah dan leader kabupaten mendapat notifikasi.</p>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" className="flex-1" onClick={() => setFlagging(false)} disabled={busy}>Batal</Button>
                  <Button variant="destructive" size="sm" className="flex-1" onClick={() => revise.mutate()} disabled={busy || !reason.trim()}><RotateCcw />Kirim revisi</Button>
                </div>
              </div> : <>
                <Button className="w-full" disabled={busy || !canApprove} onClick={() => approve.mutate([current.key])} title="Pintasan: A"><Check />{current.review?.status === 'approved' ? 'Sudah disetujui' : 'Setujui BA ini'}</Button>
                <div className="flex gap-2">
                  <Button variant="outline" className="flex-1" disabled={busy} onClick={() => setFlagging(true)}><Flag />Minta revisi</Button>
                  <Button variant="outline" className="flex-1" disabled={busy || fresh.length === 0} onClick={() => setConfirmAll(true)}><CheckCheck />Setujui {fresh.length || ''} baru</Button>
                </div>
              </>}
              <p className="text-center text-[11px] text-muted-foreground">← → halaman · ↑ ↓ dokumen · Q/E putar · R revisi · A setujui · ? bantuan</p>
            </div> : null}
          </aside>
        </div>}
      {list.length > 0 && fresh.length === 0 ? <p className="flex items-center justify-center gap-1 border-t py-1.5 text-xs text-emerald-700"><CircleCheck className="size-3.5" />Semua BA {baLabel(type)} kabupaten ini sudah dicek</p> : null}
    </DialogContent>
  </Dialog>;
}
