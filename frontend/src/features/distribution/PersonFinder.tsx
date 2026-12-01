import { BadgeCheck, CheckCircle2, ChevronRight, Eye, LoaderCircle, Search, UserPlus, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { apiRequest } from '@/lib/api';
import { useCan } from '@/lib/permissions';
import { formatNik, inactivePeople, messageOf, searchPeople } from './identity';
import type { CandidateMatch } from './types';

const searchable = (value: string) => /[A-Za-z]/.test(value) ? value.trim().length >= 3 : value.trim().length >= 4;

/**
 * The one search for a person: a bar with its list right under it, the same
 * for a recipient and for the original of a substitute.
 */
export function PersonFinder({ scheduleId, label, onPick, suggestion, offered = () => true, restores = false, onTyped, newLabel, onNew, disabled }: {
  scheduleId: string; label: string; onPick: (person: CandidateMatch) => void;
  /** Shown while nothing is typed: whom the KTP photo belongs to. */
  suggestion?: { person: CandidateMatch; certain: boolean };
  /** False leaves a person out. */
  offered?: (person: CandidateMatch) => boolean;
  /** Also tells of those who were replaced or cancelled, to bring them back. */
  restores?: boolean;
  /** The officer searches by themselves. */
  onTyped?: () => void;
  /** Someone who is not in the list, with what was typed. */
  newLabel?: string; onNew?: (typed: string) => void;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState('');
  const mayRestore = useCan('recipients.manage');
  const [blocked, setBlocked] = useState<{ query: string; items: CandidateMatch[] }>({ query: '', items: [] });
  const [result, setResult] = useState<{ query: string; items: CandidateMatch[]; close: boolean; error?: unknown } | null>(null);
  const typed = query.trim();
  const searching = searchable(typed) && result?.query !== typed;
  useEffect(() => {
    if (!searchable(typed)) { setResult(null); return; }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const exact = await searchPeople(scheduleId, typed);
          const items = exact.length ? exact : await searchPeople(scheduleId, typed, true);
          if (!cancelled) setResult({ query: typed, items, close: !exact.length && items.length > 0 });
          const inactive = restores ? await inactivePeople(scheduleId, typed).catch(() => []) : [];
          if (!cancelled) setBlocked({ query: typed, items: inactive });
        } catch (error) {
          if (!cancelled) setResult({ query: typed, items: [], close: false, error });
        }
      })();
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [restores, scheduleId, typed]);

  const restore = async (person: CandidateMatch) => {
    try {
      await apiRequest(`/api/v1/recipients/${person.allocation_id}/restore`, { method: 'POST' });
      toast.success(`${person.full_name} dipulihkan dan bisa dihubungkan.`);
      onPick({ ...person, allocation_status: undefined });
    } catch (error) {
      toast.error(messageOf(error, 'Penerima belum dapat dipulihkan.'));
    }
  };

  const rows = typed === '' ? (suggestion && offered(suggestion.person) ? [suggestion.person] : []) : (result?.items ?? []).filter(offered);
  const heading = result?.error ? messageOf(result.error, 'Pencarian gagal. Coba lagi.')
    : typed === '' ? (rows.length ? 'Dari foto KTP' : '')
      : !searchable(typed) ? 'Minimal 4 digit NIK atau 3 huruf nama.'
        : searching ? '' : !rows.length ? 'Tidak ditemukan di daftar.' : result?.close ? 'Mungkin maksudnya. Cocokkan dengan KTP: NIK keluarga bisa sangat mirip.' : '';
  return <div className="overflow-hidden rounded-2xl border border-input bg-card shadow-[0_4px_14px_#173d2b14] focus-within:border-ring">
    <div className="flex items-center gap-2 px-4">
      <Search className="size-5 shrink-0 text-primary" aria-hidden="true" />
      <input type="search" value={query} disabled={disabled} maxLength={40} autoComplete="off" placeholder="Cari NIK atau nama" aria-label={label}
        className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden" onChange={(e) => { onTyped?.(); setQuery(/[A-Za-z]/.test(e.target.value) ? e.target.value.toUpperCase() : e.target.value); }} />
      {searching ? <LoaderCircle className="size-5 shrink-0 animate-spin text-muted-foreground" aria-label="Mencari" /> : query ? <button type="button" aria-label="Kosongkan pencarian" className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted" onClick={() => setQuery('')}><X className="size-5" aria-hidden="true" /></button> : null}
    </div>
    {heading ? <p role="status" className={cn('bg-background px-4 py-2 text-xs font-semibold text-muted-foreground', Boolean(result?.error) && 'text-destructive', result?.close && 'text-accent-foreground')}>{heading}</p> : null}
    {rows.length ? <ul aria-label="Hasil pencarian">{rows.map((candidate) => <li key={candidate.allocation_id} className="border-t">
      <button type="button" disabled={disabled} className="flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none" onClick={() => onPick(candidate)}>
        <span className="min-w-0 flex-1"><PersonText person={candidate} typed={typed} certain={typed === '' ? suggestion?.certain : undefined} /></span><ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button></li>)}</ul> : null}
    {blocked.query === typed && blocked.items.length ? <ul aria-label="Tidak bisa menerima">{blocked.items.map((person) => <li key={person.allocation_id} className="flex items-center gap-2 border-t px-4 py-3">
      <span className="min-w-0 flex-1"><PersonText person={person} typed={typed} /></span>
      {mayRestore ? <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => void restore(person)}>Pulihkan</Button> : <span className="max-w-32 text-right text-xs text-muted-foreground">Minta koordinator atau admin memulihkan.</span>}
    </li>)}</ul> : null}
    {newLabel && onNew ? <button type="button" disabled={disabled} className="flex w-full items-center gap-3 border-t px-4 py-3.5 text-left text-sm font-bold text-primary hover:bg-muted focus-visible:bg-muted focus-visible:outline-none" onClick={() => onNew(typed)}><UserPlus className="size-5" aria-hidden="true" />{newLabel}</button> : null}
  </div>;
}

/** certain tells of a person found by their photo: the name is theirs too, or is still to be compared. */
export function PersonText({ person, typed = '', certain }: { person: CandidateMatch; /** What was searched for. */ typed?: string; certain?: boolean }) {
  const [text, ok] = person.allocation_status ? [person.allocation_status === 'replaced' ? 'Sudah diganti' : 'Dibatalkan', false] : !person.nik ? ['NIK belum ada di data, isi dari KTP', false] : certain === undefined ? ['', false] : certain ? ['NIK dan nama sesuai KTP', true] : ['Cocokkan nama di KTP', false];
  // Only a NIK typed by hand is compared digit by digit, never one off a photo.
  const compare = /^\d{16}$/.test(typed) && person.nik.length === 16 && typed !== person.nik;
  return <span className="block">
    <span className="block font-extrabold">{person.full_name}</span>
    <span className="block text-sm tabular-nums">{!person.nik ? <b className="text-destructive">NIK belum ada</b> : compare ? [...person.nik].map((digit, i) => <span key={i}>{i && i % 4 === 0 ? ' ' : ''}{digit === typed[i] ? digit : <b className="text-destructive underline">{digit}</b>}</span>) : formatNik(person.nik)}</span>
    {person.village || person.district ? <span className="block text-xs text-muted-foreground">{[person.village, person.district].filter(Boolean).join(' · ')}</span> : null}
    {text ? <span className={cn('mt-0.5 flex items-center gap-1.5 text-xs font-bold', ok ? 'text-primary' : 'text-accent-foreground')}>{ok ? <BadgeCheck className="size-4 shrink-0" aria-hidden="true" /> : <Eye className="size-4 shrink-0" aria-hidden="true" />}{text}</span> : null}
  </span>;
}

/** The person that was picked, with the way to pick another one. */
export function PickedPerson({ label, children, onChange, disabled }: { label?: string; children: ReactNode; onChange?: () => void; disabled?: boolean }) {
  return <div className="flex items-center gap-3 rounded-2xl border-2 border-primary bg-secondary py-3 pr-2 pl-4">
    <CheckCircle2 className="size-5 shrink-0 text-primary" aria-hidden="true" />
    <div className="min-w-0 flex-1">{label ? <p className="text-xs text-muted-foreground">{label}</p> : null}{children}</div>
    {onChange ? <Button type="button" variant="ghost" size="sm" disabled={disabled} aria-label={label ? `Ganti ${label.toLowerCase()}` : 'Ganti'} onClick={onChange}>Ganti</Button> : null}
  </div>;
}

export function NamedPerson({ name, nik, note }: { name: string; nik?: string; note?: string }) {
  return <><p className="font-extrabold">{name}</p>{nik ? <p className="text-sm tabular-nums">{formatNik(nik)}</p> : null}{note ? <p className="text-xs text-primary">{note}</p> : null}</>;
}
