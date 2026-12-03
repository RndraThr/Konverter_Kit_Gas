import { useQuery } from '@tanstack/react-query';
import { FileText, Users } from 'lucide-react';
import { useState } from 'react';
import { DataState } from '@/components/DataState';
import { apiRequest } from '@/lib/api';
import { ScanPagesDialog } from './FullScanBar';
import { fullScanPath, scanThumbPath, type ScanPreview } from './fullScan';

type Props = { scheduleID: string; document: string; date: string; label: string; version: string };
type Opened = { title: string; first: number; last: number; start: number };

/**
 * Preview pindaian lengkap yang dipecah per penerima: daftar penerima dengan
 * thumbnail halaman pertamanya muncul langsung (gambar kecil, dimuat saat
 * terlihat dan disimpan browser), lalu satu penerima dibuka halaman demi
 * halaman. Server hanya membaca yang sudah disiapkan saat pindaian dipecah.
 */
export function ScanGallery({ scheduleID, document, date, label, version }: Props) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const preview = useQuery({
    queryKey: ['bast', 'full-scan', 'gallery', scheduleID, document, date, version],
    queryFn: () => apiRequest<{ data: ScanPreview }>(fullScanPath(scheduleID, document, date, 'preview')),
    staleTime: Infinity,
  });
  if (preview.isPending) return <DataState kind="loading" title="Memuat pindaian" description="Menyiapkan daftar penerima." />;
  if (preview.isError) return <DataState kind="error" title="Pindaian belum dapat dimuat" description="Coba muat ulang." action={{ label: 'Coba lagi', onClick: () => preview.refetch() }} />;
  const data = preview.data.data;
  const thumbs = new Set(data.thumbs);
  const byRecipient = data.recipients.length > 0;
  const tiles = byRecipient
    ? data.recipients.map((r) => ({ key: `s${r.slot_number}`, page: r.page_start, first: r.page_start, last: r.page_end, title: `#${r.slot_number}${r.full_name ? ` ${r.full_name}` : ''}`, caption: `${r.page_end - r.page_start + 1} halaman` }))
    : Array.from({ length: data.page_count }, (_, i) => ({ key: `p${i + 1}`, page: i + 1, first: 1, last: data.page_count, title: `Halaman ${i + 1}`, caption: '' }));

  return <section className="grid gap-3" aria-label={`Pindaian ${label}`}>
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      {byRecipient ? <Users className="size-4" aria-hidden="true" /> : <FileText className="size-4" aria-hidden="true" />}
      {byRecipient
        ? `Pindaian ${label}: ${data.recipients.length} penerima, ${data.page_count} halaman. Klik penerima untuk membuka halamannya.`
        : `Pindaian ${label}: ${data.page_count} halaman. Pembagian per penerima sedang disiapkan server.`}
    </p>
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6">
      {tiles.map((tile) => <li key={tile.key}>
        <button
          type="button"
          className="group grid w-full gap-1.5 rounded-lg border bg-card p-2 text-left transition-colors hover:border-primary hover:bg-primary/5 focus-visible:outline-2 focus-visible:outline-primary"
          onClick={() => setOpened({ title: tile.title, first: tile.first, last: tile.last, start: tile.page })}
        >
          <span className="grid aspect-[1/1.414] place-items-center overflow-hidden rounded border bg-muted/40">
            {thumbs.has(tile.page)
              ? <img src={scanThumbPath(scheduleID, document, date, tile.page, version)} alt="" loading="lazy" decoding="async" className="size-full object-contain" />
              : <span className="text-xs text-muted-foreground">Hal. {tile.page}</span>}
          </span>
          <span className="truncate text-sm font-medium">{tile.title}</span>
          {tile.caption && <span className="text-xs text-muted-foreground">{tile.caption}</span>}
        </button>
      </li>)}
    </ul>
    {opened && <ScanPagesDialog
      scheduleID={scheduleID} document={document} date={date}
      label={`${label} · ${opened.title}`} pageCount={data.page_count}
      firstPage={opened.first} lastPage={opened.last}
      startPage={opened.start}
      onClose={() => setOpened(null)}
    />}
  </section>;
}
