import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Camera, ChevronLeft, ChevronRight, Lightbulb, Maximize, Minus, Plus, RotateCw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

const MIN_ZOOM = 25;
const MAX_ZOOM = 400;
const ZOOM_STEP = 25;
const roundButton = 'grid size-11 shrink-0 cursor-pointer place-items-center rounded-full text-white transition-colors hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-[#d7b764] focus-visible:outline-none disabled:cursor-default disabled:opacity-40';

function clampZoom(value: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

export type PreviewMediaItem = { id: string; url: string; title: string; /** Shown instead of the file name. */ heading?: string; kicker?: string; mediaType?: 'image' | 'video' | 'document' };
type Props = { items: PreviewMediaItem[]; index: number | null; onIndexChange: (index: number | null) => void; /** Shown under the photo, to compare with. */ details?: string[]; caption?: string; action?: { label: string; run: () => void } };
type PointSnapshot = { x: number; y: number };

// Converts a pointer's viewport coordinates into a position relative to the
// gesture surface's own center — the origin `translate()` pans around.
function focalPoint(node: HTMLElement, clientX: number, clientY: number): PointSnapshot {
  const rect = node.getBoundingClientRect();
  return { x: clientX - (rect.left + rect.width / 2), y: clientY - (rect.top + rect.height / 2) };
}

/**
 * Full-screen lightbox used for every photo/video documentation gallery in
 * the app (distribution slots, activity documentation). Images support
 * wheel/pinch/drag zoom and pan; video plays with native controls instead —
 * zoom gestures on a playing video fight with scrubbing, so they're skipped.
 */
export function MediaPreviewDialog({ items, index, onIndexChange, details = [], caption = '', action }: Props) {
  const [zoom, setZoom] = useState(100);
  const [pan, setPan] = useState<PointSnapshot>({ x: 0, y: 0 });
  const [turn, setTurn] = useState(0);
  const [isGesturing, setIsGesturing] = useState(false);
  const open = index !== null;
  const item = index !== null ? (items[index] ?? null) : null;
  const isVideo = item?.mediaType === 'video';
  const pointersRef = useRef(new Map<number, PointSnapshot>());
  const panOriginRef = useRef<{ pan: PointSnapshot; x: number; y: number } | null>(null);
  const pinchOriginRef = useRef<{ distance: number; zoom: number; focal: PointSnapshot } | null>(null);

  useEffect(() => {
    if (!open) return;
    setZoom(100);
    setPan({ x: 0, y: 0 });
    setTurn(0);
    pointersRef.current.clear();
    panOriginRef.current = null;
    pinchOriginRef.current = null;
    setIsGesturing(false);
  }, [open, item?.id]);
  useEffect(() => {
    if (!open || items.length < 2) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') onIndexChange(index! < items.length - 1 ? index! + 1 : 0);
      else if (event.key === 'ArrowLeft') onIndexChange(index! > 0 ? index! - 1 : items.length - 1);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, index, items.length, onIndexChange]);

  if (!item || index === null) return null;

  // Zooms while keeping whichever point of the image sits under `focal`
  // (container-center-relative) visually fixed in place — the same anchored
  // feel as a native photo app, instead of always zooming from the middle.
  const applyZoom = (nextZoom: number, focal: PointSnapshot = { x: 0, y: 0 }) => {
    const clamped = clampZoom(nextZoom);
    const ratio = clamped / zoom;
    setPan((current) => ({ x: focal.x * (1 - ratio) + current.x * ratio, y: focal.y * (1 - ratio) + current.y * ratio }));
    setZoom(clamped);
  };
  const resetZoom = () => { setZoom(100); setPan({ x: 0, y: 0 }); };

  // React attaches onWheel as a passive listener, so preventDefault() inside
  // a synthetic handler is a silent no-op (and logs a console warning on
  // every tick). A native non-passive listener is required instead. Base UI
  // mounts the dialog's portaled content a tick after `open` flips true, so
  // a ref callback (which fires exactly when the node appears/disappears)
  // is used rather than a useEffect keyed on `open`, which would attach
  // before the node exists and never retry.
  const attachGestureNode = (node: HTMLDivElement | null) => {
    if (!node || isVideo) return;
    const handleWheel = (event: globalThis.WheelEvent) => {
      event.preventDefault();
      applyZoom(Math.round(zoom * (event.deltaY < 0 ? 1.4 : 1 / 1.4)), focalPoint(node, event.clientX, event.clientY));
    };
    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => node.removeEventListener('wheel', handleWheel);
  };

  // One pointer drags to pan; two pointers pinch-zoom anchored at their
  // midpoint. Pointer Events (unlike Touch Events) aren't forced passive by
  // React, so no native-listener workaround is needed here.
  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (isVideo) return;
    const node = event.currentTarget;
    node.setPointerCapture?.(event.pointerId);
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    setIsGesturing(true);
    if (pointersRef.current.size === 2) {
      panOriginRef.current = null;
      const [a, b] = Array.from(pointersRef.current.values());
      pinchOriginRef.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom, focal: focalPoint(node, (a.x + b.x) / 2, (a.y + b.y) / 2) };
    } else if (pointersRef.current.size === 1) {
      panOriginRef.current = { pan, x: event.clientX, y: event.clientY };
    }
  };
  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size === 2 && pinchOriginRef.current) {
      const [a, b] = Array.from(pointersRef.current.values());
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      applyZoom(Math.round(pinchOriginRef.current.zoom * (distance / pinchOriginRef.current.distance)), pinchOriginRef.current.focal);
      return;
    }
    if (panOriginRef.current && pointersRef.current.size === 1) {
      setPan({ x: panOriginRef.current.pan.x + (event.clientX - panOriginRef.current.x), y: panOriginRef.current.pan.y + (event.clientY - panOriginRef.current.y) });
    }
  };
  const endPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) pinchOriginRef.current = null;
    if (pointersRef.current.size === 0) { panOriginRef.current = null; setIsGesturing(false); }
  };
  const handleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (isVideo) return;
    if (zoom > 100) { resetZoom(); return; }
    applyZoom(200, focalPoint(event.currentTarget, event.clientX, event.clientY));
  };
  const goPrev = () => onIndexChange(index > 0 ? index - 1 : items.length - 1);
  const goNext = () => onIndexChange(index < items.length - 1 ? index + 1 : 0);
  const hasMultiple = items.length > 1;

  return <Dialog open={open} onOpenChange={(next) => { if (!next) onIndexChange(null); }}>
    <DialogContent
      showCloseButton={false}
      aria-label={`Preview ${item.title}`}
      className="flex h-dvh max-h-dvh w-screen max-w-none! flex-col gap-0 overflow-hidden rounded-none border-0 bg-[#0d1410] p-0 text-white ring-0 sm:max-w-none"
    >
      <DialogTitle className="sr-only">{`Preview ${item.title}`}</DialogTitle>
      <DialogDescription className="sr-only">
        {isVideo ? 'Gunakan kontrol pemutar video.' : 'Gunakan kontrol zoom, roda mouse, atau cubit layar untuk memeriksa detail foto; geser untuk menggeser tampilan saat diperbesar.'}
        {hasMultiple ? ' Gunakan panah kiri/kanan untuk pindah berkas.' : ''}
      </DialogDescription>

      <header className="flex shrink-0 items-center gap-3 px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
        <div className="min-w-0 flex-1">
          {item.kicker ? <p className="truncate text-xs text-white/60">{item.kicker}</p> : null}
          <p className="line-clamp-2 text-[15px] leading-snug font-semibold">{item.heading ?? item.title}</p>
        </div>
        {hasMultiple && <span className="shrink-0 rounded-full bg-white/10 px-2.5 py-1 text-xs font-semibold tabular-nums">{index + 1}/{items.length}</span>}
        <button type="button" aria-label="Tutup preview" className={roundButton} onClick={() => onIndexChange(null)}><X className="size-5" aria-hidden="true" /></button>
      </header>

      <div
        ref={attachGestureNode}
        aria-label="Area preview foto"
        className={cn('relative min-h-0 flex-1 touch-none overflow-hidden select-none [container-type:size]', isVideo ? 'cursor-default' : isGesturing ? 'cursor-grabbing' : 'cursor-grab')}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onDoubleClick={handleDoubleClick}
      >
        <div className="absolute inset-0 flex items-center justify-center">
          {isVideo
            ? <video src={item.url} controls autoPlay preload="metadata" className="max-h-full max-w-full object-contain" />
            : <img
                src={item.url}
                alt={item.title}
                draggable={false}
                onDragStart={(event) => event.preventDefault()}
                className={cn('rounded-md object-contain', !isGesturing && 'transition-transform duration-150 motion-reduce:transition-none')}
                style={{
                  // Turned on its side, the photo fits the area the other way round.
                  maxWidth: turn % 180 ? '100cqh' : '100cqw', maxHeight: turn % 180 ? '100cqw' : '100cqh',
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom / 100})${turn ? ` rotate(${turn}deg)` : ''}`,
                }}
              />}
        </div>
        {/* A tap on an arrow must not start a pan. */}
        {hasMultiple && <>
          <button type="button" className={cn(roundButton, 'absolute top-1/2 left-2 -translate-y-1/2 bg-black/45')} aria-label="Foto sebelumnya" onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()} onClick={goPrev}><ChevronLeft className="size-6" aria-hidden="true" /></button>
          <button type="button" className={cn(roundButton, 'absolute top-1/2 right-2 -translate-y-1/2 bg-black/45')} aria-label="Foto berikutnya" onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()} onClick={goNext}><ChevronRight className="size-6" aria-hidden="true" /></button>
        </>}
      </div>

      <footer className="shrink-0 space-y-3 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {!isVideo && <div className="mx-auto flex w-fit items-center rounded-full bg-white/10 px-1">
          <button type="button" className={roundButton} aria-label="Perkecil foto" disabled={zoom <= MIN_ZOOM} onClick={() => applyZoom(zoom - ZOOM_STEP)}><Minus className="size-4" aria-hidden="true" /></button>
          <span className="w-12 text-center text-xs font-semibold tabular-nums" aria-label="Tingkat zoom foto">{zoom}%</span>
          <button type="button" className={roundButton} aria-label="Perbesar foto" disabled={zoom >= MAX_ZOOM} onClick={() => applyZoom(zoom + ZOOM_STEP)}><Plus className="size-4" aria-hidden="true" /></button>
          <span className="mx-1 h-5 w-px bg-white/20" aria-hidden="true" />
          <button type="button" className={roundButton} aria-label="Putar foto" onClick={() => { setTurn(turn + 90); resetZoom(); }}><RotateCw className="size-4" aria-hidden="true" /></button>
          {(zoom !== 100 || pan.x !== 0 || pan.y !== 0) && <button type="button" className={roundButton} aria-label="Reset zoom" onClick={resetZoom}><Maximize className="size-4" aria-hidden="true" /></button>}
        </div>}
        {details.length > 0 && <div className="mx-auto max-w-xl"><p className="text-xs text-white/60">Di data</p>{details.map((line, i) => <p key={i} className={i ? 'text-sm' : 'font-bold'}>{line}</p>)}</div>}
        {caption && <p className="mx-auto flex max-w-xl gap-2 text-sm whitespace-pre-line"><Lightbulb className="mt-0.5 size-4 shrink-0 text-[#d7b764]" aria-hidden="true" /><span>{caption}</span></p>}
        {action && <Button type="button" className="mx-auto flex h-12 w-full max-w-xl text-base font-semibold" onClick={action.run}><Camera aria-hidden="true" />{action.label}</Button>}
      </footer>
    </DialogContent>
  </Dialog>;
}
