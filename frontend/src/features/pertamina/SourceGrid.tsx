import { CheckCircle2, ChevronLeft, ChevronRight, Eye, FileText } from 'lucide-react';
import { DataState } from '../../components/DataState';
import { Button } from '../../components/ui/button';
import { cn } from '../../lib/utils';
import { useSources } from './api';
import type { SourceItem } from './types';
import { formatDate, isImage } from './types';

export function sourceKey(item: { source_type: string; source_id: string }) {
  return `${item.source_type}/${item.source_id}`;
}

export function SourceThumb({ item, className }: { item: { mime_type: string; content_url: string; name?: string; filename?: string }; className?: string }) {
  if (isImage(item.mime_type)) {
    return <img src={item.content_url} alt="" loading="lazy" className={cn('size-full object-cover', className)} />;
  }
  return <div className={cn('flex size-full flex-col items-center justify-center gap-1 bg-muted text-muted-foreground', className)}>
    <FileText className="size-7" aria-hidden="true" />
    <span className="text-[10px] font-medium uppercase">{item.mime_type === 'application/pdf' ? 'PDF' : 'File'}</span>
  </div>;
}

/** Paged grid of Konkit files of one group, with selectable tiles. */
export function SourceGrid({ targetID, regencyID, group, date, page, onPageChange, selected, onToggle, onPreview }: {
  targetID: string;
  regencyID: string;
  group: string;
  date: string;
  page: number;
  onPageChange: (page: number) => void;
  selected: Set<string>;
  onToggle: (item: SourceItem) => void;
  onPreview?: (item: SourceItem) => void;
}) {
  const sources = useSources(targetID, { regency_id: regencyID, group, date, page });
  const data = sources.data?.data;
  if (!group) return <DataState kind="empty" title="Pilih sumber file" description="Pilih jenis dokumentasi terlebih dahulu." />;
  if (sources.isPending) return <DataState kind="loading" title="Memuat file" description="Mengambil file dari Konkit." />;
  if (sources.isError || !data) return <DataState kind="error" title="File belum dapat dimuat" description="Periksa koneksi lalu coba lagi." action={{ label: 'Coba lagi', onClick: () => sources.refetch() }} />;
  if (!data.items.length) return <DataState kind="empty" title="Tidak ada file" description={date ? 'Tidak ada file pada tanggal ini. Coba kosongkan filter tanggal.' : 'Belum ada file di sumber ini untuk Kab/Kota ini.'} />;
  const pages = Math.max(1, Math.ceil(data.total / data.page_size));
  return <div className="space-y-3">
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {data.items.map((item) => {
        const active = selected.has(sourceKey(item));
        return <li key={sourceKey(item)} className={cn('group relative overflow-hidden rounded-lg border bg-card', active && 'ring-2 ring-primary')}>
          <button type="button" className="block w-full text-left" onClick={() => onToggle(item)} aria-pressed={active} aria-label={`${active ? 'Batal pilih' : 'Pilih'} ${item.name}`}>
            <div className="aspect-[4/3] w-full overflow-hidden"><SourceThumb item={item} /></div>
            <div className="space-y-0.5 p-2">
              <p className="truncate text-xs font-medium" title={item.name}>{item.name}</p>
              <p className="truncate text-[11px] text-muted-foreground" title={item.label}>{formatDate(item.date)} · {item.label}</p>
            </div>
          </button>
          {active ? <CheckCircle2 className="absolute top-2 left-2 size-5 rounded-full bg-background text-primary" aria-hidden="true" /> : null}
          <button type="button" onClick={() => (onPreview ? onPreview(item) : window.open(item.content_url, '_blank', 'noopener'))} className="absolute top-2 right-2 rounded-md bg-background/90 p-1 opacity-0 shadow-sm transition group-hover:opacity-100 focus:opacity-100" aria-label={`Lihat ${item.name}`}>
            <Eye className="size-3.5" aria-hidden="true" />
          </button>
        </li>;
      })}
    </ul>
    <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
      <span>{data.total} file</span>
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={page <= 1} onClick={() => onPageChange(page - 1)} aria-label="Halaman sebelumnya"><ChevronLeft aria-hidden="true" /></Button>
        <span className="tabular-nums">{page} / {pages}</span>
        <Button type="button" size="sm" variant="outline" disabled={page >= pages} onClick={() => onPageChange(page + 1)} aria-label="Halaman berikutnya"><ChevronRight aria-hidden="true" /></Button>
      </div>
    </div>
  </div>;
}
