import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { messageOf, plain } from './identity';
import type { KtpText } from './ktpText';
import { OneRowChoice, type Presence, presenceLabels, presenceOf, saveConfirmation } from './Presence';
import type { Confirmation, DistributionSlot } from './types';

/** The KTP being read, or what was read off it. */
export type KtpRead = { reading: boolean; texts?: KtpText[] };

/** The answers in words; used in the review. */
export function confirmationLines(c: Confirmation): { label: string; value: string }[] {
  const lines: { label: string; value: string }[] = [];
  if (c.ktp_farmer === false) lines.push({ label: 'Bukan petani', value: `${c.ktp_occupation ? `${c.ktp_occupation} · ` : ''}wajib SK Profesi` });
  if (c.name_differs) lines.push({ label: 'Beda nama', value: `Data ${c.registered_name || '-'}, KTP ${c.ktp_name || '(belum diisi)'} · wajib Suket Beda Nama` });
  if (c.represented) lines.push({ label: 'Diwakilkan', value: `${c.representative_relation}${c.representative_name ? ` (${c.representative_name})` : ''}${c.representative_relation || c.representative_name ? ' · ' : ''}wajib Surat Kuasa, KTP penerima & kuasa dalam satu foto` });
  if (c.substitute) lines.push({ label: 'Pengganti', value: 'Wajib Suket Pengganti' });
  if (lines.length === 0 && c.ktp_farmer === true) lines.push({ label: 'KTP', value: 'Petani' });
  return lines;
}

type Question = 'presence' | 'occupation' | 'name';

/**
 * What is answered about a linked recipient, one question each: who came, the
 * occupation and the name on the KTP. Every answer is saved at once. In the
 * stepper (plain) every choice is in sight and the letters have a step of their
 * own; on the page the letter stands right under its answer.
 */
export function IdentityAnswers({ slot, editable, plain: inStepper = false, onSaved, onSubstitute, letter }: {
  slot: DistributionSlot; editable: boolean; plain?: boolean;
  onSaved: (slot: DistributionSlot) => void;
  /** Whom a substitute stands in for comes with it: told in step 1. */
  onSubstitute?: () => void;
  letter?: (code: string) => ReactNode;
}) {
  const saved = slot.confirmation;
  const [open, setOpen] = useState<Question | null>(null);
  const differs = saved?.name_differs === true;
  const registered = saved?.registered_name || slot.full_name || '';
  const [name, setName] = useState(differs ? saved?.ktp_name ?? '' : '');
  const kept = useRef(name);
  useEffect(() => {
    // Answered elsewhere; what is being typed stays.
    const now = differs ? saved?.ktp_name ?? '' : '';
    setName((typed) => typed === kept.current ? now : typed);
    kept.current = now;
  }, [differs, saved?.ktp_name]);
  const save = useMutation({ mutationFn: (answers: Partial<Confirmation>) => saveConfirmation(slot, answers), onSuccess: onSaved });
  const saveName = () => {
    const next = plain(name);
    if (!next || next === plain(kept.current) || next === plain(registered)) return;
    kept.current = next;
    save.mutate({ name_differs: true, ktp_name: next });
  };
  const came = presenceOf(saved);
  const answered = typeof saved?.ktp_farmer === 'boolean';
  const nameHint = differs && !saved?.ktp_name ? 'Nama di KTP belum diisi' : '';

  const pickPresence = (next: Presence) => {
    setOpen(null);
    if ((came === 'substitute' || next === 'substitute') && onSubstitute) { if (next !== came) onSubstitute(); return; }
    save.mutate({ represented: next === 'represented', substitute: next === 'substitute' });
  };

  const question = (id: Question, label: string, value: string | null, choice: ReactNode, codes: string[], hint: string) => {
    const shown = inStepper || (editable && (open === id || value === null));
    const letters = inStepper ? [] : codes.map((code) => letter?.(code)).filter(Boolean);
    return <div className="space-y-1.5">
      {inStepper ? <p className={cn('text-sm font-semibold', value === null ? 'text-destructive' : 'text-muted-foreground')}>{label}</p>
        : <div className="flex min-h-11 items-center gap-2 text-sm">
          <span className="w-32 shrink-0 text-muted-foreground">{label}</span>
          <span className={cn('min-w-0 flex-1 font-semibold', value === null && 'text-destructive')}>{value ?? 'Belum dipilih'}</span>
          {editable && value !== null ? <Button type="button" variant="ghost" size="sm" className="text-primary" aria-label={`${open === id ? 'Tutup' : 'Ubah'} ${label}`} onClick={() => setOpen(open === id ? null : id)}>{open === id ? 'Tutup' : 'Ubah'}</Button> : null}
        </div>}
      {shown ? choice : null}
      {hint ? <p className="text-xs font-medium text-accent-foreground">{hint}</p> : null}
      {letters}
    </div>;
  };

  const presences: Presence[] = inStepper ? ['self', 'represented'] : ['self', 'represented', 'substitute'];
  return <div className={inStepper ? 'space-y-4' : 'space-y-2'} role="group" aria-label="Sesuai KTP">
    {inStepper && came === 'substitute' ? null : question('presence', 'Hadir', came && presenceLabels[came],
      <OneRowChoice label="Hadir" options={presences.map((value) => ({ value, label: presenceLabels[value] }))} value={came} disabled={!editable || save.isPending} onPick={pickPresence} />,
      ['power_of_attorney', 'substitute_certificate'], '')}
    {question('occupation', 'Pekerjaan di KTP', answered ? (saved?.ktp_farmer ? 'Petani' : 'Bukan petani') : null,
      <OneRowChoice label="Pekerjaan di KTP" options={[{ value: 'ya', label: 'Petani' }, { value: 'bukan', label: 'Bukan petani' }]} value={answered ? (saved?.ktp_farmer ? 'ya' : 'bukan') : null} disabled={!editable || save.isPending} onPick={(v) => { setOpen(null); save.mutate({ ktp_farmer: v === 'ya' }); }} />,
      ['profession_certificate'], '')}
    {question('name', 'Nama di KTP', differs ? 'Nama beda' : 'Nama sama', <>
      <OneRowChoice label="Nama di KTP" options={[{ value: 'sama', label: 'Nama sama' }, { value: 'beda', label: 'Nama beda' }]} value={differs ? 'beda' : 'sama'} disabled={!editable || save.isPending} onPick={(v) => {
        setOpen(v === 'beda' ? 'name' : null);
        if ((v === 'beda') !== differs) save.mutate(v === 'beda' ? { name_differs: true } : { name_differs: false, ktp_name: '' });
      }} />
      {differs ? <div className="space-y-1">
        <Input value={name} disabled={!editable} maxLength={200} placeholder="Nama persis seperti di KTP" aria-label="Nama persis seperti di KTP" onChange={(e) => setName(e.target.value.toUpperCase())} onBlur={saveName} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveName(); } }} />
        <p className="text-xs text-muted-foreground">Di data: {registered}. Hanya salah ketik? Betulkan di Data diri.</p>
      </div> : null}
    </>, ['name_difference_certificate'], nameHint)}
    {save.isError ? <p role="alert" className="text-sm text-destructive">{messageOf(save.error, 'Jawaban belum tersimpan.')}</p> : null}
  </div>;
}
