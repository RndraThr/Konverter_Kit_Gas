import { Upload, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { SearchableSelect } from '../../components/SearchableSelect';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { ApiError } from '../../lib/api';
import { usePertaminaMutations, useSourceGroups } from './api';
import { SourceGrid, SourceThumb, sourceKey } from './SourceGrid';
import type { PhotoRef, ReportRow, SourceItem } from './types';
import { formatDate, sheetFields } from './types';

type Picked = PhotoRef & { name: string; mime_type: string; content_url: string };

export function PhotoPickerDialog({ row, field, onClose }: { row: ReportRow; field: 'photo_1' | 'photo_2'; onClose: () => void }) {
  const fields = sheetFields[row.report_type];
  const title = field === 'photo_1' ? fields.photo1 : fields.photo2;
  const preferred = field === 'photo_1' ? fields.photo1Groups : fields.photo2Groups;
  const groups = useSourceGroups();
  const { setPhotos, uploadPhoto } = usePertaminaMutations(row.target_id, row.report_type);
  const [group, setGroup] = useState(preferred[0]);
  const [onlyDate, setOnlyDate] = useState(false);
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<Picked[]>(() => row.photos.filter((photo) => photo.field === field).map((photo) => ({
    source_type: photo.source_type, source_id: photo.source_id, name: photo.filename, mime_type: photo.mime_type, content_url: photo.content_url,
  })));
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => { setPage(1); }, [group, onlyDate]);

  const options = useMemo(() => {
    const all = groups.data?.data ?? [];
    const ordered = [...preferred.map((code) => all.find((item) => item.code === code)).filter(Boolean), ...all.filter((item) => !preferred.includes(item.code))];
    return ordered.map((item) => ({ value: item!.code, label: preferred.includes(item!.code) ? `${item!.label} (disarankan)` : item!.label }));
  }, [groups.data, preferred]);
  const selected = useMemo(() => new Set(picked.map(sourceKey)), [picked]);

  const toggle = (item: SourceItem) => {
    const key = sourceKey(item);
    setPicked((current) => current.some((photo) => sourceKey(photo) === key)
      ? current.filter((photo) => sourceKey(photo) !== key)
      : [...current, { source_type: item.source_type, source_id: item.source_id, name: item.name, mime_type: item.mime_type, content_url: item.content_url }]);
  };

  const save = () => setPhotos.mutate({ id: row.id, field, items: picked.map(({ source_type, source_id }) => ({ source_type, source_id })) }, {
    onSuccess: () => { toast.success(`${title} tersimpan.`); onClose(); },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Foto belum tersimpan.'),
  });

  const upload = (file: File) => uploadPhoto.mutate({ id: row.id, field, file }, {
    onSuccess: (response) => {
      const added = response.data.photos.filter((photo) => photo.field === field && photo.source_type === 'upload' && !picked.some((item) => item.source_id === photo.source_id));
      setPicked((current) => [...current, ...added.map((photo) => ({ source_type: photo.source_type, source_id: photo.source_id, name: photo.filename, mime_type: photo.mime_type, content_url: photo.content_url }))]);
      toast.success('File terunggah.');
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'File belum terunggah.'),
  });

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl" aria-label={`Pilih ${title}`}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{row.sheet_name || row.regency_name} · {formatDate(row.event_date)}. Satu file menjadi link file; beberapa file disalin ke satu subfolder dan link subfolder yang ditulis ke sheet.</DialogDescription>
      </DialogHeader>

      <section aria-label="File terpilih" className="space-y-2">
        <p className="text-sm font-medium">Terpilih ({picked.length})</p>
        {picked.length ? <ul className="flex flex-wrap gap-2">
          {picked.map((photo) => <li key={sourceKey(photo)} className="relative size-20 overflow-hidden rounded-md border">
            <SourceThumb item={photo} />
            <button type="button" className="absolute top-1 right-1 rounded-full bg-background/90 p-0.5 shadow" aria-label={`Hapus ${photo.name}`} onClick={() => setPicked((current) => current.filter((item) => sourceKey(item) !== sourceKey(photo)))}><X className="size-3.5" aria-hidden="true" /></button>
          </li>)}
        </ul> : <p className="text-sm text-muted-foreground">Belum ada file. Pilih dari dokumentasi Konkit di bawah, atau unggah file baru.</p>}
      </section>

      <div className="grid gap-3 border-t pt-4 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
        <div className="grid gap-2"><Label id="picker-group-label">Sumber file</Label>
          <SearchableSelect aria-labelledby="picker-group-label" value={group} onValueChange={setGroup} options={options} placeholder="Pilih sumber" />
        </div>
        <label className="flex h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={onlyDate} onChange={(event) => setOnlyDate(event.target.checked)} />Hanya tanggal {formatDate(row.event_date)}</label>
        <div>
          <Input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) upload(file); event.target.value = ''; }} />
          <Button type="button" variant="outline" disabled={uploadPhoto.isPending} onClick={() => fileInput.current?.click()}><Upload aria-hidden="true" />{uploadPhoto.isPending ? 'Mengunggah…' : 'Unggah file baru'}</Button>
        </div>
      </div>

      <SourceGrid targetID={row.target_id} regencyID={row.regency_id} group={group} date={onlyDate ? row.event_date : ''} page={page} onPageChange={setPage} selected={selected} onToggle={toggle} />

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Batal</Button>
        <Button type="button" disabled={setPhotos.isPending} onClick={save}>{setPhotos.isPending ? 'Menyimpan…' : `Simpan (${picked.length} file)`}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
