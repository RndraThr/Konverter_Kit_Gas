import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Check, CheckCheck, ChevronLeft, ChevronRight, CircleCheck, Flag, ImageOff, MapPin, Pencil, SkipForward, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import type { MediaFile } from '../distribution/types';
import { apiRequest } from '@/lib/api';
import { approveBA, approvePhotos, changeSlotMedia, editSlotData, monitoringKey, requestBARevision, requestRevision, slotKey, useQuickReasons, useSlotDetail } from './api';
import { ApproveAllConfirm, ConfirmationInfo, ReasonChips, ShortcutHelp, togglePhrase, useHoldKey, usePicker } from './QuickActions';
import { BADocument } from './BADocument';
import { stageLabels, stateLabels, type SlotDetail } from './types';
import { ZoomableImage, type ZoomHandle } from './ZoomableImage';
import { useRotateFile } from './useRotateFile';
import { nextOpenIndex } from './nextOpen';
import { moveTargets, planDrop } from './photoMove';

/** docId: its documentation slot; empty: a slot without a photo; room: it can still take one. */
type Photo = { id: string; code: string; url: string; video: boolean; label: string; stage: string; docId?: string; empty?: boolean; required?: boolean; room?: boolean; kind?: string; file?: MediaFile & { latitude?: number; longitude?: number } };
const stageOrder = ['mesin', 'dokumen', 'penyerahan'];

/** The recipient again, after a check made outside the slot endpoints (BA). */
const loadSlot = (scheduleId: string, slot: number) =>
  apiRequest<{ data: SlotDetail }>(`/api/v1/monitoring/slots/${slot}?schedule_id=${scheduleId}`).then((r) => r.data);

/** Whether the item is checked (approved or marked): not the signature, not a slot without a photo. */
const isCheckable = (p: Photo) => p.id !== 'signature' && !p.empty;
/** Whether a photo can be copied to the slot of an item. */
const takesCopyOf = (target: Photo, source?: Photo) => !!source?.file && !!target.room && target.docId !== source.docId
  && (target.kind === 'image_video' || !target.kind || (target.kind === 'video') === source.video);

/** Every photo of a recipient in POS order, slots still without one included, then the recipient's signature. */
export function photosOf(detail: SlotDetail): Photo[] {
  const docs = [...detail.slot.documentation].sort((a, b) => stageOrder.indexOf(a.stage) - stageOrder.indexOf(b.stage));
  const photos: Photo[] = docs.flatMap((doc): Photo[] => {
    const files = doc.files ?? [];
    const slot = { code: doc.code, label: doc.label, stage: doc.stage, docId: doc.id, kind: doc.media_kind, required: doc.required, room: !!doc.id && files.length < (doc.max_files ?? 1) };
    // SK Profesi of a farmer is not needed, so its empty slot is not listed.
    if (files.length === 0 && doc.code === 'profession_certificate' && !doc.required && detail.slot.confirmation?.ktp_farmer === true) return [];
    if (files.length === 0) return [{ ...slot, id: `empty:${doc.id ?? doc.code}`, url: '', video: false, empty: true }];
    return files.map((file) => ({ ...slot, id: file.id, url: file.content_url, video: file.mime_type.startsWith('video/'), file }));
  });
  if (detail.slot.recipient_signed_at) {
    const at = photos.findIndex((p) => p.stage === 'penyerahan');
    // With the photos of its POS.
    photos.splice(at < 0 ? photos.length : at, 0, { id: 'signature', code: 'signature', url: `/api/v1/distribution/slots/${detail.slot.slot_number}/signature?schedule_id=${encodeURIComponent(detail.slot.schedule_id)}`, video: false, label: 'Tanda tangan penerima', stage: 'dokumen' });
  }
  // Last: the recipient's BA Perorangan, once final.
  if (detail.ba) photos.push({ id: 'ba', code: 'ba', url: '', video: false, label: 'BA Perorangan', stage: 'ba' });
  return photos;
}

/** The photos in runs of one POS, each with its place among all photos. */
function posGroups(photos: Photo[]): { photo: Photo; i: number }[][] {
  const groups: { photo: Photo; i: number }[][] = [];
  photos.forEach((photo, i) => {
    const last = groups.at(-1);
    if (last && last[0].photo.stage === photo.stage) last.push({ photo, i }); else groups.push([{ photo, i }]);
  });
  return groups;
}
/** Filled out of what is filled or required; nothing for the BA. */
const posCount = (photos: Photo[]) => photos[0].stage === 'ba' ? '' : `${photos.filter((p) => !p.empty).length}/${photos.filter((p) => !p.empty || p.required).length}`;

/** "Pindah ke…": the move and swap without dragging (touch, keyboard). */
function MoveMenu({ photo, targets, disabled, onPick }: { photo: Photo; targets: { target: Photo; plan: { swapWith?: string } }[]; disabled: boolean; onPick: (target: Photo) => void }) {
  if (targets.length === 0) return <span className="text-[11px] text-muted-foreground">Seret foto kecil di bawah ke slot lain untuk memindahkan</span>;
  return <label className="inline-flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground" title="Atau seret foto kecil di bawah ke slot lain; ke atas foto lain untuk menukar">
    <ArrowLeftRight className="size-3 shrink-0" />
    <select aria-label={`Pindah ${photo.label} ke slot lain`} disabled={disabled} value="" className="min-w-0 rounded border bg-background px-1 py-0.5 text-xs"
      onChange={(e) => { const hit = targets.find(({ target }) => target.id === e.target.value); if (hit) onPick(hit.target); }}>
      <option value="">Pindah ke…</option>
      {targets.map(({ target, plan }) => <option key={target.id} value={target.id}>{plan.swapWith ? `Tukar dengan ${target.label}` : `Pindah ke ${target.label}`}</option>)}
    </select>
  </label>;
}

const formatTime = (value?: string | null) => value ? new Date(value).toLocaleString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-';

function Info({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-2 py-1 text-sm">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className={cn('break-words', mono && 'font-mono text-xs leading-5')}>{children || '-'}</dd>
  </div>;
}

/** The handover's data that can be sent back, with the POS that holds it (flag key: "field:<name>"). */
const dataFields: Record<string, { label: string; stage: string }> = {
  full_name: { label: 'Nama', stage: 'dokumen' },
  nik: { label: 'NIK', stage: 'dokumen' },
  sector_identifier: { label: 'No. kartu tani / KUSUKA', stage: 'dokumen' },
  phone_number: { label: 'No. HP', stage: 'dokumen' },
  address: { label: 'Alamat', stage: 'dokumen' },
  village: { label: 'Desa', stage: 'dokumen' },
  district: { label: 'Kecamatan', stage: 'dokumen' },
  machine_serial_number: { label: 'No. mesin', stage: 'mesin' },
  converter_serial_number: { label: 'No. konkit', stage: 'mesin' },
};
/** Data rows in the order shown, for picking one with the keyboard (hold R, up/down). */
const fieldOrder = ['full_name', 'nik', 'sector_identifier', 'village', 'district', 'address', 'phone_number', 'machine_serial_number', 'converter_serial_number'];
const fieldKey = (field: string) => `field:${field}`;
const fieldOf = (key: string) => (key.startsWith('field:') ? key.slice(6) : null);

/**
 * A piece of the recipient's data with a flag: marked wrong, it goes back to
 * the field with the photos; one still flagged (not corrected yet) shows so.
 * The pencil corrects it here instead, without asking the field.
 */
function FlagInfo({ label, value, mono, flagKey, flags, setFlags, active, canFlag, onSave, reasons, highlight, cursor }: {
  label: string; value?: string | null; mono?: boolean; flagKey: string; flags: Record<string, string>;
  setFlags: (update: (value: Record<string, string>) => Record<string, string>) => void; active?: string; canFlag: boolean;
  onSave?: (value: string) => Promise<unknown>; reasons: string[]; highlight?: boolean; cursor?: number;
}) {
  const marked = flags[flagKey] !== undefined;
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (draft === null || !onSave) return;
    if (draft.trim() === (value ?? '').trim()) { setDraft(null); return; }
    setSaving(true);
    try {
      await onSave(draft);
      setDraft(null);
      // A correction replaces a mark on the same data.
      setFlags((current) => { if (current[flagKey] === undefined) return current; const next = { ...current }; delete next[flagKey]; return next; });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Data belum tersimpan');
    } finally {
      setSaving(false);
    }
  };
  return <div className={cn('-mx-2 rounded-md px-2', (marked || active !== undefined) && 'bg-destructive/5', highlight && 'ring-2 ring-primary')}>
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)_auto] items-start gap-2 py-1 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn('break-words', mono && 'font-mono text-xs leading-5')}>
        {draft !== null ? <form className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <Input autoFocus className={cn('h-8 text-sm', mono && 'font-mono text-xs')} value={draft} maxLength={300} disabled={saving}
            aria-label={`Ubah ${label}`} onChange={(e) => setDraft(e.target.value)} />
          <div className="flex gap-1.5">
            <Button type="submit" size="sm" disabled={saving}><Check />{saving ? 'Menyimpan…' : 'Simpan'}</Button>
            <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setDraft(null)}>Batal</Button>
          </div>
        </form> : value || '-'}
        {active !== undefined && !marked && draft === null ? <span className="mt-0.5 block text-xs text-destructive">Masih direvisi{active ? `: ${active}` : ''}</span> : null}
      </dd>
      {canFlag ? <div className="flex items-center gap-0.5">
        {onSave && draft === null ? <button type="button" title="Ubah langsung (tanpa minta petugas)" aria-label={`Ubah ${label}`}
          className="rounded p-0.5 text-muted-foreground hover:text-primary" onClick={() => setDraft(value ?? '')}>
          <Pencil className="size-3.5" />
        </button> : null}
        <button type="button" title={marked ? 'Batal tandai' : 'Tandai salah, minta diperbaiki'} aria-label={`${marked ? 'Batal tandai' : 'Tandai salah'} ${label}`} aria-pressed={marked}
          className={cn('rounded p-0.5 text-muted-foreground hover:text-destructive', marked && 'text-destructive')}
          onClick={() => setFlags((current) => { const next = { ...current }; if (marked) delete next[flagKey]; else next[flagKey] = active ?? ''; return next; })}>
          <Flag className={cn('size-3.5', marked && 'fill-destructive')} />
        </button>
      </div> : null}
    </div>
    {marked ? <div className="mb-1.5 space-y-1.5">
      <ReasonChips options={reasons} value={flags[flagKey]} cursor={cursor} onChange={(reason) => setFlags((current) => ({ ...current, [flagKey]: reason }))} />
      <Input className="h-8 text-xs" value={flags[flagKey]} maxLength={300} placeholder={`Alasan lain, mis. ${label} salah ketik`} aria-label={`Alasan revisi ${label}`}
        onChange={(e) => { const reason = e.target.value; setFlags((current) => ({ ...current, [flagKey]: reason })); }} />
    </div> : null}
  </div>;
}

/**
 * Review of one recipient, photo by photo: a carousel (arrow keys, zoom,
 * thumbnails) on the left, the recipient's data and the photo checks on the
 * right. Photos are approved as they come (POS Mesin may arrive a day early);
 * a new or replaced photo needs its own check. A approves the photo shown,
 * Shift + A every new photo; marked photos go back to the field.
 */
export function ReviewDialog({ scheduleId, slot, onClose, onNext, onStep }: {
  scheduleId: string; slot: number | null; onClose: () => void;
  onNext: (current: number) => void; onStep: (current: number, step: number) => void;
}) {
  const detail = useSlotDetail(scheduleId, slot);
  const canReview = useCan('monitoring.review');
  // Copying and removing photos is for the admins.
  const canEditPhotos = useCan('monitoring.manage') && canReview;
  const queryClient = useQueryClient();
  const [index, setIndex] = useState(0);
  const zoom = useRef<ZoomHandle>(null);
  const [flags, setFlags] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const rotation = useRotateFile(scheduleId);
  const reasons = useQuickReasons().data;
  const [picker, setPicker] = usePicker();
  const [confirmAll, setConfirmAll] = useState(false);
  const [help, setHelp] = useState(false);
  const [removing, setRemoving] = useState(false);
  // The photo being dragged and the slot it is over.
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  useEffect(() => { setIndex(0); setFlags({}); setNote(''); setPicker(null); setConfirmAll(false); setRemoving(false); setDragId(null); setOverId(null); }, [slot, scheduleId, setPicker]);

  const data = detail.data;
  const photos = useMemo(() => (data ? photosOf(data) : []), [data]);
  const current = photos[Math.min(index, Math.max(photos.length - 1, 0))];
  // Leaving a rotated file shows its rotated version when coming back.
  const focusRotation = rotation.focus;
  useEffect(() => focusRotation('photo', current?.id), [focusRotation, current?.id]);
  useEffect(() => setRemoving(false), [current?.id]);
  // Opens on the first photo, not on a slot without one.
  const openedId = data?.slot.id;
  useEffect(() => {
    setIndex(Math.max(photos.findIndex((p) => !p.empty), 0));
    // Only when another recipient is loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openedId]);
  const reviewOf = (id: string) => (id === 'ba' ? data?.ba?.review ?? undefined : data?.reviews[id]);
  const checkable = photos.filter(isCheckable);
  const missing = photos.filter((p) => p.empty && p.required).length;
  const flagged = Object.keys(flags);
  const fresh = checkable.filter((p) => !reviewOf(p.id) && flags[p.id] === undefined);
  const approvedCount = checkable.filter((p) => reviewOf(p.id)?.status === 'approved').length;
  const rejectedCount = checkable.filter((p) => reviewOf(p.id)?.status === 'rejected').length;

  /**
   * After a check: show the result, go to the next photo still to check after
   * the one just checked (photos skipped earlier come after the end, so A
   * keeps moving forward), or the next recipient.
   */
  const settle = (result: SlotDetail, from?: string) => {
    queryClient.setQueryData(slotKey(scheduleId, slot!), result);
    void queryClient.invalidateQueries({ queryKey: [...monitoringKey, 'overview'] });
    void queryClient.invalidateQueries({ queryKey: [...monitoringKey, 'queue', scheduleId] });
    const list = photosOf(result);
    const open = (i: number) => isCheckable(list[i]) && !(list[i].id === 'ba' ? result.ba?.review : result.reviews[list[i].id]) && flags[list[i].id] === undefined;
    // From the photo just checked (or the start when several were approved at once).
    const at = list.findIndex((p) => p.id === from);
    const left = nextOpenIndex(list.length, at < 0 ? list.length - 1 : at, open);
    if (left >= 0) { setIndex(left); return; }
    if (Object.keys(flags).length === 0) onNext(slot!);
  };
  const approve = useMutation({
    // The BA Perorangan is approved on its own endpoint; then the recipient is read again.
    mutationFn: async (ids: string[]) => {
      if (ids.includes('ba') && data?.ba) await approveBA(scheduleId, [data.ba.key]);
      const photoIds = ids.filter((id) => id !== 'ba');
      return photoIds.length ? approvePhotos(scheduleId, slot!, photoIds) : loadSlot(scheduleId, slot!);
    },
    onSuccess: (result, ids) => { setConfirmAll(false); settle(result, ids.length === 1 ? ids[0] : undefined); },
    onError: (e) => toast.error(e.message),
  });
  const revise = useMutation({
    mutationFn: async () => {
      if (flags.ba !== undefined && data?.ba) await requestBARevision(scheduleId, [{ key: data.ba.key, reason: flags.ba.trim() }], note.trim());
      const marks = flagged.filter((id) => id !== 'ba').map((id) => {
        const field = fieldOf(id);
        return field ? { field, reason: flags[id].trim() } : { media_id: id, reason: flags[id].trim() };
      });
      return marks.length
        ? requestRevision(scheduleId, slot!, { flags: marks, note: note.trim() })
        : loadSlot(scheduleId, slot!);
    },
    onSuccess: (result) => {
      const count = flagged.length;
      setFlags({}); setNote('');
      queryClient.setQueryData(slotKey(scheduleId, slot!), result);
      void queryClient.invalidateQueries({ queryKey: monitoringKey });
      toast.success(`${count} item dikirim untuk revisi`);
      if (!photosOf(result).some((p) => isCheckable(p) && !(p.id === 'ba' ? result.ba?.review : result.reviews[p.id]))) onNext(slot!);
    },
    onError: (e) => toast.error(e.message),
  });
  /** Shows the photos after a copy or removal, on the item given. */
  const showMedia = (n: number, result: SlotDetail, at: (p: Photo) => boolean) => {
    queryClient.setQueryData(slotKey(scheduleId, n), result);
    void queryClient.invalidateQueries({ queryKey: [...monitoringKey, 'overview'] });
    void queryClient.invalidateQueries({ queryKey: [...monitoringKey, 'queue', scheduleId] });
    // Another recipient may be open by now.
    if (n !== shownSlot.current) return;
    const i = photosOf(result).findIndex(at);
    if (i >= 0) setIndex(i);
  };
  const shownSlot = useRef(slot);
  useEffect(() => { shownSlot.current = slot; }, [slot]);
  const copy = useMutation({
    mutationFn: ({ n, source, target }: { n: number; source: Photo; target: Photo }) => changeSlotMedia(scheduleId, n, 'copy', { media_id: source.id, documentation_slot_id: target.docId }),
    onSuccess: (result, { n, source, target }) => {
      showMedia(n, result, (p) => p.docId === target.docId && !!p.file && !photos.some((old) => old.id === p.id));
      toast.success(`${source.label} disalin ke ${target.label}`);
    },
    onError: (e) => toast.error(e.message),
  });
  const restore = useMutation({
    mutationFn: ({ n, photo }: { n: number; photo: Photo }) => changeSlotMedia(scheduleId, n, 'restore', { media_id: photo.id }),
    onSuccess: (result, { n, photo }) => showMedia(n, result, (p) => p.id === photo.id),
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: ({ n, photo }: { n: number; photo: Photo }) => changeSlotMedia(scheduleId, n, 'remove', { media_id: photo.id }),
    onSuccess: (result, { n, photo }) => {
      setRemoving(false);
      setFlags((value) => { const next = { ...value }; delete next[photo.id]; return next; });
      showMedia(n, result, (p) => p.docId === photo.docId);
      toast.success(`${photo.label} dihapus`, { duration: 10_000, action: { label: 'Urungkan', onClick: () => restore.mutate({ n, photo }) } });
    },
    onError: (e) => toast.error(e.message),
  });
  // Moves a photo to another slot; on a photo of a full slot the two trade places.
  const move = useMutation({
    mutationFn: ({ n, source, target, swapWith }: { n: number; source: Photo; target: Photo; swapWith?: string }) =>
      changeSlotMedia(scheduleId, n, 'move', { media_id: source.id, documentation_slot_id: target.docId, swap_with_media_id: swapWith }),
    onSuccess: (result, { n, source, target, swapWith }) => {
      showMedia(n, result, (p) => p.id === source.id);
      toast.success(swapWith ? `${source.label} ditukar dengan ${target.label}` : `${source.label} dipindah ke ${target.label}`);
    },
    onError: (e) => toast.error(e.message),
  });
  const busy = approve.isPending || revise.isPending || copy.isPending || move.isPending || remove.isPending || restore.isPending;
  const s = data?.slot;
  // Data still flagged from an earlier revision (not corrected yet), by field.
  const activeData = Object.fromEntries((s?.revision_flags ?? []).filter((f) => f.field).map((f) => [f.field!, f.reason]));
  const canApproveCurrent = canReview && !!current && isCheckable(current) && reviewOf(current.id)?.status !== 'approved' && flags[current.id] === undefined;
  // The photo itself turns (saved to its file); not the signature, the BA or a video.
  const canRotate = canReview && !!current?.file && !current.video && current.id !== 'signature' && current.id !== 'ba';

  const toggleFlag = (id: string, on: boolean) => setFlags((value) => {
    const next = { ...value };
    if (on) next[id] = next[id] ?? reviewOf(id)?.reason ?? ''; else delete next[id];
    return next;
  });
  // Quick reasons for the photo shown (its own first, then the ones for any photo) and for data.
  const photoReasons = useMemo(() => [...new Set([...(reasons?.by_slot[current?.code ?? ''] ?? []), ...(reasons?.photo ?? [])])], [reasons, current?.code]);
  const dataReasons = reasons?.data ?? [];
  const canFlagCurrent = canReview && !!current && isCheckable(current);
  // A turn still being saved would be lost in the copy or the removal.
  const turning = (p: Photo) => rotation.saving('photo', p.id) || rotation.unsaved('photo', p.id);
  const canMove = (p?: Photo) => canEditPhotos && !!p?.file && !busy && !turning(p);
  const canRemove = canMove(current);
  const dragged = photos.find((p) => p.id === dragId);
  const startCopy = (source: Photo | undefined, target: Photo) => {
    if (slot === null || !source || busy || source.docId === target.docId) return;
    if (takesCopyOf(target, source)) copy.mutate({ n: slot, source, target });
    else toast.error(target.docId && !target.room ? `${target.label} sudah penuh, hapus dulu fotonya` : `${source.label} tidak bisa disalin ke sini`);
  };
  const startMove = (source: Photo | undefined, target: Photo) => {
    if (slot === null || !source || busy) return;
    const plan = planDrop(source, target);
    if (plan.action === 'move') move.mutate({ n: slot, source, target, swapWith: plan.swapWith });
    else if (source.docId !== target.docId) toast.error(plan.reason);
  };
  /** Whether the dragged photo can go on this item (a move, or a swap with it). */
  const takesMove = (target: Photo) => planDrop(dragged, target).action === 'move';
  /** Drop handlers of an item: any item shows whether it takes the dragged photo. */
  const dropOn = (target: Photo) => (dragged && target.docId ? {
    onDragOver: (e: DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = takesMove(target) ? 'move' : 'none'; setOverId(target.id); },
    onDragLeave: () => setOverId((id) => (id === target.id ? null : id)),
    onDrop: (e: DragEvent) => { e.preventDefault(); setDragId(null); setOverId(null); startMove(dragged, target); },
  } : {});
  const dragFrom = (photo: Photo) => (canMove(photo) ? {
    draggable: true,
    onDragStart: (e: DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', photo.id); setDragId(photo.id); },
    onDragEnd: () => { setDragId(null); setOverId(null); },
  } : {});
  // R: a tap marks the photo shown (again: unmarks it); holding it picks a piece of data.
  const hold = useHoldKey(
    () => {
      if (!canFlagCurrent) return;
      const marked = flags[current.id] !== undefined;
      if (marked && picker?.kind === 'photo') { toggleFlag(current.id, false); setPicker(null); return; }
      if (!marked) toggleFlag(current.id, true);
      setPicker({ kind: 'photo', cursor: 0 });
    },
    () => { if (canReview) setPicker({ kind: 'fields', cursor: 0 }); },
    () => {
      if (picker?.kind !== 'fields') return;
      const field = fieldOrder[picker.cursor];
      setFlags((value) => (value[fieldKey(field)] !== undefined ? value : { ...value, [fieldKey(field)]: activeData[field] ?? '' }));
      setPicker({ kind: 'field', field, cursor: 0 });
    },
  );

  useEffect(() => {
    if (slot === null) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      // Browser shortcuts (Ctrl+R, Ctrl+A) stay the browser's.
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (removing) {
        if (key === 'Enter' && canRemove && slot !== null) remove.mutate({ n: slot, photo: current! });
        else if (key === 'Escape') setRemoving(false);
        else return;
      } else if (confirmAll) {
        if (key === 'Enter' && !busy) approve.mutate(fresh.map((p) => p.id));
        else if (key === 'Escape') setConfirmAll(false);
        else return;
      } else if (help && (key === 'Escape' || key === '?')) setHelp(false);
      else if (picker && key === 'Escape') setPicker(null);
      else if (picker && (key === 'ArrowUp' || key === 'ArrowDown')) {
        const size = picker.kind === 'fields' ? fieldOrder.length : picker.kind === 'photo' ? photoReasons.length : dataReasons.length;
        if (size > 0) setPicker({ ...picker, cursor: (picker.cursor + (key === 'ArrowDown' ? 1 : size - 1)) % size });
      } else if (picker && picker.kind !== 'fields' && (key === ' ' || (key === 'Enter' && !event.shiftKey))) {
        const flagKey = picker.kind === 'photo' ? current?.id : fieldKey(picker.field);
        const phrase = (picker.kind === 'photo' ? photoReasons : dataReasons)[picker.cursor];
        if (flagKey && phrase) setFlags((value) => (value[flagKey] === undefined ? value : { ...value, [flagKey]: togglePhrase(value[flagKey], phrase) }));
      } else if (event.shiftKey && (key === 'ArrowRight' || key === 'ArrowLeft')) { if (slot !== null && !event.repeat) onStep(slot, key === 'ArrowRight' ? 1 : -1);
      } else if (key === 'ArrowRight') { setPicker(null); setIndex((i) => Math.min(i + 1, photos.length - 1)); }
      else if (key === 'ArrowLeft') { setPicker(null); setIndex((i) => Math.max(i - 1, 0)); }
      else if (key === '+' || key === '=') zoom.current?.zoomIn();
      else if (key === '-') zoom.current?.zoomOut();
      else if (key === '0') zoom.current?.reset();
      else if (key === 'q' && canRotate) rotation.rotate('photo', current.id, -90);
      else if (key === 'e' && canRotate) rotation.rotate('photo', current.id, 90);
      else if (key === 'r') hold.down(event.repeat);
      else if (key === '?') setHelp(true);
      else if (key === 'Delete' && canRemove) setRemoving(true);
      else if (key === 'Enter' && event.shiftKey && canReview && flagged.length > 0 && !busy) revise.mutate();
      else if (key === 'a' && event.shiftKey) { if (!event.repeat && canReview && fresh.length > 0 && !busy) approve.mutate(fresh.map((p) => p.id)); }
      else if (key === 'a' && canApproveCurrent && !busy) approve.mutate([current.id]);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onKeyUp = (event: KeyboardEvent) => { if (event.key.toLowerCase() === 'r') hold.up(); };
    // Capture phase: the dialog's own focus handling must not take the arrow keys.
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('keyup', onKeyUp, true); };
  });

  /** Corrects one field here; a completed recipient's final BA then needs a new print. */
  const saveData = async (field: string, value: string) => {
    const result = await editSlotData(scheduleId, slot!, field, value);
    queryClient.setQueryData(slotKey(scheduleId, slot!), result);
    void queryClient.invalidateQueries({ queryKey: [...monitoringKey, 'queue', scheduleId] });
    toast.success(`${dataFields[field]?.label ?? field} diperbarui${result.slot.status === 'completed' ? ' · finalisasi ulang BA Perorangan tanggal ini' : ''}`);
  };
  const dataRow = (field: string, value?: string | null, mono?: boolean, label = dataFields[field].label) =>
    <FlagInfo key={field} label={label} value={value} mono={mono} flagKey={fieldKey(field)} flags={flags} setFlags={setFlags} active={activeData[field]} canFlag={canReview}
      onSave={(next) => saveData(field, next)} reasons={dataReasons}
      highlight={picker?.kind === 'fields' && fieldOrder[picker.cursor] === field} cursor={picker?.kind === 'field' && picker.field === field ? picker.cursor : undefined} />;
  const currentReview = current ? reviewOf(current.id) : undefined;

  return <Dialog open={slot !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="flex h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 ring-0 sm:max-w-none">
      <div className="flex items-center gap-2 border-b px-4 py-2.5 pr-12">
        <Button variant="ghost" size="icon-sm" aria-label="Pelanggan sebelumnya" title="Pelanggan sebelumnya (Shift + ←)" onClick={() => slot !== null && onStep(slot, -1)}><ChevronLeft /></Button>
        <div className="min-w-0 flex-1">
          <DialogTitle className="truncate">#{slot} · {s?.full_name ?? 'Memuat…'}</DialogTitle>
          <DialogDescription className="truncate text-xs">{data ? `${data.regency_name} · ${checkable.length} foto · ${approvedCount} disetujui · ${fresh.length} baru${rejectedCount ? ` · ${rejectedCount} ditolak` : ''}${missing ? ` · ${missing} slot wajib kosong` : ''}` : ' '}</DialogDescription>
        </div>
        {([['Bukan petani', s?.confirmation?.ktp_farmer === false], ['Beda nama', s?.confirmation?.name_differs], ['Diwakilkan', s?.confirmation?.represented], ['Pengganti', s?.confirmation?.substitute]] as const).map(([label, on]) => (on
          ? <span key={label} className="hidden rounded-md bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-900 sm:inline dark:bg-violet-950/50 dark:text-violet-200">{label}</span> : null))}
        {data?.state ? <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium', stateLabels[data.state].tone)}>{stateLabels[data.state].label}</span> : null}
        <Button variant="ghost" size="icon-sm" aria-label="Pelanggan berikutnya" title="Pelanggan berikutnya (Shift + →)" onClick={() => slot !== null && onStep(slot, 1)}><ChevronRight /></Button>
      </div>
      {detail.isPending ? <p className="m-auto text-sm text-muted-foreground">Memuat dokumentasi…</p>
        : detail.isError || !data || !s ? <p className="m-auto text-sm text-destructive">{detail.error?.message ?? 'Data tidak ditemukan'}</p>
        : <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_400px]">
          <div className="flex min-h-0 flex-col bg-neutral-950">
            <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
              <ShortcutHelp open={help} onClose={() => setHelp(false)} />
              {current?.id === 'ba' && data.ba ? <BADocument ref={zoom} key={data.ba.key + data.ba.uploaded_at} item={data.ba} />
                : current?.empty ? <div {...dropOn(current)} className={cn('mx-16 flex w-full max-w-xl flex-col items-center gap-3 rounded-xl border-2 border-dashed border-white/25 p-8 text-center text-sm text-neutral-300',
                  overId === current.id && 'border-primary bg-primary/20')}>
                  <ImageOff className="size-8 opacity-60" />
                  <p><b>{current.label}</b> belum ada fotonya{current.required ? ' (wajib)' : ' (opsional)'}.</p>
                  {canEditPhotos && photos.some((p) => takesCopyOf(current, p)) ? <>
                    <p className="text-xs opacity-70">Seret foto dari bawah ke slot ini untuk memindahkannya, atau pilih foto untuk disalin:</p>
                    <div className="flex max-h-56 flex-wrap justify-center gap-2 overflow-y-auto">{photos.filter((p) => takesCopyOf(current, p)).map((p) => <button key={p.id} type="button" disabled={!canMove(p)}
                      aria-label={`Salin ${p.label}`} title={`Salin ${p.label}`} className="relative size-20 overflow-hidden rounded-md border border-white/20 hover:border-white disabled:opacity-40" onClick={() => startCopy(p, current)}>
                      {p.video ? <video src={p.url} preload="metadata" className="size-full object-cover" /> : <img src={p.url} alt="" draggable={false} className="size-full object-cover" />}
                      <span className="absolute inset-x-0 bottom-0 truncate bg-black/70 px-1 text-[10px]">{p.label}</span>
                    </button>)}</div>
                  </> : null}
                </div>
                : current ? (current.video
                ? <video key={current.id} src={current.url} controls className="max-h-full max-w-full" />
                : <ZoomableImage ref={zoom} src={rotation.src('photo', current.id, current.url)} alt={current.label} rotation={rotation.angle('photo', current.id)}
                  onRotate={canRotate ? (delta) => rotation.rotate('photo', current.id, delta) : undefined} rotating={rotation.saving('photo', current.id)} />)
                : <p className="text-sm text-neutral-400">Belum ada foto</p>}
              {current ? <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-2 rounded-md bg-black/60 px-2.5 py-1 text-xs text-white">
                {stageLabels[current.stage] ?? current.stage} · {current.label} <span className="opacity-70">({index + 1}/{photos.length})</span>
                {currentReview?.status === 'approved' ? <span className="rounded bg-emerald-500 px-1.5 font-semibold">Disetujui</span>
                  : currentReview?.status === 'rejected' ? <span className="rounded bg-destructive px-1.5 font-semibold">Ditolak</span>
                  : current.empty ? <span className="rounded bg-neutral-500 px-1.5 font-semibold">Kosong</span>
                  : current.id !== 'signature' ? <span className="rounded bg-amber-400 px-1.5 font-semibold text-neutral-900">Baru</span> : null}
              </div> : null}
              {current && flags[current.id] !== undefined ? <div className="pointer-events-none absolute inset-0 ring-4 ring-destructive ring-inset" /> : null}
              <Button variant="secondary" size="icon" className="absolute top-1/2 left-3 -translate-y-1/2 opacity-80" aria-label="Foto sebelumnya" disabled={index === 0} onClick={() => setIndex((i) => i - 1)}><ChevronLeft /></Button>
              <Button variant="secondary" size="icon" className="absolute top-1/2 right-3 -translate-y-1/2 opacity-80" aria-label="Foto berikutnya" disabled={index >= photos.length - 1} onClick={() => setIndex((i) => i + 1)}><ChevronRight /></Button>
            </div>
            <div className="flex items-end gap-3 overflow-x-auto border-t border-white/10 px-2 pt-4 pb-2">
              {posGroups(photos).map((group) => <div key={group[0].photo.id} role="group" aria-label={stageLabels[group[0].photo.stage] ?? group[0].photo.stage}
                className={cn('relative flex min-w-36 shrink-0 gap-2 rounded-lg border-2 p-1.5 pt-3', group.some(({ i }) => i === index) ? 'border-sky-400 bg-sky-400/10' : 'border-neutral-400 bg-white/5')}>
                <span className={cn('absolute -top-2.5 left-2 rounded px-1.5 text-[11px] leading-[1.125rem] font-semibold whitespace-nowrap', group.some(({ i }) => i === index) ? 'bg-sky-400 text-neutral-950' : 'bg-neutral-400 text-neutral-950')}>{stageLabels[group[0].photo.stage] ?? group[0].photo.stage} {posCount(group.map(({ photo }) => photo))}</span>
                {group.map(({ photo, i }) => {
                const review = reviewOf(photo.id);
                const marked = flags[photo.id] !== undefined;
                return <button key={photo.id} type="button" onClick={() => setIndex(i)} title={photo.empty ? `${photo.label}: belum ada foto` : photo.label} {...dragFrom(photo)} {...dropOn(photo)}
                  className={cn('relative size-16 shrink-0 overflow-hidden rounded-md border-2 bg-neutral-800', i === index ? 'border-white' : 'border-transparent opacity-70 hover:opacity-100', marked && 'border-destructive opacity-100', photo.empty && 'border-dashed border-neutral-500', photo.empty && photo.required && 'border-amber-500',
                    dragged && takesMove(photo) && 'border-emerald-400 opacity-100', overId === photo.id && takesMove(photo) && 'ring-2 ring-emerald-400', photo.id === dragId && 'opacity-40')}>
                  {photo.id === 'ba' ? <span className="flex size-full items-center justify-center bg-white text-[11px] font-bold text-neutral-800">BA</span>
                    : photo.empty ? <span className="flex size-full items-center justify-center pb-3 text-neutral-400"><ImageOff className="size-5" /></span>
                    : photo.video ? <video src={photo.url} preload="metadata" className="size-full object-cover" /> : <img src={photo.url} alt="" loading="lazy" draggable={false} className="size-full object-cover" />}
                  {marked || review?.status === 'rejected' ? <Flag className="absolute top-1 right-1 size-3.5 fill-destructive text-destructive" />
                    : review?.status === 'approved' ? <CircleCheck className="absolute top-1 right-1 size-4 fill-emerald-500 text-white" />
                    : isCheckable(photo) ? <span className="absolute top-1 right-1 size-2.5 rounded-full bg-amber-400 ring-2 ring-neutral-900" title="Belum dicek" /> : null}
                  <span className="absolute inset-x-0 bottom-0 truncate bg-black/60 px-1 text-[10px] text-white">{photo.label}</span>
                </button>;
                })}
              </div>)}
            </div>
          </div>
          <aside className="flex min-h-0 flex-col border-l">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
              {current ? <section className="rounded-lg border p-3">
                <p className="text-sm font-medium">{current.label}</p>
                <p className="text-xs text-muted-foreground">{stageLabels[current.stage]}{current.file?.captured_at ? ` · diambil ${formatTime(current.file.captured_at)}` : ''}</p>
                {current.file?.latitude != null && current.file.longitude != null ? <a className="mt-1 inline-flex items-center gap-1 text-xs text-primary hover:underline" target="_blank" rel="noreferrer"
                  href={`https://www.google.com/maps?q=${current.file.latitude},${current.file.longitude}`}><MapPin className="size-3" />{current.file.latitude.toFixed(5)}, {current.file.longitude.toFixed(5)}</a> : null}
                {currentReview ? <p className={cn('mt-2 rounded-md px-2 py-1 text-xs', currentReview.status === 'approved' ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200' : 'bg-destructive/10 text-destructive')}>
                  {currentReview.status === 'approved' ? 'Disetujui' : `Ditolak${currentReview.reason ? `: ${currentReview.reason}` : ''}`} · {currentReview.reviewed_by} · {formatTime(currentReview.reviewed_at)}
                </p> : null}
                {current.empty ? <p className="mt-2 rounded-md bg-muted px-2 py-1 text-xs">Belum ada foto{current.required ? ', slot ini wajib diisi' : ''}.</p> : null}
                {canReview && isCheckable(current) ? <div className="mt-3 space-y-2">
                  <Button size="sm" className="w-full" disabled={busy || !canApproveCurrent} onClick={() => approve.mutate([current.id])} title="Pintasan: A">
                    <Check />{currentReview?.status === 'approved' ? 'Sudah disetujui' : 'Setujui foto ini'}
                  </Button>
                  <Label className="flex items-center gap-2 font-normal">
                    <Checkbox checked={flags[current.id] !== undefined} onCheckedChange={(checked) => toggleFlag(current.id, checked === true)} />Tandai salah, minta diganti <kbd className="ml-auto text-[10px] text-muted-foreground">R</kbd>
                  </Label>
                  {flags[current.id] !== undefined ? <>
                    <ReasonChips options={photoReasons} value={flags[current.id]} cursor={picker?.kind === 'photo' ? picker.cursor : undefined}
                      onChange={(reason) => setFlags((value) => ({ ...value, [current.id]: reason }))} />
                    <Input value={flags[current.id]} maxLength={300} placeholder="Alasan lain, mis. KTP buram" aria-label="Alasan revisi foto"
                      onChange={(e) => setFlags((value) => ({ ...value, [current.id]: e.target.value }))} />
                  </> : null}
                  {current.file && canEditPhotos ? removing ? <div className="space-y-2 rounded-lg bg-destructive/5 p-2.5 text-xs" role="alertdialog" aria-label="Konfirmasi hapus foto">
                    <p>Hapus <b>{current.label}</b>?{s.status === 'completed' ? ' Nomor bagi tetap selesai, tetapi petugas tidak bisa mengunggah penggantinya dari HP. Isi slot ini dengan salinan foto lain, atau pakai revisi jika petugas yang harus mengganti.' : ' Petugas bisa mengunggah foto baru.'}</p>
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" className="flex-1" disabled={busy} onClick={() => setRemoving(false)}>Batal <kbd className="ml-1 text-[10px] opacity-60">Esc</kbd></Button>
                      <Button variant="destructive" size="sm" className="flex-1" disabled={!canRemove} onClick={() => slot !== null && remove.mutate({ n: slot, photo: current })}><Trash2 />Hapus <kbd className="ml-1 text-[10px] opacity-60">Enter</kbd></Button>
                    </div>
                  </div> : <div className="flex items-center justify-between gap-2">
                    <MoveMenu photo={current} targets={moveTargets(current, photos)} disabled={!canRemove} onPick={(target) => startMove(current, target)} />
                    <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={!canRemove} title="Pintasan: Del" onClick={() => setRemoving(true)}><Trash2 />Hapus foto</Button>
                  </div> : null}
                </div> : null}
              </section> : null}
              {flagged.length > 0 ? <section>
                <h3 className="mb-1 text-xs font-semibold text-destructive uppercase">Ditandai ({flagged.length})</h3>
                <ul className="space-y-1">{flagged.map((id) => {
                  const field = fieldOf(id);
                  const photo = field ? undefined : photos.find((p) => p.id === id);
                  return <li key={id}><button type="button" className="w-full rounded-md bg-destructive/5 px-2 py-1 text-left text-xs hover:bg-destructive/10" onClick={() => { if (!field) setIndex(photos.findIndex((p) => p.id === id)); }}>
                    <span className="font-medium">{field ? `Data · ${dataFields[field]?.label ?? field}` : photo?.label}</span>{flags[id] ? `: ${flags[id]}` : ''}
                  </button></li>;
                })}</ul>
              </section> : null}
              <section>
                <h3 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">Pelanggan</h3>
                <dl>
                  {dataRow('full_name', s.full_name)}
                  {dataRow('nik', s.nik, true)}
                  {dataRow('sector_identifier', s.sector_identifier, true, data.program_type === 'fisherman' ? 'No. KUSUKA' : 'No. kartu tani')}
                  <Info label="Nomor bagi">#{s.slot_number}</Info>
                  {dataRow('village', s.village)}
                  {dataRow('district', s.district)}
                  {dataRow('address', s.address)}
                  {dataRow('phone_number', s.phone_number)}
                </dl>
              </section>
              <ConfirmationInfo confirmation={s.confirmation} row={(label, value) => <Info key={label} label={label}>{value}</Info>} />
              {data.replacement ? <section>
                <h3 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">Penerima diganti</h3>
                <dl>
                  <Info label="Sebelumnya">{data.replacement.old_name}</Info>
                  <Info label="Alasan">{data.replacement.reason}</Info>
                  <Info label="Oleh">{data.replacement.replaced_by} · {formatTime(data.replacement.replaced_at)}</Info>
                </dl>
              </section> : null}
              <section>
                <h3 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">Peralatan</h3>
                <dl>
                  {dataRow('machine_serial_number', s.machine_serial_number, true)}
                  {dataRow('converter_serial_number', s.converter_serial_number, true, 'Konverter')}
                  <Info label="Selang" mono>{s.hose_serial_number}</Info>
                </dl>
              </section>
              <section>
                <h3 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">Penyerahan</h3>
                <dl>
                  <Info label="Tanggal">{s.distribution_date ?? '-'}</Info>
                  <Info label="Selesai">{s.status === 'completed' ? formatTime(data.completed_at) : 'Belum selesai'}</Info>
                  <Info label="Petugas">{data.completed_by}</Info>
                  <Info label="Titik serah">{s.handover_location_name}</Info>
                </dl>
              </section>
            </div>
            {canReview ? <div className="space-y-2 border-t p-3">
              {flagged.length > 0 ? <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Catatan revisi (opsional)" aria-label="Catatan revisi" /> : null}
              {confirmAll ? <ApproveAllConfirm count={fresh.length} what="foto baru" busy={busy} onCancel={() => setConfirmAll(false)} onConfirm={() => approve.mutate(fresh.map((p) => p.id))} />
              : <>
              {flagged.length > 0 ? <p className="text-xs text-muted-foreground">{s.status === 'completed' && flagged.some((id) => id !== 'ba')
                  ? <>Nomor bagi tetap selesai, jadi BA tetap bisa dicetak. Foto yang ditandai diganti dan data dibetulkan langsung, tanpa diselesaikan ulang. </>
                  : null}Petugas dan leader kabupaten mendapat notifikasi untuk memperbaiki {flagged.length} item.</p> : null}
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" disabled={busy || flagged.length === 0} onClick={() => revise.mutate()}><Flag />Kirim revisi{flagged.length ? ` (${flagged.length})` : ''} <kbd className="ml-1 text-[10px] opacity-60">Shift+Enter</kbd></Button>
                <Button className="flex-1" disabled={busy || fresh.length === 0} onClick={() => setConfirmAll(true)} title="Pintasan: Shift + A">
                  <CheckCheck />{fresh.length ? `Setujui ${fresh.length} foto baru` : 'Semua sudah dicek'}
                </Button>
              </div>
              </>}
              {fresh.length === 0 && flagged.length === 0 ? <Button variant="ghost" size="sm" className="w-full" onClick={() => slot !== null && onNext(slot)}><SkipForward />Pelanggan berikutnya yang ada foto baru</Button> : null}
              <p className="text-center text-[11px] text-muted-foreground">← → foto · Shift+← → pelanggan · Q/E putar · R revisi · tahan R data · A setujui · ? bantuan</p>
            </div> : <div className="border-t p-3">
              <Button variant="outline" className="w-full" onClick={() => slot !== null && onNext(slot)}><SkipForward />Berikutnya ada foto baru</Button>
            </div>}
          </aside>
        </div>}
    </DialogContent>
  </Dialog>;
}
