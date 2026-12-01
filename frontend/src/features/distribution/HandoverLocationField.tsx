import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, History, MapPin } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest } from '@/lib/api';
import type { DataResponse, DistributionSlot } from './types';

export type HandoverLocation = { id: string; name: string };

/** Comparison key of a place name: same as the server (textnorm.PlaceKey). */
export function placeKey(value: string | undefined) {
  return (value ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
}

/** Similarity 0..1 of two place keys (edit distance), for "maybe you meant". */
export function placeSimilarity(a: string, b: string) {
  if (a === b) return 1;
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return 1 - rows[a.length][b.length] / Math.max(a.length, b.length, 1);
}

/** The closest existing location to a typed new name, when close enough. */
export function similarLocation(name: string, locations: HandoverLocation[]) {
  const key = placeKey(name);
  if (key === '') return undefined;
  let best: HandoverLocation | undefined;
  let score = 0;
  for (const location of locations) {
    const value = placeSimilarity(key, placeKey(location.name));
    if (value > score) [best, score] = [location, value];
  }
  return score >= 0.75 && best && placeKey(best.name) !== key ? best : undefined;
}

const lastKey = (scheduleID: string) => `konkit.handover.last.${scheduleID}`;

/** The last location saved on this browser for the schedule (older copies kept only the name). */
export function readLast(scheduleID: string): { id?: string; name: string } | null {
  try {
    const raw = window.localStorage.getItem(lastKey(scheduleID)) ?? '';
    if (raw.startsWith('{')) {
      const value = JSON.parse(raw) as { id?: unknown; name?: unknown };
      return typeof value.name === 'string' && placeKey(value.name) !== '' ? { id: typeof value.id === 'string' ? value.id : undefined, name: value.name } : null;
    }
    return placeKey(raw) !== '' ? { name: raw } : null;
  } catch {
    return null;
  }
}

/** The last place was saved today: the next recipient is most likely there too. */
export function lastToday(scheduleID: string): { id?: string; name: string } | null {
  try {
    const raw = JSON.parse(window.localStorage.getItem(lastKey(scheduleID)) ?? '') as { day?: unknown };
    return raw.day === new Date().toLocaleDateString('sv-SE') ? readLast(scheduleID) : null;
  } catch {
    return null;
  }
}

export function rememberLast(scheduleID: string, location: { id?: string; name: string }) {
  try {
    window.localStorage.setItem(lastKey(scheduleID), JSON.stringify({ ...location, day: new Date().toLocaleDateString('sv-SE') }));
  } catch {
    // Only a convenience: the field still works without it.
  }
}

/**
 * Titik serah of a slot in POS Dokumen, beside the distribution date. The
 * list is shared by the whole regency; a new name creates a location, and a
 * name close to an existing one asks first. The last choice fills the next
 * slot of the same schedule in one click, like the phone.
 */
export function HandoverLocationField({ slot, editable, correctable = false, onSaved }: {
  slot: DistributionSlot;
  /** POS Dokumen before completion: choose or add a location. */
  editable: boolean;
  /** BA admin after completion: correct to an existing location of the list. */
  correctable?: boolean;
  onSaved: (slot: DistributionSlot) => void;
}) {
  const correcting = !editable && correctable && slot.status === 'completed';
  const inputID = useId();
  const listID = useId();
  const locations = useQuery({
    queryKey: ['distribution', 'handover-locations', slot.schedule_id],
    queryFn: () => apiRequest<DataResponse<HandoverLocation[]>>(`/api/v1/distribution/handover-locations?schedule_id=${encodeURIComponent(slot.schedule_id)}`),
  });
  const items = (Array.isArray(locations.data?.data) ? locations.data.data : []).filter((item) => typeof item.name === 'string');
  const [name, setName] = useState(slot.handover_location_name ?? '');
  const [listOpen, setListOpen] = useState(false);
  const [confirmedNew, setConfirmedNew] = useState(false);
  useEffect(() => {
    setName(slot.handover_location_name ?? '');
    setConfirmedNew(false);
  }, [slot.id, slot.handover_location_name]);

  // Everything while the saved name stands there, else what fits what is typed.
  const shown = items.filter((item) => placeKey(name) === placeKey(slot.handover_location_name) || placeKey(item.name).includes(placeKey(name)));
  const existing = items.find((item) => placeKey(item.name) === placeKey(name));
  // Typed in full, nothing is left to choose: the list would only cover the save button.
  const choices = existing && shown.length === 1 ? [] : shown;
  const similar = existing ? undefined : similarLocation(name, items);
  const save = useMutation({
    mutationFn: (choice: { id?: string; name: string }) => apiRequest<DataResponse<DistributionSlot>>(
      `/api/v1/distribution/slots/${slot.slot_number}/handover-location?schedule_id=${encodeURIComponent(slot.schedule_id)}`,
      { method: 'PATCH', body: JSON.stringify({ handover_location_id: choice.id ?? '', handover_location_name: choice.name }) },
    ),
    onSuccess: ({ data }) => {
      if (data.handover_location_name) rememberLast(slot.schedule_id, { id: data.handover_location_id ?? undefined, name: data.handover_location_name });
      void locations.refetch();
      onSaved(data);
    },
  });
  const correct = useMutation({
    mutationFn: (choice: HandoverLocation) => apiRequest(
      `/api/v1/bast/handover-locations/assign?schedule_id=${encodeURIComponent(slot.schedule_id)}`,
      { method: 'PUT', body: JSON.stringify({ slot_id: slot.id, location_id: choice.id }) },
    ).then(() => choice),
    onSuccess: (choice) => onSaved({ ...slot, handover_location_id: choice.id, handover_location_name: choice.name }),
  });
  const saved = Boolean(slot.handover_location_id) && placeKey(slot.handover_location_name ?? '') === placeKey(name);
  const submit = () => save.mutate(existing ? { id: existing.id, name: existing.name } : { name });
  // One click for the place of the previous slot, matched to the current list
  // so a renamed or merged place is saved by its id.
  const lastSaved = editable && !slot.handover_location_id ? readLast(slot.schedule_id) : null;
  const lastChoice = lastSaved && (items.find((item) => item.id === lastSaved.id) ?? items.find((item) => placeKey(item.name) === placeKey(lastSaved.name)) ?? (locations.isSuccess ? undefined : lastSaved));
  const failure = save.error ?? correct.error;

  return <section aria-label="Titik serah" className="space-y-3">
    <div className="flex flex-wrap items-end gap-2">
      <div className="relative grid min-w-52 flex-1 gap-2" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setListOpen(false); }} onKeyDown={(event) => { if (event.key === 'Escape' && listOpen) { event.stopPropagation(); setListOpen(false); } }}>
        <Label htmlFor={inputID}><MapPin className="size-4 text-primary" aria-hidden="true" />Lokasi penyerahan</Label>
        <Input id={inputID} role="combobox" aria-expanded={listOpen} aria-controls={listID} autoComplete="off" value={name} disabled={!editable && !correcting} placeholder="Cari atau ketik lokasi baru" onFocus={() => setListOpen(true)} onChange={(event) => { setName(event.target.value); setConfirmedNew(false); setListOpen(true); }} />
        {listOpen && choices.length ? <ul id={listID} role="listbox" aria-label="Titik serah kabupaten ini" className="absolute inset-x-0 top-full z-20 mt-1 max-h-60 overflow-y-auto overscroll-contain rounded-2xl border bg-popover p-1 shadow-[0_24px_48px_-20px_#173d2b59]">{choices.map((item) => <li key={item.id} role="option" aria-selected={item.id === slot.handover_location_id}>
          <button type="button" className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:outline-none" onClick={() => { setName(item.name); setListOpen(false); if (editable && item.id !== slot.handover_location_id) save.mutate({ id: item.id, name: item.name }); }}><MapPin className="size-4 shrink-0 text-primary" aria-hidden="true" /><span className="min-w-0 flex-1">{item.name}</span>{item.id === slot.handover_location_id ? <Check className="size-4 shrink-0 text-primary" aria-hidden="true" /> : null}</button></li>)}</ul> : null}
      </div>
      {editable && <Button type="button" variant="outline" className="h-10 max-sm:w-full" disabled={placeKey(name) === '' || saved || save.isPending || (Boolean(similar) && !confirmedNew)} onClick={submit}>{existing || saved ? 'Simpan titik serah' : 'Tambah & simpan titik serah'}</Button>}
      {correcting && <Button type="button" variant="outline" className="h-10 max-sm:w-full" disabled={!existing || saved || correct.isPending} onClick={() => existing && correct.mutate(existing)}>Koreksi titik serah</Button>}
    </div>
    {lastChoice && <div className="space-y-1">
      <Button type="button" variant="secondary" className="max-w-full" disabled={save.isPending} onClick={() => { setName(lastChoice.name); save.mutate({ id: lastChoice.id, name: lastChoice.name }); }}>
        <History aria-hidden="true" /><span className="truncate">Pakai: {lastChoice.name}</span>
      </Button>
      <p className="text-xs text-muted-foreground">Titik serah terakhir di perangkat ini. Pilih lain bila penyerahan di lokasi berbeda.</p>
    </div>}
    {correcting && <p className="text-xs text-muted-foreground">Distribusi sudah selesai: koreksi hanya ke titik serah yang ada di daftar. BA Serah Terima final akan ditandai perlu dibuat ulang.</p>}
    {editable && similar && !confirmedNew && <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300/60 bg-amber-50 p-2 text-sm text-amber-950 dark:bg-amber-950/20 dark:text-amber-100">
      <span>Mungkin maksudnya <strong>{similar.name}</strong>?</span>
      <Button type="button" size="sm" onClick={() => { setName(similar.name); save.mutate({ id: similar.id, name: similar.name }); }}>Pakai {similar.name}</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmedNew(true)}>Bukan, lokasi baru</Button>
    </div>}
    {!slot.handover_location_id && <p className="text-xs text-muted-foreground">Wajib diisi sebelum penyerahan diselesaikan. Daftar lokasi dipakai bersama semua petugas di kabupaten ini.</p>}
    {failure && <p className="text-sm text-destructive">{failure instanceof Error ? failure.message : 'Titik serah belum tersimpan.'}</p>}
  </section>;
}
