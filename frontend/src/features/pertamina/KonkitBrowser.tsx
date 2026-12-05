import { CheckCheck, ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DataState } from '../../components/DataState';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { useKonkitList } from './api';
import { Crumbs, FileTile, FolderTile, Lightbox, toLightboxItems } from './parts';
import { sourceKey } from './SourceGrid';
import type { KonkitFolder, SourceItem } from './types';

/** Left side of the transfer page: Konkit's own documentation folders. */
export function KonkitBrowser({ targetID, path, onPathChange, pickedFolders, pickedFiles, onToggleFolder, onToggleFile, onPickFiles }: {
  targetID: string;
  path: string;
  onPathChange: (path: string) => void;
  pickedFolders: Set<string>;
  pickedFiles: Set<string>;
  onToggleFolder: (folder: KonkitFolder) => void;
  onToggleFile: (item: SourceItem) => void;
  onPickFiles: (items: SourceItem[]) => void;
}) {
  const [page, setPage] = useState(1);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const listing = useKonkitList(targetID, path, page);
  const data = listing.data?.data;
  const lightboxItems = useMemo(() => toLightboxItems(data?.files ?? []), [data?.files]);
  const open = (next: string) => { setPage(1); onPathChange(next); };

  if (listing.isPending) return <DataState kind="loading" title="Membuka Drive Konkit" description="Membaca folder dokumentasi." />;
  if (listing.isError || !data) return <DataState kind="error" title="Folder belum dapat dibuka" description="Periksa koneksi lalu coba lagi." action={{ label: 'Coba lagi', onClick: () => listing.refetch() }} />;

  const atRoot = data.path === '';
  const pages = Math.max(1, Math.ceil(data.file_total / data.page_size));
  const unpicked = data.files.filter((item) => !pickedFiles.has(sourceKey(item)));

  return <div className="space-y-4">
    <Crumbs items={data.breadcrumb.map((crumb) => ({ key: crumb.path, name: crumb.name }))} onOpen={open} />
    {atRoot ? <p className="rounded-xl bg-muted/50 px-3 py-2 text-sm text-muted-foreground">Pilih Kab/Kota. Folder di dalamnya (mis. satu tanggal, satu nomor bagi, atau satu jenis kegiatan) bisa dipilih utuh dengan titik di kiri.</p> : null}

    {data.folders.length ? <ul className="grid gap-2 sm:grid-cols-2">
      {data.folders.map((folder) => <FolderTile key={folder.path} name={folder.name}
        meta={folder.count || folder.hint ? `${folder.count} ${folder.hint ?? ''}`.trim() : undefined}
        badge={folder.approved ? <Badge className="shrink-0 bg-primary/10 text-primary hover:bg-primary/10">ACC</Badge> : undefined}
        selectable={!atRoot && folder.count > 0} checked={pickedFolders.has(folder.path)}
        onToggle={() => onToggleFolder(folder)} onOpen={() => open(folder.path)} />)}
    </ul> : null}

    {data.files.length ? <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{data.file_total} file</p>
        <Button type="button" size="sm" variant="ghost" disabled={!unpicked.length} onClick={() => onPickFiles(unpicked)}><CheckCheck aria-hidden="true" />Pilih semua di halaman ini</Button>
      </div>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-4">
        {data.files.map((item) => <FileTile key={sourceKey(item)} item={item} checked={pickedFiles.has(sourceKey(item))}
          onToggle={() => onToggleFile(item)} onPreview={() => setLightbox(sourceKey(item))} />)}
      </ul>
      {pages > 1 ? <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
        <Button type="button" size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Halaman sebelumnya"><ChevronLeft aria-hidden="true" /></Button>
        <span className="tabular-nums">{page} / {pages}</span>
        <Button type="button" size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Halaman berikutnya"><ChevronRight aria-hidden="true" /></Button>
      </div> : null}
    </div> : null}

    {!data.folders.length && !data.files.length ? <DataState kind="empty" title="Folder kosong" description="Belum ada file di folder ini." /> : null}
    <Lightbox items={lightboxItems} openID={lightbox} onChange={setLightbox} />
  </div>;
}
