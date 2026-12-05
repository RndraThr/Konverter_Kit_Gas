import { ArrowRight, Database, Dices, Folder, FolderOpen, FolderTree, HardDriveUpload, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { DataState } from '../../components/DataState';
import { Button } from '../../components/ui/button';
import { ApiError } from '../../lib/api';
import { useCan } from '../../lib/permissions';
import { usePertaminaMutations, useTarget } from './api';
import { JobStatus } from './JobStatus';
import { KonkitBrowser } from './KonkitBrowser';
import { Panel, Segmented } from './parts';
import { PertaminaBrowser } from './PertaminaBrowser';
import { SamplePicker } from './SamplePicker';
import { sourceKey } from './SourceGrid';
import { TransferPreviewDialog } from './TransferPreviewDialog';
import type { DriveItem, KonkitFolder, Sample, SourceItem } from './types';

type PickedFolder = { path: string; name: string; meta: string; origin: 'browse' | 'sample' };
type Mode = 'browse' | 'sample';

function regencyOf(path: string) {
  const match = /^r:([0-9a-fA-F-]{36})/.exec(path);
  return match ? match[1] : '';
}

export function TransferPanel({ targetID }: { targetID: string }) {
  const canManage = useCan('pertamina.manage');
  const target = useTarget(targetID);
  const { copy } = usePertaminaMutations(targetID);
  const [mode, setMode] = useState<Mode>('browse');
  const [konkitPath, setKonkitPath] = useState('');
  const [sampleRegency, setSampleRegency] = useState('');
  const [folders, setFolders] = useState<Map<string, PickedFolder>>(new Map());
  const [files, setFiles] = useState<Map<string, SourceItem>>(new Map());
  const [destinationID, setDestinationID] = useState('');
  const [destination, setDestination] = useState<DriveItem[]>([]);
  const [previewing, setPreviewing] = useState(false);

  const data = target.data?.data;
  const regencyContext = mode === 'sample' ? sampleRegency : regencyOf(konkitPath);

  // Choosing a Kab/Kota for a sample opens its "C. Pendistribusian" folder as the destination.
  useEffect(() => {
    if (mode !== 'sample' || !sampleRegency || !data) return;
    const folder = (data.regions ?? []).find((region) => region.regency_id === sampleRegency)?.folder_ids?.pendistribusian;
    if (folder) setDestinationID(folder);
  }, [mode, sampleRegency, data]);

  const toggleFolder = useCallback((folder: KonkitFolder) => setFolders((current) => {
    const next = new Map(current);
    if (next.has(folder.path)) next.delete(folder.path);
    else next.set(folder.path, { path: folder.path, name: folder.name, meta: `${folder.count} ${folder.hint ?? ''}`.trim(), origin: 'browse' });
    return next;
  }), []);
  const toggleFile = useCallback((item: SourceItem) => setFiles((current) => {
    const next = new Map(current);
    if (next.has(sourceKey(item))) next.delete(sourceKey(item));
    else next.set(sourceKey(item), item);
    return next;
  }), []);
  const pickFiles = useCallback((items: SourceItem[]) => setFiles((current) => {
    const next = new Map(current);
    for (const item of items) next.set(sourceKey(item), item);
    return next;
  }), []);
  const replaceSamples = useCallback((samples: Sample[]) => setFolders((current) => {
    const next = new Map([...current].filter(([, folder]) => folder.origin !== 'sample'));
    for (const sample of samples) next.set(sample.path, { path: sample.path, name: sample.folder_name, meta: `${sample.photos.length} foto`, origin: 'sample' });
    return next;
  }), []);
  const toggleSample = useCallback((sample: Sample) => setFolders((current) => {
    const next = new Map(current);
    if (next.has(sample.path)) next.delete(sample.path);
    else next.set(sample.path, { path: sample.path, name: sample.folder_name, meta: `${sample.photos.length} foto`, origin: 'sample' });
    return next;
  }), []);
  const onFolderChange = useCallback((_folder: DriveItem, path: DriveItem[]) => setDestination(path), []);

  const pickedFolderPaths = useMemo(() => new Set(folders.keys()), [folders]);
  const pickedFileKeys = useMemo(() => new Set(files.keys()), [files]);
  const selection = useMemo(() => ({
    paths: [...folders.keys()],
    files: [...files.values()].map(({ source_type, source_id }) => ({ source_type, source_id })),
  }), [folders, files]);
  const pickedCount = folders.size + files.size;

  if (target.isPending) return <DataState kind="loading" title="Memuat" description="Membaca sheet." />;
  if (!data) return <DataState kind="error" title="Sheet belum dapat dimuat" description="Coba lagi." action={{ label: 'Coba lagi', onClick: () => target.refetch() }} />;
  if (!data.verified_at) return <DataState kind="empty" title="Sheet belum diverifikasi" description="Verifikasi sheet di tab Pengaturan agar folder Dokumentasi Pertamina terbaca." />;

  const clear = () => { setFolders(new Map()); setFiles(new Map()); };
  const start = () => copy.mutate({ folderID: destination[destination.length - 1]?.id ?? '', selection }, {
    onSuccess: () => { toast.success('Transfer dimulai. Progres tampil di bawah.'); setPreviewing(false); clear(); },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Transfer belum dapat dimulai.'),
  });
  const chips = [...folders.values()].map((folder) => ({ key: folder.path, label: folder.name, folder: true }))
    .concat([...files.values()].map((item) => ({ key: sourceKey(item), label: item.label || item.name, folder: false })));

  return <div className="space-y-5">
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.25fr)_auto_minmax(0,1fr)]">
      <Panel labelledBy="transfer-konkit-title" icon={<Database />} title="Drive Konkit" description="Dokumentasi di Konkit. Pilih folder atau file yang akan dikirim."
        actions={<Segmented label="Cara memilih" value={mode} onChange={setMode} options={[
          { value: 'browse', label: 'Telusuri', icon: <FolderTree /> },
          { value: 'sample', label: 'Sampel acak', icon: <Dices /> },
        ]} />}>
        {mode === 'browse'
          ? <KonkitBrowser targetID={targetID} path={konkitPath} onPathChange={setKonkitPath} pickedFolders={pickedFolderPaths} pickedFiles={pickedFileKeys}
            onToggleFolder={toggleFolder} onToggleFile={toggleFile} onPickFiles={pickFiles} />
          : <SamplePicker targetID={targetID} regions={(data.regions ?? []).filter((region) => region.sheet_name)} regencyID={sampleRegency} onRegencyChange={setSampleRegency}
            onSamples={replaceSamples} picked={pickedFolderPaths} onToggle={toggleSample} />}
      </Panel>

      <div className="hidden self-center xl:grid" aria-hidden="true">
        <span className="grid size-12 place-items-center rounded-full border bg-card text-primary shadow-[0_4px_14px_#173d2b14]"><ArrowRight className="size-5" /></span>
      </div>

      <Panel labelledBy="transfer-pertamina-title" icon={<FolderOpen />} title="Drive Pertamina" description="Folder yang sedang dibuka menjadi tujuan transfer.">
        <PertaminaBrowser target={data} folderID={destinationID} onOpen={setDestinationID} regencyID={regencyContext} onFolderChange={onFolderChange} />
      </Panel>
    </div>

    <div className="sticky bottom-3 z-20 rounded-2xl border bg-background/95 p-3 shadow-[0_10px_30px_-12px_#173d2b55] backdrop-blur sm:p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-sm"><strong>{folders.size} folder</strong> · <strong>{files.size} file</strong> dipilih
            <span className="text-muted-foreground"> → {destination.map((item) => item.name).join(' / ') || 'pilih folder tujuan di kanan'}</span></p>
          {chips.length ? <ul className="flex flex-wrap gap-1.5">
            {chips.slice(0, 6).map((chip) => <li key={chip.key} className="inline-flex max-w-56 items-center gap-1 rounded-full border bg-muted/40 py-0.5 pr-1 pl-2.5 text-xs">
              {chip.folder ? <Folder className="size-3 shrink-0 text-primary" aria-hidden="true" /> : null}<span className="truncate">{chip.label}</span>
              <button type="button" className="grid size-5 place-items-center rounded-full hover:bg-muted" aria-label={`Hapus ${chip.label} dari pilihan`}
                onClick={() => { if (chip.folder) setFolders((current) => { const next = new Map(current); next.delete(chip.key); return next; }); else setFiles((current) => { const next = new Map(current); next.delete(chip.key); return next; }); }}>
                <X className="size-3" aria-hidden="true" />
              </button>
            </li>)}
            {chips.length > 6 ? <li className="rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">+{chips.length - 6} lagi</li> : null}
          </ul> : null}
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" disabled={!pickedCount} onClick={clear}><Trash2 aria-hidden="true" />Kosongkan</Button>
          <Button type="button" disabled={!canManage || !pickedCount || !destination.length} onClick={() => setPreviewing(true)}><HardDriveUpload aria-hidden="true" />Pratinjau & salin</Button>
        </div>
      </div>
    </div>

    <JobStatus targetID={targetID} kind="copy_files" limit={3} />
    {previewing ? <TransferPreviewDialog targetID={targetID} selection={selection} destination={destination} pending={copy.isPending} onConfirm={start} onClose={() => setPreviewing(false)} /> : null}
  </div>;
}
