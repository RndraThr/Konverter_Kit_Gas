import { useEffect, useState } from 'react';
import { FormField } from '@/components/FormField';
import { Button } from '@/components/ui/button';
import { lookupNik, messageOf, plain, searchPeople, slotRequest } from './identity';
import { KtpPhoto } from './KtpPhoto';
import { NamedPerson, PersonFinder, PersonText, PickedPerson } from './PersonFinder';
import { OneRowChoice } from './Presence';
import { StepFooter } from './StepChrome';
import type { CandidateLookup, CandidateMatch, DistributionSlot } from './types';

/** Why a substitute takes the place of the recipient. */
export const substituteReasons = ['Meninggal', 'Sakit / lanjut usia', 'Pindah', 'Mengundurkan diri', 'Tidak memenuhi syarat'];
/** What is sent when no reason is given: the server keeps one. */
export const noSubstituteReason = 'Tidak disebutkan';

export type SubstituteDraft = { original: CandidateMatch | null; nik: string; name: string; reason: string };
export const emptySubstitute: SubstituteDraft = { original: null, nik: '', name: '', reason: '' };

type Check = { nik: string; listed?: CandidateMatch; lookup?: CandidateLookup; error?: unknown };

/**
 * Step 1 for a substitute: only who stands in for whom. Their data and answers
 * are asked in the next steps like anyone's.
 */
export function SubstituteStep({ slot, draft, onDraft, photo = '', onDone, onNext, header, unlink }: {
  slot: DistributionSlot; draft: SubstituteDraft; onDraft: (draft: SubstituteDraft) => void; /** Their KTP, to type from. */ photo?: string;
  /** Recorded: on like with anyone. */
  onDone: (slot: DistributionSlot) => void; onNext: () => void;
  header?: React.ReactNode; unlink?: React.ReactNode;
}) {
  const linked = slot.status !== 'open';
  const recorded = linked && slot.confirmation?.substitute === true;
  // Linked, not recorded: who is it that is linked?
  const [linkedIsOriginal, setLinkedIsOriginal] = useState(true);
  // Recorded: what is being corrected.
  const [change, setChange] = useState<'original' | 'substitute' | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sure, setSure] = useState(false);
  const { original, nik, name, reason } = draft;
  const asksOriginal = recorded ? change === 'original' : !linked || !linkedIsOriginal;
  const asksSubstitute = recorded ? change === 'substitute' : !linked || linkedIsOriginal;
  const settled = recorded && change === null;

  // A full NIK: the server tells whether they can receive.
  useEffect(() => {
    setCheck(null);
    if (!asksSubstitute || nik.length !== 16) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const listed = (await searchPeople(slot.schedule_id, nik)).find((c) => c.nik === nik);
          const lookup = listed ? undefined : await lookupNik(slot.schedule_id, nik);
          if (!cancelled) setCheck({ nik, listed, lookup });
        } catch (cause) {
          if (!cancelled) setCheck({ nik, error: cause });
        }
      })();
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [asksSubstitute, nik, slot.schedule_id]);

  const refused = nik !== '' && nik === (asksOriginal ? original?.nik : slot.nik) ? 'Sama dengan penerima asli' : {
    not_available: 'Sudah diganti atau dibatalkan. Pulihkan dulu di Data Penerima.',
    already_assigned: `Sudah di nomor bagi #${check?.lookup?.distribution_number ?? '-'}.`,
    previously_received: 'Sudah pernah menerima paket.',
    needs_review: 'Datanya masih perlu ditinjau admin.',
    receivable: undefined, not_registered: undefined, none: undefined,
  }[check?.lookup?.state ?? 'none'];
  const missing = [
    asksOriginal && !original ? 'penerima asli' : '',
    !asksSubstitute ? '' : nik.length !== 16 ? 'NIK pengganti' : refused ? 'pengganti yang bisa menerima' : !check?.listed && !check?.lookup ? 'pemeriksaan NIK' : '',
    asksSubstitute && !name.trim() ? 'nama pengganti' : '',
  ].filter(Boolean);

  const send = async () => {
    // A substitute is never of the list: one who is, is asked about.
    if (asksSubstitute && check?.listed && !sure) { setSure(true); return; }
    setBusy(true);
    setError('');
    const data = { address: '', village: '', district: '', phone_number: '', sector_identifier: '', slot_number: slot.slot_number, schedule_id: slot.schedule_id };
    try {
      const next = recorded && change === 'substitute'
        ? await slotRequest(slot, 'replace-recipient', 'POST', { ...data, nik, full_name: plain(name), reason: 'Salah pilih pengganti', substitute: false })
        : await slotRequest(slot, 'link-substitute', 'POST', { ...data, original_nik: asksOriginal ? original!.nik : slot.nik ?? '', nik: asksSubstitute ? nik : slot.nik ?? '', full_name: asksSubstitute ? plain(name) : '', reason: reason.trim() || noSubstituteReason });
      setChange(null);
      onDone(next);
    } catch (cause) {
      setError(messageOf(cause, 'Pengganti belum tersimpan.'));
    } finally {
      setBusy(false);
      setSure(false);
    }
  };
  const correct = (what: 'original' | 'substitute') => { setChange(what); onDraft(emptySubstitute); };

  return <>
    <div className="space-y-4">
      {recorded ? <div className="space-y-2">
        {change !== 'original' ? <PickedPerson label="Penerima asli" disabled={busy} onChange={change === null ? () => correct('original') : undefined}><NamedPerson name={slot.substitute_for?.full_name || 'Belum tercatat'} nik={slot.substitute_for?.nik} /></PickedPerson> : null}
        {change !== 'substitute' ? <PickedPerson label="Pengganti" disabled={busy} onChange={change === null ? () => correct('substitute') : undefined}><NamedPerson name={slot.full_name ?? '-'} nik={slot.nik} /></PickedPerson> : null}
      </div> : <>
        {header}
        {linked ? <div className="space-y-2"><p className="font-extrabold">{slot.full_name} adalah:</p>
          <OneRowChoice label="Yang terpasang adalah" options={[{ value: 'asli', label: 'Penerima asli' }, { value: 'pengganti', label: 'Penggantinya' }]} value={linkedIsOriginal ? 'asli' : 'pengganti'} disabled={busy} onPick={(v) => setLinkedIsOriginal(v === 'asli')} /></div> : null}
      </>}
      {asksOriginal ? <section aria-label="Penerima asli" className="space-y-2"><h3 className="font-extrabold">Penerima asli</h3>
        {original ? <PickedPerson disabled={busy} onChange={() => onDraft({ ...draft, original: null })}><PersonText person={original} /></PickedPerson>
          : <PersonFinder scheduleId={slot.schedule_id} label="Cari penerima asli" disabled={busy} offered={(c) => c.nik.length === 16 && c.nik !== slot.nik && !(asksSubstitute && c.nik === nik)} onPick={(person) => onDraft({ ...draft, original: person })} />}
      </section> : null}
      {asksSubstitute ? <section aria-label="Pengganti" className="space-y-3"><h3 className="font-extrabold">Pengganti</h3>
        <KtpPhoto src={photo} />
        <FormField label="NIK pengganti" name="substitute_nik" inputMode="numeric" maxLength={16} autoComplete="off" disabled={busy} value={nik} hint={nik.length === 16 && !check ? 'Memeriksa...' : `${nik.length}/16 digit`}
          error={refused ?? (check?.error ? messageOf(check.error, 'NIK belum dapat diperiksa.') : undefined)} onChange={(e) => { setSure(false); onDraft({ ...draft, nik: e.target.value.replace(/\D/g, '') }); }} />
        {check?.listed && !refused ? <p className="text-sm font-semibold text-accent-foreground">Ada di daftar sebagai {check.listed.full_name}. Mungkin dia penerima biasa.</p> : null}
        <FormField label="Nama pengganti sesuai KTP" name="substitute_name" autoComplete="off" disabled={busy} value={name} onChange={(e) => onDraft({ ...draft, name: e.target.value.toUpperCase() })} />
        {recorded ? <p className="text-sm text-accent-foreground">Jawaban dan tanda tangan diulang, karena orangnya lain.</p> : null}
      </section> : null}
      {!settled && (!recorded || change === 'original') ? <section aria-label="Alasan" className="space-y-2"><h3 className="font-extrabold">Alasan (opsional)</h3>
        <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1">{substituteReasons.map((r) => <button key={r} type="button" disabled={busy} aria-pressed={reason === r} className={`min-h-11 shrink-0 rounded-full border px-4 text-sm ${reason === r ? 'border-primary bg-secondary font-semibold' : 'bg-card hover:bg-muted'}`} onClick={() => onDraft({ ...draft, reason: reason === r ? '' : r })}>{r}</button>)}</div>
        <FormField label="Alasan lain" name="substitute_reason" autoComplete="off" maxLength={300} disabled={busy} value={reason} onChange={(e) => onDraft({ ...draft, reason: e.target.value })} />
      </section> : null}
      {sure && check?.listed ? <div role="alert" className="space-y-2 rounded-2xl border border-amber-300 bg-accent p-4 text-sm"><p><b>{check.listed.full_name}</b> adalah penerima di daftar, biasanya bukan pengganti. Bila tetap dipasang, haknya sendiri ikut terpakai.</p>
        <div className="flex gap-2"><Button type="button" className="flex-1" onClick={() => setSure(false)}>Periksa lagi</Button><Button type="button" variant="outline" className="flex-1" onClick={() => void send()}>Tetap pasang</Button></div></div> : null}
      {error ? <p role="alert" className="text-sm font-medium text-destructive">{error}</p> : null}
      <p className="text-sm text-muted-foreground">{settled ? 'Pengganti hadir sendiri dan memakai hak penerima asli.' : 'Kuota tidak bertambah.'}</p>
      {settled ? unlink : null}
    </div>
    {settled ? <StepFooter label="Lanjut" onNext={onNext} />
      : <StepFooter label={busy ? 'Menyimpan...' : missing.length ? `Kurang: ${missing.join(', ')}` : recorded ? 'Simpan' : 'Pasang pengganti'} onBack={recorded && !busy ? () => setChange(null) : undefined} onNext={busy || missing.length || sure ? undefined : () => void send()} />}
  </>;
}
