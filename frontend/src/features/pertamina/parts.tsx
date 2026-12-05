import { Check, ChevronRight, ExternalLink, FileText, Folder } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { MediaPreviewDialog, type PreviewMediaItem } from '../../components/MediaPreviewDialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import { apiBlobRequest } from '../../lib/api';
import { cn } from '../../lib/utils';
import { PdfPreview } from '../berita-acara/PdfPreview';
import type { SourceItem } from './types';
import { formatDate, isImage } from './types';

/** Card shell in the style of the Pendistribusian workspace. */
export function Panel({ title, description, icon, actions, children, className, labelledBy }: {
  title: ReactNode; description?: ReactNode; icon?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; labelledBy: string;
}) {
  return <section aria-labelledby={labelledBy} className={cn('min-w-0 space-y-4 rounded-2xl border bg-card p-4 shadow-[0_4px_14px_#173d2b0d] sm:p-5', className)}>
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        {icon ? <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary [&>svg]:size-5" aria-hidden="true">{icon}</span> : null}
        <div className="min-w-0">
          <h2 id={labelledBy} className="text-base font-bold">{title}</h2>
          {description ? <p className="mt-0.5 text-sm text-muted-foreground">{description}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
    {children}
  </section>;
}

/** Two or three choices as one pill, like the mode switches of the distribution page. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; icon?: ReactNode }[]; onChange: (value: T) => void; label: string }) {
  return <div role="radiogroup" aria-label={label} className="inline-flex rounded-full border bg-muted/40 p-1">
    {options.map((option) => <button key={option.value} type="button" role="radio" aria-checked={value === option.value} onClick={() => onChange(option.value)}
      className={cn('inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium text-muted-foreground transition-colors [&>svg]:size-4',
        value === option.value ? 'bg-background text-foreground shadow-sm' : 'hover:text-foreground')}>
      {option.icon}{option.label}
    </button>)}
  </div>;
}

export function Crumbs({ items, onOpen }: { items: { key: string; name: string }[]; onOpen: (key: string) => void }) {
  return <nav aria-label="Lokasi folder" className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
    {items.map((item, index) => <span key={item.key || 'root'} className="flex min-w-0 items-center gap-1">
      {index > 0 ? <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
      <button type="button" onClick={() => onOpen(item.key)} aria-current={index === items.length - 1 ? 'page' : undefined}
        className={cn('max-w-48 truncate rounded-md px-1.5 py-0.5 transition-colors hover:bg-muted', index === items.length - 1 ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
        {item.name}
      </button>
    </span>)}
  </nav>;
}

function CheckDot({ checked, onToggle, label, className }: { checked: boolean; onToggle: () => void; label: string; className?: string }) {
  return <button type="button" role="checkbox" aria-checked={checked} aria-label={label} onClick={onToggle}
    className={cn('grid size-6 shrink-0 place-items-center rounded-full border-2 bg-background transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
      checked ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/40 hover:border-primary', className)}>
    {checked ? <Check className="size-3.5" strokeWidth={3} aria-hidden="true" /> : null}
  </button>;
}

/** A folder: the dot selects it for transfer, the tile opens it. */
export function FolderTile({ name, meta, badge, checked, onToggle, onOpen, selectable = true }: {
  name: string; meta?: string; badge?: ReactNode; checked?: boolean; onToggle?: () => void; onOpen: () => void; selectable?: boolean;
}) {
  return <li className={cn('group flex items-center gap-2 rounded-xl border bg-background p-2 pl-3 transition-[border-color,box-shadow,translate] duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-[0_8px_16px_-8px_#173d2b40]', checked && 'border-primary ring-2 ring-primary/20')}>
    {selectable && onToggle ? <CheckDot checked={Boolean(checked)} onToggle={onToggle} label={`${checked ? 'Batal pilih' : 'Pilih'} folder ${name}`} /> : null}
    <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary" aria-hidden="true"><Folder className="size-4.5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{name}</span>
        {meta ? <span className="block truncate text-xs text-muted-foreground">{meta}</span> : null}
      </span>
      {badge}
      <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
    </button>
  </li>;
}

/** A file: the picture opens the lightbox (PDF: a new tab), the dot selects it. */
export function FileTile({ item, checked, onToggle, onPreview }: { item: SourceItem; checked?: boolean; onToggle?: () => void; onPreview: () => void }) {
  const image = isImage(item.mime_type);
  return <li className={cn('group relative overflow-hidden rounded-xl border bg-background transition-[border-color,box-shadow,translate] duration-200 hover:-translate-y-0.5 hover:shadow-[0_8px_16px_-8px_#173d2b40]', checked && 'border-primary ring-2 ring-primary/20')}>
    {image
      ? <button type="button" onClick={onPreview} className="block aspect-[4/3] w-full overflow-hidden bg-muted" aria-label={`Lihat ${item.name}`}>
        <img src={item.content_url} alt="" loading="lazy" className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" />
      </button>
      : <button type="button" onClick={onPreview} className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-1 bg-muted text-muted-foreground transition-colors hover:text-primary" aria-label={`Lihat ${item.name}`}>
        <FileText className="size-8" aria-hidden="true" /><span className="text-[11px] font-semibold">PDF</span>
      </button>}
    <div className="space-y-0.5 p-2">
      <p className="truncate text-xs font-medium" title={item.name}>{item.label || item.name}</p>
      <p className="truncate text-[11px] text-muted-foreground" title={item.name}>{formatDate(item.date)}</p>
    </div>
    {onToggle ? <CheckDot checked={Boolean(checked)} onToggle={onToggle} label={`${checked ? 'Batal pilih' : 'Pilih'} ${item.name}`} className="absolute top-2 left-2 shadow" /> : null}
  </li>;
}

/** Lightbox items for the images of a list (PDFs are skipped: they open in a tab). */
export function toLightboxItems(items: SourceItem[]): PreviewMediaItem[] {
  return items.filter((item) => isImage(item.mime_type)).map((item) => ({
    id: `${item.source_type}/${item.source_id}`, url: item.content_url, title: item.name, heading: item.label || item.name, kicker: formatDate(item.date), mediaType: 'image',
  }));
}

/** Full-screen lightbox (the app's own MediaPreviewDialog) opened on one item id. */
export function Lightbox({ items, openID, onChange }: { items: PreviewMediaItem[]; openID: string | null; onChange: (id: string | null) => void }) {
  const index = openID ? items.findIndex((item) => item.id === openID) : -1;
  return <MediaPreviewDialog items={items} index={index >= 0 ? index : null} onIndexChange={(next) => onChange(next === null ? null : items[next]?.id ?? null)} />;
}

/** In-page PDF viewer, the same one the Berita Acara panels use. */
export function PdfPreviewDialog({ item, onClose }: { item: { name: string; content_url: string } | null; onClose: () => void }) {
  const file = useQuery({
    queryKey: ['pertamina', 'pdf', item?.content_url],
    queryFn: () => apiBlobRequest(item!.content_url),
    enabled: Boolean(item),
    staleTime: 5 * 60_000,
  });
  return <Dialog open={Boolean(item)} onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-4xl" aria-label={item ? `Pratinjau ${item.name}` : 'Pratinjau PDF'}>
      <DialogHeader className="flex-row items-center justify-between gap-3 pr-8">
        <DialogTitle className="truncate">{item?.name}</DialogTitle>
        {item ? <a href={item.content_url} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-sm text-primary hover:underline">Tab baru<ExternalLink className="size-3.5" aria-hidden="true" /></a> : null}
      </DialogHeader>
      {item ? <PdfPreview blob={file.data} isPending={file.isPending} isError={file.isError} label={item.name} errorDescription="PDF belum dapat dimuat." /> : null}
    </DialogContent>
  </Dialog>;
}

type PreviewSource = { source_type: string; source_id: string; name: string; label?: string; mime_type: string; content_url: string; date?: string };

/** One preview state for a page: images open the lightbox over the given list, PDFs the PDF viewer. */
export function useMediaPreview(list: PreviewSource[]) {
  const [imageID, setImageID] = useState<string | null>(null);
  const [pdf, setPdf] = useState<PreviewSource | null>(null);
  const images = useMemo(() => toLightboxItems(list.map((item) => ({ ...item, label: item.label ?? item.name, date: item.date ?? '', byte_size: 0, regency_id: '' }))), [list]);
  const open = useCallback((item: PreviewSource) => {
    if (isImage(item.mime_type)) setImageID(`${item.source_type}/${item.source_id}`);
    else if (item.mime_type === 'application/pdf') setPdf(item);
    else window.open(item.content_url, '_blank', 'noopener');
  }, []);
  const element = <>
    <Lightbox items={images} openID={imageID} onChange={setImageID} />
    <PdfPreviewDialog item={pdf} onClose={() => setPdf(null)} />
  </>;
  return { open, element };
}
