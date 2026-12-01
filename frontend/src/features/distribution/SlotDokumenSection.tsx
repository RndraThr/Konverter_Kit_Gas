import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeftRight, CalendarDays, FileText, IdCard, Link2, Pencil, ScanBarcode, Search, Trash2, UserSearch } from 'lucide-react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { apiRequest, ApiError } from '../../lib/api';
import { useCan } from '../../lib/permissions';
import type { DataResponse, DistributionSlot, EquipmentOption, MediaFile, RecipientReplacement, SlotSummary, UpdateEquipmentInput } from './types';
import { DocumentationSlot } from './DocumentationSlot';
import { HandoverLocationField } from './HandoverLocationField';
import { captured, docOf, documentsOf, formatNik, hasEquipment, hasKtp, identityDocuments, letterReason, longDate, messageOf, missingIdentity, representedNote } from './identity';
import { draftName, draftOf, type StepperRequest } from './IdentityStepper';
import { IdentityAnswers } from './KtpConfirmation';
import { groupState, photoNote, photoState, PosGroup, progressOf } from './PosGroup';
import { PosSectionShell } from './PosSectionShell';
import { RecipientEditDialog } from './RecipientEditDialog';
import { RecipientSignature } from './RecipientSignature';
import { SerialNote } from './SerialNote';
import { RevisionDialog } from './RevisionDialog';
import { photoFlags } from './revisionFlags';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { uppercaseBusinessText } from '@/lib/text';

// Camera barcode scanning is lazy-loaded so @zxing only downloads when an officer actually starts
// a scan. POS Dokumen remains the fallback for the two serial numbers that can also be captured
// earlier at POS Mesin.
const BarcodeScanner = lazy(() => import('./BarcodeScanner'));

type SerialField = 'machine_serial_number' | 'converter_serial_number';

type Props = {
  slot: DistributionSlot;
  machineOptions?: EquipmentOption[];
  converterOptions?: EquipmentOption[];
  hoseOptions?: EquipmentOption[];
  onChanged: (slot: DistributionSlot) => void;
  /** One document changed (an upload that finished). */
  onDocument: (next: SlotSummary) => void;
  /** The KTP was photographed. */
  onKtpPhoto?: (photo: File) => void;
  onOpenStepper: (request: StepperRequest) => void;
  programType?: 'farmer' | 'fisherman';
};

/** The option filled in automatically: the template's default, or the only option. */
export function defaultOptionCode(options: EquipmentOption[]): string {
  return options.find((option) => option.is_default)?.code ?? (options.length === 1 ? options[0].code : '');
}

function withLegacyOption(options: EquipmentOption[], code?: string): EquipmentOption[] {
  if (!code || options.some((option) => option.code === code)) return options;
  return [...options, { code, brand: code }];
}

/** POS Dokumen: when and where, who, the documents, the equipment; in the order of the phone app. */
export function SlotDokumenSection({ slot, machineOptions = [], converterOptions = [], hoseOptions = [], onChanged, onDocument, onKtpPhoto, onOpenStepper, programType }: Props) {
  const canManage = useCan('distribution.pos_dokumen');
  const canCorrectHandover = useCan('bast.manage');
  const editable = canManage && slot.status !== 'completed';
  const open = slot.status === 'open';
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const cardLabel = programType === 'fisherman' ? 'Nomor KUSUKA' : 'Kartu tani';

  const date = useMutation({ mutationFn: (day: string) => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${slot.slot_number}/date?schedule_id=${encodeURIComponent(slot.schedule_id)}`, { method: 'PATCH', body: JSON.stringify({ distribution_date: day }) }), onSuccess: ({ data }) => onChanged(data) });
  const extraSlot = useMutation({
    mutationFn: (code: string) => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${slot.slot_number}/extra-slots/${code}?schedule_id=${encodeURIComponent(slot.schedule_id)}`, { method: 'DELETE' }),
    onSuccess: ({ data }) => onChanged(data),
  });
  const retryMove = useMutation({
    mutationFn: (id: string) => apiRequest<DataResponse<MediaFile>>(`/api/v1/distribution/media/${id}/retry-move`, { method: 'POST' }),
    onSuccess: ({ data }) => {
      const doc = slot.documentation.find((d) => d.files?.some((f) => f.id === data.id));
      if (doc) onDocument({ ...doc, files: doc.files?.map((f) => f.id === data.id ? data : f) });
    },
  });
  const replacements = useQuery({
    queryKey: ['distribution', 'replacements', slot.schedule_id, slot.slot_number],
    queryFn: () => apiRequest<DataResponse<RecipientReplacement[]>>(`/api/v1/distribution/slots/${slot.slot_number}/replacements?schedule_id=${encodeURIComponent(slot.schedule_id)}`),
    enabled: !open,
  });
  const history = Array.isArray(replacements.data?.data) ? replacements.data.data : [];

  const files = slot.documentation.flatMap((d) => d.files ?? []);
  const moving = files.filter((f) => f.storage_state === 'moving' || f.storage_state === 'staging').length;
  const failed = files.filter((f) => f.storage_state === 'move_failed').length;
  const failedElsewhere = slot.documentation.filter((d) => d.stage !== 'dokumen').flatMap((d) => d.files ?? []).filter((f) => f.storage_state === 'move_failed');

  // "Hapus slot" on an empty Surat Kuasa added by hand, before the KTP confirmation existed.
  const actionsOf = (doc: SlotSummary) => {
    if (doc.code === 'recipient_id_card' && slot.confirmation?.represented) return <p className="border-t pt-2 text-sm font-medium text-accent-foreground">{representedNote}</p>;
    if (!editable || typeof slot.confirmation?.represented === 'boolean' || doc.code !== 'power_of_attorney' || captured(doc)) return null;
    return <div className="space-y-2 border-t pt-3"><Button type="button" variant="ghost" size="sm" className="text-destructive" disabled={extraSlot.isPending} onClick={() => extraSlot.mutate(doc.code)}><Trash2 aria-hidden="true" />Hapus slot</Button>
      {extraSlot.isError ? <p role="alert" className="text-sm text-destructive">{messageOf(extraSlot.error, 'Slot belum dapat diubah.')}</p> : null}</div>;
  };
  const card = (doc: SlotSummary) => <div key={doc.code} id={`doc-${doc.code}`} className="scroll-mt-[calc(var(--app-header)+5rem)]"><DocumentationSlot slot={doc} canManage={editable} canRetryMove={editable} flags={photoFlags(slot)} canReplace={canManage} onChanged={onDocument} actions={actionsOf(doc)}
    previewLines={doc.code === 'recipient_id_card' && !open ? [slot.full_name ?? '', formatNik(slot.nik), slot.address ?? ''].filter(Boolean) : undefined}
    onPhoto={doc.code === 'recipient_id_card' && editable ? onKtpPhoto : undefined} /></div>;

  const documents = documentsOf(slot);
  const ktp = docOf(slot, 'recipient_id_card');
  const missing = missingIdentity(slot);
  const whenWhere = groupState(Boolean(slot.distribution_date && slot.handover_location_id), Boolean(slot.distribution_date || slot.handover_location_id));
  const who = open ? groupState(false, identityDocuments(slot).some(captured)) : groupState(missing.length === 0, true);
  const equipment = groupState(hasEquipment(slot), false);
  const states = [whenWhere, who, photoState(documents), equipment];

  return <PosSectionShell id="pos-dokumen" label="POS Dokumen" badge="POS Dokumen" icon={<FileText aria-hidden="true" />} title={progressOf(states)} state={slot.status === 'completed' ? 'done' : 'active'} status={slot.status === 'completed' ? 'Selesai' : slot.status === 'linked' ? 'Terhubung' : undefined}>
    <PosGroup title="Waktu & tempat" state={whenWhere} note={whenWhere === 'done' ? undefined : 'belum lengkap'}>
      <div className="grid gap-3 @xl:grid-cols-[13rem_minmax(0,1fr)] @xl:gap-5">
      <div id="slot-date" className="scroll-mt-[calc(var(--app-header)+5rem)] space-y-2">
        <Label htmlFor={`distribution-date-${slot.id}`}><CalendarDays className="size-4 text-primary" aria-hidden="true" />Tanggal distribusi</Label>
        <Input id={`distribution-date-${slot.id}`} type="date" value={date.isPending ? date.variables : slot.distribution_date?.slice(0, 10) ?? ''} disabled={!editable} onChange={(e) => { if (e.target.value) date.mutate(e.target.value); }} />
        {slot.distribution_date ? null : <p className="text-sm font-semibold text-accent-foreground">Tanggal distribusi belum diatur</p>}
        {date.isError ? <p role="alert" className="text-sm text-destructive">{messageOf(date.error, 'Tanggal belum tersimpan.')}</p> : null}
      </div>
      <div id="slot-handover" className="scroll-mt-[calc(var(--app-header)+5rem)] border-t pt-3 @xl:border-t-0 @xl:border-l @xl:pt-0 @xl:pl-5"><HandoverLocationField slot={slot} editable={editable} correctable={canCorrectHandover} onSaved={onChanged} /></div>
      </div>
    </PosGroup>

    {open ? <PosGroup id="slot-recipient" title="Penerima" state={who} note="belum dihubungkan">
      <OpenRecipient slot={slot} editable={editable} ktpCard={ktp ? card(ktp) : null} onOpen={() => onOpenStepper({})} />
      {identityDocuments(slot).filter((d) => d !== ktp && (d.required || captured(d))).map(card)}
    </PosGroup> : <PosGroup id="slot-recipient" title="Identitas & tanda tangan" state={who} note={missing.length ? `kurang ${missing.join(', ')}` : undefined}>
      <div className="grid gap-3 @2xl:grid-cols-2 @2xl:gap-5"><div className="@container min-w-0 space-y-3">
      <div><FlaggedLine slot={slot} fields={['full_name']} className="text-lg font-extrabold">{slot.full_name || '-'}</FlaggedLine>
        <FlaggedLine slot={slot} fields={['nik']} className="text-sm font-semibold text-muted-foreground tabular-nums">{formatNik(slot.nik) || 'NIK belum ada'}</FlaggedLine></div>
      {/* The recipient stays correctable after the handover; its final BA is then made again. */}
      {canManage ? <div className="grid auto-cols-fr grid-flow-col gap-2">
        <RowButton icon={<Pencil aria-hidden="true" />} label="Ubah data" onClick={() => setEditing(true)} />
        {/* For a substitute both are corrected in one place. */}
        {editable && slot.confirmation?.substitute !== true ? <RowButton icon={<UserSearch aria-hidden="true" />} label="Salah orang" onClick={() => onOpenStepper({ who: true })} /> : null}
        {editable ? <RowButton icon={<ArrowLeftRight aria-hidden="true" />} label="Pengganti" onClick={() => onOpenStepper({ who: true, substitute: true })} /> : null}
      </div> : null}
      <dl>
        <InfoRow slot={slot} label={cardLabel} fields={['sector_identifier']} value={slot.sector_identifier} />
        <InfoRow slot={slot} label="Alamat" fields={['address', 'village', 'district']} value={[slot.address, slot.village, slot.district].filter(Boolean).join(', ')} />
        <InfoRow slot={slot} label="Telepon" fields={['phone_number']} value={slot.phone_number} />
      </dl>
      {hasKtp(slot) ? <IdentityAnswers key={`answers-${slot.nik ?? ''}`} slot={slot} editable={editable} onSaved={onChanged} onSubstitute={() => onOpenStepper({ who: true, substitute: true })}
        letter={(code) => { const doc = identityDocuments(slot).find((d) => d.code === code && (d.required || captured(d) || letterReason(slot, code) !== null)); return doc ? card(doc) : null; }} /> : null}
      {slot.confirmation?.substitute ? <p className="text-sm">Menggantikan <b>{slot.substitute_for?.full_name || 'belum tercatat'}</b>{slot.substitute_for?.reason ? ` · ${slot.substitute_for.reason}` : ''}</p> : null}
      </div><div className="border-t pt-3 space-y-3 @2xl:border-t-0 @2xl:border-l @2xl:pt-0 @2xl:pl-5"><RecipientSignature key={`signature-${slot.nik ?? ''}`} slot={slot} editable={editable} onChanged={onChanged} />
        {/* The letters stand under the answers that ask for them. */}
        {ktp ? <div className="@container border-t pt-3">{card(ktp)}</div> : null}</div></div>
      {history.length ? <details className="border-t pt-2 text-sm"><summary className="flex min-h-11 cursor-pointer items-center font-semibold">Riwayat penggantian penerima ({history.length})</summary>
        <ol aria-label="Riwayat penggantian penerima" className="space-y-2">{history.map((entry) => <li key={entry.id} className="rounded-lg border bg-muted/30 px-3 py-2">
          <p><strong>{entry.old_full_name}</strong> digantikan oleh <strong>{entry.new_full_name}</strong></p>
          <p className="text-muted-foreground">Alasan: {entry.reason}</p>
          <p className="text-xs text-muted-foreground">{new Date(entry.replaced_at).toLocaleString('id-ID')}{entry.replaced_by_name ? ` · dicatat oleh ${entry.replaced_by_name}` : ''}{entry.origin === 'new_allocation' ? ' · data penerima baru dibuat' : ''}</p>
        </li>)}</ol></details> : null}
    </PosGroup>}

    {documents.length ? <PosGroup id="slot-documents" title="Dokumen" state={photoState(documents)} note={photoNote(documents)}><div className="grid gap-2.5">{documents.map(card)}</div></PosGroup> : null}

    <PosGroup id="slot-equipment" title="Data peralatan" state={equipment} note={hasEquipment(slot) ? 'sesuai template' : 'belum dipilih'} folded={hasEquipment(slot)}>
      <EquipmentForm slot={slot} editable={editable} machineOptions={machineOptions} converterOptions={converterOptions} hoseOptions={hoseOptions} onChanged={onChanged} />
    </PosGroup>

    {moving || failed ? <div id="slot-moves" className="scroll-mt-[calc(var(--app-header)+5rem)] space-y-2">
      {moving ? <p role="status" className="rounded-xl border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">{moving} media sedang dipindahkan ke folder final.</p> : null}
      {failed ? <Alert variant="destructive"><AlertDescription className="space-y-2"><p>{failed} pemindahan media gagal. Gunakan tombol coba lagi pada media terkait.</p>
        {editable ? failedElsewhere.map((file) => <Button key={file.id} type="button" size="sm" variant="outline" aria-label={`Coba pindahkan lagi ${file.original_filename}`} disabled={retryMove.isPending} onClick={() => retryMove.mutate(file.id)}>Coba lagi: {file.original_filename}</Button>) : null}
        {retryMove.isError ? <p>{retryMove.error instanceof ApiError ? retryMove.error.message : 'Pemindahan media belum dapat dicoba kembali.'}</p> : null}</AlertDescription></Alert> : null}
    </div> : null}
    {canManage && slot.status === 'completed' ? <Button type="button" variant="outline" className="w-full" onClick={() => setRevisionOpen(true)}><Pencil aria-hidden="true" />Buka revisi POS Dokumen</Button> : null}
    <RevisionDialog slot={slot} stage="dokumen" open={revisionOpen} onOpenChange={setRevisionOpen} onReopened={onChanged} />
    {editing ? <RecipientEditDialog slot={slot} cardLabel={cardLabel} onClose={() => setEditing(false)} onSaved={onChanged} /> : null}
  </PosSectionShell>;
}

/** A number without a recipient: the KTP photo is where it starts. */
function OpenRecipient({ slot, editable, ktpCard, onOpen }: { slot: DistributionSlot; editable: boolean; ktpCard: ReactNode; onOpen: () => void }) {
  if (!editable) return <><p className="text-sm text-muted-foreground">Menunggu penerima</p>{ktpCard}</>;
  const draft = draftOf(slot);
  const photographed = slot.documentation.some((d) => d.code === 'recipient_id_card' && captured(d));
  const big = draft ? `Lanjutkan: ${draftName(draft) || 'draf penerima'}` : 'Hubungkan penerima';
  if (!ktpCard) return <Button type="button" className="h-auto min-h-12 w-full py-2 whitespace-normal" onClick={onOpen}><Link2 aria-hidden="true" />{draft ? big : 'Cari penerima'}</Button>;
  return <>
    {photographed || draft ? <Button type="button" className="h-auto min-h-12 w-full py-2 text-base whitespace-normal" onClick={onOpen}><Link2 aria-hidden="true" />{big}</Button>
      : <p className="flex items-center gap-2 text-sm font-extrabold"><IdCard className="size-5 text-primary" aria-hidden="true" />Mulai dari foto KTP</p>}
    {ktpCard}
    {photographed || draft ? null : <Button type="button" variant="ghost" className="w-full text-primary" onClick={onOpen}><Search aria-hidden="true" />KTP belum ada? Cari penerima dulu</Button>}
  </>;
}

const RowButton = ({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) => <Button type="button" variant="outline" className="h-auto min-h-12 min-w-0 flex-col gap-0.5 px-1 py-1.5 text-xs sm:flex-row sm:gap-1.5 sm:text-sm" onClick={onClick}>{icon}<span className="max-w-full truncate">{label}</span></Button>;

/** Data the central monitoring sent back that is not corrected yet. */
function flagOf(slot: DistributionSlot, fields: string[]) {
  const flag = slot.revision_flags?.find((f) => f.field && fields.includes(f.field));
  return flag ? `Direvisi pusat${flag.reason ? `: ${flag.reason}` : ''}` : undefined;
}

function FlaggedLine({ slot, fields, className, children }: { slot: DistributionSlot; fields: string[]; className: string; children: ReactNode }) {
  const flag = flagOf(slot, fields);
  return <><p className={cn(className, flag && 'text-destructive')}>{children}</p>{flag ? <p className="text-xs text-destructive">{flag}</p> : null}</>;
}

function InfoRow({ slot, label, fields, value }: { slot: DistributionSlot; label: string; fields: string[]; value?: string }) {
  const flag = flagOf(slot, fields);
  return <div className="flex gap-2 py-1 text-sm"><dt className="w-32 shrink-0 text-muted-foreground">{label}</dt><dd className={cn('min-w-0 flex-1 font-semibold break-words', flag && 'text-destructive')}>{value || '-'}{flag ? <span className="block text-xs font-normal">{flag}</span> : null}</dd></div>;
}

function EquipmentForm({ slot, editable, machineOptions, converterOptions, hoseOptions, onChanged }: { slot: DistributionSlot; editable: boolean; machineOptions: EquipmentOption[]; converterOptions: EquipmentOption[]; hoseOptions: EquipmentOption[]; onChanged: (slot: DistributionSlot) => void }) {
  // Equipment not chosen yet starts at the template's default (Shark, ERGAS, Figo); a completed
  // nomor bagi shows only what was saved.
  const autofill = slot.status !== 'completed';
  const { machine_option_code: machine, machine_serial_number: machineSerial, hose_option_code: hose, converter_option_code: converter, converter_serial_number: converterSerial } = slot;
  const initial = useMemo((): UpdateEquipmentInput => ({
    machine_option_code: machine || (autofill ? defaultOptionCode(machineOptions) : ''), machine_serial_number: machineSerial ?? '',
    hose_option_code: hose || (autofill ? defaultOptionCode(hoseOptions) : ''), hose_serial_number: '',
    converter_option_code: converter || (autofill ? defaultOptionCode(converterOptions) : ''), converter_serial_number: converterSerial ?? '',
    // The options come with the schedule.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [autofill, converter, converterSerial, hose, machine, machineSerial, machineOptions.length, converterOptions.length, hoseOptions.length]);
  const [equipment, setEquipment] = useState(initial);
  const [scanning, setScanning] = useState<SerialField | null>(null);
  // Reset only when the saved values change, so a background refresh does not wipe what is typed.
  useEffect(() => setEquipment(initial), [initial]);
  const save = useMutation({ mutationFn: () => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${slot.slot_number}/equipment?schedule_id=${encodeURIComponent(slot.schedule_id)}`, { method: 'PATCH', body: JSON.stringify(equipment) }), onSuccess: ({ data }) => onChanged(data) });

  const picker = (label: string, placeholder: string, key: 'machine_option_code' | 'converter_option_code' | 'hose_option_code', options: EquipmentOption[], text: (o: EquipmentOption) => string) => {
    const labelId = `${key}-label-${slot.id}`;
    return <div className="grid min-w-0 gap-2"><Label id={labelId}>{label}</Label><Select disabled={!editable} value={equipment[key]} onValueChange={(value) => setEquipment({ ...equipment, [key]: value ?? '' })}><SelectTrigger className="w-full min-w-0" aria-labelledby={labelId}><SelectValue placeholder={placeholder} /></SelectTrigger><SelectContent alignItemWithTrigger={false} className="max-h-64">{withLegacyOption(options, equipment[key]).map((option) => <SelectItem key={option.code} value={option.code}>{text(option)}</SelectItem>)}</SelectContent></Select></div>;
  };
  const serial = (label: string, key: SerialField) => {
    const id = `${key}-${slot.id}`;
    const flag = flagOf(slot, [key]);
    return <div className="grid min-w-0 gap-2"><Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2"><Input id={id} name={key} className="flex-1" disabled={!editable} value={equipment[key]} onChange={(e) => setEquipment({ ...equipment, [key]: uppercaseBusinessText(e.target.value) })} />
        {editable ? <Button type="button" variant="outline" size="icon" aria-label={`Scan ${label}`} title="Scan barcode" onClick={() => setScanning(key)}><ScanBarcode aria-hidden="true" /></Button> : null}</div>
      <SerialNote serial={equipment[key]} saved={slot[key]} scheduleId={slot.schedule_id} slotNumber={slot.slot_number} other={key === 'converter_serial_number' ? equipment.machine_serial_number : undefined} />
      {flag ? <p className="text-sm text-destructive">{flag}</p> : null}</div>;
  };
  return <form className="grid gap-3 @xl:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
    {picker('Merk/Tipe Mesin', 'Pilih mesin', 'machine_option_code', machineOptions, (o) => [o.brand, o.type].filter(Boolean).join(' '))}
    {serial('Serial Number Mesin', 'machine_serial_number')}
    {picker('Merk Konkit/Reducer', 'Pilih konkit/reducer', 'converter_option_code', converterOptions, (o) => [o.brand, o.spec].filter(Boolean).join(' '))}
    {serial('Serial Number Konkit/Reducer', 'converter_serial_number')}
    <div className="@xl:col-span-2">{picker('Selang Hisap & Buang', 'Pilih selang', 'hose_option_code', hoseOptions, (o) => [o.brand, o.spec].filter(Boolean).join(' '))}</div>
    {editable ? <Button className="@xl:col-span-2 @xl:justify-self-end" type="submit" disabled={save.isPending}>{save.isPending ? 'Menyimpan...' : 'Simpan data peralatan'}</Button> : null}
    {save.isError ? <p role="alert" className="text-sm text-destructive sm:col-span-2">{messageOf(save.error, 'Data peralatan belum tersimpan.')}</p> : null}
    {scanning ? <Suspense fallback={null}><BarcodeScanner onResult={(text) => { setEquipment((prev) => ({ ...prev, [scanning]: uppercaseBusinessText(text) })); setScanning(null); }} onClose={() => setScanning(null)} /></Suspense> : null}
  </form>;
}

/** Said at the top of the number: the date and where, in one line. */
export const whenAndWhere = (slot: DistributionSlot) => [longDate(slot.distribution_date), slot.handover_location_name].filter(Boolean).join(' · ');
