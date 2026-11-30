import { useMutation } from '@tanstack/react-query';
import { UserSearch } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiRequest, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { CandidateMatch, Confirmation, DataResponse, DistributionSlot } from './types';

/** Quick reasons for a substitute. */
export const substituteReasons = ['Meninggal', 'Sakit / lanjut usia', 'Pindah', 'Mengundurkan diri', 'Tidak memenuhi syarat'];

/** Who comes to receive the package; asked when the recipient is picked. */
export type Presence = 'self' | 'represented' | 'substitute';
const presenceLabels: Record<Presence, string> = { self: 'Sendiri', represented: 'Diwakilkan', substitute: 'Pengganti' };
export const presenceOf = (c?: Confirmation): Presence | null => c?.substitute ? 'substitute' : c?.represented ? 'represented' : c?.represented === false && c.substitute === false ? 'self' : null;

/** Answers one moment's questions; the others stay as they are. */
export const saveConfirmation = (slot: DistributionSlot, answers: Partial<Confirmation>) =>
  apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${slot.slot_number}/confirmation?schedule_id=${encodeURIComponent(slot.schedule_id)}`, { method: 'PUT', body: JSON.stringify(answers) }).then((r) => r.data);

const presenceOptions = (Object.keys(presenceLabels) as Presence[]).map((value) => ({ value, label: presenceLabels[value] }));

/** Choices in one row; none is picked until the officer does. */
export function OneRowChoice<T extends string>({ label, options, value, onPick, disabled }: { label: string; options: { value: T; label: string }[]; value: T | null; onPick: (value: T) => void; disabled?: boolean }) {
  return <div className="grid auto-cols-fr grid-flow-col overflow-hidden rounded-lg border" role="group" aria-label={label}>{options.map((option) => <button key={option.value} type="button" disabled={disabled} aria-pressed={value === option.value}
    className={cn('min-h-9 truncate border-r px-1 text-sm transition-colors last:border-r-0', value === option.value ? 'bg-primary text-primary-foreground' : 'bg-background hover:bg-muted')} onClick={() => onPick(option.value)}>{option.label}</button>)}</div>;
}

export function PresenceChips({ value, onPick, disabled }: { value: Presence | null; onPick: (value: Presence) => void; disabled?: boolean }) {
  return <div className="space-y-1.5">
    <p className="text-sm font-medium">Siapa yang hadir?</p>
    <OneRowChoice label="Siapa yang hadir" options={presenceOptions} value={value} onPick={onPick} disabled={disabled} />
  </div>;
}

/** Said under the KTP photo when someone comes for the recipient. */
export const representedNote = 'Diwakilkan: satu foto berisi KTP penerima, KTP penerima kuasa, dan nomor urut.';

/** Photographed in the recipient section, from top to bottom: the KTP, then the letter. */
export const recipientSlotCodes = ['recipient_id_card', 'power_of_attorney', 'substitute_certificate'];

/** Who came, of a linked recipient: the answer with "Ubah", or the question while it was not asked yet. */
export function PresenceSection({ slot, editable, onSaved, onReplace, onNoted, children }: {
  slot: DistributionSlot; editable: boolean; onSaved: (slot: DistributionSlot) => void;
  /** The recipient in the slot is the original: the substitute's data comes next. */
  onReplace: () => void;
  /** The recipient in the slot is the substitute already: only noted. */
  onNoted: () => void;
  /** The slot of the answer. */
  children?: ReactNode;
}) {
  const c = slot.confirmation;
  const value = presenceOf(c);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const save = useMutation({ mutationFn: (answers: Partial<Confirmation>) => saveConfirmation(slot, answers), onSuccess: onSaved });
  const pick = (next: Presence) => {
    setAsking(next === 'substitute' && value !== 'substitute');
    if (next === 'substitute') return;
    setOpen(false);
    save.mutate({ represented: next === 'represented', substitute: false });
  };
  return <div className={cn('space-y-2 rounded-lg border p-3', !value && 'border-amber-300 bg-amber-50 dark:bg-amber-950/20')} role="group" aria-label="Kehadiran penerima">
    {editable && (open || !value) ? <>
      <PresenceChips value={asking ? 'substitute' : value} disabled={save.isPending} onPick={pick} />
      {asking ? <div className="space-y-1.5 text-sm">
        <p><b>{slot.full_name}</b> yang terpasang sekarang adalah:</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => { setAsking(false); setOpen(false); onReplace(); }}>Penerima asli</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => { setAsking(false); setOpen(false); onNoted(); }}>Penggantinya</Button>
        </div>
      </div> : null}
      {value ? <Button type="button" variant="ghost" size="sm" onClick={() => { setOpen(false); setAsking(false); }}>Selesai</Button> : null}
    </> : value ? <div className="flex items-center justify-between gap-2 text-sm">
      <p>Hadir: <b>{value ? presenceLabels[value] : ''}</b></p>
      {editable ? <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)}>Ubah kehadiran</Button> : null}
    </div> : null}
    {children}
    {save.isError ? <p role="alert" className="text-sm text-destructive">{save.error instanceof ApiError ? save.error.message : 'Belum tersimpan.'}</p> : null}
  </div>;
}

/** The recipient a substitute stands in for, found by NIK or name. */
export function OriginalPicker({ scheduleId, exclude, value, onPick }: { scheduleId: string; exclude?: string; value: CandidateMatch | null; onPick: (value: CandidateMatch | null) => void }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<CandidateMatch[] | null>(null);
  // Nobody by that name or NIK: a letter or digit may be wrong.
  const [similar, setSimilar] = useState(false);
  useEffect(() => {
    setFound(null);
    if (value || query.trim().length < 3) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void apiRequest<DataResponse<CandidateMatch[]>>(`/api/v1/distribution/candidate-suggestions?schedule_id=${encodeURIComponent(scheduleId)}&nik_prefix=${encodeURIComponent(query.trim())}`)
        .then(async ({ data }) => {
          let list = data.filter((item) => item.nik !== exclude);
          const none = list.length === 0;
          if (none) {
            const near = await apiRequest<DataResponse<CandidateMatch[]>>(`/api/v1/distribution/candidate-suggestions?schedule_id=${encodeURIComponent(scheduleId)}&nik_prefix=${encodeURIComponent(query.trim())}&similar=1`);
            list = (near.data ?? []).filter((item) => item.nik !== exclude);
          }
          if (!cancelled) { setSimilar(none); setFound(list); }
        })
        .catch(() => { if (!cancelled) setFound([]); });
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [exclude, query, scheduleId, value]);
  return <div className="space-y-2 rounded-lg border bg-muted/30 p-3" role="group" aria-label="Menggantikan siapa">
    <p className="text-sm font-medium">Menggantikan siapa?</p>
    {value ? <div className="flex items-center justify-between gap-2 text-sm"><p><b>{value.full_name}</b><span className="block text-xs text-muted-foreground">{value.nik}</span></p><Button type="button" variant="ghost" size="sm" onClick={() => onPick(null)}>Ganti</Button></div> : <>
      <Input value={query} maxLength={40} placeholder="Nama atau NIK penerima asli" aria-label="Nama atau NIK penerima asli" onChange={(e) => setQuery(e.target.value)} />
      {found?.length === 0 ? <p className="text-xs text-muted-foreground">Penerima asli tidak ditemukan di daftar.</p> : null}
      {similar && found?.length ? <p className="text-xs font-medium text-amber-700 dark:text-amber-300">Mungkin maksudnya (cocokkan dulu):</p> : null}
      <ul className="space-y-1">{found?.slice(0, 6).map((item) => <li key={item.allocation_id}><Button type="button" variant="outline" className="h-auto w-full justify-start py-1.5 text-left" onClick={() => onPick(item)}><UserSearch aria-hidden="true" /><span>{item.full_name}<span className="block text-xs text-muted-foreground">{item.nik}{item.village ? ` · ${item.village}` : ''}</span></span></Button></li>)}</ul>
    </>}
    <p className="text-xs text-muted-foreground">Pengganti memakai hak penerima asli, jadi kuota tidak bertambah. Pengganti hadir sendiri.</p>
  </div>;
}

