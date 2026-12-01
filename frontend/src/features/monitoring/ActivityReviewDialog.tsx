import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCheck, ChevronLeft, ChevronRight, CircleCheck, Flag, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { albumKey, approveActivityPhotos, changeActivityMedia, monitoringKey, requestActivityRevision, useActivityAlbum, useQuickReasons } from './api';
import { activityLabel, type ActivityAlbum, type ActivityPhoto } from './types';
import { ZoomableImage, type ZoomHandle } from './ZoomableImage';
import { BADocument } from './BADocument';
import { useRotateFile } from './useRotateFile';
import { ApproveAllConfirm, ReasonChips, ShortcutHelp, togglePhrase } from './QuickActions';
import { nextOpenIndex } from './nextOpen';

const formatTime = (value?: string | null) => value ? new Date(value).toLocaleString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-';
/** Photos copied from the distribution were checked there already. */
const checkable = (p: ActivityPhoto) => p.source !== 'distribution';

/**
 * Check of one activity album (kabupaten × activity type): carousel on the
 * left (arrow keys, zoom, thumbnails), the photo's check on the right. A
 * approves the photo shown, Shift + A every new photo; marked photos go back
 * to the uploader and the kabupaten's leaders.
 */
export function ActivityReviewDialog({ scheduleId, activity, onClose }: { scheduleId: string; activity: string; onClose: () => void }) {
  const open = scheduleId !== '' && activity !== '';
  const album = useActivityAlbum(scheduleId, activity);
  const canReview = useCan('monitoring.review');
  // Removing photos is for the admins.
  const canRemovePhotos = useCan('monitoring.manage') && canReview;
  const queryClient = useQueryClient();
  const zoom = useRef<ZoomHandle>(null);
  const [index, setIndex] = useState(0);
  const [flags, setFlags] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const rotation = useRotateFile(scheduleId);
  const photoReasons = useQuickReasons().data?.photo ?? [];
  const [picker, setPicker] = useState<number | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [help, setHelp] = useState(false);
  // The photo asked about before it is removed.
  const [removing, setRemoving] = useState('');
  useEffect(() => { setIndex(0); setFlags({}); setNote(''); setConfirming(false); setPicker(null); setConfirmAll(false); setRemoving(''); }, [scheduleId, activity]);

  const photos = album.data?.photos ?? [];
  const current = photos[Math.min(index, Math.max(photos.length - 1, 0))];
  // Leaving a rotated file shows its rotated version when coming back.
  const focusRotation = rotation.focus;
  useEffect(() => focusRotation('activity', current?.id), [focusRotation, current?.id]);
  const flagged = Object.keys(flags);
  const fresh = photos.filter((p) => checkable(p) && !p.review && flags[p.id] === undefined);
  const approved = photos.filter((p) => !checkable(p) || p.review?.status === 'approved').length;
  const rejected = photos.filter((p) => p.review?.status === 'rejected').length;

  /** After a check: on to the next photo still to check after the one just checked (skipped ones come last). */
  const settle = (result: ActivityAlbum, message: string, from?: string) => {
    queryClient.setQueryData(albumKey(scheduleId, activity), result);
    void queryClient.invalidateQueries({ queryKey: [...monitoringKey, 'activities'] });
    const list = result.photos;
    const at = list.findIndex((p) => p.id === from);
    const left = nextOpenIndex(list.length, at < 0 ? list.length - 1 : at, (i) => checkable(list[i]) && !list[i].review && flags[list[i].id] === undefined);
    if (left >= 0) setIndex(left);
    if (message) toast.success(message);
  };
  const approve = useMutation({
    mutationFn: (ids: string[]) => approveActivityPhotos(scheduleId, activity, ids),
    onSuccess: (result, ids) => { setConfirmAll(false); settle(result, '', ids.length === 1 ? ids[0] : undefined); },
    onError: (e) => toast.error(e.message),
  });
  const revise = useMutation({
    mutationFn: () => requestActivityRevision(scheduleId, activity, { flags: flagged.map((media_id) => ({ media_id, reason: flags[media_id].trim() })), note: note.trim() }),
    onSuccess: (result) => {
      const count = flagged.length;
      setFlags({}); setNote(''); setConfirming(false);
      settle(result, `${count} foto dikirim untuk revisi`);
    },
    onError: (e) => toast.error(e.message),
  });
  // The album it was done in: another may be open by the time it is undone.
  type Target = { id: string; scheduleId: string; activity: string };
  const showAlbum = (result: ActivityAlbum) => {
    queryClient.setQueryData(albumKey(result.schedule_id, result.activity_type), result);
    void queryClient.invalidateQueries({ queryKey: [...monitoringKey, 'activities'] });
  };
  const restore = useMutation({
    mutationFn: (p: Target) => changeActivityMedia(p.scheduleId, p.activity, 'restore', p.id),
    onSuccess: showAlbum,
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (p: Target) => changeActivityMedia(p.scheduleId, p.activity, 'remove', p.id),
    onSuccess: (result, p) => {
      setRemoving('');
      setFlags((value) => { const next = { ...value }; delete next[p.id]; return next; });
      showAlbum(result);
      setIndex((i) => Math.min(i, Math.max(result.photos.length - 1, 0)));
      toast.success('Foto dihapus', { duration: 10_000, action: { label: 'Urungkan', onClick: () => restore.mutate(p) } });
    },
    onError: (e) => toast.error(e.message),
  });
  const busy = approve.isPending || revise.isPending || remove.isPending || restore.isPending;
  const canApproveCurrent = canReview && !!current && checkable(current) && current.review?.status !== 'approved' && flags[current.id] === undefined;
  // A turn still being saved would be lost; a copy of the distribution follows it.
  const canRemove = canRemovePhotos && !!current && checkable(current) && !busy && !rotation.saving('activity', current.id) && !rotation.unsaved('activity', current.id);
  const removeCurrent = () => { if (canRemove) remove.mutate({ id: current.id, scheduleId, activity }); };
  // Photos and PDFs turn and are saved so; videos not.
  const canRotate = canReview && !!current && !current.mime_type.startsWith('video/');

  const toggleFlag = (id: string, on: boolean) => setFlags((value) => {
    const next = { ...value };
    if (on) next[id] = next[id] ?? photos.find((p) => p.id === id)?.review?.reason ?? ''; else delete next[id];
    return next;
  });
  useEffect(() => {
    if (!open) return;
    const kind = current?.mime_type === 'application/pdf' ? 'pdf' : 'image';
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      // Browser shortcuts (Ctrl+R, Ctrl+A) stay the browser's.
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (removing !== '' && removing === current?.id && ['Enter', 'Escape', 'ArrowLeft', 'ArrowRight'].includes(key)) {
        if (key === 'Enter') { if (!event.repeat) removeCurrent(); } else setRemoving('');
      } else if (confirmAll) {
        if (key === 'Enter' && !busy) approve.mutate(fresh.map((p) => p.id));
        else if (key === 'Escape') setConfirmAll(false);
        else return;
      } else if (help && (key === 'Escape' || key === '?')) setHelp(false);
      else if (picker !== null && key === 'Escape') setPicker(null);
      else if (picker !== null && (key === 'ArrowUp' || key === 'ArrowDown') && photoReasons.length) setPicker((picker + (key === 'ArrowDown' ? 1 : photoReasons.length - 1)) % photoReasons.length);
      else if (picker !== null && current && (key === ' ' || (key === 'Enter' && !event.shiftKey))) {
        const phrase = photoReasons[picker];
        if (phrase) setFlags((value) => (value[current.id] === undefined ? value : { ...value, [current.id]: togglePhrase(value[current.id], phrase) }));
      } else if (key === 'ArrowRight') { setPicker(null); setIndex((i) => Math.min(i + 1, photos.length - 1)); }
      else if (key === 'ArrowLeft') { setPicker(null); setIndex((i) => Math.max(i - 1, 0)); }
      else if (key === '+' || key === '=') zoom.current?.zoomIn();
      else if (key === '-') zoom.current?.zoomOut();
      else if (key === '0') zoom.current?.reset();
      else if (key === 'q' && canRotate) rotation.rotate('activity', current.id, -90, kind);
      else if (key === 'e' && canRotate) rotation.rotate('activity', current.id, 90, kind);
      else if (key === 'Delete' && canRemove) setRemoving(current.id);
      else if (key === 'r' && !event.repeat && canReview && current && checkable(current)) {
        const marked = flags[current.id] !== undefined;
        if (marked && picker !== null) { toggleFlag(current.id, false); setPicker(null); } else { if (!marked) toggleFlag(current.id, true); setPicker(0); }
      } else if (key === '?') setHelp(true);
      else if (key === 'Enter' && event.shiftKey && canReview && flagged.length > 0 && !busy) { if (confirming) revise.mutate(); else setConfirming(true); }
      else if (key === 'a' && event.shiftKey) { if (!event.repeat && canReview && fresh.length > 0 && !busy) approve.mutate(fresh.map((p) => p.id)); }
      else if (key === 'a' && canApproveCurrent && !busy) approve.mutate([current.id]);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const video = current?.mime_type.startsWith('video/');
  const pdf = current?.mime_type === 'application/pdf';
  const missingSlots = (album.data?.slots ?? []).filter((slot) => slot.files === 0);

  return <Dialog open={open} onOpenChange={(value) => { if (!value) onClose(); }}>
    <DialogContent className="flex h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 ring-0 sm:max-w-none">
      <div className="border-b px-4 py-2.5 pr-12">
        <DialogTitle className="truncate">{activityLabel(activity)} · {album.data?.regency_name ?? 'Memuat…'}</DialogTitle>
        <DialogDescription className="truncate text-xs">{album.data ? `${photos.length} foto · ${approved} disetujui · ${fresh.length} baru${rejected ? ` · ${rejected} ditolak` : ''}` : ' '}</DialogDescription>
      </div>
      {album.isPending ? <p className="m-auto text-sm text-muted-foreground">Memuat foto…</p>
        : album.isError || !album.data ? <p className="m-auto text-sm text-destructive">{album.error?.message ?? 'Data tidak ditemukan'}</p>
        : photos.length === 0 ? <div className="m-auto max-w-md text-center text-sm text-muted-foreground">
          <p>Belum ada file untuk {activityLabel(activity)}.</p>
          {missingSlots.length ? <ul className="mt-2 text-xs text-destructive">{missingSlots.map((slot) => <li key={slot.name}>{slot.name}</li>)}</ul> : null}
        </div>
        : <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex min-h-0 flex-col bg-neutral-950">
            <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
              <ShortcutHelp open={help} onClose={() => setHelp(false)} />
              {current ? (pdf
                ? <div className="relative size-full bg-neutral-900"><BADocument ref={zoom} key={current.id} item={{ key: current.id, type: activity, label: current.slot || current.display_name, date: '', source: 'archive', content_url: rotation.src('activity', current.id, current.content_url), mime_type: current.mime_type, uploaded_by: current.uploaded_by, uploaded_at: current.uploaded_at, review: null }}
                  rotation={rotation.angle('activity', current.id)} rotating={rotation.saving('activity', current.id)}
                  onRotate={canRotate ? (delta) => rotation.rotate('activity', current.id, delta, 'pdf') : undefined} /></div>
                : video
                ? <video key={current.id} src={current.content_url} controls className="max-h-full max-w-full" />
                : <ZoomableImage ref={zoom} src={rotation.src('activity', current.id, current.content_url)} alt={current.display_name} rotation={rotation.angle('activity', current.id)}
                  onRotate={canRotate ? (delta) => rotation.rotate('activity', current.id, delta) : undefined} rotating={rotation.saving('activity', current.id)} />) : null}
              {current ? <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-2 rounded-md bg-black/60 px-2.5 py-1 text-xs text-white">
                {index + 1}/{photos.length}
                {!checkable(current) ? <span className="rounded bg-sky-500 px-1.5 font-semibold">Dari distribusi</span>
                  : current.review?.status === 'approved' ? <span className="rounded bg-emerald-500 px-1.5 font-semibold">Disetujui</span>
                  : current.review?.status === 'rejected' ? <span className="rounded bg-destructive px-1.5 font-semibold">Ditolak</span>
                  : <span className="rounded bg-amber-400 px-1.5 font-semibold text-neutral-900">Baru</span>}
              </div> : null}
              {current && flags[current.id] !== undefined ? <div className="pointer-events-none absolute inset-0 ring-4 ring-destructive ring-inset" /> : null}
              <Button variant="secondary" size="icon" className="absolute top-1/2 left-3 -translate-y-1/2 opacity-80" aria-label="Foto sebelumnya" disabled={index === 0} onClick={() => setIndex((i) => i - 1)}><ChevronLeft /></Button>
              <Button variant="secondary" size="icon" className="absolute top-1/2 right-3 -translate-y-1/2 opacity-80" aria-label="Foto berikutnya" disabled={index >= photos.length - 1} onClick={() => setIndex((i) => i + 1)}><ChevronRight /></Button>
            </div>
            <div className="flex gap-2 overflow-x-auto border-t border-white/10 p-2">
              {photos.map((photo, i) => {
                const marked = flags[photo.id] !== undefined;
                return <button key={photo.id} type="button" onClick={() => setIndex(i)} aria-label={`Foto ${i + 1}`}
                  className={cn('relative size-16 shrink-0 overflow-hidden rounded-md border-2 bg-neutral-800', i === index ? 'border-white' : 'border-transparent opacity-70 hover:opacity-100', marked && 'border-destructive opacity-100')}>
                  {photo.mime_type === 'application/pdf' ? <span className="flex size-full items-center justify-center bg-white text-[11px] font-bold text-red-700">PDF</span>
                    : photo.mime_type.startsWith('video/') ? <video src={photo.content_url} preload="metadata" className="size-full object-cover" /> : <img src={photo.content_url} alt="" loading="lazy" className="size-full object-cover" />}
                  {marked || photo.review?.status === 'rejected' ? <Flag className="absolute top-1 right-1 size-3.5 fill-destructive text-destructive" />
                    : photo.review?.status === 'approved' || !checkable(photo) ? <CircleCheck className="absolute top-1 right-1 size-4 fill-emerald-500 text-white" />
                    : <span className="absolute top-1 right-1 size-2.5 rounded-full bg-amber-400 ring-2 ring-neutral-900" title="Belum dicek" />}
                </button>;
              })}
            </div>
          </div>
          <aside className="flex min-h-0 flex-col border-l">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
              {current ? <section className="rounded-lg border p-3">
                <p className="truncate text-sm font-medium" title={current.display_name}>{current.slot || current.display_name}</p>
                {current.slot ? <p className="truncate text-xs text-muted-foreground">{current.display_name}</p> : null}
                <p className="text-xs text-muted-foreground">Diunggah {formatTime(current.uploaded_at)}{current.uploaded_by ? ` · ${current.uploaded_by}` : ''}</p>
                {!checkable(current) ? <p className="mt-2 rounded-md bg-sky-50 px-2 py-1 text-xs text-sky-900 dark:bg-sky-950/40 dark:text-sky-200">Disalin dari foto distribusi, dicek di antrean distribusi.</p> : null}
                {current.review ? <p className={cn('mt-2 rounded-md px-2 py-1 text-xs', current.review.status === 'approved' ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200' : 'bg-destructive/10 text-destructive')}>
                  {current.review.status === 'approved' ? 'Disetujui' : `Ditolak${current.review.reason ? `: ${current.review.reason}` : ''}`} · {current.review.reviewed_by} · {formatTime(current.review.reviewed_at)}
                </p> : null}
                {canReview && checkable(current) ? <div className="mt-3 space-y-2">
                  <Button size="sm" className="w-full" disabled={busy || !canApproveCurrent} onClick={() => approve.mutate([current.id])} title="Pintasan: A">
                    <Check />{current.review?.status === 'approved' ? 'Sudah disetujui' : 'Setujui foto ini'}
                  </Button>
                  <Label className="flex items-center gap-2 font-normal">
                    <Checkbox checked={flags[current.id] !== undefined} onCheckedChange={(checked) => toggleFlag(current.id, checked === true)} />Tandai salah, minta diganti <kbd className="ml-auto text-[10px] text-muted-foreground">R</kbd>
                  </Label>
                  {flags[current.id] !== undefined ? <>
                    <ReasonChips options={photoReasons} value={flags[current.id]} cursor={picker ?? undefined} onChange={(reason) => setFlags((value) => ({ ...value, [current.id]: reason }))} />
                    <Input value={flags[current.id]} maxLength={300} placeholder="Alasan lain, mis. bukan foto rakor" aria-label="Alasan revisi foto"
                      onChange={(e) => setFlags((value) => ({ ...value, [current.id]: e.target.value }))} />
                  </> : null}
                </div> : null}
                {canRemovePhotos && checkable(current) ? removing === current.id ? <div className="mt-3 space-y-2 rounded-lg bg-destructive/5 p-2.5 text-xs" role="alertdialog" aria-label="Konfirmasi hapus foto">
                  <p>Hapus <b>{current.slot || current.display_name}</b> dari {activityLabel(activity)}? File juga hilang dari aplikasi lapangan.</p>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" className="flex-1" disabled={busy} onClick={() => setRemoving('')}>Batal <kbd className="ml-1 text-[10px] opacity-60">Esc</kbd></Button>
                    <Button variant="destructive" size="sm" className="flex-1" disabled={!canRemove} onClick={removeCurrent}><Trash2 />Hapus <kbd className="ml-1 text-[10px] opacity-60">Enter</kbd></Button>
                  </div>
                </div> : <Button variant="ghost" size="sm" className="mt-2 w-full text-destructive hover:text-destructive" disabled={!canRemove} title="Pintasan: Del" onClick={() => setRemoving(current.id)}><Trash2 />Hapus foto</Button> : null}
              </section> : null}
              {album.data?.slots ? <section>
                <h3 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">Daftar dokumen ({album.data.slots.length - missingSlots.length}/{album.data.slots.length})</h3>
                <ul className="space-y-0.5 text-xs">{album.data.slots.map((slot) => <li key={slot.name} className={cn('flex justify-between gap-2', slot.files === 0 && 'text-destructive')}>
                  <span className="truncate">{slot.name}</span><span className="shrink-0">{slot.files ? `${slot.files} file` : 'belum ada'}</span>
                </li>)}</ul>
              </section> : null}
              {flagged.length > 0 ? <section>
                <h3 className="mb-1 text-xs font-semibold text-destructive uppercase">Foto ditandai ({flagged.length})</h3>
                <ul className="space-y-1">{flagged.map((id) => <li key={id}>
                  <button type="button" className="w-full rounded-md bg-destructive/5 px-2 py-1 text-left text-xs hover:bg-destructive/10" onClick={() => setIndex(photos.findIndex((p) => p.id === id))}>
                    Foto {photos.findIndex((p) => p.id === id) + 1}{flags[id] ? `: ${flags[id]}` : ''}
                  </button>
                </li>)}</ul>
              </section> : null}
            </div>
            {canReview ? <div className="space-y-2 border-t p-3">
              {flagged.length > 0 ? <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Catatan revisi (opsional)" aria-label="Catatan revisi" /> : null}
              {confirmAll ? <ApproveAllConfirm count={fresh.length} what="foto baru" busy={busy} onCancel={() => setConfirmAll(false)} onConfirm={() => approve.mutate(fresh.map((p) => p.id))} />
              : confirming ? <div className="space-y-2 rounded-lg bg-destructive/5 p-2.5 text-xs">
                <p>Pengunggah dan leader kabupaten mendapat notifikasi untuk mengganti {flagged.length} foto.</p>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" className="flex-1" onClick={() => setConfirming(false)} disabled={busy}>Batal</Button>
                  <Button variant="destructive" size="sm" className="flex-1" onClick={() => revise.mutate()} disabled={busy}><RotateCcw />Kirim revisi</Button>
                </div>
              </div> : <div className="flex gap-2">
                <Button variant="outline" className="flex-1" disabled={busy || flagged.length === 0} onClick={() => setConfirming(true)}><Flag />Kirim revisi{flagged.length ? ` (${flagged.length})` : ''}</Button>
                <Button className="flex-1" disabled={busy || fresh.length === 0} onClick={() => setConfirmAll(true)} title="Pintasan: Shift + A">
                  <CheckCheck />{fresh.length ? `Setujui ${fresh.length} foto baru` : 'Semua sudah dicek'}
                </Button>
              </div>}
              <p className="text-center text-[11px] text-muted-foreground">← → foto · Q/E putar · R revisi · A setujui · ? bantuan</p>
            </div> : null}
          </aside>
        </div>}
    </DialogContent>
  </Dialog>;
}
