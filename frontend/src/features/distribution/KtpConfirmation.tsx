import { useMutation } from '@tanstack/react-query';
import { BadgeCheck, CheckCheck, CircleHelp, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError } from '@/lib/api';
import { useObjectURL } from '@/lib/useObjectURL';
import { uppercaseBusinessText } from '@/lib/text';
import { cn } from '@/lib/utils';
import { OneRowChoice, saveConfirmation } from './Presence';
import { farmerOf, ktpOf, nikDistance, recipientFarmer, sameName, type KtpText } from './ktpText';
import type { Confirmation, DistributionSlot } from './types';

/** The KTP being read, or what was read off it. */
export type KtpRead = { reading: boolean; texts?: KtpText[] };

/** The answers about the KTP in words. */
const ktpLines = (c: Confirmation) => confirmationLines(c).filter((line) => ['Bukan petani', 'Beda nama', 'KTP'].includes(line.label));

/** The answers in words; used in POS Dokumen and in the review. */
export function confirmationLines(c: Confirmation): { label: string; value: string }[] {
  const lines: { label: string; value: string }[] = [];
  if (c.ktp_farmer === false) lines.push({ label: 'Bukan petani', value: `${c.ktp_occupation ? `${c.ktp_occupation} · ` : ''}wajib SK Profesi` });
  if (c.name_differs) lines.push({ label: 'Beda nama', value: `Data ${c.registered_name || '-'}, KTP ${c.ktp_name || '(belum diisi)'} · wajib Suket Beda Nama` });
  if (c.represented) lines.push({ label: 'Diwakilkan', value: `${c.representative_relation}${c.representative_name ? ` (${c.representative_name})` : ''}${c.representative_relation || c.representative_name ? ' · ' : ''}wajib Surat Kuasa, KTP penerima & kuasa dalam satu foto` });
  if (c.substitute) lines.push({ label: 'Pengganti', value: 'Wajib Suket Pengganti' });
  if (lines.length === 0 && c.ktp_farmer === true) lines.push({ label: 'KTP', value: 'Petani' });
  return lines;
}

const plain = (value: string) => uppercaseBusinessText(value).trim().replace(/\s+/g, ' ');

type Draft = { farmer: boolean | null; nameDiffers: boolean; name: string };

/**
 * What the KTP shows: farmer or not must be picked (nothing is beforehand),
 * the name is ticked when it differs. Every answer is saved at once, so its
 * slots show right away. onSaved gets done = true once the officer is finished.
 */
export function ConfirmationForm({ slot, onSaved, finish = true, read, children }: { slot: DistributionSlot; onSaved: (slot: DistributionSlot, done: boolean) => void; /** A button to finish with; without it the answers simply stay. */ finish?: boolean; /** What was read off the photo. */ read?: KtpRead; children?: ReactNode }) {
  const saved = slot.confirmation;
  const [draft, setDraft] = useState<Draft>({ farmer: saved?.ktp_farmer ?? null, nameDiffers: saved?.name_differs === true, name: saved?.ktp_name ?? '' });
  // The name is compared with the linked recipient's: without one it is asked
  // once the recipient is linked.
  const hasRecipient = slot.status !== 'open';
  // As it was when the form opened: saving puts the name on the KTP in its place.
  const [registered] = useState(saved?.registered_name || slot.full_name || '');
  const save = useMutation({
    mutationFn: ({ d }: { d: Draft; done: boolean }) => saveConfirmation(slot, {
      ktp_farmer: d.farmer,
      // Not typed yet, or the same: the name in the data stays.
      ...(hasRecipient ? { name_differs: d.nameDiffers, ktp_name: d.nameDiffers && plain(d.name) !== plain(registered) ? plain(d.name) : '' } : {}),
    }),
    onSuccess: (next, { done }) => onSaved(next, done),
  });
  const busy = save.isPending;
  const keep = (next: Draft) => { setDraft(next); save.mutate({ d: next, done: false }); };
  // The occupation on the photo answers the question; an answer given stays, and it can be changed.
  const texts = read?.texts;
  const fromPhoto = texts ? recipientFarmer(texts, slot.nik, saved?.represented === true) : null;
  const picked = useRef<KtpText[] | undefined>(undefined);
  useEffect(() => {
    if (fromPhoto === null || draft.farmer !== null || picked.current === texts || save.isPending) return;
    picked.current = texts;
    const next = { ...draft, farmer: fromPhoto };
    setDraft(next);
    save.mutate({ d: next, done: false });
  }, [draft, fromPhoto, save, texts]);

  return <div className="space-y-3" role="form" aria-label="Konfirmasi KTP">
    <div className="space-y-1.5">
      <p className={cn('text-sm font-medium', draft.farmer === null && 'text-destructive')}>Pekerjaan di KTP (wajib dipilih)</p>
      <OneRowChoice label="Pekerjaan di KTP" options={[{ value: 'ya', label: 'Petani' }, { value: 'bukan', label: 'Bukan petani' }]} value={draft.farmer === null ? null : draft.farmer ? 'ya' : 'bukan'} disabled={busy} onPick={(value) => keep({ ...draft, farmer: value === 'ya' })} />
    </div>
    {read ? <KtpReadNote read={read} nik={slot.nik} name={hasRecipient ? registered : undefined} farmer={draft.farmer} nameDiffers={draft.nameDiffers} fromPhoto={fromPhoto} /> : null}
    {hasRecipient ? <Label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-3 font-normal has-data-checked:border-primary has-data-checked:bg-primary/5">
      <Checkbox checked={draft.nameDiffers} disabled={busy} onCheckedChange={(checked) => keep({ ...draft, nameDiffers: checked === true })} />Nama di data beda dengan KTP
    </Label> : null}
    {draft.nameDiffers ? <div className="space-y-1.5">
      <p className="text-xs font-medium">Nama sesuai KTP <span className="font-normal text-muted-foreground">(di data: {registered || '-'})</span></p>
      <Input value={draft.name} maxLength={200} placeholder="Nama persis seperti di KTP" aria-label="Nama sesuai KTP" onChange={(e) => setDraft({ ...draft, name: uppercaseBusinessText(e.target.value) })} onBlur={() => { if (!finish && plain(draft.name) !== plain(saved?.ktp_name ?? '')) keep(draft); }} />
      <p className="text-xs text-muted-foreground">Hanya salah ketik? Cukup ubah nama di data Penerima, tanpa suket.</p>
    </div> : null}
    {children}
    {save.isError ? <p role="alert" className="text-sm text-destructive">{save.error instanceof ApiError ? save.error.message : 'Konfirmasi belum tersimpan.'}</p> : null}
    {finish ? <Button type="button" className="w-full" disabled={busy || draft.farmer === null} onClick={() => save.mutate({ d: draft, done: true })}><CheckCheck aria-hidden="true" />
      {busy ? 'Menyimpan...' : draft.farmer === null ? 'Pilih petani atau bukan' : 'Selesai'}</Button> : null}
  </div>;
}

/** What the photo says next to the data: only a help, the officer decides. */
function KtpReadNote({ read, nik, name, farmer, nameDiffers, fromPhoto }: { read: KtpRead; nik?: string; name?: string; farmer: boolean | null; nameDiffers: boolean; fromPhoto: boolean | null }) {
  if (read.reading) return <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground"><LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />Membaca KTP... bisa sampai setengah menit, tidak perlu ditunggu.</p>;
  const ktp = ktpOf(read.texts ?? [], nik);
  if (!ktp) return <p className="text-xs text-amber-700 dark:text-amber-300">KTP tidak terbaca otomatis, cocokkan manual.</p>;
  const off = nik && ktp.nik ? nikDistance(ktp.nik, nik) : 0;
  const notes = [
    off > 2 ? 'NIK beda dengan data: mungkin orang lain' : off > 0 ? `NIK beda ${off} digit, cek salah ketik` : '',
    name && ktp.name && !nameDiffers && !sameName(ktp.name, name) ? 'Nama beda dengan data: cek ejaan atau centang nama beda' : '',
    !ktp.occupation ? 'Pekerjaan tidak terbaca, pilih manual' : farmerOf(ktp.occupation) === null ? `${ktp.occupation}: pilih manual` : '',
    fromPhoto !== null && farmer !== null && farmer !== fromPhoto ? `Pekerjaan terbaca ${ktp.occupation}: ${fromPhoto ? 'petani' : 'bukan petani'}` : '',
  ].filter(Boolean);
  return <div className="space-y-0.5 text-xs">
    {fromPhoto !== null && farmer === fromPhoto ? <p className="text-amber-700 dark:text-amber-300">Sesuai pekerjaan di foto KTP. Cek dulu, ubah bila salah.</p> : null}
    <p className="text-muted-foreground">Terbaca: {[ktp.nik, ktp.name, ktp.occupation].filter(Boolean).join(' · ')}</p>
    {notes.map((note) => <p key={note} className="font-medium text-destructive">• {note}</p>)}
  </div>;
}

/**
 * The confirmation in the recipient section, under the KTP photo: every answer
 * is saved by itself, so there is nothing to finish and the search for the
 * recipient follows right below.
 */
export function ConfirmationSection({ slot, editable, read, onSaved, children }: { slot: DistributionSlot; editable: boolean; read?: KtpRead; onSaved: (slot: DistributionSlot) => void; children?: ReactNode }) {
  const c = slot.confirmation;
  const answered = typeof c?.ktp_farmer === 'boolean';
  const lines = c ? ktpLines(c) : [];
  if (!editable && lines.length === 0 && confirmationDocs(slot).length === 0) return null;
  return <section aria-label="Konfirmasi KTP penerima" className={cn('space-y-3 rounded-lg border p-3', answered ? 'border-primary/30 bg-primary/5' : 'border-amber-300 bg-amber-50 dark:bg-amber-950/20')}>
    <h4 className="flex items-center gap-2 text-sm font-medium">{answered ? <BadgeCheck className="size-4 text-primary" aria-hidden="true" /> : <CircleHelp className="size-4 text-amber-600" aria-hidden="true" />}Konfirmasi KTP</h4>
    {/* The same answers may be given next to the photo: start again from what is saved. */}
    {editable ? <ConfirmationForm key={`${slot.nik ?? ''}|${c?.ktp_farmer}|${c?.name_differs}`} slot={slot} finish={false} read={read} onSaved={(next) => onSaved(next)}>{children}</ConfirmationForm>
      : <><ul className="space-y-0.5 text-sm">{lines.map((line) => <li key={line.label}><b>{line.label}</b>: {line.value}</li>)}</ul>{children}</>}
  </section>;
}

/** The slots the KTP asks for, in the order they follow it. */
export const confirmationDocs = (slot: DistributionSlot) => slot.documentation.filter((item) => item.code === 'name_difference_certificate' || (item.code === 'profession_certificate' && (item.required || !!item.files?.length)));

/** The KTP just photographed next to its confirmation and the slots it asks for (children), while it uploads. */
export function KtpConfirmationDialog({ slot, photo, read, onClose, onSaved, children }: { slot: DistributionSlot; photo: File | null; read?: KtpRead; onClose: () => void; onSaved: (slot: DistributionSlot) => void; children?: ReactNode }) {
  const url = useObjectURL(photo);
  return <Dialog open={photo !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[92dvh] gap-3 overflow-y-auto sm:max-w-4xl">
      <DialogTitle>Cek KTP · Nomor bagi #{slot.slot_number}</DialogTitle>
      <DialogDescription>Cocokkan hasil foto, lalu konfirmasi. Foto tetap diunggah di latar belakang.</DialogDescription>
      <div className="grid gap-4 md:grid-cols-2">
        {url ? <img src={url} alt="KTP yang baru difoto" className="max-h-[35dvh] w-full rounded-lg bg-neutral-900 object-contain md:sticky md:top-0 md:max-h-[70dvh]" /> : null}
        <ConfirmationForm key={slot.id} slot={slot} read={read} onSaved={(next, done) => { onSaved(next); if (done) onClose(); }}>{children}</ConfirmationForm>
      </div>
    </DialogContent>
  </Dialog>;
}
