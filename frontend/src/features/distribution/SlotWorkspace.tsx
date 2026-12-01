import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowLeft, CheckCircle2, Hourglass, Link2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useCan } from '@/lib/permissions';
import { useUploadJobs } from '@/lib/uploadQueue';
import { SlotPlaceProvider } from './SlotPlace';
import { cn } from '@/lib/utils';
import { captured, nextSteps, todosOf, waitsForLink, type NextStep } from './identity';
import { draftName, draftOf, HeaderLeaf, IdentityStepper, type StepperRequest } from './IdentityStepper';
import { KtpCheckDialog } from './KtpCheckDialog';
import { askPhoto, jumpTo } from './PosGroup';
import { RevisionBanner } from './RevisionBanner';
import { SlotDokumenSection, whenAndWhere } from './SlotDokumenSection';
import { SlotMesinSection } from './SlotMesinSection';
import { CompleteDialog, SlotPenyerahanSection } from './SlotPenyerahanSection';
import { headerGreen, PosRings } from './StepChrome';
import type { DistributionSlot, EquipmentOption, SlotSummary } from './types';
import { useKtpRead } from './useKtpRead';

type Props = {
  slot: DistributionSlot; programType?: 'farmer' | 'fisherman';
  machineOptions: EquipmentOption[]; converterOptions: EquipmentOption[]; hoseOptions: EquipmentOption[];
  onChanged: (slot: DistributionSlot) => void;
  /** Back to the catalog (the phone-sized page shows one at a time). */
  onBack: () => void;
  /** Said under the head of the number. */
  notice?: ReactNode;
  /** Shows the BA Perorangan of a completed number. */
  onShowBA?: () => void;
  /** Asked to leave a number that has photos but no recipient. */
  leaving?: boolean; onLeave?: () => void; onStay?: () => void;
};

const stages = [['mesin', 'POS Mesin'], ['dokumen', 'POS Dokumen'], ['penyerahan', 'POS Penyerahan']] as const;

/** One number through the three POS, laid out like the phone app. Mounted anew for each number. */
export function SlotWorkspace({ slot: given, programType, machineOptions, converterOptions, hoseOptions, onChanged, onBack, notice, onShowBA, leaving = false, onLeave, onStay }: Props) {
  const can = { mesin: useCan('distribution.pos_mesin'), dokumen: useCan('distribution.pos_dokumen'), penyerahan: useCan('distribution.pos_penyerahan') };
  // Photos that wait on this device count as taken.
  const jobs = useUploadJobs();
  const slot = useMemo(() => {
    const waiting = (code: string) => jobs.filter((job) => job.target.kind === 'distribution-slot' && job.target.place?.schedule === given.schedule_id && job.target.place.number === given.slot_number && job.target.place.code === code && (job.status !== 'error' || job.autoRetry)).length;
    const documentation = given.documentation.map((d) => { const queued = waiting(d.code); return (d.queued ?? 0) === queued ? d : { ...d, queued }; });
    return documentation.every((d, i) => d === given.documentation[i]) ? given : { ...given, documentation };
  }, [given, jobs]);
  const place = useMemo(() => ({ schedule: given.schedule_id, number: given.slot_number }), [given.schedule_id, given.slot_number]);
  const [stepper, setStepper] = useState<StepperRequest | null>(null);
  const [checking, setChecking] = useState<File | null>(null);
  const [completing, setCompleting] = useState(false);
  const { read, start, ensure } = useKtpRead(slot);
  // An upload that finishes merges into the newest data, not into that of an older render.
  const latest = useRef(slot);
  useEffect(() => { latest.current = slot; }, [slot]);
  const publish = useCallback((next: DistributionSlot) => { latest.current = next; onChanged(next); }, [onChanged]);
  const changeDocument = useCallback((next: SlotSummary) => publish({ ...latest.current, documentation: latest.current.documentation.map((d) => d.code === next.code ? next : d) }), [publish]);

  const draft = draftOf(slot);
  // A draft of this number: offered when it is opened.
  const [offer, setOffer] = useState(() => draft !== undefined && can.dokumen);
  const photographed = (photo: File) => {
    start(() => Promise.resolve(photo));
    if (latest.current.status === 'open') setStepper((now) => now ?? { photo });
    // In the stepper its answers have a step of their own.
    else if (!stepper && latest.current.status === 'linked') setChecking(photo);
  };
  const close = useCallback((how: 'done' | 'later' | 'retake') => {
    setStepper(null);
    if (how === 'done') window.setTimeout(() => jumpTo(['slot-documents', 'pos-dokumen']), 60);
    if (how === 'retake') askPhoto('recipient_id_card');
  }, []);

  const steps = nextSteps(slot, (pos) => can[pos]);
  // A draft comes first, whatever else is left.
  const next = (draft ? steps.find((s) => s.link) : undefined) ?? steps[0];
  const run = (step: NextStep) => {
    if (step.complete) setCompleting(true);
    else if (step.link || step.identity) setStepper({});
    else if (step.targets[0] === 'doc-recipient_id_card' && slot.status === 'open') askPhoto('recipient_id_card');
    else jumpTo(step.targets);
  };

  const todos = todosOf(slot);
  const total = slot.documentation.length, done = slot.documentation.filter(captured).length;
  const pos = stages.map(([stage, label]) => {
    const required = slot.documentation.filter((d) => d.stage === stage && d.required);
    return { label, total: required.length, done: slot.status === 'completed' ? required.length : required.filter(captured).length };
  });
  const status = slot.status === 'completed' ? 'Selesai' : slot.status === 'linked' ? 'Proses' : slot.status === 'cancelled' ? 'Batal' : 'Terbuka';

  return <SlotPlaceProvider value={place}><div className="flex flex-col gap-3 *:min-w-0">
    {/* One surface on a computer; on a phone its head stays in sight and the rest scrolls. */}
    <div className={cn('max-[900px]:contents min-[901px]:relative min-[901px]:overflow-clip min-[901px]:rounded-2xl min-[901px]:shadow-[0_18px_40px_-28px_#173d2b]', headerGreen)}>
      <header className="max-[900px]:sticky max-[900px]:top-[calc(var(--app-header)-1px)] max-[900px]:z-20 max-[900px]:mx-[calc(-1*var(--edge))] max-[900px]:mt-[calc(-1*var(--edge)-1px)] max-[900px]:overflow-clip max-[900px]:bg-linear-to-br max-[900px]:from-[#173d2b] max-[900px]:to-[#245139] max-[900px]:text-white">
        <HeaderLeaf />
        <div className="relative flex items-center gap-2 px-(--edge) py-2 min-[901px]:gap-5 min-[901px]:px-6 min-[901px]:pt-5 min-[901px]:pb-4">
          <Button type="button" variant="ghost" size="icon" aria-label="Kembali ke katalog" className="-ml-2 text-white hover:bg-white/15 hover:text-white min-[901px]:hidden" onClick={onBack}><ArrowLeft className="size-5" aria-hidden="true" /></Button>
          <h2 className="sr-only">Nomor bagi #{slot.slot_number}</h2>
          <p aria-hidden="true" className="konkit-rise hidden shrink-0 border-r border-white/15 pr-5 min-[901px]:block"><span className="block text-[11px] font-semibold text-white/60">Nomor bagi</span><span className="block text-4xl leading-none font-extrabold tracking-tight tabular-nums">{slot.slot_number}</span></p>
          <div className="konkit-rise min-w-0 flex-1 [animation-delay:60ms]">
            <p aria-hidden="true" className="text-base font-extrabold min-[901px]:hidden">Nomor bagi #{slot.slot_number}</p>
            <p className="truncate text-sm font-semibold text-[#e8cf8d] min-[901px]:text-xl min-[901px]:font-bold">{slot.full_name || 'Belum ada penerima'}</p>
            <p className="hidden truncate text-sm text-white/65 min-[901px]:block">{whenAndWhere(slot) || 'Tanggal dan titik serah belum diisi'}</p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-bold ring-1 ring-white/15 ring-inset"><span aria-hidden="true" className={cn('size-2 rounded-full', { Selesai: 'bg-[#7fd069]', Proses: 'konkit-pulse bg-[#d7b764]', Terbuka: 'bg-white/60', Batal: 'bg-[#e57f79]' }[status])} />{status}</span>
        </div>
      </header>
      <section aria-label="Ringkasan nomor bagi" className="relative max-[900px]:overflow-hidden max-[900px]:rounded-2xl max-[900px]:bg-linear-to-br max-[900px]:from-[#173d2b] max-[900px]:to-[#245139] max-[900px]:text-white max-[900px]:shadow-[0_4px_14px_#173d2b0d]">
        <div className="px-2 py-3 min-[901px]:border-t min-[901px]:border-white/10"><PosRings items={pos} onOpen={(i) => jumpTo([`pos-${stages[i][0]}`])} /></div>
        <div className="flex items-center gap-3 bg-black/15 px-4 py-2 text-xs min-[901px]:px-6"><span className="text-white/70">Dokumentasi foto</span><span className="h-1 flex-1 overflow-hidden rounded-full bg-white/15"><span className="block h-full rounded-full bg-[#d7b764] transition-[width] duration-700 ease-out" style={{ width: `${total ? Math.round(done / total * 100) : 0}%` }} /></span><b className="tabular-nums">{done}/{total}</b></div>
      </section>
    </div>

    {notice}
    <RevisionBanner slot={slot} />
    {todos.length ? <section aria-label="Masih kurang" className="rounded-2xl border bg-card p-3 sm:px-5"><p className="mb-2 text-xs font-semibold text-muted-foreground">Masih kurang · ketuk untuk menuju</p>
      <div className="flex flex-wrap gap-1.5">{todos.map((todo) => <button key={todo.label} type="button" aria-label={`Menuju ${todo.label}`} className={cn('min-h-9 cursor-pointer rounded-full border px-3 text-[12.5px] font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', todo.optional ? 'bg-card text-muted-foreground hover:bg-muted' : 'border-[#c89b39]/50 bg-accent text-accent-foreground hover:bg-[#ecdcb8]')} onClick={() => jumpTo(todo.targets)}>{todo.label}{todo.optional ? ' · opsional' : ''}</button>)}</div></section> : null}
    <SlotMesinSection slot={slot} onChanged={publish} />
    <SlotDokumenSection slot={slot} programType={programType} machineOptions={machineOptions} converterOptions={converterOptions} hoseOptions={hoseOptions} onChanged={publish} onDocument={changeDocument} onKtpPhoto={photographed} onOpenStepper={setStepper} />
    <SlotPenyerahanSection slot={slot} onChanged={publish} onLink={can.dokumen ? () => setStepper({}) : undefined} onShowBA={onShowBA} />

    {next ? <NextBar step={next} left={steps.length} label={next.link && draft ? `Lanjutkan: ${draftName(draft) || 'draf penerima'}` : next.label} onRun={() => run(next)} /> : null}

    {stepper && can.dokumen ? <IdentityStepper slot={slot} programType={programType} request={stepper} read={read} onEnsureRead={ensure} onChanged={publish} onDocument={changeDocument} onPhoto={photographed} onClose={close} /> : null}
    {checking && !stepper && can.dokumen && slot.status === 'linked' ? <KtpCheckDialog slot={slot} photo={checking} onClose={() => setChecking(null)} onChanged={publish} /> : null}
    <CompleteDialog slot={slot} open={completing} onOpenChange={setCompleting} onCompleted={publish} />
    <Ask open={offer && !stepper} title="Ada draf belum selesai" text={draft && draftName(draft) ? `${draftName(draft)} belum dihubungkan ke nomor bagi ini.` : 'Penerima nomor bagi ini belum dihubungkan.'}
      yes="Lanjutkan" no="Nanti" onYes={() => { setOffer(false); setStepper({}); }} onNo={() => setOffer(false)} />
    <Ask open={leaving} title="Belum terhubung ke penerima" text={`Nomor bagi #${slot.slot_number} sudah ada fotonya, tetapi belum tahu milik siapa.`}
      yes="Hubungkan" no="Nanti saja" onYes={() => { onStay?.(); setStepper({}); }} onNo={() => onLeave?.()} onClose={onStay} />
  </div></SlotPlaceProvider>;
}

/** Whether leaving the number is asked about first. */
export const asksToLeave = (slot: DistributionSlot | null) => slot !== null && waitsForLink(slot);

/** The one thing to do next, always in sight; the rest is a number. */
function NextBar({ step, left, label, onRun }: { step: NextStep; left: number; label: string; onRun: () => void }): ReactNode {
  return <div role="region" aria-label="Langkah berikutnya" className="sticky bottom-0 z-20 rounded-t-2xl border-x border-t bg-card px-4 pt-2 pb-[max(0.625rem,env(safe-area-inset-bottom))] shadow-[0_-4px_14px_#173d2b1a] max-[900px]:mx-[calc(-1*var(--edge))] max-[900px]:mb-[calc(-1*var(--edge))] max-[900px]:rounded-none max-[900px]:border-x-0 max-[900px]:px-(--edge)">
    {step.waiting ? <p className="flex items-center gap-2 py-1 text-sm font-semibold text-muted-foreground"><Hourglass className="size-4 shrink-0" aria-hidden="true" />{step.label}</p> : <>
      <p className="mb-1 text-xs font-semibold text-muted-foreground">{step.complete ? 'Semua lengkap' : `${left} langkah lagi · berikutnya:`}</p>
      <Button type="button" className="h-12 w-full justify-start text-base font-semibold" onClick={onRun}>{step.complete ? <CheckCircle2 aria-hidden="true" /> : step.link ? <Link2 aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}<span className="min-w-0 truncate">{label}</span></Button>
    </>}
  </div>;
}

function Ask({ open, title, text, yes, no, onYes, onNo, onClose }: { open: boolean; title: string; text: string; yes: string; no: string; onYes: () => void; onNo: () => void; onClose?: () => void }) {
  return <AlertDialog open={open} onOpenChange={(on) => { if (!on) (onClose ?? onNo)(); }}><AlertDialogContent>
    <AlertDialogHeader><AlertDialogTitle>{title}</AlertDialogTitle><AlertDialogDescription>{text}</AlertDialogDescription></AlertDialogHeader>
    <div className="grid gap-2"><Button type="button" onClick={onYes}>{yes}</Button><Button type="button" variant="outline" onClick={onNo}>{no}</Button></div>
  </AlertDialogContent></AlertDialog>;
}
