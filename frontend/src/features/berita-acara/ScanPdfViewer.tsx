import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { apiBlobRequest, apiRequest } from '@/lib/api';
import { fullScanPath, scanThumbPath, type ScanPreview } from './fullScan';
import { toggleFullscreen, usePageKeys } from './usePageKeys';

type Props = { scheduleID: string; document: string; date: string; label: string; version: string; pageCount: number };

const ZOOMS = [50, 75, 100, 125, 150, 200];
/** Page shape before a page is drawn (A4): every page keeps its place, nothing jumps. */
const A4 = 1 / 1.4142;

/**
 * Pindaian lengkap seperti penampil PDF browser (latar abu gelap, halaman
 * putih berbayang, gulir ke bawah, zoom), tetapi dimuat bertahap: setiap
 * halaman muncul dulu sebagai thumbnail kecil yang disiapkan server, lalu
 * diganti halaman aslinya (PDF satu halaman) saat mendekati layar. PDF
 * tanggal utuh (bisa ratusan halaman) tidak pernah diunduh di sini.
 */
export function ScanPdfViewer({ scheduleID, document, date, label, version, pageCount }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(100);
  const [current, setCurrent] = useState(1);
  const preview = useQuery({
    queryKey: ['bast', 'full-scan', 'gallery', scheduleID, document, date, version],
    queryFn: () => apiRequest<{ data: ScanPreview }>(fullScanPath(scheduleID, document, date, 'preview')),
    staleTime: Infinity,
  });
  const thumbs = new Set(preview.data?.data.thumbs ?? []);

  // Page counter: the page nearest the top of the box.
  const onScroll = () => {
    const box = scroller.current;
    if (!box) return;
    const top = box.getBoundingClientRect().top;
    let page = 1;
    for (const element of box.querySelectorAll<HTMLElement>('[data-scan-page]')) {
      if (element.getBoundingClientRect().top - top > box.clientHeight / 3) break;
      page = Number(element.dataset.scanPage);
    }
    setCurrent(page);
  };

  const step = (direction: 1 | -1) => setZoom((value) => ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(value) + direction))]);
  const goTo = (page: number) => {
    setCurrent(page);
    scroller.current?.querySelector(`[data-scan-page="${page}"]`)?.scrollIntoView({ block: 'start' });
  };
  const box = useRef<HTMLDivElement>(null);
  usePageKeys(box, { page: current, count: pageCount, setPage: goTo, onZoom: step, onFullscreen: () => toggleFullscreen(box.current) });
  return <div ref={box} tabIndex={-1} className="grid gap-2 bg-background outline-none">
    <div className="flex items-center justify-between gap-2 rounded-t-lg bg-[#323639] px-3 py-1.5 text-sm text-white">
      <div className="flex items-center gap-1">
        <Button size="icon-sm" variant="ghost" className="text-white hover:bg-white/10 hover:text-white" aria-label="Halaman sebelumnya" disabled={current <= 1} onClick={() => goTo(current - 1)}><ChevronLeft /></Button>
        <span className="tabular-nums" aria-live="polite">{current} / {pageCount}</span>
        <Button size="icon-sm" variant="ghost" className="text-white hover:bg-white/10 hover:text-white" aria-label="Halaman berikutnya" disabled={current >= pageCount} onClick={() => goTo(current + 1)}><ChevronRight /></Button>
      </div>
      <span className="hidden text-xs text-white/60 lg:inline">← → halaman · + − zoom · F layar penuh</span>
      <div className="flex items-center gap-1">
        <Button size="icon-sm" variant="ghost" className="text-white hover:bg-white/10 hover:text-white" aria-label="Perkecil" disabled={zoom === ZOOMS[0]} onClick={() => step(-1)}><Minus /></Button>
        <span className="w-12 text-center tabular-nums">{zoom}%</span>
        <Button size="icon-sm" variant="ghost" className="text-white hover:bg-white/10 hover:text-white" aria-label="Perbesar" disabled={zoom === ZOOMS[ZOOMS.length - 1]} onClick={() => step(1)}><Plus /></Button>
      </div>
    </div>
    <div ref={scroller} onScroll={onScroll} title={`Preview ${label}`} className="-mt-2 h-[75vh] overflow-auto rounded-b-lg bg-[#525659] p-3">
      <div className="mx-auto grid gap-3" style={{ width: `min(${(860 * zoom) / 100}px, ${zoom}%)` }}>
        {Array.from({ length: pageCount }, (_, i) => <ScanPage
          key={i + 1}
          root={scroller}
          zoom={zoom}
          page={i + 1}
          label={label}
          thumb={thumbs.has(i + 1) ? scanThumbPath(scheduleID, document, date, i + 1, version) : undefined}
          load={() => apiBlobRequest(`${fullScanPath(scheduleID, document, date, 'page')}&page=${i + 1}`)}
          cacheKey={['bast', 'full-scan', 'page', scheduleID, document, date, i + 1, version]}
        />)}
      </div>
    </div>
  </div>;
}

type PageProps = {
  root: React.RefObject<HTMLDivElement | null>;
  /** Redraw sharp when zoomed. */
  zoom: number;
  page: number;
  label: string;
  thumb?: string;
  load: () => Promise<Blob>;
  cacheKey: unknown[];
};

/** One page: placeholder, then thumbnail, then the sharp page once near the screen. */
function ScanPage({ root, zoom, page, label, thumb, load, cacheKey }: PageProps) {
  const element = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const target = element.current;
    if (!target || near) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    // A screen ahead: the next pages are ready before they are reached.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true);
    }, { root: root.current, rootMargin: '100% 0px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [near, root]);
  const blob = useQuery({ queryKey: cacheKey, queryFn: load, enabled: near, staleTime: Infinity, retry: 2 });

  // The thumbnail stays until the sharp page is drawn over it: no blink.
  useEffect(() => {
    const target = canvas.current;
    const box = element.current;
    if (!blob.data || !target || !box) return;
    let stop = false;
    void import('./scanPageRender')
      .then(({ renderScanPage }) => renderScanPage(blob.data, target, box.clientWidth || 600, () => stop))
      .then(() => { if (!stop) setDrawn(true); })
      .catch(() => {});
    return () => { stop = true; };
  }, [blob.data, zoom]);

  return <div ref={element} data-scan-page={page} className="relative w-full overflow-hidden bg-white shadow-md" style={{ aspectRatio: A4 }}>
    {thumb && near && !drawn && <img src={thumb} alt="" className="absolute inset-0 size-full object-contain" decoding="async" />}
    {!thumb && !drawn && <span className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">{blob.isError ? `Halaman ${page} belum dapat dimuat` : `Halaman ${page}`}</span>}
    <canvas ref={canvas} aria-label={`${label} halaman ${page}`} className="absolute inset-0 size-full object-contain" style={{ visibility: drawn ? 'visible' : 'hidden' }} />
  </div>;
}
