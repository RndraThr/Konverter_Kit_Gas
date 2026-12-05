import { BadgeCheck, Minus, Plus, Shuffle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { DataState } from '../../components/DataState';
import { SearchableSelect } from '../../components/SearchableSelect';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { cn } from '../../lib/utils';
import { useSamples } from './api';
import { Lightbox, toLightboxItems } from './parts';
import type { Sample, TargetRegion } from './types';
import { formatDate } from './types';

/**
 * Random sample of nomor bagi whose recipient is done and whose every photo
 * the central team approved. A new draw replaces the previous sample in the
 * selection; single samples can be left out.
 */
export function SamplePicker({ targetID, regions, regencyID, onRegencyChange, onSamples, picked, onToggle }: {
  targetID: string;
  regions: TargetRegion[];
  regencyID: string;
  onRegencyChange: (id: string) => void;
  onSamples: (samples: Sample[]) => void;
  picked: Set<string>;
  onToggle: (sample: Sample) => void;
}) {
  const [count, setCount] = useState(10);
  const [draft, setDraft] = useState('10');
  const [seed, setSeed] = useState(() => String(Date.now()));
  const [lightbox, setLightbox] = useState<string | null>(null);
  const samples = useSamples(targetID, regencyID, count, seed);
  const data = samples.data?.data;

  // A new draw replaces the previous sample in the selection (onSamples is stable).
  useEffect(() => {
    if (data) onSamples(data.samples);
  }, [data, onSamples]);

  const lightboxItems = useMemo(() => toLightboxItems((data?.samples ?? []).flatMap((sample) => sample.photos.map((photo) => ({ ...photo, label: `${sample.folder_name} · ${photo.label}` })))), [data]);
  const applyCount = (next: number) => {
    const value = Math.min(100, Math.max(1, Math.round(next) || 1));
    setDraft(String(value));
    setCount(value);
  };

  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
      <div className="grid gap-2"><Label id="sample-regency-label">Kab/Kota</Label>
        <SearchableSelect aria-labelledby="sample-regency-label" value={regencyID} onValueChange={onRegencyChange} placeholder="Pilih Kab/Kota"
          options={regions.map((region) => ({ value: region.regency_id, label: region.sheet_name || region.regency_name }))} />
      </div>
      <div className="grid gap-2"><Label htmlFor="sample-count">Jumlah NB</Label>
        <div className="flex h-11 items-center rounded-lg border bg-background">
          <button type="button" className="grid size-11 place-items-center text-muted-foreground hover:text-foreground disabled:opacity-40" aria-label="Kurangi" disabled={count <= 1} onClick={() => applyCount(count - 1)}><Minus className="size-4" aria-hidden="true" /></button>
          <input id="sample-count" inputMode="numeric" className="w-12 bg-transparent text-center text-sm font-semibold tabular-nums outline-none" value={draft}
            onChange={(event) => setDraft(event.target.value.replace(/\D/g, '').slice(0, 3))} onBlur={() => applyCount(Number(draft))}
            onKeyDown={(event) => { if (event.key === 'Enter') applyCount(Number(draft)); }} />
          <button type="button" className="grid size-11 place-items-center text-muted-foreground hover:text-foreground disabled:opacity-40" aria-label="Tambah" disabled={count >= 100} onClick={() => applyCount(count + 1)}><Plus className="size-4" aria-hidden="true" /></button>
        </div>
      </div>
      <Button type="button" variant="outline" disabled={!regencyID || samples.isFetching} onClick={() => setSeed(String(Date.now()))}><Shuffle aria-hidden="true" />Acak ulang</Button>
    </div>
    <p className="flex items-start gap-2 rounded-xl bg-primary/5 px-3 py-2 text-sm text-muted-foreground">
      <BadgeCheck className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
      Hanya nomor bagi yang sudah selesai dan <strong className="font-semibold text-foreground">semua fotonya ACC tim pusat</strong>. Tiap NB disalin sebagai satu folder.
    </p>

    {!regencyID ? <DataState kind="empty" title="Pilih Kab/Kota" description="Sampel diambil acak dari Kab/Kota yang dipilih." />
      : samples.isPending ? <DataState kind="loading" title="Mengambil sampel" description="Memilih nomor bagi secara acak." />
        : samples.isError || !data ? <DataState kind="error" title="Sampel belum dapat diambil" description="Coba lagi." action={{ label: 'Coba lagi', onClick: () => samples.refetch() }} />
          : !data.samples.length ? <DataState kind="empty" title="Belum ada NB yang ACC penuh" description="Belum ada nomor bagi di Kab/Kota ini yang semua fotonya disetujui tim pusat." />
            : <div className="space-y-3">
              <p className="text-sm text-muted-foreground"><strong className="text-foreground">{data.samples.length}</strong> dari {data.eligible} NB ACC penuh terpilih acak.</p>
              <ul className="space-y-2">{data.samples.map((sample) => {
                const included = picked.has(sample.path);
                const images = sample.photos.filter((photo) => photo.mime_type.startsWith('image/'));
                return <li key={sample.path} className={cn('rounded-xl border bg-background p-3 transition-[border-color,box-shadow]', included ? 'border-primary/60 ring-2 ring-primary/15' : 'opacity-60')}>
                  <div className="flex items-center gap-3">
                    <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={included} onChange={() => onToggle(sample)} aria-label={`${included ? 'Keluarkan' : 'Masukkan'} ${sample.folder_name}`} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{sample.folder_name}</p>
                      <p className="text-xs text-muted-foreground">{formatDate(sample.date)} · {sample.photos.length} foto</p>
                    </div>
                  </div>
                  <ul className="mt-2 flex gap-1.5 overflow-x-auto pb-1">
                    {images.slice(0, 8).map((photo) => <li key={photo.source_id} className="shrink-0">
                      <button type="button" className="block size-14 overflow-hidden rounded-lg border bg-muted transition-transform hover:scale-105" onClick={() => setLightbox(`${photo.source_type}/${photo.source_id}`)} aria-label={`Lihat ${photo.label}`}>
                        <img src={photo.content_url} alt="" loading="lazy" className="size-full object-cover" />
                      </button>
                    </li>)}
                    {images.length > 8 ? <li className="grid size-14 shrink-0 place-items-center rounded-lg bg-muted text-xs font-semibold text-muted-foreground">+{images.length - 8}</li> : null}
                  </ul>
                </li>;
              })}</ul>
            </div>}
    <Lightbox items={lightboxItems} openID={lightbox} onChange={setLightbox} />
  </div>;
}
