/** A number to practise with: in memory only, nothing of it reaches the server. */
import type { CandidateMatch, DistributionSlot, MediaFile, SlotSummary } from '@/features/distribution/types';
import { apply, type Action, type Body } from './changes';

export const PRACTICE = 'latihan';
const doc = (stage: SlotSummary['stage'], code: string, label: string, required = true): SlotSummary => ({ id: `latihan-${code}`, code, label, stage, status: 'missing', required, min_files: required ? 1 : 0, max_files: 1, media_kind: 'image', input_source: 'both', files: [] });
const people: CandidateMatch[] = [
  ['latihan-1', 'SITI CONTOH', '9900000101800001', 'DUSUN KRAJAN RT 1 RW 2'], ['latihan-2', 'BUDI CONTOH', '9900000202750002', 'DUSUN SAWAH RT 3 RW 1'], ['latihan-3', 'RINA CONTOH', '9900004303900003', ''],
].map(([allocation_id, full_name, nik, address]) => ({ allocation_id, full_name, nik, address, village: 'DESA CONTOH', district: 'KECAMATAN CONTOH', phone_number: '', sector_identifier: 'KT001', sector_identifier_type: 'farmer_card', program_type: 'farmer' }));

let slot: DistributionSlot | null = null;
export function startPractice(): DistributionSlot {
  slot = {
    id: PRACTICE, schedule_id: PRACTICE, slot_number: 999, status: 'open', distribution_date: null, needs_recompletion: false, created_at: '', updated_at: '',
    documentation: [
      doc('mesin', 'new_machine_with_number', 'Foto Mesin Baru dan Nomor Urut'), doc('mesin', 'new_machine_serial_with_number', 'Foto Nomor Seri Mesin Baru dan Nomor Urut'),
      doc('dokumen', 'recipient_id_card', 'Foto KTP dan Nomor Urut'), doc('dokumen', 'profession_certificate', 'Foto SK Profesi dan Nomor Urut', false), doc('dokumen', 'family_card', 'Foto KK dan Nomor Urut'),
      doc('penyerahan', 'recipient_with_package', 'Foto Penerima dengan Paket dan Nomor Urut'),
    ],
  };
  return slot;
}

/** Answers what the pages ask about the practice number; undefined when it is not about it. */
export function practise(url: URL, method: string, body: Body): { data: unknown } | { refused: string } | undefined {
  const schedule = url.searchParams.get('schedule_id') ?? body.schedule_id;
  if (schedule !== PRACTICE) return undefined;
  slot ??= startPractice();
  const query = (url.searchParams.get('nik_prefix') ?? '').toUpperCase();
  const fits = people.filter((p) => query && (/[A-Z]/.test(query) ? p.full_name.includes(query) : p.nik.startsWith(query)));
  if (url.pathname.endsWith('/candidate-suggestions')) return { data: url.searchParams.has('inactive') || url.searchParams.has('similar') ? [] : fits };
  if (url.pathname.endsWith('/candidate-lookup')) return { data: { state: people.some((p) => p.nik === url.searchParams.get('nik')) ? 'receivable' : 'not_registered' } };
  if (url.pathname.endsWith('/handover-locations')) return { data: [{ id: 'balai', name: 'Balai Desa Contoh' }] };
  if (url.pathname.endsWith('/slots/search')) return { data: slot };
  if (url.pathname === '/api/v1/recipients') return { data: { ...body, allocation_id: 'latihan-baru', sector_identifier_type: 'farmer_card' } };
  const action = /\/slots\/\d+\/([a-z-]+)$/.exec(url.pathname)?.[1];
  if (action === 'complete') slot = { ...slot, status: 'completed', distributed_at: new Date().toISOString() };
  else if (action === 'unlink-recipient') slot = { ...slot, status: 'open', full_name: undefined, nik: undefined, recipient_signed_at: undefined, local_signature: undefined, confirmation: undefined };
  else if (action && ['date', 'handover-location', 'equipment', 'equipment-serials', 'recipient', 'confirmation', 'link', 'signature'].includes(action)) slot = apply(slot, { action: action as Action, method, body, created: Date.now() });
  else if (method === 'GET') return { data: [] };
  else return { refused: 'Tidak tersedia di latihan.' };
  return { data: slot };
}

/** A photo of the practice number stays in the memory of this page. */
export function practisePhoto(code: string, file: File): MediaFile {
  const media: MediaFile = { id: crypto.randomUUID(), slot_id: `latihan-${code}`, original_filename: file.name, mime_type: file.type, byte_size: file.size, source: 'camera', status: 'accepted', content_url: URL.createObjectURL(file), storage_state: 'final', captured_at: new Date().toISOString() };
  if (slot) slot = { ...slot, documentation: slot.documentation.map((d) => d.code === code ? { ...d, status: 'complete', files: [media] } : d) };
  return media;
}
