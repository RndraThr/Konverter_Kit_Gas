import { ExternalLink, FileText, FolderPlus, MapPin } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { DataState } from '../../components/DataState';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { ApiError } from '../../lib/api';
import { useCan } from '../../lib/permissions';
import { cn } from '../../lib/utils';
import { useDrive, usePertaminaMutations } from './api';
import { Crumbs, FolderTile } from './parts';
import type { DriveItem, Target } from './types';
import { reportTypes } from './types';

/** Right side of the transfer page: Pertamina's documentation folders. The open folder is the destination. */
export function PertaminaBrowser({ target, folderID, onOpen, regencyID, onFolderChange }: {
  target: Target;
  folderID: string;
  onOpen: (id: string) => void;
  regencyID: string;
  onFolderChange: (folder: DriveItem, path: DriveItem[]) => void;
}) {
  const canManage = useCan('pertamina.manage');
  const listing = useDrive(target.id, folderID, true);
  const { createFolder } = usePertaminaMutations(target.id);
  const [name, setName] = useState('');
  const data = listing.data?.data;

  useEffect(() => {
    if (data) onFolderChange(data.folder, data.breadcrumb);
  }, [data, onFolderChange]);

  const region = (target.regions ?? []).find((item) => item.regency_id === regencyID);
  const roots = target.workbook_map.activity_folder_ids ?? {};
  const shortcuts = reportTypes.map((type) => ({
    key: type.value,
    label: region?.folder_ids?.[type.value] ? `${type.label.slice(0, 2)} ${region.sheet_name}` : type.label,
    id: region?.folder_ids?.[type.value] || roots[type.value] || '',
  })).filter((item) => item.id);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!data) return;
    createFolder.mutate({ parentID: data.folder.id, name }, {
      onSuccess: (response) => { setName(''); toast.success(`Folder ${response.data.name} siap.`); onOpen(response.data.id); },
      onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Folder belum dapat dibuat.'),
    });
  };

  return <div className="space-y-4">
    {shortcuts.length ? <div className="flex flex-wrap gap-2" aria-label="Pintasan folder">
      {shortcuts.map((item) => <button key={item.key} type="button" onClick={() => onOpen(item.id)}
        className={cn('inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors hover:border-primary/50 hover:text-primary',
          data?.folder.id === item.id ? 'border-primary bg-primary/10 text-primary' : 'bg-background text-muted-foreground')}>
        {region ? <MapPin className="size-3.5" aria-hidden="true" /> : null}{item.label}
      </button>)}
    </div> : null}

    {listing.isPending ? <DataState kind="loading" title="Membuka Drive Pertamina" description="Membaca folder." />
      : listing.isError || !data ? <DataState kind="error" title="Folder Drive belum dapat dibuka" description={listing.error instanceof ApiError ? listing.error.message : 'Coba lagi.'} action={{ label: 'Coba lagi', onClick: () => listing.refetch() }} />
        : <>
          <div className="flex items-start justify-between gap-2">
            <Crumbs items={data.breadcrumb.map((item) => ({ key: item.id, name: item.name }))} onOpen={onOpen} />
            <a href={data.folder.web_view_link || `https://drive.google.com/drive/folders/${data.folder.id}`} target="_blank" rel="noreferrer"
              className="inline-flex shrink-0 items-center gap-1 text-xs text-primary hover:underline">Drive<ExternalLink className="size-3" aria-hidden="true" /></a>
          </div>
          {(data.items ?? []).length ? <div className="space-y-3">
            <ul className="grid gap-2 sm:grid-cols-2">
              {(data.items ?? []).filter((item) => item.is_folder).map((item) => <FolderTile key={item.id} name={item.name} selectable={false} onOpen={() => onOpen(item.id)} />)}
            </ul>
            {(data.items ?? []).some((item) => !item.is_folder) ? <ul className="divide-y rounded-xl border bg-background">
              {(data.items ?? []).filter((item) => !item.is_folder).slice(0, 50).map((item) => <li key={item.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <a href={item.web_view_link} target="_blank" rel="noreferrer" className="min-w-0 truncate hover:underline">{item.name}</a>
              </li>)}
            </ul> : null}
          </div> : <p className="rounded-xl border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">Folder kosong.</p>}
          {canManage ? <form className="flex gap-2" onSubmit={submit}>
            <Input aria-label="Nama folder baru" placeholder="Folder baru di sini (opsional)" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
            <Button type="submit" variant="outline" disabled={!name.trim() || createFolder.isPending}><FolderPlus aria-hidden="true" />Buat</Button>
          </form> : null}
        </>}
  </div>;
}
