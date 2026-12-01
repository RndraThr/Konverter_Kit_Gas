import { Download, History } from 'lucide-react';
import { useEffect, useState } from 'react';
import { MediaPreviewDialog } from '@/components/MediaPreviewDialog';
import { keptPhotos, type KeptPhoto } from '@/lib/offline/photos';
import { useObjectURL } from '@/lib/useObjectURL';

function Thumb({ photo, onOpen }: { photo: KeptPhoto; onOpen: (url: string) => void }) {
  const url = useObjectURL(photo.photo);
  return <li className="flex items-center gap-2 py-1.5"><button type="button" aria-label={`Lihat ${photo.label}`} className="size-12 shrink-0 overflow-hidden rounded-lg bg-muted" onClick={() => onOpen(url)}><img src={url || undefined} alt="" className="size-full object-cover" /></button>
    <span className="min-w-0 flex-1 text-xs"><span className="line-clamp-2 font-semibold">{photo.label}</span><span className="text-muted-foreground">{new Date(photo.at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span></span>
    <a href={url || undefined} download={`konkit-${photo.at}.jpg`} aria-label={`Simpan ${photo.label}`} className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-muted"><Download className="size-4" aria-hidden="true" /></a></li>;
}

/** The camera photos of the last day on this device, to look at or save again. */
export function PhotoHistory() {
  const [open, setOpen] = useState(false);
  const [photos, setPhotos] = useState<KeptPhoto[]>([]);
  const [shown, setShown] = useState<{ photo: KeptPhoto; url: string } | null>(null);
  useEffect(() => { if (open) void keptPhotos().then(setPhotos); }, [open]);
  return <details className="px-3" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}><summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-xs font-semibold text-muted-foreground"><History className="size-4" aria-hidden="true" />Riwayat foto kamera</summary>
    {open ? <><p className="pb-1 text-xs text-muted-foreground">{photos.length ? '20 foto terakhir, paling lama sehari, hanya di perangkat ini.' : 'Belum ada foto kamera hari ini.'}</p><ul className="max-h-64 overflow-y-auto pb-2">{photos.map((photo) => <Thumb key={photo.key} photo={photo} onOpen={(url) => setShown({ photo, url })} />)}</ul></> : null}
    <MediaPreviewDialog items={shown ? [{ id: shown.photo.key, url: shown.url, title: shown.photo.label }] : []} index={shown ? 0 : null} onIndexChange={(i) => { if (i === null) setShown(null); }} />
  </details>;
}
