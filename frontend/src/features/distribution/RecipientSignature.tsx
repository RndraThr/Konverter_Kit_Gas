import { useState } from 'react';
import { Check, Palette, PenLine, RefreshCw, Trash2, X } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { apiBlobRequest, apiRequest, ApiError } from '../../lib/api';
import type { DataResponse, DistributionSlot } from './types';
import { changedSinceSigned, keepSigned } from './identity';
import { headerGreen } from './StepChrome';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { InkPicker, recolorSignature, rememberInk, SignaturePad } from '@/components/SignaturePad';
import { cn } from '@/lib/utils';

// Changing the colour of a saved signature: the stored PNG is tinted, so the
// recipient does not sign again (signatures from before the ink picker).
type Recolor = { image: Blob; color: string; png: string };

const signaturePath = (slot: DistributionSlot) => `/api/v1/distribution/slots/${slot.slot_number}/signature?schedule_id=${encodeURIComponent(slot.schedule_id)}`;

/** The page the recipient signs on, as large as the screen. */
export function SignatureDialog({ slot, open, onOpenChange, onChanged }: { slot: DistributionSlot; open: boolean; onOpenChange: (open: boolean) => void; onChanged: (slot: DistributionSlot) => void }) {
  const save = useMutation({
    mutationFn: (imagePNG: string) => apiRequest<DataResponse<DistributionSlot>>(signaturePath(slot), { method: 'PUT', body: JSON.stringify({ image_png: imagePNG }) }),
    onSuccess: ({ data }) => { keepSigned(data); onChanged(data); onOpenChange(false); },
  });
  return <Dialog open={open} onOpenChange={(next, details) => { if (next || details.reason !== 'outside-press') { save.reset(); onOpenChange(next); } }}>
    <DialogContent showCloseButton={false} className="flex h-dvh max-h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:h-[min(40rem,94dvh)] sm:max-w-3xl sm:rounded-2xl">
      <header className={cn('flex shrink-0 items-center gap-3 px-4 py-2', headerGreen)}>
        <div className="min-w-0 flex-1"><DialogTitle className="text-sm font-semibold text-white/85">Tanda tangan penerima</DialogTitle>
          <DialogDescription className="truncate text-lg font-extrabold text-[#e8cf8d]">{slot.full_name}</DialogDescription></div>
        <Button type="button" variant="ghost" size="icon" aria-label="Tutup halaman tanda tangan" className="text-white hover:bg-white/15 hover:text-white" onClick={() => onOpenChange(false)}><X aria-hidden="true" /></Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <SignaturePad fill saving={save.isPending} onSave={(png) => save.mutate(png)} />
        {save.isError ? <p role="alert" className="text-sm text-destructive">{save.error instanceof ApiError ? save.error.message : 'Tanda tangan belum dapat disimpan.'}</p> : null}
      </div>
    </DialogContent>
  </Dialog>;
}

/** The recipient's signature, required before the handover is completed. Berita Acara and the Training attendance list use it. */
export function RecipientSignature({ slot, editable, button = true, onChanged }: { slot: DistributionSlot; editable: boolean; /** False where the button stands elsewhere. */ button?: boolean; onChanged: (slot: DistributionSlot) => void }) {
  const [open, setOpen] = useState(false);
  const [, setKept] = useState(0);
  const path = signaturePath(slot);
  const [recolor, setRecolor] = useState<Recolor | null>(null);
  const [recolorError, setRecolorError] = useState('');
  const save = useMutation({
    mutationFn: (imagePNG: string) => apiRequest<DataResponse<DistributionSlot>>(path, { method: 'PUT', body: JSON.stringify({ image_png: imagePNG }) }),
    onSuccess: ({ data }) => { setRecolor(null); onChanged(data); },
  });
  const startRecolor = useMutation({
    mutationFn: () => apiBlobRequest(path),
    onSuccess: (image) => { setRecolorError(''); setRecolor({ image, color: '', png: '' }); },
    onError: () => setRecolorError('Tanda tangan belum dapat dibuka untuk diganti warnanya.'),
  });
  const pickColor = (color: string) => {
    if (!recolor) return;
    rememberInk(color);
    setRecolor({ ...recolor, color });
    recolorSignature(recolor.image, color)
      .then((png) => setRecolor((current) => current && current.color === color ? { ...current, png } : current))
      .catch(() => setRecolorError('Warna belum dapat diterapkan di browser ini.'));
  };
  const remove = useMutation({
    mutationFn: () => apiRequest<DataResponse<DistributionSlot>>(path, { method: 'DELETE' }),
    onSuccess: ({ data }) => onChanged(data),
  });
  const error = save.error ?? remove.error;
  const imageSrc = !recolor?.png && slot.local_signature ? slot.local_signature : recolor?.png ? `data:image/png;base64,${recolor.png}` : `${path}&v=${encodeURIComponent(slot.recipient_signed_at ?? '')}`;
  const isSigned = Boolean(slot.recipient_signed_at);

  return <section id={button ? 'slot-signature' : undefined} aria-label="Tanda tangan penerima" className="scroll-mt-[calc(var(--app-header)+5rem)] space-y-2">
    <div className="flex items-center gap-2.5">
      <span className={cn('grid size-9 shrink-0 place-items-center rounded-full', isSigned ? 'bg-primary/15 text-primary' : 'bg-accent text-accent-foreground')}><PenLine className="size-[18px]" aria-hidden="true" /></span>
      <p className="min-w-0 flex-1 text-sm font-extrabold">Tanda tangan penerima</p>
      <span className={cn('rounded-full px-2.5 py-1 text-xs font-bold', isSigned ? 'bg-secondary text-secondary-foreground' : 'bg-accent text-accent-foreground')}>{isSigned ? 'Sudah' : 'Wajib'}</span>
    </div>
    {slot.recipient_signed_at ? <>
      <img src={imageSrc} alt={`Tanda tangan ${slot.full_name ?? 'penerima'}`} className="block h-28 w-full rounded-lg border bg-white object-contain p-2" />
      {editable && changedSinceSigned(slot) ? <div className="space-y-2"><p className="text-sm font-bold text-destructive">Data berubah setelah tanda tangan.</p>
        <div className="grid grid-cols-2 gap-2"><Button type="button" variant="outline" className="px-2" onClick={() => { keepSigned(slot); setKept((n) => n + 1); }}>Tetap pakai</Button><Button type="button" className="px-2" onClick={() => setOpen(true)}>Tanda tangan ulang</Button></div></div> : null}
      <p className="text-xs text-muted-foreground">Ditandatangani {new Date(slot.recipient_signed_at).toLocaleString('id-ID')}</p>
      {editable && recolor ? <div className="space-y-3 rounded-md border bg-muted/30 p-3">
        <p className="text-sm">Pilih warna tinta baru. Bentuk tanda tangan tetap sama; penerima tidak perlu tanda tangan lagi.</p>
        <InkPicker value={recolor.color || '#000000'} onChange={pickColor} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!recolor.png || save.isPending} onClick={() => save.mutate(recolor.png)}><Check aria-hidden="true" />{save.isPending ? 'Menyimpan...' : 'Simpan warna'}</Button>
          <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => setRecolor(null)}><X aria-hidden="true" />Batal</Button>
        </div>
      </div> : null}
      {editable && !recolor ? <div className="-ml-2 flex flex-wrap">
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)}><RefreshCw aria-hidden="true" />Ulangi tanda tangan</Button>
        {button ? <><Button type="button" variant="ghost" size="sm" disabled={startRecolor.isPending} onClick={() => startRecolor.mutate()}><Palette aria-hidden="true" />Ganti warna</Button>
          <Button type="button" variant="ghost" size="sm" className="text-destructive" disabled={remove.isPending} onClick={() => remove.mutate()}><Trash2 aria-hidden="true" />Hapus</Button></> : null}
      </div> : null}
    </> : <>
      <p className="text-sm">{editable ? 'Wajib sebelum distribusi diselesaikan. Dicetak di Berita Acara.' : 'Belum ada tanda tangan.'}</p>
      {editable && button ? <Button type="button" className="w-full" onClick={() => setOpen(true)}><PenLine aria-hidden="true" />Ambil tanda tangan penerima</Button> : null}
    </>}
    {recolorError && <p role="alert" className="text-sm text-destructive">{recolorError}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error instanceof ApiError ? error.message : 'Tanda tangan belum dapat disimpan.'}</p>}
    <SignatureDialog slot={slot} open={open} onOpenChange={setOpen} onChanged={onChanged} />
  </section>;
}
