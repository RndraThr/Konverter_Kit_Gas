import { type FormEvent, type KeyboardEvent, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Pencil, ScanBarcode, Trash2, UserPlus } from 'lucide-react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { apiRequest, ApiError } from '../../lib/api';
import { useCan } from '../../lib/permissions';
import type { CandidateLookup, CandidateMatch, DataResponse, DistributionSlot, EquipmentOption, LinkSlotInput, MediaFile, RecipientReplacement, ReplaceRecipientInput, UpdateEquipmentInput, UpdateRecipientInput } from './types';
import { DocumentationSlot } from './DocumentationSlot';
import { confirmationDocs, ConfirmationSection, KtpConfirmationDialog, type KtpRead } from './KtpConfirmation';
import { ktpOf, nikDistance, type KtpText } from './ktpText';
import { HandoverLocationField } from './HandoverLocationField';
import { OriginalPicker, type Presence, PresenceChips, presenceOf, PresenceSection, recipientSlotCodes, representedNote, saveConfirmation, substituteReasons } from './Presence';
import { RecipientSignature } from './RecipientSignature';
import { PosSectionShell } from './PosSectionShell';
import { RevisionDialog } from './RevisionDialog';
import { photoFlags } from './revisionFlags';
import { Button } from '@/components/ui/button';
import { FormField, RequirementMark } from '@/components/FormField';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { uppercaseBusinessText } from '@/lib/text';
import { RecipientDialog } from '../dashboard/RecipientDialog';
import type { Recipient, RecipientInput } from '../dashboard/types';

const emptyLinkInput = (scheduleID: string, slotNumber: number): LinkSlotInput => ({ schedule_id: scheduleID, slot_number: slotNumber, nik: '', address: '', village: '', district: '', phone_number: '', sector_identifier: '' });

const PHONE_PATTERN = /^08\d{8,11}$/;
const PHONE_HINT = 'Diawali 08, 10–13 digit.';

// Keeps digits only, rewrites an international +62 prefix to the local 0, and caps the length at
// the longest valid Indonesian mobile number.
export function normalizePhoneInput(value: string): string {
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('628')) digits = `0${digits.slice(2)}`;
  return digits.slice(0, 13);
}

type RecipientFields = Pick<LinkSlotInput, 'address' | 'village' | 'district' | 'phone_number' | 'sector_identifier'> & { full_name?: string; nik?: string };
type RecipientErrors = Partial<Record<keyof RecipientFields, string>>;

// Address, village, district and phone number are mandatory for every recipient the web form
// saves. The farmer card number is mandatory for farmer programs; the KUSUKA number of fisherman
// programs stays optional.
export function recipientErrors(values: RecipientFields, programType?: 'farmer' | 'fisherman', identity = false): RecipientErrors {
  const errors: RecipientErrors = {};
  if (programType === 'farmer' && !values.sector_identifier.trim()) errors.sector_identifier = 'Nomor kartu tani wajib diisi.';
  if (!values.phone_number) errors.phone_number = 'Nomor HP wajib diisi.';
  else if (!PHONE_PATTERN.test(values.phone_number)) errors.phone_number = 'Nomor HP harus diawali 08 dan terdiri dari 10–13 digit.';
  // Name and NIK only on the form that corrects a linked recipient.
  if (identity && !values.full_name?.trim()) errors.full_name = 'Nama wajib diisi.';
  if (identity && values.nik?.length !== 16) errors.nik = 'NIK harus 16 digit.';
  if (!values.address.trim()) errors.address = 'Alamat wajib diisi.';
  if (!values.village.trim()) errors.village = 'Desa/kelurahan wajib diisi.';
  if (!values.district.trim()) errors.district = 'Kecamatan wajib diisi.';
  return errors;
}
/** A NIK keeps its digits only; with a letter it is (part of) a name. */
const searchText = (value: string) => /[A-Za-z]/.test(value) ? uppercaseBusinessText(value) : value.replace(/\D/g, '');

/** Says what the form of a new recipient was filled with. */
function addNote({ ktp, missed }: { ktp?: KtpText; missed: boolean }): string {
  const lead = 'Penerima yang tidak ada di DCP3. Setelah disimpan, penerima langsung dipilih untuk nomor bagi ini.';
  if (missed) return `${lead} Foto KTP tidak terbaca atau NIK-nya berbeda, isi manual.`;
  if (!ktp) return lead;
  const missing = [!ktp.nik && 'NIK', !ktp.name && 'nama', !ktp.address && 'alamat', !ktp.village && 'desa', !ktp.district && 'kecamatan'].filter(Boolean);
  return `${lead} Terisi dari foto KTP, cocokkan dulu.${missing.length ? ` Tidak terbaca, isi manual: ${missing.join(', ')}.` : ''}`;
}

const hasErrors = (errors: RecipientErrors) => Object.keys(errors).length > 0;

// Camera barcode scanning is lazy-loaded so @zxing only downloads when an officer actually starts
// a scan. POS Dokumen remains the fallback for the two serial numbers that can also be captured
// earlier at POS Mesin.
const BarcodeScanner = lazy(() => import('./BarcodeScanner'));

type SerialField = 'machine_serial_number' | 'converter_serial_number';

/** Quick reasons for correcting the recipient. */
const correctionReasons = ['Salah pilih NIK', 'Urutan kedatangan'];

type Props = {
  slot: DistributionSlot;
  machineOptions?: EquipmentOption[];
  converterOptions?: EquipmentOption[];
  hoseOptions?: EquipmentOption[];
  onChanged: (slot: DistributionSlot) => void;
  // Program type of the selected schedule; decides whether the farmer card number is mandatory.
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

export function SlotDokumenSection({ slot, machineOptions = [], converterOptions = [], hoseOptions = [], onChanged, programType }: Props) {
  const canManage = useCan('distribution.pos_dokumen');
  const [currentSlot, setCurrentSlot] = useState(slot);
  const { schedule_id: scheduleID, slot_number: slotNumber, distribution_date: distributionDate, full_name: fullName, nik: mountedNIK, address, village, district, phone_number: phoneNumber, sector_identifier: sectorIdentifier,
    machine_option_code: machineOptionCode, machine_serial_number: machineSerial, hose_option_code: hoseOptionCode, converter_option_code: converterOptionCode, converter_serial_number: converterSerial } = slot;
  const [date, setDate] = useState(slot.distribution_date ?? '');
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [replaceMode, setReplaceMode] = useState(false);
  // Why the recipient changes: a substitute (Suket Pengganti) or the wrong person picked.
  const [substitute, setSubstitute] = useState<boolean | null>(null);
  // Who comes, asked with the recipient; a substitute also names whose place they take.
  const [presence, setPresence] = useState<Presence>(presenceOf(slot.confirmation) ?? 'self');
  const [original, setOriginal] = useState<CandidateMatch | null>(null);
  // The recipient in the slot turned out to be a substitute: only noted.
  const [noting, setNoting] = useState(false);
  // The KTP photo just taken, to be confirmed while it uploads.
  const [ktpPhoto, setKtpPhoto] = useState<File | null>(null);
  // What was read off it, in the browser itself; only helps filling in, never saved by itself.
  const [ktpRead, setKtpRead] = useState<KtpRead | undefined>(undefined);
  const reading = useRef<{ photo: unknown; result: Promise<KtpText[]> } | null>(null);
  useEffect(() => () => { reading.current = null; }, []);
  const startReading = (photo: unknown, load: () => Promise<Blob>) => {
    const job = { photo, result: Promise.resolve([] as KtpText[]) };
    reading.current = job;
    setKtpRead({ reading: true });
    job.result = Promise.all([load(), import('./ktpReader')])
      .then(([blob, reader]) => reader.readKtp(blob, () => reading.current !== job))
      .catch(() => [])
      .then((texts) => { if (reading.current === job) setKtpRead({ reading: false, texts }); return texts; });
    return job.result;
  };
  const editable = canManage && currentSlot.status !== 'completed';
  // The recipient's data (name and NIK included) stays correctable after the
  // handover; its final BA is then marked to be made again.
  const recipientEditable = canManage && currentSlot.status !== 'open';
  const canCorrectHandover = useCan('bast.manage');
  const [addOpen, setAddOpen] = useState(false);

  const [nik, setNik] = useState('');
  const [candidate, setCandidate] = useState<CandidateMatch | null>(null);
  const [suggestions, setSuggestions] = useState<CandidateMatch[]>([]);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  // Offered when the search finds nobody: a digit of the NIK may be wrong.
  const [similar, setSimilar] = useState<{ nik: string; items: CandidateMatch[] }>({ nik: '', items: [] });
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [suggestionError, setSuggestionError] = useState<Error | null>(null);
  const [linkInput, setLinkInput] = useState<LinkSlotInput>(() => emptyLinkInput(slot.schedule_id, slot.slot_number));
  const [recipient, setRecipient] = useState<UpdateRecipientInput>({ schedule_id: slot.schedule_id, slot_number: slot.slot_number, full_name: slot.full_name ?? '', nik: slot.nik ?? '', address: slot.address ?? '', village: slot.village ?? '', district: slot.district ?? '', phone_number: slot.phone_number ?? '', sector_identifier: slot.sector_identifier ?? '' });
  // Equipment not chosen yet starts at the template's default (Shark, ERGAS, Figo); a completed
  // nomor bagi shows only what was saved.
  const autofill = slot.status !== 'completed';
  const equipmentFrom = (machine?: string, machineSerialNumber?: string, hose?: string, converter?: string, converterSerialNumber?: string): UpdateEquipmentInput => ({
    machine_option_code: machine || (autofill ? defaultOptionCode(machineOptions) : ''), machine_serial_number: machineSerialNumber ?? '',
    hose_option_code: hose || (autofill ? defaultOptionCode(hoseOptions) : ''), hose_serial_number: '',
    converter_option_code: converter || (autofill ? defaultOptionCode(converterOptions) : ''), converter_serial_number: converterSerialNumber ?? '',
  });
  const [equipment, setEquipment] = useState<UpdateEquipmentInput>(() => equipmentFrom(slot.machine_option_code, slot.machine_serial_number, slot.hose_option_code, slot.converter_option_code, slot.converter_serial_number));
  const [scanning, setScanning] = useState<SerialField | null>(null);
  const [replacementReason, setReplacementReason] = useState('');
  const [replacementName, setReplacementName] = useState('');
  const [lookup, setLookup] = useState<CandidateLookup | null>(null);
  const [lookupNIK, setLookupNIK] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [linkAttempted, setLinkAttempted] = useState(false);
  const [recipientAttempted, setRecipientAttempted] = useState(false);

  useEffect(() => setCurrentSlot(slot), [slot]);
  // The form fields only reset when their saved values change, so a background refresh of the
  // documentation (media moving to the final folder) does not wipe what the officer is typing.
  useEffect(() => setDate(distributionDate ?? ''), [distributionDate]);
  useEffect(() => {
    setRecipient({ schedule_id: scheduleID, slot_number: slotNumber, full_name: fullName ?? '', nik: mountedNIK ?? '', address: address ?? '', village: village ?? '', district: district ?? '', phone_number: phoneNumber ?? '', sector_identifier: sectorIdentifier ?? '' });
    setRecipientAttempted(false);
  }, [address, district, fullName, mountedNIK, phoneNumber, scheduleID, sectorIdentifier, slotNumber, village]);
  useEffect(() => {
    setEquipment(equipmentFrom(machineOptionCode, machineSerial, hoseOptionCode, converterOptionCode, converterSerial));
    // equipmentFrom only reads the options, which come with the schedule.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [converterOptionCode, converterSerial, hoseOptionCode, machineOptionCode, machineSerial]);

  const publish = (next: DistributionSlot) => {
    setCurrentSlot(next);
    setDate(next.distribution_date ?? '');
    onChanged(next);
  };
  // A letter that is not needed is not listed: SK Profesi shows once the KTP is confirmed as not a
  // farmer's (or when a photo is in it already).
  const hasKTP = currentSlot.documentation.some((item) => item.code === 'recipient_id_card');
  // The KTP, its letters and what its confirmation asks for are photographed in their own sections;
  // the rest is listed at the bottom.
  const elsewhere = hasKTP ? new Set([...recipientSlotCodes, 'profession_certificate', 'name_difference_certificate']) : new Set<string>();
  const documentation = currentSlot.documentation.filter((item) => item.stage === 'dokumen' && !elsewhere.has(item.code));
  const mediaStates = useMemo(() => currentSlot.documentation.flatMap((item) => item.files ?? []).map((file) => file.storage_state), [currentSlot.documentation]);
  const movingCount = mediaStates.filter((state) => state === 'moving' || state === 'staging').length;
  const failedCount = mediaStates.filter((state) => state === 'move_failed').length;
  const failedMediaOutsideDocument = useMemo(() => currentSlot.documentation
    .filter((item) => item.stage !== 'dokumen')
    .flatMap((item) => item.files ?? [])
    .filter((file) => file.storage_state === 'move_failed'), [currentSlot.documentation]);

  useEffect(() => {
    // An empty field still lists candidates while it has focus, so the officer can pick without
    // typing; once digits are typed the list narrows by NIK prefix.
    if (!editable || candidate?.nik === nik || (nik === '' && !pickerOpen)) {
      setSuggestions([]); setActiveSuggestion(-1); setIsSearching(false); setHasSearched(false); setSuggestionError(null); return;
    }
    let cancelled = false;
    setIsSearching(true); setSuggestionError(null);
    const timer = window.setTimeout(() => {
      void apiRequest<DataResponse<CandidateMatch[]>>(`/api/v1/distribution/candidate-suggestions?schedule_id=${encodeURIComponent(currentSlot.schedule_id)}&nik_prefix=${encodeURIComponent(nik)}`)
        .then(({ data }) => { if (!cancelled) { setSuggestions(data); setActiveSuggestion(-1); setHasSearched(true); } })
        .catch((error: unknown) => { if (!cancelled) { setSuggestions([]); setSuggestionError(error instanceof Error ? error : new Error('Pencarian penerima gagal.')); setHasSearched(true); } })
        .finally(() => { if (!cancelled) setIsSearching(false); });
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [candidate?.nik, currentSlot.schedule_id, editable, nik, pickerOpen]);

  const needsSimilar = editable && (/^\d+$/.test(nik) ? nik.length >= 15 : nik.replace(/[^A-Za-z]/g, '').length >= 4) && hasSearched && !isSearching && !suggestions.length && !candidate && !suggestionError;
  useEffect(() => {
    if (!needsSimilar) return;
    let cancelled = false;
    void apiRequest<DataResponse<CandidateMatch[]>>(`/api/v1/distribution/candidate-suggestions?schedule_id=${encodeURIComponent(currentSlot.schedule_id)}&nik_prefix=${encodeURIComponent(nik)}&similar=1`)
      .then(({ data }) => { if (!cancelled && Array.isArray(data)) setSimilar({ nik, items: data }); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [currentSlot.schedule_id, needsSimilar, nik]);

  // A replacement may target someone who is not in DCP3 at all. The suggestion list is empty both
  // for "not registered" and for "registered but not receivable", so ask the backend which one it
  // is before offering to create recipient data.
  const needsLookup = replaceMode && editable && /^\d{16}$/.test(nik) && hasSearched && !isSearching && !suggestions.length && !candidate;
  useEffect(() => {
    if (!needsLookup || lookupNIK === nik) return;
    let cancelled = false;
    void apiRequest<DataResponse<CandidateLookup>>(`/api/v1/distribution/candidate-lookup?schedule_id=${encodeURIComponent(currentSlot.schedule_id)}&nik=${encodeURIComponent(nik)}`)
      .then(({ data }) => { if (!cancelled) { setLookup(data); setLookupNIK(nik); } })
      .catch(() => { if (!cancelled) { setLookup(null); setLookupNIK(nik); } });
    return () => { cancelled = true; };
  }, [currentSlot.schedule_id, lookupNIK, needsLookup, nik]);

  const replacements = useQuery({
    queryKey: ['distribution', 'replacements', currentSlot.schedule_id, currentSlot.slot_number],
    queryFn: () => apiRequest<DataResponse<RecipientReplacement[]>>(`/api/v1/distribution/slots/${currentSlot.slot_number}/replacements?schedule_id=${encodeURIComponent(currentSlot.schedule_id)}`),
    enabled: currentSlot.status !== 'open',
  });
  const replacementHistory = replacements.data?.data ?? [];

  const closeReplacement = () => {
    setReplaceMode(false); setCandidate(null); setNik(''); setLinkAttempted(false);
    setReplacementName(''); setReplacementReason(''); setLookup(null); setLookupNIK(''); setSubstitute(null);
    setPresence('self'); setOriginal(null); setNoting(false);
  };
  const openReplacement = (asSubstitute: boolean | null) => {
    setReplaceMode(true); setNik(''); setCandidate(null); setLookup(null); setLookupNIK(''); setReplacementName(''); setReplacementReason(''); setSubstitute(asSubstitute);
    document.getElementById(`recipient-heading-${currentSlot.id}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };
  const unregisteredSubstitute = replaceMode && lookup?.state === 'not_registered';
  // A replacement form is offered for a matched candidate, for a substitute who is not registered
  // yet, and for a NIK the backend confirms is receivable but that the suggestion list missed.
  const substituteFormVisible = candidate !== null || unregisteredSubstitute || (replaceMode && lookup?.state === 'receivable');
  const replacementReady = substitute !== null && (currentSlot.status !== 'open' || original !== null) && replacementReason.trim() !== '' && (!unregisteredSubstitute || replacementName.trim() !== '');

  const dateUpdate = useMutation({ mutationFn: () => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${currentSlot.slot_number}/date?schedule_id=${encodeURIComponent(currentSlot.schedule_id)}`, { method: 'PATCH', body: JSON.stringify({ distribution_date: date }) }), onSuccess: ({ data }) => publish(data) });
  const link = useMutation({ mutationFn: () => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${currentSlot.slot_number}/link?schedule_id=${encodeURIComponent(currentSlot.schedule_id)}`, { method: 'POST', body: JSON.stringify(linkInput) }), onSuccess: ({ data }) => {
    publish(data);
    // Who came follows the link.
    if (hasKTP) void saveConfirmation(data, { represented: presence === 'represented', substitute: false }).then(publish).catch(() => undefined);
  } });
  // A substitute tied to the original recipient in one step; also notes the one already in the slot.
  const linkSubstitute = useMutation({
    mutationFn: () => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${currentSlot.slot_number}/link-substitute?schedule_id=${encodeURIComponent(currentSlot.schedule_id)}`, {
      method: 'POST',
      body: JSON.stringify({
        ...linkInput, slot_number: currentSlot.slot_number, original_nik: original?.nik ?? '', reason: replacementReason.trim(),
        nik: noting ? currentSlot.nik ?? '' : nik, full_name: noting ? '' : candidate?.full_name ?? replacementName,
      }),
    }),
    onSuccess: ({ data }) => { publish(data); closeReplacement(); void replacements.refetch(); },
  });
  const recipientUpdate = useMutation({ mutationFn: () => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${currentSlot.slot_number}/recipient?schedule_id=${encodeURIComponent(currentSlot.schedule_id)}`, { method: 'PATCH', body: JSON.stringify(recipient) }), onSuccess: ({ data }) => publish(data) });
  const recipientReplace = useMutation({
    mutationFn: () => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${currentSlot.slot_number}/replace-recipient?schedule_id=${encodeURIComponent(currentSlot.schedule_id)}`, {
      method: 'POST',
      body: JSON.stringify({
        ...linkInput,
        slot_number: currentSlot.slot_number,
        nik,
        full_name: candidate?.full_name ?? replacementName,
        reason: replacementReason.trim(),
        substitute: substitute === true,
      } satisfies ReplaceRecipientInput),
    }),
    onSuccess: ({ data }) => { publish(data); closeReplacement(); void replacements.refetch(); },
  });
  const submitting = link.isPending || recipientReplace.isPending || linkSubstitute.isPending;
  const equipmentUpdate = useMutation({ mutationFn: () => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${currentSlot.slot_number}/equipment?schedule_id=${encodeURIComponent(currentSlot.schedule_id)}`, { method: 'PATCH', body: JSON.stringify(equipment) }), onSuccess: ({ data }) => publish(data) });
  const extraSlot = useMutation({
    mutationFn: ({ code }: { code: string }) => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${currentSlot.slot_number}/extra-slots/${code}?schedule_id=${encodeURIComponent(currentSlot.schedule_id)}`, { method: 'DELETE' }),
    onSuccess: ({ data }) => publish(data),
  });
  const retryMove = useMutation({
    mutationFn: (id: string) => apiRequest<DataResponse<MediaFile>>(`/api/v1/distribution/media/${id}/retry-move`, { method: 'POST' }),
    onSuccess: ({ data }) => publish({
      ...currentSlot,
      documentation: currentSlot.documentation.map((item) => ({ ...item, files: (item.files ?? []).map((file) => file.id === data.id ? data : file) })),
    }),
  });

  // A recipient missing from DCP3 is added here and selected right away, so
  // the officer only has to confirm the link.
  const addRecipient = useMutation({
    mutationFn: (values: RecipientInput) => apiRequest<DataResponse<Recipient>>('/api/v1/recipients', { method: 'POST', body: JSON.stringify({ ...values, schedule_id: currentSlot.schedule_id }) }),
    onSuccess: ({ data }) => {
      setAddOpen(false);
      selectCandidate({ allocation_id: data.allocation_id, full_name: data.full_name, nik: data.nik, sector_identifier: data.sector_identifier, sector_identifier_type: data.sector_identifier_type, address: data.address, village: data.village, district: data.district, phone_number: data.phone_number, program_type: programType ?? 'farmer' });
    },
  });
  const addError = addRecipient.error as ApiError | null;

  const digits = /^\d*$/.test(nik) ? nik : '';
  const [addFrom, setAddFrom] = useState<{ ktp?: KtpText; missed: boolean }>({ missed: false });
  const [waiting, setWaiting] = useState(false);
  /** The form of a new recipient, filled from the photographed KTP. */
  const openAdd = async () => {
    addRecipient.reset();
    const photo = currentSlot.documentation.find((item) => item.code === 'recipient_id_card')?.files?.at(-1);
    let texts: KtpText[] = [];
    if (reading.current || photo?.mime_type.startsWith('image/')) {
      setWaiting(true);
      // Read again when nothing is kept of it (the page was reloaded).
      texts = await (reading.current?.result ?? startReading(photo!.id, () => fetch(photo!.content_url).then((r) => { if (!r.ok) throw new Error('photo'); return r.blob(); })));
      setWaiting(false);
    }
    const full = digits.length === 16;
    const ktp = ktpOf(texts, full ? digits : undefined);
    // A digit the officer corrected is still the same card.
    const same = !!ktp && !!(ktp.nik || ktp.name) && (!full || !ktp.nik || nikDistance(ktp.nik, digits) <= 2);
    setAddFrom({ ktp: same ? ktp : undefined, missed: !same && !!photo });
    setAddOpen(true);
  };
  // The NIK read off the KTP is searched for at once.
  const readNik = ktpOf(ktpRead?.texts ?? [])?.nik;
  useEffect(() => {
    if (readNik && currentSlot.status === 'open' && presence !== 'substitute') { setNik((typed) => typed || readNik); setPickerOpen(true); }
    // Only when a NIK was just read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readNik]);

  const selectCandidate = (next: CandidateMatch) => {
    setNik(next.nik); setCandidate(next); setSuggestions([]); setActiveSuggestion(-1); setPickerOpen(false); setLinkAttempted(false);
    setLinkInput({ schedule_id: currentSlot.schedule_id, slot_number: currentSlot.slot_number, nik: next.nik, address: next.address, village: next.village, district: next.district, phone_number: normalizePhoneInput(next.phone_number), sector_identifier: next.sector_identifier });
  };
  const handleNIKKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') { setPickerOpen(false); setActiveSuggestion(-1); return; }
    if (!suggestions.length) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); setActiveSuggestion((current) => (current + 1) % suggestions.length); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActiveSuggestion((current) => current <= 0 ? suggestions.length - 1 : current - 1); }
    else if (event.key === 'Enter' && activeSuggestion >= 0) { event.preventDefault(); selectCandidate(suggestions[activeSuggestion]); }
  };
  const linkProgramType = candidate?.program_type ?? programType;
  const linkErrors = recipientErrors(linkInput, linkProgramType);
  const recipientFormErrors = recipientErrors(recipient, programType, true);
  const recipientUpdateErrors = (recipientUpdate.error instanceof ApiError ? recipientUpdate.error.fields : undefined) ?? {};
  // Data the central monitoring sent back that is not corrected yet.
  const revised = (field: string) => {
    const flag = currentSlot.revision_flags?.find((f) => f.field === field);
    return flag ? `Direvisi pusat${flag.reason ? `: ${flag.reason}` : ''}` : undefined;
  };
  const cardLabel = (type?: 'farmer' | 'fisherman') => type === 'fisherman' ? 'Nomor KUSUKA' : type === 'farmer' ? 'Nomor kartu tani' : 'Nomor kartu/KUSUKA';
  const updateDocumentation = (next: DistributionSlot['documentation'][number]) => publish({ ...currentSlot, documentation: currentSlot.documentation.map((item) => item.code === next.code ? next : item) });
  const extraSlotError = extraSlot.isError && <p role="alert" className="text-sm text-destructive">{extraSlot.error instanceof ApiError ? extraSlot.error.message : 'Slot belum dapat diubah.'}</p>;
  // "Hapus slot" on an empty Surat Kuasa added by hand, before the KTP confirmation existed.
  const documentationActions = (item: DistributionSlot['documentation'][number]) => {
    if (item.code === 'recipient_id_card' && currentSlot.confirmation?.represented) return <p className="border-t pt-2 text-sm font-medium text-amber-700 dark:text-amber-300">{representedNote}</p>;
    if (!editable) return null;
    // Once the KTP is confirmed, the slots follow the confirmation.
    if (typeof currentSlot.confirmation?.represented === 'boolean') return null;
    if (item.code === 'power_of_attorney' && !(item.files ?? []).length) return <div className="space-y-2 border-t pt-3">
      <Button type="button" variant="ghost" size="sm" className="text-destructive" disabled={extraSlot.isPending} onClick={() => extraSlot.mutate({ code: item.code })}><Trash2 aria-hidden="true" />Hapus slot</Button>
      {extraSlot.variables?.code === item.code && extraSlotError}
    </div>;
    return null;
  };
  const slotCard = (item: DistributionSlot['documentation'][number]) => <DocumentationSlot key={item.code} slot={item} canManage={editable} canRetryMove={editable} flags={photoFlags(currentSlot)} canReplace={canManage} onChanged={updateDocumentation} actions={documentationActions(item)}
    onPhoto={item.code === 'recipient_id_card' && editable ? (photo) => { setKtpPhoto(photo); void startReading(photo, () => Promise.resolve(photo)); } : undefined} />;
  const recipientSlots = recipientSlotCodes.flatMap((code) => currentSlot.documentation.filter((item) => hasKTP && item.code === code)).map((item) => slotCard(item));
  // Between the KTP photo and the search for the recipient.
  const ktpConfirmation = hasKTP ? <ConfirmationSection slot={currentSlot} editable={editable} read={ktpPhoto ? undefined : ktpRead} onSaved={publish}>{confirmationDocs(currentSlot).map(slotCard)}</ConfirmationSection> : null;

  // Explains an empty suggestion list. Only "not_registered" invites creating recipient data;
  // every other state must steer the officer to fix the existing record instead, because a NIK that
  // already exists cannot be added a second time.
  const lookupPanel = () => {
    if (!replaceMode || !lookup || candidate) return null;
    switch (lookup.state) {
      case 'not_registered':
        return <Alert><AlertDescription className="space-y-1"><p className="font-medium">Pengganti belum terdaftar</p><p>NIK ini belum terdaftar pada jadwal ini. Lengkapi nama dan alamat di bawah, lalu data penerima beserta alokasi baru dibuat saat penggantian disimpan.</p></AlertDescription></Alert>;
      case 'receivable':
        return <Alert><AlertDescription>Penerima ini siap dipasang sebagai pengganti.</AlertDescription></Alert>;
      case 'needs_review':
        return <Alert variant="destructive"><AlertDescription>NIK ini masih berstatus <strong>perlu ditinjau</strong> pada data DCP3 sehingga belum dapat menerima paket. Selesaikan peninjauannya terlebih dahulu.</AlertDescription></Alert>;
      case 'not_available':
        return <Alert variant="destructive"><AlertDescription>Alokasi NIK ini sudah tidak dapat menerima paket{lookup.allocation_status ? ` (status ${lookup.allocation_status})` : ''}. Pulihkan datanya di Data Penerima bila memang akan dipakai kembali.</AlertDescription></Alert>;
      case 'already_assigned':
        return <Alert variant="destructive"><AlertDescription>NIK ini sudah terpasang pada nomor bagi {lookup.distribution_number ?? '-'}, sehingga tidak dapat dipasang di nomor ini.</AlertDescription></Alert>;
      case 'previously_received':
        return <Alert variant="destructive"><AlertDescription>NIK ini sudah pernah menerima paket sebelumnya sehingga tidak dapat dipasang sebagai pengganti.</AlertDescription></Alert>;
      default:
        return null;
    }
  };

  const candidatePicker = (replacement: boolean) => <div className="space-y-3">
    <div className="relative">
      <FormField label={replacement ? 'NIK pengganti' : 'NIK Penerima'} name={replacement ? 'replacement_nik' : 'nik'} maxLength={/[A-Za-z]/.test(nik) ? 100 : 16} autoComplete="off" role="combobox" aria-autocomplete="list" aria-expanded={pickerOpen && suggestions.length > 0} aria-controls={`nik-suggestions-${currentSlot.id}`} aria-activedescendant={activeSuggestion >= 0 ? `nik-suggestion-${suggestions[activeSuggestion]?.allocation_id}` : undefined} value={nik} hint={isSearching ? 'Mencari penerima...' : candidate ? undefined : 'Ketik NIK atau nama, atau pilih dari daftar penerima.'} onKeyDown={handleNIKKeyDown} onFocus={() => setPickerOpen(true)} onBlur={() => setPickerOpen(false)} onChange={(event) => { setPickerOpen(true); setNik(searchText(event.target.value)); setCandidate(null); setLinkAttempted(false); setLookup(null); setLookupNIK(''); setLinkInput(emptyLinkInput(currentSlot.schedule_id, currentSlot.slot_number)); }} />
      {pickerOpen && suggestions.length > 0 && <div id={`nik-suggestions-${currentSlot.id}`} role="listbox" aria-label="Pilihan penerima" className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-md">{suggestions.map((item, index) => <button id={`nik-suggestion-${item.allocation_id}`} key={item.allocation_id} type="button" role="option" aria-label={`${item.nik} ${item.full_name}`} aria-selected={index === activeSuggestion} className="flex min-h-11 w-full flex-col items-start rounded-md px-3 py-2 text-left hover:bg-muted focus:bg-muted focus:outline-none aria-selected:bg-muted" onMouseEnter={() => setActiveSuggestion(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => selectCandidate(item)}><span className="text-sm font-medium">{item.nik}</span><span className="text-xs text-muted-foreground">{item.full_name}</span></button>)}</div>}
    </div>
    {nik.length > 0 && hasSearched && !isSearching && !suggestions.length && !candidate && !suggestionError && !replaceMode && <p className="text-sm text-muted-foreground" role="status">{digits ? 'Penerima dengan awalan NIK tersebut tidak ditemukan.' : 'Penerima dengan nama tersebut tidak ditemukan.'}</p>}
    {needsSimilar && similar.nik === nik && similar.items.length > 0 && <div className="space-y-1 rounded-lg border border-amber-300 p-3" role="group" aria-label="Mungkin maksudnya">
      <p className="text-sm font-medium">Mungkin maksudnya:</p>
      {similar.items.map((item) => <Button key={item.allocation_id} type="button" variant="outline" className="h-auto w-full justify-start py-1.5 text-left" onClick={() => selectCandidate(item)}><span>{item.full_name}<span className="block text-xs text-muted-foreground">{[...item.nik].map((digit, i) => !digits || digit === nik[i] ? digit : <b key={i} className="text-destructive">{digit}</b>)}{item.village ? ` · ${item.village}` : ''}</span></span></Button>)}
      <p className="text-xs text-muted-foreground">Cocokkan dengan KTP dulu: NIK keluarga bisa sangat mirip.</p>
    </div>}
    {!replacement && !candidate && <Button type="button" variant={nik.length > 0 && hasSearched && !isSearching && !suggestions.length ? 'default' : 'outline'} className="w-full sm:w-auto" disabled={waiting} onClick={() => void openAdd()}><UserPlus />{waiting ? 'Membaca KTP...' : 'Tambah penerima baru'}</Button>}
    {!replacement && <RecipientDialog open={addOpen} onOpenChange={setAddOpen} schedules={[]} fixedSchedule={`nomor bagi #${currentSlot.slot_number}`} requireNIK initial={addFrom.ktp ? { nik: digits.length === 16 ? digits : addFrom.ktp.nik || digits, full_name: addFrom.ktp.name, address: addFrom.ktp.address, village: addFrom.ktp.village, district: addFrom.ktp.district } : { nik: digits }} description={addNote(addFrom)} pending={addRecipient.isPending} fields={addError?.fields ?? {}} error={addRecipient.isError && !Object.keys(addError?.fields ?? {}).length ? addRecipient.error.message : undefined} onSave={(values) => addRecipient.mutate(values)} />}
    {suggestionError && <Alert variant="destructive"><AlertDescription>{suggestionError instanceof ApiError ? suggestionError.message : 'Pencarian penerima belum dapat dilakukan.'}</AlertDescription></Alert>}
    {replacement && lookupPanel()}
    {substituteFormVisible && <form noValidate className="grid gap-3 sm:grid-cols-2" onSubmit={(event: FormEvent) => { event.preventDefault(); setLinkAttempted(true); if (hasErrors(linkErrors) || (replacement && !replacementReady)) return; if (!replacement) link.mutate(); else if (currentSlot.status === 'open') linkSubstitute.mutate(); else recipientReplace.mutate(); }}>
      <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground sm:col-span-2">Lengkapi kolom bertanda <RequirementMark requirement="required" /> sebelum menyimpan.</p>
      {candidate
        ? <FormField className="sm:col-span-2" label="Nama" name="candidate_full_name" value={candidate.full_name} disabled onChange={() => {}} />
        : <FormField className="sm:col-span-2" label="Nama lengkap pengganti" name="replacement_full_name" requirement="required" value={replacementName} onChange={(event) => setReplacementName(uppercaseBusinessText(event.target.value))} />}
      <FormField label={cardLabel(linkProgramType)} name="sector_identifier" requirement={linkProgramType === 'farmer' ? 'required' : 'optional'} error={linkAttempted ? linkErrors.sector_identifier : undefined} value={linkInput.sector_identifier} onChange={(event) => setLinkInput({ ...linkInput, sector_identifier: uppercaseBusinessText(event.target.value) })} />
      <FormField label="Nomor HP" name="phone_number" requirement="required" type="tel" inputMode="numeric" autoComplete="off" maxLength={13} placeholder="08xxxxxxxxxx" hint={PHONE_HINT} error={linkAttempted ? linkErrors.phone_number : undefined} value={linkInput.phone_number} onChange={(event) => setLinkInput({ ...linkInput, phone_number: normalizePhoneInput(event.target.value) })} />
      <FormField className="sm:col-span-2" label="Alamat" name="address" requirement="required" error={linkAttempted ? linkErrors.address : undefined} value={linkInput.address} onChange={(event) => setLinkInput({ ...linkInput, address: uppercaseBusinessText(event.target.value) })} />
      <FormField label="Desa/kelurahan" name="village" requirement="required" error={linkAttempted ? linkErrors.village : undefined} value={linkInput.village} onChange={(event) => setLinkInput({ ...linkInput, village: uppercaseBusinessText(event.target.value) })} />
      <FormField label="Kecamatan" name="district" requirement="required" error={linkAttempted ? linkErrors.district : undefined} value={linkInput.district} onChange={(event) => setLinkInput({ ...linkInput, district: uppercaseBusinessText(event.target.value) })} />
      {replacement && <div className="grid gap-2 sm:col-span-2">
        <div className="flex items-center gap-2"><label className="text-sm font-medium" htmlFor={`replacement-reason-${currentSlot.id}`}>Alasan penggantian</label><RequirementMark requirement="required" /></div>
        <textarea id={`replacement-reason-${currentSlot.id}`} className="min-h-20 rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50" value={replacementReason} onChange={(event) => setReplacementReason(event.target.value)} />
        <div className="flex flex-wrap gap-1.5">{(substitute ? substituteReasons : correctionReasons).map((reason) => <Button key={reason} type="button" size="sm" variant={replacementReason === reason ? 'default' : 'outline'} onClick={() => setReplacementReason(reason)}>{reason}</Button>)}</div>
        <p className="text-xs text-muted-foreground">Alasan disimpan pada riwayat penggantian dan tidak dapat dikosongkan.</p>
      </div>}
      <Button className="sm:col-span-2" disabled={submitting || (replacement && !replacementReady)} type="submit">{replacement ? 'Pasang penerima pengganti' : 'Hubungkan ke Nomor Bagi Ini'}</Button>
      {linkAttempted && hasErrors(linkErrors) && <p role="alert" className="text-sm text-destructive sm:col-span-2">Data penerima belum lengkap. Periksa kolom bertanda merah.</p>}
      {link.isError && <p role="alert" className="text-sm text-destructive sm:col-span-2">{link.error instanceof ApiError ? link.error.message : 'Penerima belum dapat dihubungkan.'}</p>}
      {linkSubstitute.isError && <p role="alert" className="text-sm text-destructive sm:col-span-2">{linkSubstitute.error instanceof ApiError ? linkSubstitute.error.message : 'Pengganti belum dapat dipasang.'}</p>}
      {recipientReplace.isError && <p role="alert" className="text-sm text-destructive sm:col-span-2">{recipientReplace.error instanceof ApiError ? recipientReplace.error.message : 'Penggantian penerima belum dapat disimpan.'}</p>}
    </form>}
  </div>;

  const machineItems = withLegacyOption(machineOptions, equipment.machine_option_code);
  const converterItems = withLegacyOption(converterOptions, equipment.converter_option_code);
  const hoseItems = withLegacyOption(hoseOptions, equipment.hose_option_code);

  const serialField = (label: string, field: SerialField) => {
    const fieldID = `${field}-${currentSlot.id}`;
    return <div className="grid min-w-0 gap-2">
      <Label htmlFor={fieldID}>{label}</Label>
      <div className="flex gap-2">
        <Input id={fieldID} name={field} className="flex-1" disabled={!editable} value={equipment[field]} onChange={(event) => setEquipment({ ...equipment, [field]: uppercaseBusinessText(event.target.value) })} />
        {editable && <Button type="button" variant="outline" size="icon" aria-label={`Scan ${label}`} title="Scan barcode" onClick={() => setScanning(field)}><ScanBarcode aria-hidden="true" /></Button>}
      </div>
      {revised(field) ? <p className="text-sm text-destructive">{revised(field)}</p> : null}
    </div>;
  };

  return <PosSectionShell label="POS Dokumen" badge="POS Dokumen" icon={<FileText aria-hidden="true" />} title={currentSlot.status === 'open' ? 'Hubungkan penerima' : currentSlot.full_name || 'Lengkapi data distribusi'} state={currentSlot.status === 'completed' ? 'done' : 'active'} status={currentSlot.status === 'completed' ? 'Selesai' : currentSlot.status === 'linked' ? 'Terhubung' : undefined}>
    {canManage && currentSlot.status === 'completed' && <div className="flex justify-end"><Button type="button" variant="outline" onClick={() => setRevisionOpen(true)}><Pencil aria-hidden="true" />Buka revisi POS Dokumen</Button></div>}

    <section aria-label="Pengaturan tanggal" className="space-y-3 rounded-lg border p-4"><h4 className="font-medium">Tanggal distribusi</h4><div className="flex flex-wrap items-end gap-3"><div className="grid min-w-52 flex-1 gap-2"><Label htmlFor={`distribution-date-${currentSlot.id}`}>Tanggal distribusi</Label><Input id={`distribution-date-${currentSlot.id}`} type="date" value={date} disabled={!editable} onChange={(event) => setDate(event.target.value)} /></div>{editable && <Button type="button" variant="outline" disabled={!date || dateUpdate.isPending} onClick={() => dateUpdate.mutate()}>Simpan tanggal distribusi</Button>}</div></section>
    <HandoverLocationField slot={currentSlot} editable={editable} correctable={canCorrectHandover} onSaved={publish} />

    <section aria-labelledby={`recipient-heading-${currentSlot.id}`} className="space-y-3 rounded-lg border p-4"><h4 id={`recipient-heading-${currentSlot.id}`} className="font-medium">Penerima</h4>
      {currentSlot.status === 'open' && editable && hasKTP && <div className="space-y-3">
        <PresenceChips value={presence} onPick={(next) => {
          setPresence(next); setOriginal(null); setCandidate(null); setNik(''); setLookup(null); setLookupNIK(''); setReplacementReason('');
          setReplaceMode(next === 'substitute'); setSubstitute(next === 'substitute' ? true : null);
          // Kept at once, so its slot shows right here.
          void saveConfirmation(currentSlot, { represented: next === 'represented', substitute: next === 'substitute' }).then(publish).catch(() => undefined);
        }} />
        {recipientSlots}
        {ktpConfirmation}
        {presence === 'substitute' && <OriginalPicker scheduleId={currentSlot.schedule_id} value={original} onPick={setOriginal} />}
      </div>}
      {currentSlot.status === 'open' ? (editable ? (presence === 'substitute' && hasKTP && !original ? null : candidatePicker(presence === 'substitute')) : <p className="text-sm text-muted-foreground">Menunggu penerima</p>) : <>
        <form noValidate className="grid gap-3 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); setRecipientAttempted(true); if (hasErrors(recipientFormErrors)) return; recipientUpdate.mutate(); }}>
          <FormField className="sm:col-span-2" label="Nama lengkap" name="mounted_full_name" requirement="required" error={(recipientEditable && recipientAttempted ? recipientFormErrors.full_name : undefined) ?? revised('full_name')} value={recipient.full_name ?? ''} disabled={!recipientEditable} onChange={(event) => setRecipient({ ...recipient, full_name: uppercaseBusinessText(event.target.value) })} />
          <FormField className="sm:col-span-2" label="NIK terpasang" name="mounted_nik" requirement="required" inputMode="numeric" maxLength={16} autoComplete="off" hint={recipientEditable ? 'Perbaiki bila salah ketik. Penerima lain: pakai Ganti penerima.' : undefined} error={(recipientEditable && recipientAttempted ? (recipientFormErrors.nik ?? recipientUpdateErrors.nik) : undefined) ?? revised('nik')} value={recipient.nik ?? ''} disabled={!recipientEditable} onChange={(event) => setRecipient({ ...recipient, nik: event.target.value.replace(/\D/g, '') })} />
          <p className="sr-only">{currentSlot.nik}</p>
          <FormField label={cardLabel(programType)} name="mounted_sector_identifier" requirement={programType === 'farmer' ? 'required' : 'optional'} error={(recipientEditable && recipientAttempted ? recipientFormErrors.sector_identifier : undefined) ?? revised('sector_identifier')} value={recipient.sector_identifier} disabled={!recipientEditable} onChange={(event) => setRecipient({ ...recipient, sector_identifier: uppercaseBusinessText(event.target.value) })} />
          <FormField label="Nomor HP" name="mounted_phone_number" requirement="required" type="tel" inputMode="numeric" autoComplete="off" maxLength={13} placeholder="08xxxxxxxxxx" hint={recipientEditable ? PHONE_HINT : undefined} error={(recipientEditable && recipientAttempted ? recipientFormErrors.phone_number : undefined) ?? revised('phone_number')} value={recipient.phone_number} disabled={!recipientEditable} onChange={(event) => setRecipient({ ...recipient, phone_number: normalizePhoneInput(event.target.value) })} />
          <FormField className="sm:col-span-2" label="Alamat" name="mounted_address" requirement="required" error={(recipientEditable && recipientAttempted ? recipientFormErrors.address : undefined) ?? revised('address')} value={recipient.address} disabled={!recipientEditable} onChange={(event) => setRecipient({ ...recipient, address: uppercaseBusinessText(event.target.value) })} />
          <FormField label="Desa/kelurahan" name="mounted_village" requirement="required" error={(recipientEditable && recipientAttempted ? recipientFormErrors.village : undefined) ?? revised('village')} value={recipient.village} disabled={!recipientEditable} onChange={(event) => setRecipient({ ...recipient, village: uppercaseBusinessText(event.target.value) })} />
          <FormField label="Kecamatan" name="mounted_district" requirement="required" error={(recipientEditable && recipientAttempted ? recipientFormErrors.district : undefined) ?? revised('district')} value={recipient.district} disabled={!recipientEditable} onChange={(event) => setRecipient({ ...recipient, district: uppercaseBusinessText(event.target.value) })} />
          {recipientEditable && <div className="flex flex-wrap gap-2 sm:col-span-2"><Button type="submit" disabled={recipientUpdate.isPending}>Simpan data penerima</Button>{editable && <Button type="button" variant="outline" onClick={() => { if (replaceMode) closeReplacement(); else openReplacement(null); }}>Ganti penerima</Button>}</div>}
          {recipientEditable && !editable && <p className="text-xs text-muted-foreground sm:col-span-2">Distribusi sudah selesai: perubahan data penerima menandai BA-nya untuk dibuat ulang.</p>}
          {recipientEditable && recipientAttempted && hasErrors(recipientFormErrors) && <p role="alert" className="text-sm text-destructive sm:col-span-2">Data penerima belum lengkap. Periksa kolom bertanda merah.</p>}
          {recipientUpdate.isError && <p role="alert" className="text-sm text-destructive sm:col-span-2">{recipientUpdate.error instanceof ApiError ? recipientUpdate.error.message : 'Data penerima belum dapat disimpan.'}</p>}
        </form>
        {hasKTP && <PresenceSection key={currentSlot.nik ?? ''} slot={currentSlot} editable={editable} onSaved={publish} onReplace={() => openReplacement(true)} onNoted={() => { closeReplacement(); setNoting(true); }}>{recipientSlots}{ktpConfirmation}</PresenceSection>}
        {noting && editable && <div className="space-y-3 rounded-lg border p-3" role="group" aria-label="Catat pengganti">
          <p className="text-sm"><b>{currentSlot.full_name}</b> dicatat sebagai pengganti.</p>
          <OriginalPicker scheduleId={currentSlot.schedule_id} exclude={currentSlot.nik} value={original} onPick={setOriginal} />
          <div className="flex flex-wrap gap-1.5">{substituteReasons.map((reason) => <Button key={reason} type="button" size="sm" variant={replacementReason === reason ? 'default' : 'outline'} onClick={() => setReplacementReason(reason)}>{reason}</Button>)}</div>
          <Input value={replacementReason} maxLength={300} placeholder="Alasan lain" aria-label="Alasan pengganti" onChange={(event) => setReplacementReason(event.target.value)} />
          {linkSubstitute.isError && <p role="alert" className="text-sm text-destructive">{linkSubstitute.error instanceof ApiError ? linkSubstitute.error.message : 'Pengganti belum dapat dicatat.'}</p>}
          <div className="flex gap-2"><Button type="button" disabled={!original || !replacementReason.trim() || submitting} onClick={() => linkSubstitute.mutate()}>Catat pengganti</Button><Button type="button" variant="ghost" onClick={closeReplacement}>Batal</Button></div>
        </div>}
        {replaceMode && editable && <div className="space-y-2 rounded-lg border bg-muted/30 p-3" role="radiogroup" aria-label="Alasan ganti penerima">
          <div className="flex flex-wrap gap-2">{([[false, 'Salah pilih penerima'], [true, 'Pengganti (hak pindah)']] as const).map(([value, label]) => <Button key={label} type="button" size="sm" role="radio" aria-checked={substitute === value} variant={substitute === value ? 'default' : 'outline'} onClick={() => setSubstitute(value)}>{label}</Button>)}</div>
          <p className="text-xs text-muted-foreground">{substitute === null ? 'Pilih dulu salah satu.' : substitute ? 'Slot Suket Pengganti ditambahkan. KTP, KK, lahan, dan surat lain harus milik pengganti.' : 'Membetulkan data, tanpa suket pengganti.'}</p>
        </div>}
        {replaceMode && editable && candidatePicker(true)}
      </>}
    </section>


    {currentSlot.status !== 'open' && <RecipientSignature key={currentSlot.nik ?? ''} slot={currentSlot} editable={editable} onChanged={publish} />}

    {replacementHistory.length > 0 && <section aria-label="Riwayat penggantian penerima" className="space-y-3 rounded-lg border p-4">
      <h4 className="font-medium">Riwayat penggantian penerima</h4>
      <p className="text-sm text-muted-foreground">Nomor bagi ini sudah {replacementHistory.length} kali berganti penerima. Penerima sebelumnya tetap tercatat pada Data Penerima.</p>
      <ol className="space-y-2">
        {replacementHistory.map((entry) => <li key={entry.id} className="rounded-md border bg-muted/30 px-3 py-2 text-sm">
          <p><strong>{entry.old_full_name}</strong> digantikan oleh <strong>{entry.new_full_name}</strong></p>
          <p className="text-muted-foreground">Alasan: {entry.reason}</p>
          <p className="text-xs text-muted-foreground">{new Date(entry.replaced_at).toLocaleString('id-ID')}{entry.replaced_by_name ? ` · dicatat oleh ${entry.replaced_by_name}` : ''}{entry.origin === 'new_allocation' ? ' · data penerima baru dibuat' : ''}</p>
        </li>)}
      </ol>
    </section>}

    <section aria-labelledby={`equipment-heading-${currentSlot.id}`} className="space-y-3 rounded-lg border p-4"><h4 id={`equipment-heading-${currentSlot.id}`} className="font-medium">Data peralatan</h4><form className="grid grid-cols-1 gap-3 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); equipmentUpdate.mutate(); }}>
      <div className="grid min-w-0 gap-2"><Label id={`machine-label-${currentSlot.id}`}>Merk/Tipe Mesin</Label><Select disabled={!editable} value={equipment.machine_option_code} onValueChange={(value) => setEquipment({ ...equipment, machine_option_code: value ?? '' })}><SelectTrigger className="w-full min-w-0" aria-labelledby={`machine-label-${currentSlot.id}`}><SelectValue placeholder="Pilih mesin" /></SelectTrigger><SelectContent>{machineItems.map((option) => <SelectItem key={option.code} value={option.code}>{option.brand} {option.type}</SelectItem>)}</SelectContent></Select></div>
      {serialField('Serial Number Mesin', 'machine_serial_number')}
      <div className="grid min-w-0 gap-2"><Label id={`converter-label-${currentSlot.id}`}>Merk Konkit/Reducer</Label><Select disabled={!editable} value={equipment.converter_option_code} onValueChange={(value) => setEquipment({ ...equipment, converter_option_code: value ?? '' })}><SelectTrigger className="w-full min-w-0" aria-labelledby={`converter-label-${currentSlot.id}`}><SelectValue placeholder="Pilih konkit/reducer" /></SelectTrigger><SelectContent>{converterItems.map((option) => <SelectItem key={option.code} value={option.code}>{[option.brand, option.spec].filter(Boolean).join(' ')}</SelectItem>)}</SelectContent></Select></div>
      {serialField('Serial Number Konkit/Reducer', 'converter_serial_number')}
      <div className="grid min-w-0 gap-2"><Label id={`hose-label-${currentSlot.id}`}>Selang Hisap &amp; Buang</Label><Select disabled={!editable} value={equipment.hose_option_code} onValueChange={(value) => setEquipment({ ...equipment, hose_option_code: value ?? '' })}><SelectTrigger className="w-full min-w-0" aria-labelledby={`hose-label-${currentSlot.id}`}><SelectValue placeholder="Pilih selang" /></SelectTrigger><SelectContent>{hoseItems.map((option) => <SelectItem key={option.code} value={option.code}>{option.brand} {option.spec}</SelectItem>)}</SelectContent></Select></div>
      {editable && <Button className="sm:col-span-2" type="submit">Simpan data peralatan</Button>}
    </form></section>

    {(movingCount > 0 || failedCount > 0) && <div className="space-y-2">{movingCount > 0 && <div role="status" className="rounded-lg border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">{movingCount} media sedang dipindahkan ke folder final.</div>}{failedCount > 0 && <Alert variant="destructive"><AlertDescription className="space-y-2"><p>{failedCount} pemindahan media gagal. Gunakan tombol coba lagi pada media terkait.</p>{editable && failedMediaOutsideDocument.map((file) => <Button key={file.id} type="button" size="sm" variant="outline" aria-label={`Coba pindahkan lagi ${file.original_filename}`} disabled={retryMove.isPending} onClick={() => retryMove.mutate(file.id)}>Coba lagi: {file.original_filename}</Button>)}{retryMove.isError && <p>{retryMove.error instanceof ApiError ? retryMove.error.message : 'Pemindahan media belum dapat dicoba kembali.'}</p>}</AlertDescription></Alert>}</div>}
    {documentation.length > 0 && <section aria-label="Dokumentasi" className="grid gap-4 sm:grid-cols-2">{documentation.map(slotCard)}</section>}
    <KtpConfirmationDialog slot={currentSlot} photo={ktpPhoto} read={ktpRead} onClose={() => setKtpPhoto(null)} onSaved={publish}>
      {confirmationDocs(currentSlot).map(slotCard)}
    </KtpConfirmationDialog>
    {scanning && <Suspense fallback={null}>
      <BarcodeScanner onResult={(text) => { setEquipment((prev) => ({ ...prev, [scanning]: uppercaseBusinessText(text) })); setScanning(null); }} onClose={() => setScanning(null)} />
    </Suspense>}
    <RevisionDialog slot={currentSlot} stage="dokumen" open={revisionOpen} onOpenChange={setRevisionOpen} onReopened={publish} />
  </PosSectionShell>;
}
