import type { ReactNode } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { answersOf, formatNik, moveAddress } from './identity';
import type { CandidateMatch, DistributionSlot, MovePreview } from './types';

/** The wrong person, the right one, and what was filled in, to be chosen. */
export function MoveReview({ slot, to, preview, cardLabel, keep, onKeep, disabled }: {
  slot: DistributionSlot; to: CandidateMatch; preview: MovePreview; cardLabel: string; keep: string[]; onKeep: (keep: string[]) => void; disabled?: boolean;
}) {
  const answers = answersOf(slot);
  const item = (key: string, title: string, value: string, below?: ReactNode) => <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5">
    <Checkbox className="mt-0.5" aria-label={title} checked={keep.includes(key)} disabled={disabled} onCheckedChange={(on) => onKeep(on === true ? [...keep, key] : keep.filter((k) => k !== key))} />
    <span className="min-w-0 flex-1"><span className="block text-sm text-muted-foreground">{title}</span>{value ? <span className="block font-semibold">{value}</span> : null}{below}</span>
  </label>;
  return <div className="space-y-3">
    <div><p className="text-sm text-muted-foreground">Dari: {slot.full_name}</p><p className="text-lg font-extrabold">Ke: {to.full_name}</p><p className="text-sm font-semibold tabular-nums">{formatNik(to.nik)}</p></div>
    <div role="group" aria-label="Isian yang ikut pindah"><p className="text-sm font-extrabold">Isian yang ikut pindah</p>
      {preview.known ? null : <p className="text-xs text-accent-foreground">Dihubungkan sebelum versi ini, jadi tidak diketahui mana yang diketik petugas. Centang hanya milik {to.full_name}.</p>}
      {moveAddress(preview) ? item('address', 'Alamat', moveAddress(preview)) : null}
      {preview.phone_number ? item('phone_number', 'Telepon', preview.phone_number) : null}
      {preview.sector_identifier ? item('sector_identifier', cardLabel, preview.sector_identifier) : null}
      {answers.length ? item('answers', 'Jawaban KTP', answers.join(' · ')) : null}
      {preview.signed ? item('signature', `Tanda tangan. Pastikan milik ${to.full_name}`, '', <img alt={`Tanda tangan ${slot.full_name ?? ''}`} className="mt-1 h-20 w-full rounded-lg border bg-white object-contain p-1" src={`/api/v1/distribution/slots/${slot.slot_number}/signature?schedule_id=${encodeURIComponent(slot.schedule_id)}&v=${encodeURIComponent(slot.recipient_signed_at ?? '')}`} />) : null}
    </div>
    <p className="text-sm text-muted-foreground">Foto, tanggal, titik serah, dan peralatan tetap. Nama dan NIK memakai data {to.full_name}. {slot.full_name} kembali ke daftar{preview.known ? ' dengan data aslinya' : ''}.</p>
    {slot.confirmation?.name_differs ? <p className="text-xs text-accent-foreground">Nama di KTP ditanya ulang setelah pindah.</p> : null}
  </div>;
}
