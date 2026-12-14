import { ChevronLeft, ChevronRight, Download, Maximize } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { DataState } from '@/components/DataState';
import { Button } from '@/components/ui/button';
import { toggleFullscreen, usePageKeys } from './usePageKeys';

const PdfCanvasPreview = lazy(() => import('./PdfCanvasPreview'));

type Props = {
  blob?: Blob;
  isPending: boolean;
  isError: boolean;
  label: string;
  errorDescription?: string;
  /** Halaman awal yang ditampilkan (fragment #page=N pada viewer PDF browser). */
  page?: number;
};

// Browser tanpa penampil PDF bawaan (Chrome Android) atau layar ponsel memakai
// pdf.js; iframe di ponsel hanya menampilkan tombol "Open" atau halaman pertama.
function needsCanvasPreview() {
  if (typeof window === 'undefined') return false;
  const noViewer = typeof navigator !== 'undefined' && navigator.pdfViewerEnabled === false;
  const narrow = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches;
  return noViewer || narrow;
}

/**
 * Menampilkan pratinjau PDF langsung di halaman, bukan lewat tombol yang
 * membuka tab baru. Desktop memakai penampil PDF browser (iframe); ponsel
 * memakai pdf.js. Dipakai bersama oleh seluruh panel Berita Acara.
 *
 * Toolbar halaman: ‹ › dan tombol ← → (PageUp/PageDown, Home/End) saat kursor
 * di atas preview, F layar penuh, D unduh.
 */
export function PdfPreview({ blob, isPending, isError, label, errorDescription, page }: Props) {
  const [url, setUrl] = useState('');
  const [canvasMode] = useState(needsCanvasPreview);
  const [current, setCurrent] = useState(page ?? 1);
  const [count, setCount] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const download = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (!blob) {
      setUrl('');
      setCount(0);
      return;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    let stop = false;
    void import('./pdfPageCount').then(({ countPdfPages }) => countPdfPages(blob)).then((pages) => { if (!stop) setCount(pages); }).catch(() => { if (!stop) setCount(0); });
    return () => { stop = true; URL.revokeObjectURL(next); };
  }, [blob]);
  useEffect(() => { setCurrent(page ?? 1); }, [page, blob]);

  usePageKeys(box, {
    page: current,
    count,
    setPage: setCurrent,
    onFullscreen: () => toggleFullscreen(box.current),
    onDownload: () => download.current?.click(),
  });

  if (isPending) return <DataState kind="loading" title="Menyiapkan preview" description={`Membuat pratinjau ${label}.`} />;
  if (isError) return <DataState kind="error" title="Preview belum dapat dimuat" description={errorDescription || 'Lengkapi konfigurasi dokumen, lalu coba lagi.'} />;
  if (!url || !blob) return <DataState kind="empty" title="Preview belum tersedia" description="Lengkapi data agar pratinjau dapat ditampilkan." />;
  const go = (next: number) => setCurrent(Math.min(Math.max(next, 1), Math.max(count, 1)));
  return <div ref={box} tabIndex={-1} className="grid gap-2 bg-background outline-none">
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#323639] px-2 py-1 text-sm text-white">
      <div className="flex items-center gap-1">
        <Button size="icon-sm" variant="ghost" className="text-white hover:bg-white/10 hover:text-white" aria-label="Halaman sebelumnya" disabled={current <= 1} onClick={() => go(current - 1)}><ChevronLeft /></Button>
        <span className="min-w-16 text-center tabular-nums" aria-live="polite">{count > 0 ? `${current} / ${count}` : `Hal. ${current}`}</span>
        <Button size="icon-sm" variant="ghost" className="text-white hover:bg-white/10 hover:text-white" aria-label="Halaman berikutnya" disabled={count > 0 && current >= count} onClick={() => go(current + 1)}><ChevronRight /></Button>
      </div>
      <span className="hidden text-xs text-white/60 lg:inline">← → halaman · F layar penuh · D unduh</span>
      <div className="flex items-center gap-1">
        <Button size="icon-sm" variant="ghost" className="text-white hover:bg-white/10 hover:text-white" aria-label="Layar penuh" onClick={() => toggleFullscreen(box.current)}><Maximize /></Button>
        <Button size="icon-sm" variant="ghost" className="text-white hover:bg-white/10 hover:text-white" aria-label="Unduh preview" nativeButton={false} render={<a ref={download} href={url} download={`${label}.pdf`} />}><Download /></Button>
      </div>
    </div>
    {canvasMode
      ? <Suspense fallback={<DataState kind="loading" title="Menyiapkan preview" description={`Memuat penampil ${label}.`} />}>
        <PdfCanvasPreview blob={blob} label={label} page={current} />
      </Suspense>
      // key memaksa iframe dimuat ulang saat halaman berganti; viewer PDF
      // browser tidak selalu bereaksi pada perubahan fragment saja.
      : <iframe key={current} title={`Preview ${label}`} src={current > 1 || page ? `${url}#page=${current}` : url} className="h-[75vh] w-full rounded-lg border bg-muted/10 [:fullscreen_&]:h-[calc(100vh-3.5rem)]" />}
  </div>;
}
