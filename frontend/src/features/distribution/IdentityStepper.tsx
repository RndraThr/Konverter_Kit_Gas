import { Link2Off, Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { FormField } from '@/components/FormField';
import { MediaPreviewDialog } from '@/components/MediaPreviewDialog';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { apiRequest, ApiError } from '@/lib/api';
import { readDrafts, saveDrafts } from '@/lib/offline/drafts';
import { cn } from '@/lib/utils';
import { useObjectURL } from '@/lib/useObjectURL';
import type { Recipient } from '../dashboard/types';
import { lastToday } from './HandoverLocationField';
import { addressMissing, captured, docOf, firstStep, formatNik, hasKtp, isSubstitute, keptAtFirst, lettersMissing, lettersOf, lookupNik, matchKtp, messageOf, missingForSignature, normalizePhoneInput, nothingToMove, otherPerson, phoneOk, plain, previewMove, searchPeople, signed, slotRequest, type KtpMatches } from './identity';
import { IdentityStep, LettersStep, SignatureStep } from './IdentityStep';
import type { KtpRead } from './KtpConfirmation';
import { KtpPhoto } from './KtpPhoto';
import { MoveReview } from './MoveReview';
import { NamedPerson, PersonFinder, PersonText, PickedPerson } from './PersonFinder';
import { OneRowChoice, saveConfirmation } from './Presence';
import { SignatureDialog } from './RecipientSignature';
import { FooterProvider, headerGreen, StepDots, StepFooter } from './StepChrome';
import { emptySubstitute, SubstituteStep, type SubstituteDraft } from './SubstituteStep';
import type { CandidateMatch, DataResponse, DistributionSlot, MovePreview, SlotSummary } from './types';

type Fields = { name: string; nik: string; identifier: string; phone: string; address: string; village: string; district: string };
const emptyFields: Fields = { name: '', nik: '', identifier: '', phone: '', address: '', village: '', district: '' };
export type LinkDraft = { picked: CandidateMatch | null; isNew: boolean; fields: Fields; substitute: SubstituteDraft };

/** What was filled in of a number that is not linked yet. On this device only, and gone with the other data (lib/offline). */
const drafts = new Map<string, LinkDraft>();
let draftsOf = '';
const storeDrafts = () => { if (draftsOf) void saveDrafts(draftsOf, [...drafts]); };
/** Brings back what was left unfinished before the page was opened. */
export async function loadDrafts(user: string) {
  if (draftsOf === user) return false;
  drafts.clear();
  draftsOf = user;
  for (const [key, draft] of await readDrafts<LinkDraft>(user)) drafts.set(key, draft);
  return drafts.size > 0;
}
const draftKey = (slot: DistributionSlot) => `${slot.schedule_id}/${slot.slot_number}`;
const draftEmpty = (d: LinkDraft) => !d.picked && !d.isNew && !d.substitute.original && !d.substitute.nik && !d.substitute.name;
export const draftOf = (slot: DistributionSlot) => slot.status === 'open' ? drafts.get(draftKey(slot)) : undefined;
export const draftName = (d: LinkDraft) => d.fields.name || d.substitute.name;
/** The numbers of a schedule with a draft. */
export const draftNumbers = (scheduleId: string) => new Set([...drafts.keys()].filter((key) => key.startsWith(`${scheduleId}/`)).map((key) => Number(key.split('/')[1])));
export const dropDrafts = () => { drafts.clear(); draftsOf = ''; };

/** How the stepper was opened; who: at the first step, whatever else is left. */
export type StepperRequest = { photo?: File; who?: boolean; substitute?: boolean };

const fieldsOf = (c: CandidateMatch): Fields => ({ name: c.full_name, nik: c.nik, identifier: c.sector_identifier, phone: phoneOk(c.phone_number) ? c.phone_number : '', address: c.address, village: c.village, district: c.district });

/**
 * Who the recipient is, as a stepper: found and linked, their identity, the
 * letters it asks for, their signature. The only place a recipient is linked,
 * changed or taken off; the same as link_sheet.dart of the phone app.
 */
export function IdentityStepper({ slot, programType, request, read, onEnsureRead, onChanged, onDocument, onPhoto, onClose }: {
  slot: DistributionSlot; programType?: 'farmer' | 'fisherman'; request: StepperRequest; read?: KtpRead; onEnsureRead: () => void;
  onChanged: (slot: DistributionSlot) => void; onDocument: (next: SlotSummary) => void; onPhoto: (photo: File) => void;
  /** done: on to the documents; retake: the KTP photo is taken again. */
  onClose: (how: 'done' | 'later' | 'retake') => void;
}) {
  const open = slot.status === 'open';
  const draft = draftOf(slot);
  const [phase, setPhase] = useState(() => request.who ? 0 : firstStep(slot));
  const [picked, setPicked] = useState<CandidateMatch | null>(draft?.picked ?? null);
  const [isNew, setNew] = useState(draft?.isNew ?? false);
  const [fields, setFields] = useState<Fields>(draft?.fields ?? emptyFields);
  const [substitute, setSubstitute] = useState<SubstituteDraft>(draft?.substitute ?? emptySubstitute);
  const [asSubstitute, setAsSubstitute] = useState(open ? isSubstitute(slot) : request.substitute === true);
  // Whether the picked person was found by their photo, name included.
  const [certain, setCertain] = useState<boolean | undefined>(undefined);
  const [matches, setMatches] = useState<KtpMatches | null>(null);
  const [taken, setTaken] = useState<{ owner?: CandidateMatch; number?: number }>({});
  const [takenBy, setTakenBy] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Linked already: someone else is looked for, then what goes along chosen.
  const [other, setOther] = useState(false);
  const [to, setTo] = useState<CandidateMatch | null>(null);
  const [preview, setPreview] = useState<MovePreview | null>(null);
  const [keep, setKeep] = useState<string[]>([]);
  const [leaving, setLeaving] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [signing, setSigning] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const cardLabel = programType === 'fisherman' ? 'Nomor KUSUKA' : 'Kartu tani';

  const draftNow: LinkDraft = { picked, isNew, fields, substitute };
  const keeping = useRef(true);
  useEffect(() => {
    if (!open || !keeping.current) return;
    const now = { picked, isNew, fields, substitute };
    if (draftEmpty(now)) drafts.delete(draftKey(slot)); else drafts.set(draftKey(slot), now);
    storeDrafts();
  }, [fields, isNew, open, picked, slot, substitute]);
  useEffect(() => { body.current?.scrollTo?.(0, 0); }, [phase, other, to]);
  useEffect(() => { if (slot.status === 'completed') onClose('later'); }, [onClose, slot.status]);

  // ── Who ──────────────────────────────────────────────────────────────
  const pick = useCallback((person: CandidateMatch, sure?: boolean) => {
    setPicked(person);
    setCertain(sure);
    setNew(false);
    setTakenBy(null);
    setFields(fieldsOf(person));
  }, []);
  const unpick = () => { setPicked(null); setNew(false); setErrors({}); setFields(emptyFields); };

  const wantsRead = open || other;
  useEffect(() => { if (wantsRead) onEnsureRead(); }, [onEnsureRead, wantsRead]);
  // Someone is picked by the photo only right away: later it would change what the officer does already.
  const [opened] = useState(() => Date.now());
  const typing = useRef(false);
  const now = useRef({ picked, isNew, asSubstitute, open, other });
  now.current = { picked, isNew, asSubstitute, open, other };
  useEffect(() => {
    if (!wantsRead || !read || read.reading) return;
    let cancelled = false;
    matchKtp(slot.schedule_id, read.texts ?? []).catch((): KtpMatches => ({ certain: false })).then((found) => {
      if (cancelled) return;
      setMatches(found);
      const { picked: has, isNew: adds, asSubstitute: stands, open: isOpen } = now.current;
      // Once linked they are only offered.
      if (found.found && isOpen && !has && !adds && !stands && !typing.current && Date.now() - opened < 3000) pick(found.found, found.certain);
    });
    return () => { cancelled = true; };
  }, [opened, pick, read, slot.schedule_id, wantsRead]);

  // Whom the draft is about may have got another number meanwhile.
  const draftNik = useRef(draft?.picked?.nik);
  useEffect(() => {
    if (!draftNik.current || draftNik.current.length !== 16) return;
    let cancelled = false;
    lookupNik(slot.schedule_id, draftNik.current).then(({ distribution_number: n }) => {
      if (cancelled || !n || n === slot.slot_number) return;
      setTakenBy(n);
      setPicked(null);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [slot.schedule_id, slot.slot_number]);

  // The NIK typed may be someone else's: told at once, not after sending.
  useEffect(() => {
    setTaken({});
    if (fields.nik.length !== 16 || picked?.nik === fields.nik || (!picked && !isNew)) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const owner = (await searchPeople(slot.schedule_id, fields.nik)).find((c) => c.nik === fields.nik && c.allocation_id !== picked?.allocation_id);
          const { distribution_number: n } = await lookupNik(slot.schedule_id, fields.nik);
          if (!cancelled) setTaken({ owner, number: n && n !== slot.slot_number ? n : undefined });
        } catch { /* The server tells. */ }
      })();
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [fields.nik, isNew, picked, slot.schedule_id, slot.slot_number]);

  const addNew = (typed: string) => {
    const number = /^\d+$/.test(typed) ? typed : '';
    setPicked(null);
    setNew(true);
    setTakenBy(null);
    setErrors({});
    // Typed from the KTP, never filled in from what was read off it.
    setFields({ ...emptyFields, name: number ? '' : typed.toUpperCase(), nik: number });
  };

  const mistaken = picked ? otherPerson(picked, fields.name, fields.nik) : false;
  const missing = asSubstitute && open ? ['data pengganti'] : [
    !picked && !isNew ? 'orangnya' : '',
    (picked || isNew) && !fields.name.trim() ? 'nama' : '',
    (picked || isNew) && fields.nik.length !== 16 ? 'NIK 16 digit' : '',
    taken.owner || taken.number ? 'NIK milik orang lain' : '',
    mistaken ? 'nama dan NIK orang lain' : '',
    isNew && addressMissing(fields.address, fields.village) ? 'alamat' : '',
  ].filter(Boolean);

  const pickPresence = async (on: boolean) => {
    setAsSubstitute(on);
    if (!open) return;
    try {
      // Kept at once, so its slot shows right away.
      onChanged(await saveConfirmation(slot, { represented: false, substitute: on }));
    } catch (error) {
      toast.error(messageOf(error, 'Kehadiran belum tersimpan.'));
    }
  };

  // ── Linking ──────────────────────────────────────────────────────────
  const createPerson = async (): Promise<CandidateMatch> => {
    const { data } = await apiRequest<DataResponse<Recipient>>('/api/v1/recipients', { method: 'POST', body: JSON.stringify({
      schedule_id: slot.schedule_id, full_name: plain(fields.name), nik: fields.nik, sector_identifier: plain(fields.identifier),
      address: plain(fields.address), village: plain(fields.village), district: plain(fields.district), phone_number: fields.phone,
    }) });
    return { allocation_id: data.allocation_id, full_name: data.full_name, nik: data.nik, sector_identifier: data.sector_identifier, sector_identifier_type: data.sector_identifier_type, address: data.address, village: data.village, district: data.district, phone_number: data.phone_number, program_type: programType ?? 'farmer' };
  };
  const creationFailed = (error: unknown) => {
    if (error instanceof ApiError) setErrors(error.fields);
    toast.error(messageOf(error, 'Penerima belum ditambahkan.'));
  };

  /** On to their identity, with what is the same for everyone today filled in already. */
  const toIdentity = async (linked: DistributionSlot) => {
    keeping.current = false;
    drafts.delete(draftKey(slot));
    storeDrafts();
    setPhase(1);
    let current = linked;
    const publish = (next: DistributionSlot) => { current = next; onChanged(next); };
    publish(linked);
    try {
      if (!asSubstitute && hasKtp(linked)) publish(await saveConfirmation(linked, { represented: linked.confirmation?.represented === true, substitute: false }));
    } catch { /* Asked in the next step. */ }
    try {
      if (!current.distribution_date) publish(await slotRequest(current, 'date', 'PATCH', { distribution_date: new Date().toLocaleDateString('sv-SE') }));
      const place = current.handover_location_id ? null : lastToday(slot.schedule_id);
      if (place) publish(await slotRequest(current, 'handover-location', 'PATCH', { handover_location_id: place.id ?? '', handover_location_name: place.name }));
    } catch { /* Shown empty, to be filled in by hand. */ }
  };

  const link = async () => {
    setBusy(true);
    setErrors({});
    try {
      let person = picked;
      if (!person) {
        try {
          person = await createPerson();
        } catch (error) {
          creationFailed(error);
          return;
        }
        // From here on an ordinary recipient, also if linking fails.
        setPicked(person);
        setNew(false);
      }
      const linked = await slotRequest(slot, 'link', 'POST', {
        schedule_id: slot.schedule_id, slot_number: slot.slot_number, allocation_id: person.allocation_id, full_name: plain(fields.name), nik: fields.nik,
        address: plain(fields.address), village: plain(fields.village), district: plain(fields.district), phone_number: phoneOk(fields.phone) ? fields.phone : '', sector_identifier: plain(fields.identifier),
      });
      await toIdentity(linked);
    } catch (error) {
      toast.error(messageOf(error, 'Penerima belum terhubung.'));
    } finally {
      setBusy(false);
    }
  };

  // ── Another person, or nobody ────────────────────────────────────────
  const moveTo = async (person: CandidateMatch) => {
    if (person.nik.length !== 16) { toast.warning(`NIK ${person.full_name} belum ada. Lengkapi dulu di Data Penerima.`); return; }
    setBusy(true);
    try {
      const found = await previewMove(slot);
      setPhase(0);
      setProblem('');
      setOther(true);
      setTo(person);
      setPreview(found);
      setKeep(keptAtFirst(found));
      if (nothingToMove(slot, found)) await move(person, keptAtFirst(found));
    } catch (error) {
      toast.error(messageOf(error, 'Isian belum dapat dibaca.'));
    } finally {
      setBusy(false);
    }
  };
  const move = async (person: CandidateMatch, what: string[]) => {
    setBusy(true);
    try {
      onChanged(await slotRequest(slot, 'move-recipient', 'POST', { allocation_id: person.allocation_id, from_nik: slot.nik ?? '', keep: what }));
      setOther(false);
      setTo(null);
      setPreview(null);
      setNew(false);
      setPhase(1);
    } catch (error) {
      toast.error(messageOf(error, 'Penerima belum dapat dipindah.'));
    } finally {
      setBusy(false);
    }
  };
  const addAndMove = async () => {
    setBusy(true);
    setErrors({});
    try {
      const person = await createPerson();
      setNew(false);
      await moveTo(person);
    } catch (error) {
      creationFailed(error);
    } finally {
      setBusy(false);
    }
  };
  const unlink = async () => {
    setUnlinking(false);
    setBusy(true);
    try {
      const next = await slotRequest(slot, 'unlink-recipient', 'POST');
      keeping.current = true;
      setPhase(0);
      setOther(false);
      setAsSubstitute(false);
      setSubstitute(emptySubstitute);
      unpick();
      onChanged(next);
    } catch (error) {
      toast.error(messageOf(error, 'Penerima belum dapat dilepas.'));
    } finally {
      setBusy(false);
    }
  };
  const backToWho = () => { if (to) { setTo(null); setPreview(null); } else if (isNew) setNew(false); else setOther(false); };

  const goPhase = (next: number) => { setPhase(next); setProblem(''); setOther(false); setTo(null); if (!open) setNew(false); };
  const leave = () => {
    if (busy) return;
    if (other || to) { backToWho(); return; }
    const photographed = request.photo !== undefined || slot.documentation.some((d) => d.code === 'recipient_id_card' && captured(d));
    if (!open || (draftEmpty(draftNow) && !photographed)) { onClose('later'); return; }
    setLeaving(true);
  };

  // ── Screen ───────────────────────────────────────────────────────────
  const ktpFile = docOf(slot, 'recipient_id_card')?.files?.at(-1);
  const localPhoto = useObjectURL(request.photo);
  const photo = localPhoto || (ktpFile?.mime_type.startsWith('image/') ? ktpFile.content_url : '');
  // A KTP photographed in step 3 stays there, to be taken again or deleted.
  const [keepsKtp, setKeepsKtp] = useState(false);
  const wantsKtp = phase === 2 && lettersOf(slot).some((d) => d.code === 'recipient_id_card');
  useEffect(() => { if (wantsKtp) setKeepsKtp(true); }, [wantsKtp]);
  const letters = lettersOf(slot, keepsKtp);
  // What was no longer needed is deleted: nothing is left to do here.
  const noLetters = letters.length === 0;
  useEffect(() => { if (phase === 2 && noLetters) setPhase(3); }, [noLetters, phase]);
  const shownName = open ? (asSubstitute ? '' : plain(fields.name)) : slot.full_name ?? '';
  const recorded = !open && slot.confirmation?.substitute === true;
  const inSubstitute = open ? asSubstitute : recorded || asSubstitute;
  const heading = (text: string, hint?: string) => <div><h3 className="text-base font-extrabold">{text}</h3>{hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}</div>;
  const note = (text: string) => <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm font-semibold text-destructive">{text}</p>;
  const field = (k: keyof Fields, label: string, extra: { hint?: string; error?: string; inputMode?: 'numeric' | 'tel'; maxLength?: number } = {}) => <FormField label={label} name={`link_${k}`} autoComplete="off" disabled={busy} {...extra} value={fields[k]}
    onChange={(e) => setFields({ ...fields, [k]: k === 'nik' ? e.target.value.replace(/\D/g, '') : k === 'phone' ? normalizePhoneInput(e.target.value) : e.target.value.toUpperCase() })} />;
  const apply = (label: string, onUse: () => void) => <Button type="button" variant="ghost" className="h-auto min-h-11 px-2 py-1 text-left whitespace-normal text-primary" disabled={busy} onClick={onUse}>{label}</Button>;

  const finder = () => {
    const n = matches?.linkedTo;
    const [title, hint] = !open ? ['Siapa yang benar?', ''] : n && n !== slot.slot_number ? [`Penerima ini sudah di nomor bagi #${n}`, 'Pastikan nomor bagi yang dibuka sudah benar.'] : ['Cari penerimanya', photo ? 'Ketik NIK atau nama dari KTP.' : ''];
    return <div className="space-y-3">{heading(title, hint)}
      <KtpPhoto src={photo} />
      <PersonFinder key={String(open)} scheduleId={slot.schedule_id} label="Cari NIK atau nama" restores disabled={busy} suggestion={matches?.found ? { person: matches.found, certain: matches.certain } : undefined} onTyped={() => { typing.current = true; }}
        offered={(c) => open || c.nik !== slot.nik} newLabel="Tambah penerima baru" onNew={addNew}
        onPick={(c) => { if (open) pick(c, matches?.found?.allocation_id === c.allocation_id ? matches.certain : undefined); else void moveTo(c); }} />
    </div>;
  };
  const newPerson = () => <div className="space-y-3">{heading('Penerima baru', 'Isi sesuai KTP.')}
    <KtpPhoto src={photo} />
    {field('name', 'Nama lengkap', { error: errors.full_name })}
    {field('nik', 'NIK', { inputMode: 'numeric', maxLength: 16, hint: `${fields.nik.length}/16 digit`, error: errors.nik ?? (taken.owner ? `Milik ${taken.owner.full_name} di daftar` : taken.number ? `Sudah di nomor bagi #${taken.number}` : undefined) })}
    {field('address', 'Alamat sesuai KTP (wajib)', { error: errors.address, hint: addressMissing(fields.address, fields.village) ? 'Dusun/jalan, RT/RW. Bukan hanya nama desa.' : undefined })}
    <div className="grid grid-cols-2 gap-2.5">{field('village', 'Desa/kelurahan', { error: errors.village })}{field('district', 'Kecamatan', { error: errors.district })}</div>
    <Button type="button" variant="ghost" disabled={busy} onClick={() => other ? backToWho() : unpick()}><Search aria-hidden="true" />Batal, cari di daftar</Button>
  </div>;
  const pickedCard = (c: CandidateMatch) => {
    return <div className="space-y-3">{heading('Apakah ini orangnya?')}
      <PickedPerson><PersonText person={c} certain={certain} /></PickedPerson>
      {/* Without a NIK there is something to fill in right away. */}
      {c.nik.length !== 16 ? <div className="space-y-2">
        <KtpPhoto src={photo} />
        {field('name', 'Nama sesuai KTP')}
        {field('nik', 'NIK sesuai KTP', { inputMode: 'numeric', maxLength: 16, hint: `${fields.nik.length}/16 digit` })}
        {taken.owner ? <>{note(`NIK ini milik ${taken.owner.full_name} di daftar. Pilih orang itu bila memang dia.`)}{apply(`Pilih ${taken.owner.full_name}`, () => pick(taken.owner!))}</>
          : taken.number ? note(`NIK ini sudah di nomor bagi #${taken.number}.`)
            : mistaken ? note('Nama dan NIK jauh berbeda dari data, seperti orang lain. Pilih penerima lain, atau pilih Pengganti bila haknya pindah.') : null}
      </div> : null}
      <Button type="button" variant="outline" className="w-full" disabled={busy} onClick={unpick}><Search aria-hidden="true" />Cari orang lain</Button>
    </div>;
  };
  // The server keeps a number under revision with a recipient.
  const unlinkButton = slot.needs_recompletion ? null : <Button type="button" variant="outline" className="w-full text-destructive" disabled={busy} onClick={() => setUnlinking(true)}><Link2Off aria-hidden="true" />Lepas</Button>;
  const linkedStep = () => to && preview ? <MoveReview slot={slot} to={to} preview={preview} cardLabel={cardLabel} keep={keep} onKeep={setKeep} disabled={busy} />
    : isNew ? newPerson() : other ? finder()
      : <div className="space-y-3"><PickedPerson><NamedPerson name={slot.full_name ?? '-'} nik={slot.nik} note={`Terhubung ke nomor bagi #${slot.slot_number}`} /></PickedPerson>
        <Button type="button" variant="outline" className="w-full" disabled={busy} onClick={() => setOther(true)}><Search aria-hidden="true" />Cari orang lain</Button>{unlinkButton}</div>;

  const toggle = hasKtp(slot) && !other && !to && !isNew && !recorded ? <OneRowChoice label="Siapa yang menerima" options={[{ value: 'penerima', label: 'Penerima' }, { value: 'pengganti', label: 'Pengganti' }]} value={inSubstitute ? 'pengganti' : 'penerima'} disabled={busy} onPick={(v) => void pickPresence(v === 'pengganti')} /> : null;

  let step: ReactNode, bar: ReactNode = null;
  if (phase === 1) {
    const lacking = [...new Set([problem, ...missingForSignature(slot)].filter(Boolean))];
    step = <IdentityStep slot={slot} cardLabel={cardLabel} onProblem={setProblem} onMoveTo={recorded ? undefined : (c) => void moveTo(c)} onSaved={onChanged} />;
    bar = <StepFooter label={lacking.length ? `Kurang: ${lacking.join(', ')}` : 'Lanjut'} onBack={busy ? undefined : () => goPhase(0)} onNext={busy || lacking.length ? undefined : () => goPhase(letters.length ? 2 : 3)} />;
  } else if (phase === 2) {
    const lacking = lettersMissing(slot);
    step = <LettersStep slot={slot} letters={letters} onDocument={onDocument} onPhoto={onPhoto} />;
    bar = <StepFooter label={lacking ? 'Foto dulu' : 'Lanjut'} onBack={() => goPhase(1)} onNext={lacking ? undefined : () => goPhase(3)} onLater={lacking ? () => goPhase(3) : undefined} />;
  } else if (phase === 3) {
    step = <SignatureStep slot={slot} cardLabel={cardLabel} onChanged={onChanged} />;
    // Required in the end, but it may follow.
    bar = <StepFooter label={signed(slot) ? 'Selesai' : 'Tanda tangan'} onBack={() => goPhase(letters.length ? 2 : 1)} onNext={() => signed(slot) ? onClose('done') : setSigning(true)} onLater={signed(slot) ? undefined : () => onClose('done')} />;
  } else if (inSubstitute) {
    step = <SubstituteStep slot={slot} header={toggle} draft={substitute} onDraft={setSubstitute} photo={photo} unlink={unlinkButton} onNext={() => goPhase(1)} onDone={(next) => void toIdentity(next)} />;
  } else {
    step = <div className="space-y-4">{toggle}{takenBy ? note(`Penerima di draf ini sudah di nomor bagi #${takenBy}. Pilih penerima lain.`) : null}{!open ? linkedStep() : picked ? pickedCard(picked) : isNew ? newPerson() : finder()}</div>;
    bar = open ? <StepFooter label={busy ? 'Menghubungkan...' : !isNew && !picked ? 'Pilih orangnya dulu' : missing.length ? `Kurang: ${missing.join(', ')}` : 'Ya, hubungkan'} onNext={busy || missing.length ? undefined : () => void link()} />
      : to ? <StepFooter label={busy ? 'Memindahkan...' : 'Pindahkan'} onBack={busy ? undefined : backToWho} onNext={busy ? undefined : () => void move(to, keep)} />
        : isNew ? <StepFooter label={busy ? 'Menambahkan...' : missing.length ? `Kurang: ${missing.join(', ')}` : 'Tambah, lalu pindahkan'} onBack={busy ? undefined : backToWho} onNext={busy || missing.length ? undefined : () => void addAndMove()} />
          : other ? <StepFooter label={busy ? 'Tunggu...' : 'Pilih orangnya dulu'} onBack={busy ? undefined : backToWho} />
            : <StepFooter label="Lanjut" onNext={busy ? undefined : () => goPhase(1)} />;
  }

  const stepLabels = ['Penerima', 'Identitas', open || letters.length ? 'Foto' : 'Tanpa foto', 'TTD'];
  return <Dialog open onOpenChange={(next, details) => { if (!next && details.reason !== 'outside-press' && details.reason !== 'focus-out') leave(); }}>
    <DialogContent showCloseButton={false} className="flex h-dvh max-h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:h-[min(52rem,94dvh)] sm:max-w-2xl sm:rounded-2xl">
      <header className={cn('relative shrink-0 overflow-hidden px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3', headerGreen)}>
        <HeaderLeaf />
        <div className="relative flex items-center gap-3">
          <Button type="button" variant="ghost" size="icon" aria-label="Tutup" disabled={busy} className="-ml-2 text-white hover:bg-white/15 hover:text-white" onClick={leave}><X className="size-5" aria-hidden="true" /></Button>
          <div className="min-w-0 flex-1"><DialogTitle className="text-sm font-semibold text-white/85">Nomor bagi #{slot.slot_number}</DialogTitle>
            <DialogDescription className="truncate text-lg font-extrabold text-[#e8cf8d]">{shownName || 'Belum ada penerima'}</DialogDescription></div>
          {photo ? <button type="button" aria-label="Lihat foto KTP" className="h-14 w-11 shrink-0 overflow-hidden rounded-lg border-2 border-[#d7b764] bg-black/30 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none" onClick={() => setViewing(true)}><img src={photo} alt="" className="size-full object-cover" /></button> : null}
        </div>
        <div className="relative mt-2"><StepDots label="Langkah" steps={stepLabels.map((label, i) => ({ label, state: i === phase ? 'now' : i === 2 && !open && !letters.length ? 'skipped' : i < phase ? 'done' : 'todo' }))}
          onStep={(i) => busy || i >= phase || (i === 2 && !letters.length) ? null : () => goPhase(i)} /></div>
      </header>
      <FooterProvider value={footer}>
        <div ref={body} className="konkit-dense @container min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain p-4">{step}</div>
        <div ref={setFooter} className="shrink-0" />
        {footer ? bar : null}
      </FooterProvider>
      <MediaPreviewDialog items={photo ? [{ id: 'ktp', url: photo, title: 'Foto KTP' }] : []} index={viewing && photo ? 0 : null} onIndexChange={(i) => setViewing(i !== null)}
        details={[shownName, formatNik(open ? fields.nik : slot.nik), open ? '' : slot.address ?? ''].filter(Boolean)} />
      <SignatureDialog slot={slot} open={signing} onOpenChange={setSigning} onChanged={onChanged} />
      <AlertDialog open={leaving} onOpenChange={setLeaving}><AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Belum terhubung</AlertDialogTitle><AlertDialogDescription>Nomor bagi #{slot.slot_number} · {missing.length ? `kurang: ${missing.join(', ')}` : 'tinggal dihubungkan'}</AlertDialogDescription></AlertDialogHeader>
        <div className="grid gap-2"><Button type="button" onClick={() => setLeaving(false)}>Lanjutkan mengisi</Button>
          <Button type="button" variant="outline" onClick={() => onClose('later')}>{draftEmpty(draftNow) ? 'Nanti saja' : 'Simpan draf, nanti'}</Button>
          {hasKtp(slot) && photo ? <Button type="button" variant="ghost" onClick={() => { keeping.current = false; drafts.delete(draftKey(slot)); storeDrafts(); onClose('retake'); }}>Salah KTP, foto ulang</Button> : null}</div>
      </AlertDialogContent></AlertDialog>
      <AlertDialog open={unlinking} onOpenChange={setUnlinking}><AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Lepas penerima?</AlertDialogTitle><AlertDialogDescription>{recorded
          ? `${slot.full_name} dilepas dari nomor bagi #${slot.slot_number}, dan ${slot.substitute_for?.full_name || 'penerima aslinya'} kembali ke daftar. `
          : `${slot.full_name} dilepas dari nomor bagi #${slot.slot_number} dan kembali ke daftar. `}Jawaban{signed(slot) ? ' dan tanda tangannya' : 'nya'} dihapus, foto tetap ada.</AlertDialogDescription></AlertDialogHeader>
        <div className="grid grid-cols-2 gap-2"><Button type="button" variant="outline" onClick={() => setUnlinking(false)}>Batal</Button><Button type="button" variant="destructive" onClick={() => void unlink()}>Ya, lepas</Button></div>
      </AlertDialogContent></AlertDialog>
    </DialogContent>
  </Dialog>;
}

/** The leaf and the curve of the app's header. */
export function HeaderLeaf() {
  return <svg viewBox="0 0 160 120" aria-hidden="true" className="pointer-events-none absolute -top-2 -right-4 h-32 w-44 text-white/[0.07]" fill="currentColor"><path d="M150 8C86 6 40 34 36 92c-1 8 0 14 2 20 8-38 34-62 78-76-34 18-56 42-66 78 58 4 100-32 100-106Z" /></svg>;
}
