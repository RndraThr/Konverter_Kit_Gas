import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ListChecks, Plus, Save, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DataState } from '@/components/DataState';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { reasonsKey, saveQuickReasons, useQuickReasons, type QuickReasons } from './api';

const maxLength = 120;

/** One group of reasons: edit, reorder (the first ones come first after R), remove, add. */
function ReasonGroup({ title, hint, list, onChange }: { title: string; hint?: string; list: string[]; onChange: (list: string[]) => void }) {
  const [adding, setAdding] = useState('');
  const add = () => {
    const text = adding.trim();
    if (!text || list.includes(text)) return;
    onChange([...list, text]);
    setAdding('');
  };
  const move = (i: number, by: number) => {
    const next = [...list];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  return <section className="space-y-1.5 rounded-lg border p-3" aria-label={title}>
    <p className="text-sm font-semibold">{title}{hint ? <span className="ml-1 font-normal text-muted-foreground">{hint}</span> : null}</p>
    {list.map((reason, i) => <div key={i} className="flex items-center gap-1">
      <span className="w-5 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
      <Input value={reason} maxLength={maxLength} aria-label={`${title} ${i + 1}`} className="h-8"
        onChange={(e) => onChange(list.map((r, j) => (j === i ? e.target.value : r)))} />
      <Button variant="ghost" size="icon-sm" aria-label="Naikkan" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
      <Button variant="ghost" size="icon-sm" aria-label="Turunkan" disabled={i === list.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
      <Button variant="ghost" size="icon-sm" aria-label={`Hapus ${reason}`} className="text-destructive hover:text-destructive" onClick={() => onChange(list.filter((_, j) => j !== i))}><X /></Button>
    </div>)}
    <div className="flex items-center gap-1 pl-6">
      <Input value={adding} maxLength={maxLength} placeholder="Tambah alasan" aria-label={`Tambah alasan ${title}`} className="h-8"
        onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
      <Button variant="outline" size="sm" onClick={add} disabled={!adding.trim()}><Plus />Tambah</Button>
    </div>
  </section>;
}

/**
 * The quick revision reasons offered after R, on the website and in the app.
 * Saved for everyone at once; the app picks them up without a new release.
 */
export function ReasonsDialog({ onClose }: { onClose: () => void }) {
  const reasons = useQuickReasons();
  const [draft, setDraft] = useState<QuickReasons | null>(null);
  const queryClient = useQueryClient();
  const current = draft ?? reasons.data;
  const save = useMutation({
    mutationFn: () => saveQuickReasons(current!),
    onSuccess: (saved) => {
      queryClient.setQueryData(reasonsKey, saved);
      toast.success('Alasan cepat tersimpan');
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  const labels = current?.slot_labels ?? {};
  const slots = Object.keys(current?.by_slot ?? {}).sort((a, b) => (labels[a] ?? a).localeCompare(labels[b] ?? b));
  const change = (next: Partial<QuickReasons>) => setDraft({ ...current!, ...next });

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Atur alasan cepat revisi</DialogTitle>
        <DialogDescription>Muncul saat menandai foto atau data (tombol R), di website dan aplikasi. Urutan atas muncul lebih dulu.</DialogDescription>
      </DialogHeader>
      {reasons.isPending ? <DataState kind="loading" title="Memuat alasan" description="Sebentar." />
        : reasons.isError || !current ? <DataState kind="error" title="Alasan belum dapat dimuat" description={reasons.error?.message ?? 'Coba lagi.'} />
        : <div className="space-y-3">
          <ReasonGroup title="Semua foto" hint="(muncul di setiap foto)" list={current.photo} onChange={(photo) => change({ photo })} />
          <ReasonGroup title="Data penerima" list={current.data} onChange={(data) => change({ data })} />
          <p className="pt-1 text-sm font-semibold text-muted-foreground">Per jenis foto (muncul paling atas di foto itu)</p>
          {slots.map((code) => <ReasonGroup key={code} title={labels[code] ?? code} list={current.by_slot[code]}
            onChange={(list) => change({ by_slot: { ...current.by_slot, [code]: list } })} />)}
        </div>}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>Batal</Button>
        <Button onClick={() => save.mutate()} disabled={!draft || save.isPending}><Save />Simpan</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function ReasonsButton() {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="outline" onClick={() => setOpen(true)}><ListChecks />Alasan cepat</Button>
    {open ? <ReasonsDialog onClose={() => setOpen(false)} /> : null}
  </>;
}
