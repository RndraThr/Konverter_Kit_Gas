import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { FormField } from '@/components/FormField';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { addressMissing, captured, formatNik, hasKtp, letterReason, lettersOf, longDate, lookupNik, messageOf, normalizePhoneInput, otherPerson, phoneOk, plain, representedNote, searchPeople, shortLabels, slotRequest } from './identity';
import { IdentityAnswers } from './KtpConfirmation';
import { DocumentationSlot } from './DocumentationSlot';
import { presenceLabels, presenceOf } from './Presence';
import { RecipientSignature } from './RecipientSignature';
import { photoFlags } from './revisionFlags';
import type { CandidateMatch, DistributionSlot, SlotSummary } from './types';

type Values = { name: string; nik: string; address: string; village: string; district: string; identifier: string; phone: string };
const valuesOf = (s: DistributionSlot): Values => ({
  name: s.full_name ?? '', nik: s.nik ?? '', address: addressMissing(s.address, s.village) ? '' : s.address ?? '', village: s.village ?? '', district: s.district ?? '',
  identifier: s.sector_identifier ?? '', phone: phoneOk(s.phone_number) ? s.phone_number ?? '' : '',
});

/** Step 2: the data as fields, kept as soon as one is left, then what the KTP says. */
export function IdentityStep({ slot, cardLabel, onProblem, onMoveTo, onSaved }: {
  slot: DistributionSlot; cardLabel: string;
  /** What was typed and cannot be kept, in words. */
  onProblem: (problem: string) => void;
  /** The NIK typed is someone else's in the list: the number is theirs. */
  onMoveTo?: (person: CandidateMatch) => void;
  onSaved: (slot: DistributionSlot) => void;
}) {
  const [values, setValues] = useState(() => valuesOf(slot));
  /** What was saved last: a field that differs is being typed in. */
  const kept = useRef(values);
  const [first] = useState({ full_name: slot.full_name ?? '', nik: slot.nik ?? '' });
  const [taken, setTaken] = useState<{ owner?: CandidateMatch; number?: number }>({});
  const saving = useRef(false);
  useEffect(() => {
    // An answer from before the last save is not newer than what was typed.
    if (saving.current) return;
    // Changed elsewhere (the name of the KTP): what is being typed stays.
    const now = valuesOf(slot), before = kept.current;
    setValues((typed) => Object.fromEntries(Object.entries(typed).map(([k, v]) => [k, v === before[k as keyof Values] ? now[k as keyof Values] : v])) as Values);
    kept.current = now;
  }, [slot]);

  const other = otherPerson(first, values.name, values.nik);
  const problem = !values.name.trim() ? 'nama' : values.nik.length !== 16 ? 'NIK 16 digit' : taken.owner || taken.number ? 'NIK milik orang lain'
    : other ? 'nama dan NIK orang lain' : !phoneOk(values.phone) ? 'telepon yang benar' : addressMissing(values.address, values.village) ? 'alamat' : '';
  useEffect(() => { onProblem(problem); }, [onProblem, problem]);

  /** Each field by itself: one that is wrong does not hold the others back. */
  const save = async (typed: Values) => {
    if (saving.current) return;
    const before = kept.current;
    const wrong = otherPerson(first, typed.name, typed.nik);
    // A NIK that was changed is only kept once it is known to be nobody else's.
    const checkedNik = typed.nik === before.nik || checked.current === typed.nik;
    const identity = typed.name.trim() !== '' && typed.nik.length === 16 && checkedNik && !taken.owner && !taken.number && !wrong;
    const now = (k: keyof Values, ok: boolean) => ok ? plain(typed[k]) : before[k];
    const next: Values = {
      // Typed one after the other: what was kept of someone else goes back too.
      name: wrong ? first.full_name : now('name', identity), nik: wrong ? first.nik : now('nik', identity),
      address: now('address', !addressMissing(typed.address, typed.village)),
      village: now('village', typed.village.trim() !== ''), district: now('district', typed.district.trim() !== ''), identifier: now('identifier', typed.identifier.trim() !== ''),
      phone: now('phone', typed.phone !== '' && phoneOk(typed.phone)),
    };
    if ((Object.keys(next) as (keyof Values)[]).every((k) => next[k] === before[k])) return;
    kept.current = next;
    saving.current = true;
    try {
      const saved = await slotRequest(slot, 'recipient', 'PATCH', {
        ...(next.name === before.name ? {} : { full_name: next.name }), ...(next.nik === before.nik ? {} : { nik: next.nik }),
        address: next.address || slot.address || '', village: next.village, district: next.district, phone_number: next.phone || slot.phone_number || '', sector_identifier: next.identifier,
      });
      saving.current = false;
      onSaved(saved);
    } catch (error) {
      kept.current = before;
      saving.current = false;
      toast.error(messageOf(error, 'Data penerima belum tersimpan.'));
    }
  };
  const checked = useRef('');
  const latest = useRef({ values, save });
  latest.current = { values, save };
  // Also when the step is left with a field still open.
  useEffect(() => () => { void latest.current.save(latest.current.values); }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => { void latest.current.save(latest.current.values); }, 900);
    return () => window.clearTimeout(timer);
  }, [values, slot, taken]);
  useEffect(() => {
    if (values.nik.length !== 16 || values.nik === kept.current.nik) { setTaken((now) => now.owner || now.number ? {} : now); return; }
    let cancelled = false;
    void (async () => {
      try {
        const owner = (await searchPeople(slot.schedule_id, values.nik)).find((c) => c.nik === values.nik);
        const number = (await lookupNik(slot.schedule_id, values.nik)).distribution_number;
        if (cancelled) return;
        checked.current = values.nik;
        setTaken({ owner, number: number && number !== slot.slot_number ? number : undefined });
      } catch {
        // The server tells.
        if (!cancelled) checked.current = values.nik;
      }
    })();
    return () => { cancelled = true; };
  }, [slot.schedule_id, slot.slot_number, values.nik]);

  const differs = slot.confirmation?.name_differs === true;
  const field = (k: keyof Values, label: string, extra: { hint?: string; error?: string; disabled?: boolean; inputMode?: 'numeric' | 'tel'; maxLength?: number } = {}) => <FormField label={label} name={`step_${k}`} autoComplete="off" {...extra} value={values[k]}
    onChange={(e) => setValues({ ...values, [k]: k === 'nik' ? e.target.value.replace(/\D/g, '') : k === 'phone' ? normalizePhoneInput(e.target.value) : e.target.value.toUpperCase() })}
    onBlur={() => void save(values)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} />;
  return <div className="space-y-5">
    <section aria-label="Data diri" className="space-y-3"><h3 className="font-extrabold">Data diri</h3>
      {field('name', 'Nama sesuai KTP', { disabled: differs, hint: differs ? 'Nama beda: diubah di bawah, di Nama di KTP.' : undefined })}
      {field('nik', 'NIK', { inputMode: 'numeric', maxLength: 16, error: taken.owner ? `Milik ${taken.owner.full_name} di daftar` : taken.number ? `Sudah di nomor bagi #${taken.number}` : other ? 'Seperti orang lain. Kembali, lalu Cari orang lain.' : values.nik.length !== 16 ? `${values.nik.length}/16 digit` : undefined })}
      {taken.owner && onMoveTo ? <Button type="button" variant="outline" className="h-auto min-h-11 w-full py-2 whitespace-normal" onClick={() => {
        // The NIK is theirs, not a correction.
        const owner = taken.owner!;
        const back = { ...values, nik: kept.current.nik, name: kept.current.name };
        latest.current.values = back;
        setValues(back);
        onMoveTo(owner);
      }}>Pindahkan nomor ini ke {taken.owner.full_name}</Button> : null}
      {field('address', 'Alamat sesuai KTP (wajib)', { hint: addressMissing(values.address, values.village) ? 'Dusun/jalan, RT/RW. Bukan hanya nama desa.' : undefined })}
      <div className="grid grid-cols-2 gap-2.5">{field('village', 'Desa/kelurahan')}{field('district', 'Kecamatan')}</div>
      {field('identifier', `${cardLabel} (boleh nanti)`)}
      {field('phone', 'Telepon (boleh nanti)', { inputMode: 'tel', maxLength: 13, error: phoneOk(values.phone) ? undefined : 'Mulai 08, 10 sampai 13 angka' })}
    </section>
    {hasKtp(slot) ? <section className="space-y-3 border-t pt-4"><h3 className="font-extrabold">Sesuai KTP</h3>
      <IdentityAnswers key={slot.nik ?? ''} slot={slot} editable={slot.status !== 'completed'} plain onSaved={onSaved} /></section> : null}
  </div>;
}

/** Step 3: what has to be photographed, each with why. */
export function LettersStep({ slot, letters, onDocument, onPhoto }: { slot: DistributionSlot; letters: SlotSummary[]; onDocument: (next: SlotSummary) => void; onPhoto: (photo: File) => void }) {
  return <div className="space-y-4"><h3 className="font-extrabold">Foto yang dibutuhkan</h3>
    {letters.map((d) => {
      const ktp = d.code === 'recipient_id_card';
      const reason = ktp && captured(d) ? 'Sudah difoto' : letterReason(slot, d.code);
      return <div key={d.code} className="space-y-1.5"><p className={cn('text-sm font-semibold', reason ? 'text-muted-foreground' : 'text-accent-foreground')}>{reason ?? 'Tidak dibutuhkan lagi, boleh dihapus'}</p>
        <DocumentationSlot slot={d} canManage={slot.status !== 'completed'} canRetryMove flags={photoFlags(slot)} canReplace onChanged={onDocument} onPhoto={ktp ? onPhoto : undefined}
          previewLines={ktp ? [slot.full_name ?? '', formatNik(slot.nik), slot.address ?? ''].filter(Boolean) : undefined} />
        {ktp && slot.confirmation?.represented ? <p className="text-sm font-medium text-accent-foreground">{representedNote}</p> : null}</div>;
    })}
  </div>;
}

/** Step 4: everything, looked over by the recipient, and their signature. */
export function SignatureStep({ slot, cardLabel, onChanged }: { slot: DistributionSlot; cardLabel: string; onChanged: (slot: DistributionSlot) => void }) {
  const c = slot.confirmation;
  const came = presenceOf(c);
  const line = (label: string, value: string | undefined) => <div key={label} className="flex gap-2 py-1"><dt className="w-28 shrink-0 text-sm text-muted-foreground">{label}</dt><dd className={cn('min-w-0 flex-1 text-sm font-semibold break-words', !value && 'text-accent-foreground')}>{value || 'Belum diisi'}</dd></div>;
  return <div className="space-y-4">
    <p className="text-sm text-muted-foreground">Perlihatkan ke penerima sebelum tanda tangan</p>
    <div className="rounded-2xl border bg-background p-4">
      <p className="text-xl font-extrabold">{slot.full_name}</p>
      <dl>{line('NIK', formatNik(slot.nik))}{line('Alamat', slot.address)}{line('Desa', slot.village)}{line('Kecamatan', slot.district)}{line(cardLabel, slot.sector_identifier)}{line('Telepon', phoneOk(slot.phone_number) ? slot.phone_number : '')}</dl>
      {hasKtp(slot) ? <dl className="mt-2 border-t pt-2">
        {came ? line('Hadir', presenceLabels[came]) : null}
        {c?.substitute ? line('Menggantikan', slot.substitute_for?.full_name) : null}
        {line('Pekerjaan', typeof c?.ktp_farmer === 'boolean' ? (c.ktp_farmer ? 'Petani' : 'Bukan petani') : '')}
        {line('Nama di KTP', c?.name_differs ? `Beda. Di data: ${c.registered_name || '-'}` : 'Sama')}
        {lettersOf(slot).map((d) => line(shortLabels[d.code] ?? d.label, captured(d) ? 'Sudah difoto' : 'Belum difoto'))}
      </dl> : null}
      <dl className="mt-2 border-t pt-2">{line('Tanggal', longDate(slot.distribution_date))}{line('Titik serah', slot.handover_location_name)}</dl>
    </div>
    <RecipientSignature key={slot.nik ?? ''} slot={slot} editable={slot.status !== 'completed'} button={false} onChanged={onChanged} />
  </div>;
}
