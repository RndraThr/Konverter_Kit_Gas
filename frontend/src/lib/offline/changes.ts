/**
 * What a change does to a number, and whether the server has something else by
 * now. Pure: used for what is shown before it is sent, and when it is sent.
 */
import type { CandidateMatch, Confirmation, DistributionSlot, SlotSummary } from '@/features/distribution/types';

export type Action = 'create' | 'date' | 'handover-location' | 'equipment' | 'equipment-serials' | 'recipient' | 'confirmation' | 'link' | 'signature';
export type Body = Record<string, unknown>;

/** One change made on this device that the server does not have yet. */
export type Op = {
  id: string; owner: string; schedule: string; number: number; action: Action; method: string; body: Body;
  /** The fields as they were when it was made, and whose number it was. */
  base: Record<string, unknown>; nik: string;
  /** Who is linked by it. */
  person?: CandidateMatch;
  created: number;
  status: 'queued' | 'conflict' | 'failed';
  message?: string;
  /** Sent even though the server has something else: asked and answered. */
  force?: boolean;
};

export const actionLabels: Record<Action, string> = {
  create: 'Nomor bagi baru', date: 'Tanggal distribusi', 'handover-location': 'Titik serah', equipment: 'Data peralatan', 'equipment-serials': 'Nomor seri',
  recipient: 'Data penerima', confirmation: 'Jawaban KTP', link: 'Hubungkan penerima', signature: 'Tanda tangan',
};

const text = (value: unknown) => value === null || value === undefined ? '' : String(value).trim().toUpperCase();
const day = (value: unknown) => text(value).slice(0, 10);
const place = (value: unknown) => text(value).replace(/[^A-Z0-9]+/g, ' ').trim();

/** The document that stands in until the server made it. */
export const localDocId = (schedule: string, number: number, code: string) => `local:${schedule}/${number}/${code}`;

const extras: [keyof Confirmation, string, string][] = [
  ['represented', 'power_of_attorney', 'Foto Surat Kuasa dan Nomor Urut'],
  ['name_differs', 'name_difference_certificate', 'Foto Suket Beda Nama dan Nomor Urut'],
  ['substitute', 'substitute_certificate', 'Foto Suket Pengganti dan Nomor Urut'],
];
const noAnswers: Confirmation = { ktp_farmer: null, ktp_occupation: '', ktp_name: '', registered_name: '', represented: null, representative_relation: '', representative_name: '', land_owner: '', land_owner_relation: '' };

/** The documents follow the answers, as on the server. */
function documentsFor(slot: DistributionSlot, c: Confirmation): SlotSummary[] {
  const ktp = slot.documentation.find((d) => d.code === 'recipient_id_card');
  let docs = slot.documentation.map((d) => d.code === 'profession_certificate' && typeof c.ktp_farmer === 'boolean' ? { ...d, required: !c.ktp_farmer, min_files: c.ktp_farmer ? d.min_files : Math.max(1, d.min_files ?? 0) } : d);
  if (!ktp) return docs;
  for (const [answer, code, label] of extras) {
    const there = docs.find((d) => d.code === code);
    if (c[answer] === true && !there) docs = [...docs, { ...ktp, id: localDocId(slot.schedule_id, slot.slot_number, code), code, label, status: 'missing', required: true, min_files: 1, max_files: 2, files: [] }];
    if (c[answer] === false && there && !there.files?.length && !there.queued) docs = docs.filter((d) => d !== there);
  }
  return docs;
}

/** The number as it is once the change is made. */
export function apply(slot: DistributionSlot, op: Pick<Op, 'action' | 'method' | 'body' | 'person' | 'created'>): DistributionSlot {
  const b = op.body as Record<string, string>;
  switch (op.action) {
    case 'create': return slot;
    case 'date': return { ...slot, distribution_date: b.distribution_date || null };
    case 'handover-location': return { ...slot, handover_location_id: b.handover_location_id || 'local', handover_location_name: b.handover_location_name };
    case 'equipment': case 'equipment-serials': return { ...slot, ...op.body };
    case 'recipient': {
      const kept = Object.fromEntries(Object.entries(op.body).filter(([, value]) => value !== '' && value !== undefined));
      return { ...slot, ...kept };
    }
    case 'confirmation': {
      const before = { ...noAnswers, ...slot.confirmation };
      const c: Confirmation = { ...before, ...(op.body as Partial<Confirmation>) };
      let fullName = slot.full_name;
      if (c.name_differs && c.ktp_name) {
        c.registered_name = before.registered_name || slot.full_name || '';
        fullName = c.ktp_name;
      } else if (before.name_differs && before.registered_name) {
        fullName = before.registered_name;
        if (!c.name_differs) c.registered_name = '';
      }
      const next = { ...slot, full_name: fullName, confirmation: c };
      return { ...next, documentation: documentsFor(next, c) };
    }
    case 'link': return {
      ...slot, status: 'linked', allocation_id: b.allocation_id, full_name: b.full_name || op.person?.full_name, nik: b.nik,
      address: b.address || op.person?.address, village: b.village || op.person?.village, district: b.district || op.person?.district,
      phone_number: b.phone_number || op.person?.phone_number, sector_identifier: b.sector_identifier || op.person?.sector_identifier,
    };
    case 'signature': return op.method === 'DELETE' ? { ...slot, recipient_signed_at: undefined, local_signature: undefined }
      : { ...slot, recipient_signed_at: new Date(op.created).toISOString(), local_signature: `data:image/png;base64,${b.image_png}` };
  }
}

/** The fields a change is about, as they stand in a number. */
export function fieldsOf(slot: DistributionSlot, action: Action, body: Body): Record<string, unknown> {
  switch (action) {
    case 'create': return {};
    case 'date': return { distribution_date: day(slot.distribution_date) };
    case 'handover-location': return { handover_location_name: place(slot.handover_location_name) };
    case 'equipment': case 'equipment-serials': case 'recipient': return Object.fromEntries(Object.keys(body).map((key) => [key, text(slot[key as keyof DistributionSlot])]));
    case 'confirmation': return Object.fromEntries(Object.keys(body).map((key) => [key, text(slot.confirmation?.[key as keyof Confirmation])]));
    case 'link': return { nik: text(slot.nik) };
    case 'signature': return { recipient_signed_at: text(slot.recipient_signed_at) };
  }
}

/** done: the server has it already. clear: it may be sent. Else why it must be asked about. */
export function compare(server: DistributionSlot, op: Op): 'done' | 'clear' | string {
  if (op.action === 'create') return 'done';
  if (server.status === 'completed') return 'Distribusi nomor bagi ini sudah selesai di server.';
  if (op.action === 'link') return server.status === 'open' ? 'clear' : server.nik === op.body.nik ? 'done' : `Nomor bagi ini sudah dihubungkan ke ${server.full_name ?? 'penerima lain'}.`;
  if (op.nik && server.nik !== op.nik && op.body.nik !== server.nik) return `Penerima nomor bagi ini sekarang ${server.full_name ?? 'belum ada'}.`;
  const now = fieldsOf(server, op.action, op.body);
  if (op.action === 'signature') return now.recipient_signed_at === op.base.recipient_signed_at ? 'clear' : op.method === 'DELETE' && !server.recipient_signed_at ? 'done' : 'Tanda tangan sudah diambil dari perangkat lain.';
  const wanted = fieldsOf(apply(server, op), op.action, op.body);
  const keys = Object.keys(now);
  if (keys.every((key) => now[key] === wanted[key])) return 'done';
  // Only what differs from both is somebody else's work.
  return keys.every((key) => now[key] === op.base[key] || now[key] === wanted[key]) ? 'clear' : `${actionLabels[op.action]} sudah diubah dari perangkat lain.`;
}

/** Two changes of the same kind in a row are one. */
export function merged(before: Op, after: Op): Op | null {
  const same = before.action === after.action && before.method === after.method && before.status === 'queued' && !['create', 'link'].includes(after.action) && before.nik === after.nik;
  return same ? { ...before, body: { ...before.body, ...after.body }, base: { ...after.base, ...before.base }, created: before.created } : null;
}

/** A number made here: the documents of another number of the schedule, empty. */
export function blankSlot(schedule: string, number: number, sample: DistributionSlot): DistributionSlot {
  const special = extras.map(([, code]) => code);
  return {
    id: `local:${schedule}/${number}`, schedule_id: schedule, slot_number: number, status: 'open', distribution_date: null, needs_recompletion: false, created_at: '', updated_at: '',
    documentation: sample.documentation.filter((d) => !special.includes(d.code)).map((d) => ({ ...d, id: localDocId(schedule, number, d.code), status: 'missing', files: [], queued: undefined })),
  };
}
