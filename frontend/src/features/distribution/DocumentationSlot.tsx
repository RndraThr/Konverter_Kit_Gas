import { Camera, CheckCircle2, CircleAlert, Clock3, ImagePlus, Images, MapPin, RefreshCw, Trash2, UploadCloud, Video, X } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { type DragEvent, lazy, type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { sameTarget, uploadQueue, useUploadCompletions, useUploadJobs, type UploadJob, type UploadTarget } from '../../lib/uploadQueue';
import { useObjectURL } from '../../lib/useObjectURL';
import type { DataResponse, MediaFile, MediaStorageState, SlotSummary } from './types';
import styles from './Distribution.module.css';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { MediaPreviewDialog } from '@/components/MediaPreviewDialog';
import { cn } from '@/lib/utils';
import type { CapturedPhoto } from '../camera/types';
import { shrinkGalleryImage } from '../camera/shrinkGalleryImage';
import { ensureSendableImage, UNREADABLE_PHOTO_MESSAGE } from '../../lib/imageBytes';
import { HEIC_ACCEPT, prepareImageUploads, toUploadableImage } from '../../lib/heic';
import { useSlotPlace } from './SlotPlace';
import { keepPhoto } from '@/lib/offline/photos';
import { useWatermarkProgram } from '../camera/WatermarkProgramContext';
import { useSlotExample } from './slotExamples';
import { usesPhoneCamera } from '../camera/distributionCamera';
import { getFix, type Fix } from '../camera/location';

const WatermarkCamera = lazy(() => import('../camera/WatermarkCamera'));

type Incoming = { file: File; source: 'camera' | 'gallery'; capturedAt: Date; latitude: number | null; longitude: number | null };
const acceptedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const acceptedVideoTypes = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
const imageAccept = `image/jpeg,image/png,image/webp,${HEIC_ACCEPT}`;
const videoAccept = 'video/mp4,video/webm,video/quicktime';
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
const LOCATION_REQUIRED_CAMERA = 'Slot ini mewajibkan lokasi GPS. Aktifkan izin lokasi lalu ambil ulang foto.';
const LOCATION_REQUIRED_GALLERY = 'Slot ini mewajibkan foto dari kamera dengan lokasi GPS.';

type Props = {
  slot: SlotSummary;
  canManage: boolean;
  canRetryMove?: boolean;
  onChanged: (slot: SlotSummary) => void;
  onRetryMove?: (file: MediaFile) => void;
  /** Extra controls under the slot, e.g. adding or removing an on-demand slot. */
  actions?: ReactNode;
  /** Photos the central monitoring marked wrong: media id to reason. */
  flags?: Record<string, string>;
  /** May replace a marked photo, also once the distribution is completed. */
  canReplace?: boolean;
  /** A photo was taken or picked and is now being uploaded. */
  onPhoto?: (photo: File) => void;
  /** What the photo is compared with, shown under it. */
  previewLines?: string[];
};

const storageStateCopy: Record<MediaStorageState, { label: string; detail?: string }> = {
  staging: { label: 'Tersimpan sementara', detail: 'Menunggu tanggal dan penerima' },
  moving: { label: 'Sedang diunggah ke Drive' },
  final: { label: 'Sudah diunggah ke Drive' },
  move_failed: { label: 'Pemindahan gagal — akan dicoba kembali' },
};

export function DocumentationSlot({ slot, canManage, canRetryMove = false, onChanged, onRetryMove, actions, flags = {}, canReplace = false, onPhoto, previewLines }: Props) {
  const [files, setFiles] = useState<MediaFile[]>(slot.files ?? []);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState('');
  const [moveError, setMoveError] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [exampleOpen, setExampleOpen] = useState(false);
  const example = useSlotExample(slot.code);
  const programId = useWatermarkProgram();
  const filesRef = useRef(files);
  // The marked photo the next upload replaces (set by its "Ganti" button).
  const replaceRef = useRef<string | null>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  useEffect(() => setFiles(slot.files ?? []), [slot.files]);
  useEffect(() => { filesRef.current = files; }, [files]);
  useEffect(() => { if (previewIndex !== null && previewIndex >= files.length) setPreviewIndex(null); }, [files.length, previewIndex]);

  // Unggahan berjalan di antrian aplikasi (lib/uploadQueue), jadi tetap
  // diproses saat halaman ini ditinggalkan atau dimuat ulang.
  const place = useSlotPlace();
  const target = useMemo<UploadTarget | null>(() => (slot.id ? { kind: 'distribution-slot', slotId: slot.id, ...(place ? { place: { ...place, code: slot.code } } : {}) } : null), [place, slot.code, slot.id]);
  const allJobs = useUploadJobs();
  const queue = useMemo(() => (target ? allJobs.filter((job) => sameTarget(job.target, target)) : []), [allJobs, target]);

  const publish = (nextFiles: MediaFile[]) => {
    filesRef.current = nextFiles;
    setFiles(nextFiles);
    onChanged({ ...slot, files: nextFiles, status: nextFiles.length >= (slot.min_files ?? 0) ? 'complete' : 'missing' });
  };
  useUploadCompletions(({ job, response }) => {
    if (!target || !sameTarget(job.target, target)) return;
    const data = (response as DataResponse<MediaFile> | undefined)?.data;
    const replaced = job.fields.find(([key]) => key === 'replace_media_id')?.[1];
    if (data && !filesRef.current.some((file) => file.id === data.id)) publish([...filesRef.current.filter((file) => file.id !== replaced), data]);
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiRequest<void>(`/api/v1/distribution/media/${id}`, { method: 'DELETE' }),
    onSuccess: (_, id) => publish(files.filter((file) => file.id !== id)),
  });
  const retryMove = useMutation({
    mutationFn: (id: string) => apiRequest<DataResponse<MediaFile>>(`/api/v1/distribution/media/${id}/retry-move`, { method: 'POST' }),
    onSuccess: ({ data }) => {
      setMoveError('');
      publish(files.map((file) => file.id === data.id ? data : file));
      onRetryMove?.(data);
    },
    onError: (cause) => setMoveError(cause instanceof Error ? cause.message : 'Pemindahan media belum dapat dicoba kembali.'),
  });

  const required = slot.min_files ?? 0;
  const maxFiles = slot.max_files ?? 1;
  const complete = files.length >= required;
  const inputSource = slot.input_source ?? 'both';
  const mediaKind = slot.media_kind ?? 'image';
  const allowsImages = mediaKind !== 'video';
  const allowsVideos = mediaKind !== 'image';
  const mediaLabel = mediaKind === 'image' ? 'foto' : mediaKind === 'video' ? 'video' : 'media';
  const acceptedTypes = [allowsImages ? imageAccept : '', allowsVideos ? videoAccept : ''].filter(Boolean).join(',');
  const remainingCapacity = Math.max(0, maxFiles - files.length - queue.length);
  const canAddMore = canManage && remainingCapacity > 0;

  const requireLocation = slot.require_location === true;

  // Validates and queues files. Capacity is read from the queue at call time, because
  // gallery images arrive after an async resize and the render-time value may be stale by then.
  const enqueue = (items: Incoming[], replace: string | null = null) => {
    if (!items.length || !target) return;
    const incoming = replace ? items.slice(0, 1) : items;
    const queued = uploadQueue.getSnapshot().filter((job) => sameTarget(job.target, target)).length;
    let remaining = Math.max(0, maxFiles - filesRef.current.length - queued + (replace ? 1 : 0));
    const capacity = remaining;
    const accepted: Incoming[] = [];
    let rejectedType = false, rejectedCapacity = false, rejectedImageSize = false, rejectedVideoSize = false, rejectedLocation = false;
    for (const item of incoming) {
      const { file } = item;
      const isImage = acceptedImageTypes.has(file.type);
      const isVideo = acceptedVideoTypes.has(file.type);
      if ((!isImage && !isVideo) || (isImage && !allowsImages) || (isVideo && !allowsVideos)) { rejectedType = true; continue; }
      if (isImage && requireLocation && item.source === 'gallery') { rejectedLocation = true; continue; }
      if (isImage && file.size > MAX_IMAGE_BYTES) { rejectedImageSize = true; continue; }
      if (isVideo && file.size > MAX_VIDEO_BYTES) { rejectedVideoSize = true; continue; }
      if (remaining <= 0) { rejectedCapacity = true; continue; }
      accepted.push(item);
      remaining -= 1;
    }
    if (rejectedLocation) setFileError(LOCATION_REQUIRED_GALLERY);
    else if (rejectedImageSize) setFileError('Ukuran foto maksimal 25 MiB.');
    else if (rejectedVideoSize) setFileError('Ukuran video maksimal 500 MiB.');
    else if (rejectedType) setFileError(mediaKind === 'video' ? 'Gunakan video MP4, WebM, atau MOV.' : mediaKind === 'image_video' ? 'Gunakan foto JPEG, PNG, WebP atau video MP4, WebM, MOV.' : 'Gunakan file JPEG, PNG, atau WebP.');
    else if (rejectedCapacity) setFileError(`Hanya ${capacity} ${mediaLabel} lagi yang dapat ditambahkan pada slot ini.`);
    else setFileError('');
    if (!accepted.length) return;
    const refused = uploadQueue.refuses(accepted.reduce((sum, item) => sum + item.file.size, 0));
    if (refused) { setFileError(refused); return; }
    for (const item of accepted) {
      if (item.source === 'camera') void keepPhoto(item.file, `${slot.label}${place ? ` · #${place.number}` : ''}`);
      const fields: [string, string][] = [['source', item.source], ['file_size', String(item.file.size)], ['captured_at', item.capturedAt.toISOString()]];
      if (item.latitude !== null && item.longitude !== null) fields.push(['latitude', String(item.latitude)], ['longitude', String(item.longitude)]);
      if (replace) fields.push(['replace_media_id', replace]);
      uploadQueue.enqueue({ target, label: `Pendistribusian · ${slot.label}`, fields, file: item.file });
    }
    const photo = accepted.find((item) => acceptedImageTypes.has(item.file.type));
    if (photo) onPhoto?.(photo.file);
  };

  // Photos are checked by their bytes first: a phone may label HEIC or an
  // unreadable file as JPEG. Those are converted to JPEG, or refused right
  // away instead of being refused by the server after waiting in the queue.
  const enqueueChecked = async (items: Incoming[], replace: string | null = null) => {
    const checked = await Promise.all(items.map(async (item) => {
      const { file } = item;
      const maybeImage = file.type.startsWith('image/') || (!file.type && /\.(jpe?g|png|webp|hei[cf])$/i.test(file.name));
      if (!maybeImage || !allowsImages) return item;
      const sendable = await ensureSendableImage(file);
      return sendable ? { ...item, file: sendable } : null;
    }));
    const usable = checked.filter((item): item is Incoming => item !== null);
    enqueue(usable, replace);
    if (usable.length < items.length) setFileError(UNREADABLE_PHOTO_MESSAGE);
  };

  const fromFiles = (list: File[], source: 'camera' | 'gallery'): Incoming[] =>
    list.map((file) => ({ file, source, capturedAt: new Date(file.lastModified || Date.now()), latitude: null, longitude: null }));

  const chooseMany = async (fileList: FileList | null | undefined, source: 'camera' | 'gallery', replace: string | null = null) => {
    const picked = Array.from(fileList ?? []);
    if (!picked.length) return;
    // HEIC/HEIF (iPhone) becomes JPEG first; then it is handled like any photo.
    let heicError = '';
    const incoming = allowsImages ? await prepareImageUploads(picked, { onError: (message) => { heicError = message; } }) : picked;
    // Gallery photos are shrunk before upload (videos untouched); rejected ones are not worth resizing.
    const shrink = source === 'gallery' && !requireLocation;
    if (incoming.length) {
      const prepared = shrink ? await Promise.all(incoming.map((file) => (acceptedImageTypes.has(file.type) && allowsImages ? shrinkGalleryImage(file) : file))) : incoming;
      await enqueueChecked(fromFiles(prepared, source), replace);
    }
    // Shown after the others were queued, which clears the message.
    if (heicError) setFileError(heicError);
  };

  // The phone's own camera: the position is looked up while it is open.
  const phoneCamera = useRef<HTMLInputElement>(null);
  const phoneFix = useRef<Promise<Fix | null>>(Promise.resolve(null));
  const takePhonePhoto = async (file?: File) => {
    const replace = replaceRef.current;
    replaceRef.current = null;
    if (!file) return;
    let jpeg: File;
    try {
      jpeg = await toUploadableImage(file);
    } catch (error) {
      setFileError(error instanceof Error ? error.message : UNREADABLE_PHOTO_MESSAGE);
      return;
    }
    const [photo, fix] = await Promise.all([shrinkGalleryImage(jpeg), phoneFix.current]);
    if (requireLocation && !fix) { setFileError(LOCATION_REQUIRED_CAMERA); return; }
    await enqueueChecked([{ file: photo, source: 'camera', capturedAt: new Date(), latitude: fix?.latitude ?? null, longitude: fix?.longitude ?? null }], replace);
  };

  const openCamera = (replace: string | null = null) => {
    setFileError('');
    replaceRef.current = replace;
    if (phoneCamera.current && usesPhoneCamera()) {
      phoneFix.current = getFix().catch(() => null);
      phoneCamera.current.click();
      return;
    }
    setCameraOpen(true);
  };
  const capturePhoto = (photo: CapturedPhoto) => {
    const replace = replaceRef.current;
    replaceRef.current = null;
    setCameraOpen(false);
    if (requireLocation && (photo.latitude === null || photo.longitude === null)) {
      setFileError(LOCATION_REQUIRED_CAMERA);
      return;
    }
    void enqueueChecked([{ file: photo.file, source: 'camera', capturedAt: photo.capturedAt, latitude: photo.latitude, longitude: photo.longitude }], replace);
  };
  // Replace a marked photo: the camera when the slot takes photos from it, else the gallery.
  const replacePhoto = (id: string) => {
    if (inputSource !== 'gallery' && allowsImages) {
      openCamera(id);
      return;
    }
    replaceRef.current = id;
    replaceInput.current?.click();
  };
  // Asked for from elsewhere on the page (the next-step bar, the stepper); a
  // photo that is there already is replaced by the new one.
  const card = useRef<HTMLElement>(null);
  const capture = useRef(() => undefined as void);
  capture.current = () => {
    const last = files.at(-1);
    if (!canManage) return;
    if (last && remainingCapacity === 0) replacePhoto(last.id);
    else if (inputSource !== 'gallery' && allowsImages) openCamera();
    else { replaceRef.current = null; replaceInput.current?.click(); }
  };
  useEffect(() => {
    const node = card.current;
    const run = () => capture.current();
    node?.addEventListener('konkit:capture', run);
    return () => node?.removeEventListener('konkit:capture', run);
  }, []);
  const replaceable = canReplace || canManage;
  const uploadError = queue.find((item) => item.status === 'error');
  // A single photo is replaced by what is dropped on its card.
  const dropReplaces = canManage && remainingCapacity === 0 && maxFiles === 1 && files.length === 1 && queue.length === 0 ? files[0].id : null;
  const droppable = canAddMore || dropReplaces !== null;
  const dropHandlers = droppable ? {
    onDragEnter: (event: DragEvent) => { event.preventDefault(); setDragging(true); },
    onDragOver: (event: DragEvent) => { event.preventDefault(); setDragging(true); },
    onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); },
    onDrop: (event: DragEvent) => { event.preventDefault(); setDragging(false); void chooseMany(event.dataTransfer.files, 'gallery', dropReplaces); },
  } : {};
  const [deleting, setDeleting] = useState<MediaFile | null>(null);
  const takesPhoto = inputSource !== 'gallery' && allowsImages;
  const picksFile = inputSource !== 'camera';
  const marked = files.filter((file) => file.id in flags);
  const fixable = replaceable ? marked.find((file) => !queue.some((job) => job.fields.some(([key, value]) => key === 'replace_media_id' && value === file.id))) : undefined;
  const tiles = files.length > 1 || (maxFiles > 1 && files.length > 0);
  const single = tiles ? undefined : files[0];
  const status = complete ? 'Lengkap' : slot.required ? 'Belum lengkap' : 'Belum diisi';
  const taken = files.at(-1)?.captured_at;
  const media = (file: MediaFile) => file.mime_type.startsWith('video/') ? <video src={file.content_url} preload="metadata" className="size-full object-cover" /> : <img src={file.content_url} alt="" className="size-full object-cover" />;
  const thumb = (file: MediaFile, size: string) => <figure key={file.id} className={cn('relative shrink-0 overflow-hidden rounded-[10px] bg-muted', size, file.id in flags && 'ring-2 ring-destructive')}>
    <button type="button" aria-label={`Lihat ${file.original_filename}`} className="absolute inset-0 size-full cursor-zoom-in rounded-[10px] focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset" onClick={() => setPreviewIndex(files.indexOf(file))}>{media(file)}</button>
    <StorageBadge state={file.storage_state} />
    {file.latitude != null && file.longitude != null ? <span title="Foto berkoordinat GPS" className="pointer-events-none absolute right-0.5 bottom-0.5 z-10 grid size-4 place-items-center rounded-full bg-white/90 text-primary"><MapPin className="size-3" aria-hidden="true" /><span className="sr-only">Berkoordinat GPS</span></span> : null}
    {canManage && tiles ? <button className={cn(styles.removeMedia, 'absolute top-0.5 right-0.5 z-10 size-6! rounded-full! bg-black/60! hover:bg-destructive!')} type="button" aria-label={`Hapus ${file.original_filename}`} title="Hapus foto" onClick={() => setDeleting(file)}><X className="size-3.5" aria-hidden="true" /></button> : null}
  </figure>;
  const button = 'inline-flex h-[38px] min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 text-[13px] font-semibold whitespace-nowrap transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';
  const filled = 'bg-primary text-primary-foreground hover:bg-primary/90', outlined = 'border border-input bg-card hover:bg-muted';

  return <article
    ref={card}
    aria-label={slot.label}
    className={cn('relative grid grid-cols-[4rem_minmax(0,1fr)] gap-x-3 rounded-xl border bg-card p-2.5 transition-colors @xl:grid-cols-[4rem_minmax(0,1fr)_15rem] @xl:items-center @xl:min-h-[5.75rem] @xl:gap-x-4 @xl:p-3', marked.length ? 'border-2 border-destructive bg-destructive/5' : 'border-border', dragging && 'border-primary')}
    {...dropHandlers}
  >
    {single ? thumb(single, 'size-16')
      : example && !tiles && queue.length === 0 ? <button type="button" aria-label={`Lihat contoh ${slot.label}`} className="relative size-16 shrink-0 cursor-zoom-in overflow-hidden rounded-[10px] bg-muted focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none" onClick={() => setExampleOpen(true)}>
        {/* No photo yet: the example, faded, shows what to take. */}
        <img src={example.image_url} alt="" className="size-full object-cover opacity-55" /><span className="absolute inset-x-0 bottom-0 bg-black/70 py-0.5 text-center text-[10px] leading-none font-bold text-white">Contoh</span>
      </button>
        : queue.length > 0 && !tiles ? <QueuedMedia job={queue[0]} slotLabel={slot.label} className="size-16" />
          : <span className="grid size-16 shrink-0 place-items-center rounded-[10px] border border-input bg-background text-muted-foreground">{mediaKind === 'video' ? <Video className="size-6" aria-hidden="true" /> : <ImagePlus className="size-6" aria-hidden="true" />}</span>}

    <div className={cn('min-w-0', example && '@xl:pr-23')}>
      <h4 className="text-sm leading-snug font-semibold">{slot.label}</h4>
      {marked.map((file) => <p key={file.id} className="mt-0.5 text-xs font-semibold text-destructive">Revisi pusat: {flags[file.id] || 'foto perlu diganti'}</p>)}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted-foreground">
        <span className={cn('rounded-full px-2 py-0.5 font-bold', complete ? 'bg-secondary text-secondary-foreground' : slot.required ? 'bg-accent text-accent-foreground' : 'bg-muted text-muted-foreground')}>{status}</span>
        {slot.required ? null : <span>Opsional</span>}
        {maxFiles > 1 ? <span>{`${files.length} ${mediaLabel}${required > 0 ? ` · min. ${required}` : ''} · maks. ${maxFiles}`}</span> : taken ? <span>{new Date(taken).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span> : null}
        {droppable && files.length === 0 ? <span className="hidden [@media(hover:hover)]:@3xl:inline">atau seret foto ke sini</span> : null}
        {requireLocation && files.length === 0 ? <span className="font-semibold text-accent-foreground">Wajib lokasi</span> : null}
        {example ? <button type="button" aria-label={`Contoh foto ${slot.label}`} title="Lihat contoh foto" className="group/contoh -my-2 -mr-1.5 ml-auto shrink-0 cursor-pointer py-2 pr-1.5 pl-1 @xl:absolute @xl:inset-y-0 @xl:right-67 @xl:m-0 @xl:flex @xl:items-center @xl:p-0" onClick={() => setExampleOpen(true)}><span className="inline-flex items-center gap-1 rounded-full border border-primary/35 bg-secondary px-2 py-0.5 text-[11.5px] font-bold text-primary transition-colors group-hover/contoh:border-primary group-hover/contoh:bg-primary group-hover/contoh:text-primary-foreground @xl:px-2.5 @xl:py-1"><Images className="size-3.5" aria-hidden="true" />Contoh</span></button> : null}
      </div>
      <StorageSummary files={files} />
      {tiles || (queue.length > 0 && files.length > 0) ? <div className="mt-2 flex flex-wrap gap-1.5">{tiles ? files.map((file) => thumb(file, 'size-14')) : null}{queue.map((item) => <QueuedMedia key={item.id} job={item} slotLabel={slot.label} className="size-14" />)}</div>
        : queue.slice(1).length ? <div className="mt-2 flex flex-wrap gap-1.5">{queue.slice(1).map((item) => <QueuedMedia key={item.id} job={item} slotLabel={slot.label} className="size-14" />)}</div> : null}
      {files.filter((file) => file.storage_state === 'move_failed').map((file) => <div key={file.id} className="mt-1 flex flex-wrap items-center gap-2 text-xs font-medium text-destructive">
        <span className="min-w-0 flex-1">{file.storage_last_error || storageStateCopy.move_failed.label}</span>
        {canRetryMove && <button type="button" className="inline-flex min-h-9 items-center gap-1 font-semibold text-primary underline-offset-4 hover:underline disabled:opacity-50" aria-label={`Coba pindahkan lagi ${file.original_filename}`} disabled={retryMove.isPending} onClick={() => { setMoveError(''); retryMove.mutate(file.id); }}><RefreshCw className="size-3.5" aria-hidden="true" />Coba lagi</button>}
      </div>)}

      {uploadError && <p role="alert" className="mt-1 text-sm text-destructive">{uploadError.file.name}: {uploadError.errorMessage ?? 'Foto belum dapat diunggah.'}</p>}
      {fileError && <p role="alert" className="mt-1 text-sm text-destructive">{fileError}</p>}
      {moveError && <p role="alert" className="mt-1 text-sm text-destructive">{moveError}</p>}
      {remove.isError && <p role="alert" className="mt-1 text-sm text-destructive">{remove.error instanceof Error ? remove.error.message : 'Foto belum dapat dihapus.'}</p>}
    </div>
    <div className="col-start-2 mt-2 empty:hidden @xl:col-start-3 @xl:row-start-1 @xl:mt-0">
      {fixable ? <>
        <p className="text-xs font-semibold">Ganti foto revisi dari</p>
        <div className="mt-1 flex gap-2">
          {takesPhoto ? <button type="button" aria-label={`Ganti ${fixable.original_filename}`} className={cn(button, filled)} onClick={() => openCamera(fixable.id)}><Camera className="size-4" aria-hidden="true" />Kamera</button> : null}
          {picksFile || !takesPhoto ? <button type="button" aria-label={takesPhoto ? `Ganti ${fixable.original_filename} dari galeri` : `Ganti ${fixable.original_filename}`} className={cn(button, takesPhoto ? outlined : filled)} onClick={() => { replaceRef.current = fixable.id; replaceInput.current?.click(); }}><ImagePlus className="size-4" aria-hidden="true" />Galeri</button> : null}
        </div>
      </> : canAddMore ? <div role="group" aria-label={`${files.length + queue.length === 0 ? 'Unggah' : 'Tambah'} ${mediaLabel} ${slot.label}${files.length + queue.length === 0 ? ' melalui galeri' : ''}`} className="flex gap-2">
        {takesPhoto ? <button type="button" aria-label="Buka kamera" className={cn(styles.captureControl, button, filled)} onClick={() => openCamera()}><Camera className="size-4" aria-hidden="true" />Kamera</button> : null}
        {inputSource !== 'gallery' && allowsVideos ? <label className={cn(styles.captureControl, button, allowsImages ? outlined : filled)}><Video className="size-4" aria-hidden="true" />Rekam<input className="sr-only" aria-label="Rekam video" type="file" accept={videoAccept} capture="environment" onChange={(event) => { void chooseMany(event.target.files, 'camera'); event.target.value = ''; }} /></label> : null}
        {picksFile ? <label className={cn(styles.captureControl, button, takesPhoto || (inputSource !== 'gallery' && allowsVideos) ? outlined : filled)}><ImagePlus className="size-4" aria-hidden="true" />Galeri<input className="sr-only" aria-label="Pilih galeri" type="file" accept={acceptedTypes} multiple onChange={(event) => { void chooseMany(event.target.files, 'gallery'); event.target.value = ''; }} /></label> : null}
      </div> : canManage && single ? <div className="flex gap-2">
        <button type="button" aria-label={`Foto ulang ${slot.label}`} className={cn(button, outlined)} onClick={() => replacePhoto(single.id)}><RefreshCw className="size-4" aria-hidden="true" />Ganti foto</button>
        <button type="button" aria-label={`Hapus ${single.original_filename}`} title="Hapus foto" className={cn(styles.removeMedia, 'size-[38px]! rounded-lg! border! border-solid! border-input! bg-card! text-destructive! hover:bg-destructive/10!')} onClick={() => setDeleting(single)}><Trash2 className="size-4" aria-hidden="true" /></button>
      </div> : null}
    </div>
    {actions ? <div className="col-span-full mt-2">{actions}</div> : null}

    {dragging ? <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-xl border-2 border-dashed border-primary bg-secondary/95 text-sm font-bold text-primary"><span className="flex items-center gap-2"><UploadCloud className="size-5" />{dropReplaces ? 'Lepas untuk mengganti foto' : `Lepas ${mediaLabel} di sini`}</span></div> : null}
    <input ref={replaceInput} className="sr-only" aria-hidden="true" tabIndex={-1} type="file" accept={acceptedTypes} onChange={(event) => { void chooseMany(event.target.files, 'gallery', replaceRef.current); replaceRef.current = null; event.target.value = ''; }} />
    <input ref={phoneCamera} className="sr-only" aria-hidden="true" tabIndex={-1} data-testid="phone-camera" type="file" accept={imageAccept} capture="environment" onChange={(event) => { void takePhonePhoto(event.target.files?.[0]); event.target.value = ''; }} />
    {cameraOpen && <Suspense fallback={null}><WatermarkCamera title={slot.label} programId={programId} watermark={false} onCapture={capturePhoto} onClose={() => { replaceRef.current = null; setCameraOpen(false); }} /></Suspense>}
    {example ? <MediaPreviewDialog items={[{ id: 'contoh', url: example.image_url, title: `Contoh foto ${slot.label}`, heading: slot.label, kicker: 'Contoh foto' }]} index={exampleOpen ? 0 : null} onIndexChange={(i) => setExampleOpen(i !== null)} caption={example.caption}
      action={canAddMore ? { label: takesPhoto ? 'Ambil foto sekarang' : 'Pilih foto', run: () => { setExampleOpen(false); capture.current(); } } : undefined} /> : null}
    <MediaPreviewDialog items={files.map((file) => ({ id: file.id, url: file.content_url, title: file.original_filename, heading: slot.label, kicker: [file.captured_at ? new Date(file.captured_at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '', file.source === 'camera' ? 'Kamera' : file.source === 'gallery' ? 'Galeri' : '', file.latitude != null ? 'GPS' : ''].filter(Boolean).join(' · '), mediaType: file.mime_type.startsWith('video/') ? 'video' : 'image' }))} index={previewIndex} onIndexChange={setPreviewIndex} details={previewLines} />
    <AlertDialog open={deleting !== null} onOpenChange={(open) => { if (!open) setDeleting(null); }}><AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>Hapus foto?</AlertDialogTitle><AlertDialogDescription>Foto &quot;{slot.label}&quot; akan dihapus dari server.</AlertDialogDescription></AlertDialogHeader>
      <div className="grid grid-cols-2 gap-2"><Button type="button" variant="outline" onClick={() => setDeleting(null)}>Batal</Button><Button type="button" variant="destructive" onClick={() => { if (deleting) remove.mutate(deleting.id); setDeleting(null); }}>Hapus</Button></div>
    </AlertDialogContent></AlertDialog>
  </article>;
}

/** Where a photo is: a small corner mark, the words are in the title and the summary. */
function StorageBadge({ state }: { state: MediaStorageState }) {
  const copy = storageStateCopy[state];
  const [Icon, tone] = state === 'final' ? [CheckCircle2, 'bg-primary text-primary-foreground'] : state === 'move_failed' ? [CircleAlert, 'bg-destructive text-white'] : [Clock3, 'bg-amber-500 text-white'];
  return <span title={copy.detail ? `${copy.label} · ${copy.detail}` : copy.label} className={cn('pointer-events-none absolute bottom-0.5 left-0.5 z-10 grid size-4 place-items-center rounded-full shadow-sm', tone)}>
    <Icon className="size-2.5" aria-hidden="true" /><span className="sr-only">{copy.label}</span>
  </span>;
}

/** Said only while the photos are not in their final folder yet. */
function StorageSummary({ files }: { files: MediaFile[] }) {
  if (files.some((file) => file.storage_state === 'moving')) return <p className="mt-1 text-[11.5px] text-muted-foreground">{storageStateCopy.moving.label}</p>;
  if (files.some((file) => file.storage_state === 'staging')) return <p className="mt-1 text-[11.5px] text-muted-foreground">{`${storageStateCopy.staging.label} · ${storageStateCopy.staging.detail}`}</p>;
  return null;
}

function QueuedMedia({ job, slotLabel, className }: { job: UploadJob; slotLabel: string; className: string }) {
  const previewURL = useObjectURL(job.file);
  return <figure className={cn('relative shrink-0 overflow-hidden rounded-[10px] bg-muted', className)}>
    {previewURL && (acceptedVideoTypes.has(job.file.type) ? <video src={previewURL} aria-label={`Preview ${slotLabel}`} preload="metadata" className="size-full object-cover opacity-50" /> : <img src={previewURL} alt={`Preview ${slotLabel}`} className="size-full object-cover opacity-50" />)}
    <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/50 text-center text-white *:[button]:size-7!">
      <span className="px-0.5 text-[10px] leading-tight font-medium">{job.status === 'error' ? (job.autoRetry ? 'Dicoba lagi' : 'Gagal') : job.status === 'uploading' ? `${job.progress}%` : 'Antre'}</span>
      {job.status !== 'error' && <button className={styles.removeMedia} type="button" aria-label="Batalkan unggahan" title="Batalkan unggahan" onClick={() => uploadQueue.cancel(job.id)}><X className="size-4" /></button>}
      {job.status === 'error' && <div className="flex items-center *:size-7!">
        <button className={styles.removeMedia} type="button" aria-label="Coba unggah lagi" title="Coba unggah lagi" onClick={() => uploadQueue.retry(job.id)}><RefreshCw className="size-4" /></button>
        <button className={styles.removeMedia} type="button" aria-label="Batalkan unggahan" title="Batalkan unggahan" onClick={() => uploadQueue.cancel(job.id)}><X className="size-4" /></button>
      </div>}
    </div>
  </figure>;
}
