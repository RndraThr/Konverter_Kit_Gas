/**
 * The rules of POS Dokumen, the same as in the phone app (mobile
 * document_steps.dart, ktp_match.dart, next_step.dart): change both together.
 */
import { apiRequest, ApiError } from '../../lib/api';
import { editDistance, nikDistance, type KtpText } from './ktpText';
import { presenceOf } from './Presence';
import type { CandidateLookup, CandidateMatch, DataResponse, DistributionSlot, MovePreview, SlotSummary } from './types';

// ── Requests ────────────────────────────────────────────────────────────

export function slotRequest(slot: Pick<DistributionSlot, 'schedule_id' | 'slot_number'>, action: string, method: string, body?: unknown) {
  return apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${slot.slot_number}/${action}?schedule_id=${encodeURIComponent(slot.schedule_id)}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).then((r) => r.data);
}

/** A NIK keeps its digits only; with a letter it is (part of) a name. */
const searchText = (value: string) => /[A-Za-z]/.test(value) ? value.trim().toUpperCase() : value.replace(/\D/g, '');

export async function searchPeople(scheduleId: string, query: string, similar = false): Promise<CandidateMatch[]> {
  const { data } = await apiRequest<DataResponse<CandidateMatch[]>>(`/api/v1/distribution/candidate-suggestions?schedule_id=${encodeURIComponent(scheduleId)}&nik_prefix=${encodeURIComponent(searchText(query))}${similar ? '&similar=1' : ''}`);
  return Array.isArray(data) ? data : [];
}

/** Who was replaced or cancelled, to bring back. */
export async function inactivePeople(scheduleId: string, query: string): Promise<CandidateMatch[]> {
  const { data } = await apiRequest<DataResponse<CandidateMatch[]>>(`/api/v1/distribution/candidate-suggestions?schedule_id=${encodeURIComponent(scheduleId)}&nik_prefix=${encodeURIComponent(searchText(query))}&inactive=1`);
  return Array.isArray(data) ? data.filter((c) => c.allocation_status) : [];
}

export const lookupNik = (scheduleId: string, nik: string) =>
  apiRequest<DataResponse<CandidateLookup>>(`/api/v1/distribution/candidate-lookup?schedule_id=${encodeURIComponent(scheduleId)}&nik=${encodeURIComponent(nik)}`).then((r) => r.data);

export const previewMove = (slot: DistributionSlot) =>
  apiRequest<DataResponse<MovePreview>>(`/api/v1/distribution/slots/${slot.slot_number}/move-recipient?schedule_id=${encodeURIComponent(slot.schedule_id)}`).then((r) => r.data);

export const messageOf = (error: unknown, fallback: string) => error instanceof ApiError ? error.message : fallback;

// ── What is typed ───────────────────────────────────────────────────────

/** A phone number the server takes: none, or 08 and 8 to 11 digits more. The lists hold fillers such as 99. */
export const phoneOk = (value: string | undefined) => !value?.trim() || /^(08|628)\d{8,11}$/.test(value.replace(/\D/g, ''));

/** Digits only, +62 as 0, no longer than a mobile number. */
export function normalizePhoneInput(value: string): string {
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('628')) digits = `0${digits.slice(2)}`;
  return digits.slice(0, 13);
}

export const plain = (value: string) => value.trim().replace(/\s+/g, ' ').toUpperCase();

/** No address, or only the name of the village in its place. */
export function addressMissing(address: string | undefined, village: string | undefined): boolean {
  const bare = (value: string | undefined) => (value ?? '').toUpperCase().replace(/\b(DESA|DS|KELURAHAN|KEL)\b/g, '').replace(/[^A-Z0-9]/g, '');
  return bare(address) === '' || bare(address) === bare(village);
}

/** The corrected identity is another person's, not a mistyped one. */
export function otherPerson(before: { full_name: string; nik: string }, name: string, nik: string): boolean {
  const words = (value: string) => value.toUpperCase().replace(/[^A-Z ]/g, '').split(' ').filter((w) => w.length > 2);
  const a = words(before.full_name), b = words(name);
  if (!a.length || !b.length) return false;
  const allowed = Math.ceil(a.join('').length / 3);
  const near = a.some((w) => b.includes(w)) || editDistance(a.join(''), b.join(''), allowed) <= allowed;
  return !near && (before.nik.length !== 16 || nikDistance(before.nik, nik) > 2);
}

export const longDate = (day: string | null | undefined) => day ? new Date(`${day.slice(0, 10)}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }) : '';

export const formatNik = (nik: string | undefined) => (nik ?? '').replace(/(\d{4})(?=\d)/g, '$1 ');

// ── Who the KTP is of ───────────────────────────────────────────────────

/** found: who has the very NIK of the photo; certain: their name is on it too. */
export type KtpMatches = { found?: CandidateMatch; certain: boolean; /** The number the person already has. */ linkedTo?: number };

/** A name as far as a photo can tell: a letter in four may be misread. */
export function nameFits(read: string, name: string): boolean {
  const a = read.toUpperCase().replace(/[^A-Z]/g, ''), b = name.toUpperCase().replace(/[^A-Z]/g, '');
  if (a.length < 3 || b.length < 3) return false;
  const allowed = Math.floor(Math.max(a.length, b.length) / 4);
  return editDistance(a, b, allowed) <= allowed;
}

/** Says something only when it is sure: one card, its NIK exactly someone's of the list. Else the officer searches. */
export async function matchKtp(scheduleId: string, texts: KtpText[]): Promise<KtpMatches> {
  const [ktp] = texts;
  if (texts.length !== 1 || ktp.nik.length !== 16) return { certain: false };
  const found = (await searchPeople(scheduleId, ktp.nik)).find((c) => c.nik === ktp.nik);
  if (found) return { found, certain: nameFits(ktp.name, found.full_name) };
  const taken = await lookupNik(scheduleId, ktp.nik);
  return { certain: false, linkedTo: taken.distribution_number && nameFits(ktp.name, taken.full_name ?? '') ? taken.distribution_number : undefined };
}

// ── Documents ───────────────────────────────────────────────────────────

/** Photos that tell who the recipient is: they stand with the identity. */
export const identityCodes = ['recipient_id_card', 'profession_certificate', 'power_of_attorney', 'substitute_certificate', 'name_difference_certificate'];
const documentOrder = [...identityCodes, 'farmer_card_or_certificate'];
export const shortLabels: Record<string, string> = { recipient_id_card: 'Foto KTP', profession_certificate: 'SK Profesi', power_of_attorney: 'Surat Kuasa', substitute_certificate: 'Suket Pengganti', name_difference_certificate: 'Suket Beda Nama' };

/** Said under the KTP photo when someone comes for the recipient. */
export const representedNote = 'Diwakilkan: satu foto berisi KTP penerima, KTP penerima kuasa, dan nomor urut.';

export const captured = (doc: SlotSummary) => (doc.files ?? []).length > 0 || Boolean(doc.queued);
export const hasKtp = (slot: DistributionSlot) => slot.documentation.some((d) => d.code === 'recipient_id_card');
export const docOf = (slot: DistributionSlot, code: string) => slot.documentation.find((d) => d.code === code);

/** Every document of POS Dokumen this recipient has to do with, in the official order. */
export function shownDocuments(slot: DistributionSlot): SlotSummary[] {
  // SK Profesi is not for a farmer. A template without the KTP has no confirmation: nothing is hidden.
  const docs = slot.documentation.filter((d) => d.stage === 'dokumen' && (d.code !== 'profession_certificate' || !hasKtp(slot) || d.required || captured(d)));
  const rank = (d: SlotSummary) => { const i = documentOrder.indexOf(d.code); return i < 0 ? documentOrder.length + docs.indexOf(d) : i; };
  return [...docs].sort((a, b) => rank(a) - rank(b));
}
export const identityDocuments = (slot: DistributionSlot) => hasKtp(slot) ? shownDocuments(slot).filter((d) => identityCodes.includes(d.code)) : [];
export const documentsOf = (slot: DistributionSlot) => shownDocuments(slot).filter((d) => !hasKtp(slot) || !identityCodes.includes(d.code));

/** Why a letter is needed; null when it no longer is. */
export function letterReason(slot: DistributionSlot, code: string): string | null {
  const c = slot.confirmation;
  if (code === 'recipient_id_card') return 'Belum difoto';
  if (code === 'profession_certificate' && c?.ktp_farmer === false) return 'Karena: Bukan petani';
  if (code === 'power_of_attorney' && c?.represented) return 'Karena: Diwakilkan';
  if (code === 'substitute_certificate' && c?.substitute) return 'Karena: Pengganti';
  if (code === 'name_difference_certificate' && c?.name_differs) return 'Karena: Nama beda';
  return null;
}
/** The letters the answers ask for, and a KTP that was not photographed yet; withKtp: also once it is, to look at it again. */
export const lettersOf = (slot: DistributionSlot, withKtp = false) => identityDocuments(slot).filter((d) => d.code === 'recipient_id_card' ? withKtp || !captured(d) : letterReason(slot, d.code) !== null || captured(d));
export const lettersMissing = (slot: DistributionSlot) => lettersOf(slot).some((d) => !captured(d) && letterReason(slot, d.code) !== null);

// ── What is missing ─────────────────────────────────────────────────────

export const ktpAnswered = (slot: DistributionSlot) => !hasKtp(slot) || typeof slot.confirmation?.ktp_farmer === 'boolean';
export const signed = (slot: DistributionSlot) => Boolean(slot.recipient_signed_at);

export const missingForSignature = (slot: DistributionSlot): string[] => [
  addressMissing(slot.address, slot.village) ? 'alamat' : '',
  ktpAnswered(slot) ? '' : 'pekerjaan di KTP',
  slot.confirmation?.name_differs && !slot.confirmation.ktp_name ? 'nama di KTP' : '',
].filter(Boolean);

/** What the recipient's part still lacks, in words. */
export const missingIdentity = (slot: DistributionSlot): string[] => [
  slot.address?.trim() ? '' : 'alamat',
  slot.sector_identifier?.trim() ? '' : 'kartu tani',
  slot.phone_number?.trim() && phoneOk(slot.phone_number) ? '' : 'telepon',
  ktpAnswered(slot) ? '' : 'pekerjaan',
  signed(slot) ? '' : 'tanda tangan',
  ...identityDocuments(slot).filter((d) => d.required && !captured(d)).map((d) => shortLabels[d.code] ?? d.label),
].filter(Boolean);

export const hasEquipment = (slot: DistributionSlot) => Boolean(slot.machine_option_code && slot.converter_option_code && slot.hose_option_code);

/** Photos are there, but nobody knows whose. */
export const waitsForLink = (slot: DistributionSlot) => slot.status === 'open' && slot.documentation.some((d) => d.stage !== 'mesin' && captured(d));

const requiredFiles = (slot: DistributionSlot) => slot.documentation.filter((d) => d.required).flatMap((d) => (d.files ?? []).filter((f) => f.status === 'accepted' || f.status === undefined));
export const movingMedia = (slot: DistributionSlot) => requiredFiles(slot).some((f) => f.storage_state === 'staging' || f.storage_state === 'moving');
export const failedMove = (slot: DistributionSlot) => requiredFiles(slot).some((f) => f.storage_state === 'move_failed');
export const photosComplete = (slot: DistributionSlot) => slot.documentation.filter((d) => d.required).every((d) => d.status === 'complete');

/** What has to be true before the handover is completed, in the order of the app. */
export const handoverChecks = (slot: DistributionSlot): [string, boolean][] => [
  ['Penerima terhubung', slot.status !== 'open'],
  ['Tanggal distribusi diatur', Boolean(slot.distribution_date)],
  ['Titik serah diisi', Boolean(slot.handover_location_id)],
  ['Data peralatan dipilih (mesin, konkit, selang)', hasEquipment(slot)],
  ['Semua foto wajib lengkap', photosComplete(slot)],
  ...(hasKtp(slot) ? [['Konfirmasi KTP: petani atau bukan', ktpAnswered(slot)] as [string, boolean]] : []),
  ['Tanda tangan penerima', signed(slot)],
  ['Foto tersimpan di folder final', !movingMedia(slot) && !failedMove(slot)],
];
export const readyToComplete = (slot: DistributionSlot) => slot.status === 'linked' && handoverChecks(slot).every(([, ok]) => ok);

export type NextStep = { label: string; /** The sections that hold it: the first on screen is scrolled to. */ targets: string[]; link?: boolean; identity?: boolean; complete?: boolean; waiting?: boolean };
type Pos = 'mesin' | 'dokumen' | 'penyerahan';

/** What is left, in the order of work, of the POS the account works at. */
export function nextSteps(slot: DistributionSlot, can: (pos: Pos) => boolean): NextStep[] {
  if (slot.status === 'completed' || slot.status === 'cancelled') return [];
  const open = slot.status === 'open';
  const photos = (pos: Pos): NextStep[] => slot.documentation.filter((d) => d.stage === pos && d.required && !captured(d)).map((d) => ({ label: d.label, targets: [`doc-${d.code}`, `pos-${pos}`] }));
  const ktp = docOf(slot, 'recipient_id_card');
  const steps: NextStep[] = [
    ...(can('mesin') ? photos('mesin') : []),
    ...(can('dokumen') ? ([
      open && ktp && !captured(ktp) ? { label: 'Foto KTP penerima', targets: ['doc-recipient_id_card', 'slot-recipient'] } : null,
      open ? { label: 'Hubungkan penerima', targets: ['slot-recipient'], link: true } : null,
      !open && !ktpAnswered(slot) ? { label: 'Pilih petani atau bukan petani', targets: ['slot-recipient'], identity: true } : null,
      slot.distribution_date ? null : { label: 'Tanggal distribusi', targets: ['slot-date'] },
      slot.handover_location_id ? null : { label: 'Titik serah', targets: ['slot-handover'] },
      hasEquipment(slot) ? null : { label: 'Data peralatan', targets: ['slot-equipment'] },
      !open && !signed(slot) ? { label: 'Tanda tangan penerima', targets: ['slot-signature'], identity: true } : null,
      ...[true, false].flatMap((identity) => slot.documentation
        .filter((d) => d.stage === 'dokumen' && d.required && !captured(d) && identityCodes.includes(d.code) === identity && !(open && d.code === 'recipient_id_card'))
        .map((d) => ({ label: d.label, targets: [`doc-${d.code}`, 'slot-documents'] }))),
    ] as (NextStep | null)[]).filter((s) => s !== null) : []),
    ...(can('penyerahan') ? photos('penyerahan') : []),
  ];
  if (steps.length) return steps;
  if (readyToComplete(slot)) return [can('penyerahan') ? { label: 'Selesaikan distribusi', targets: ['slot-complete'], complete: true } : { label: 'Bagian Anda lengkap. Menunggu POS Penyerahan.', targets: [], waiting: true }];
  if (failedMove(slot)) return [{ label: 'Pemindahan foto gagal, coba lagi', targets: ['slot-moves', 'pos-dokumen'] }];
  if (!open && movingMedia(slot)) return [{ label: 'Foto sedang dipindahkan. Tunggu sebentar.', targets: [], waiting: true }];
  return [{ label: open ? 'Bagian Anda lengkap. Menunggu POS Dokumen menghubungkan penerima.' : 'Bagian Anda lengkap. Menunggu POS lain.', targets: [], waiting: true }];
}

export type Todo = { label: string; targets: string[]; optional?: boolean; stepper?: boolean };

/** Still to do at a number, one chip each. */
export function todosOf(slot: DistributionSlot): Todo[] {
  if (slot.status === 'completed' || slot.status === 'cancelled') return [];
  const open = slot.status === 'open';
  return [
    open ? { label: 'Hubungkan penerima', targets: ['slot-recipient'] } : null,
    slot.distribution_date ? null : { label: 'Tanggal distribusi', targets: ['slot-date'] },
    slot.handover_location_id ? null : { label: 'Titik serah', targets: ['slot-handover'] },
    hasEquipment(slot) ? null : { label: 'Data peralatan', targets: ['slot-equipment'] },
    ...(['mesin', 'dokumen', 'penyerahan'] as const).map((stage) => {
      const missing = slot.documentation.filter((d) => d.stage === stage && d.required && !captured(d));
      return missing.length ? { label: `Foto ${stage[0].toUpperCase()}${stage.slice(1)} (${missing.length})`, targets: [`doc-${missing[0].code}`, `pos-${stage}`] } : null;
    }),
    slot.machine_serial_number && slot.converter_serial_number ? null : { label: 'Serial dari box', targets: ['slot-serials', 'pos-mesin'], optional: true },
    !open && !signed(slot) ? { label: 'Tanda tangan penerima', targets: ['slot-signature'] } : null,
  ].filter((t) => t !== null);
}

// ── Moving a number to the right person ─────────────────────────────────

/** What was answered at a number, in words. */
export const answersOf = (slot: DistributionSlot) => [
  slot.confirmation?.represented ? 'Diwakilkan' : '',
  typeof slot.confirmation?.ktp_farmer === 'boolean' ? (slot.confirmation.ktp_farmer ? 'Petani' : 'Bukan petani') : '',
].filter(Boolean);

export const moveAddress = (p: MovePreview) => [p.address, p.village, p.district].filter(Boolean).join(', ');

/** Without the data they came with it is not known whose the contact data is: left to the officer. */
export const keptAtFirst = (p: MovePreview) => [
  p.known && moveAddress(p) ? 'address' : '', p.known && p.phone_number ? 'phone_number' : '', p.known && p.sector_identifier ? 'sector_identifier' : '',
  'answers', p.signed ? 'signature' : '',
].filter(Boolean);

export const nothingToMove = (slot: DistributionSlot, p: MovePreview) => p.known && !moveAddress(p) && !p.phone_number && !p.sector_identifier && !p.signed && !answersOf(slot).length;

// ── Data changed after the signature ────────────────────────────────────

const signedKey = (slot: DistributionSlot) => `konkit.signed.${slot.schedule_id}.${slot.slot_number}`;

/** What the signature stands under on the BA, as a checksum: no personal data is kept. */
export function signedPrint(slot: DistributionSlot): string {
  const text = [slot.full_name, slot.nik, slot.address, slot.village, slot.district].map((v) => plain(v ?? '')).join('|');
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16);
}
export function keepSigned(slot: DistributionSlot) {
  try { window.localStorage.setItem(signedKey(slot), signedPrint(slot)); } catch { /* Only a help. */ }
}
/** Name, NIK or address changed after the recipient signed on this browser. */
export function changedSinceSigned(slot: DistributionSlot): boolean {
  try {
    const kept = window.localStorage.getItem(signedKey(slot));
    return signed(slot) && kept !== null && kept !== signedPrint(slot);
  } catch { return false; }
}

/** Where the stepper opens: the first step that is left. */
export function firstStep(slot: DistributionSlot): number {
  if (slot.status === 'open') return 0;
  if (missingForSignature(slot).length) return 1;
  return lettersMissing(slot) && !signed(slot) ? 2 : 3;
}

export const isSubstitute = (slot: DistributionSlot) => presenceOf(slot.confirmation) === 'substitute';
