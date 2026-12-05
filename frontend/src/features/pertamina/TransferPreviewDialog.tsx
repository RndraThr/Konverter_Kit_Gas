import { ArrowRight, FileText, Folder, HardDriveUpload } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DataState } from '../../components/DataState';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import { ApiError } from '../../lib/api';
import { type Selection, useExpand } from './api';
import { Lightbox, toLightboxItems } from './parts';
import { sourceKey } from './SourceGrid';
import type { DriveItem, ExpandedFile } from './types';
import { isImage } from './types';

function megabytes(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Everything a transfer will create, before anything is copied. */
export function TransferPreviewDialog({ targetID, selection, destination, pending, onConfirm, onClose }: {
  targetID: string;
  selection: Selection;
  destination: DriveItem[];
  pending: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const expand = useExpand(targetID, selection, true);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const files = useMemo(() => expand.data?.data ?? [], [expand.data]);
  const groups = useMemo(() => {
    const map = new Map<string, ExpandedFile[]>();
    for (const file of files) {
      const key = file.sub_path.join(' / ');
      map.set(key, [...(map.get(key) ?? []), file]);
    }
    return [...map.entries()];
  }, [files]);
  const lightboxItems = useMemo(() => toLightboxItems(files.map((file) => ({ ...file.item, label: [...file.sub_path, file.item.label || file.item.name].join(' · ') }))), [files]);
  const total = files.reduce((sum, file) => sum + (file.item.byte_size || 0), 0);
  const destinationName = destination.map((item) => item.name).join(' / ');

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl" aria-label="Pratinjau transfer">
      <DialogHeader>
        <DialogTitle>Pratinjau transfer</DialogTitle>
        <DialogDescription className="flex flex-wrap items-center gap-1.5">
          Drive Konkit <ArrowRight className="size-3.5" aria-hidden="true" /> <strong className="text-foreground">{destinationName}</strong>
        </DialogDescription>
      </DialogHeader>
      {expand.isPending ? <DataState kind="loading" title="Menyusun daftar file" description="Membaca isi folder yang dipilih." />
        : expand.isError ? <DataState kind="error" title="Pratinjau belum dapat dibuat" description={expand.error instanceof ApiError ? expand.error.message : 'Coba lagi.'} action={{ label: 'Coba lagi', onClick: () => expand.refetch() }} />
          : <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Badge variant="secondary">{files.length} file</Badge>
              <Badge variant="secondary">{groups.filter(([key]) => key).length} folder</Badge>
              {total ? <Badge variant="secondary">± {megabytes(total)}</Badge> : null}
              <Badge variant="outline">File yang sudah pernah disalin ke folder yang sama dilewati</Badge>
            </div>
            {groups.map(([key, group]) => <section key={key || 'root'} className="space-y-2 rounded-2xl border bg-card p-3 shadow-[0_4px_14px_#173d2b0d]">
              <h3 className="flex items-center gap-2 text-sm font-semibold"><Folder className="size-4 text-primary" aria-hidden="true" />{key || destination[destination.length - 1]?.name}<span className="font-normal text-muted-foreground">· {group.length} file</span></h3>
              <ul className="grid grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-8">
                {group.map((file) => <li key={`${sourceKey(file.item)}/${key}`}>
                  {isImage(file.item.mime_type)
                    ? <button type="button" onClick={() => setLightbox(sourceKey(file.item))} className="block aspect-square w-full overflow-hidden rounded-lg border bg-muted transition-transform hover:scale-[1.03]" aria-label={`Lihat ${file.item.name}`}>
                      <img src={file.item.content_url} alt="" loading="lazy" className="size-full object-cover" />
                    </button>
                    : <a href={file.item.content_url} target="_blank" rel="noreferrer" className="flex aspect-square w-full flex-col items-center justify-center gap-0.5 rounded-lg border bg-muted text-muted-foreground" aria-label={`Buka ${file.item.name}`}>
                      <FileText className="size-5" aria-hidden="true" /><span className="text-[10px] font-semibold">PDF</span>
                    </a>}
                </li>)}
              </ul>
            </section>)}
          </div>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Kembali</Button>
        <Button type="button" disabled={!files.length || pending || expand.isPending} onClick={onConfirm}><HardDriveUpload aria-hidden="true" />{pending ? 'Memulai…' : `Salin ${files.length} file`}</Button>
      </DialogFooter>
      <Lightbox items={lightboxItems} openID={lightbox} onChange={setLightbox} />
    </DialogContent>
  </Dialog>;
}
