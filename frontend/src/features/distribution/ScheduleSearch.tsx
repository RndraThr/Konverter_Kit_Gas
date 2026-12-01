import { useRef } from 'react';
import { MapPin, Search } from 'lucide-react';
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from '@/components/ui/combobox';

export type ScheduleChoice = { id: string; code: string; regency: string; name: string };

/** The schedule's name without the regency it repeats. */
export const shortName = ({ regency, name }: Pick<ScheduleChoice, 'regency' | 'name'>) => {
  const rest = name.toUpperCase().startsWith(regency.toUpperCase()) ? name.slice(regency.length).replace(/^[\s\-/·]+/, '') : name;
  return rest || name;
};

/** One field to find the schedule with: by regency, its code or its name. */
export function ScheduleSearch({ schedules, value, onChange }: { schedules: ScheduleChoice[]; value: string; onChange: (id: string) => void }) {
  const field = useRef<HTMLDivElement>(null);
  const items = schedules.map((s) => ({ ...s, value: s.id, label: `${s.regency} · ${shortName(s)}` }));
  const selected = items.find((item) => item.id === value) ?? null;
  return <Combobox items={items} value={selected} isItemEqualToValue={(a: { id: string }, b: { id: string }) => a.id === b.id} autoHighlight
    filter={(item: ScheduleChoice, query: string) => `${item.code} ${item.regency} ${item.name}`.toLowerCase().includes(query.trim().toLowerCase())}
    onValueChange={(item: ScheduleChoice | null) => { if (item) onChange(item.id); }}>
    <div ref={field} className="group/search relative">
      {selected ? <MapPin aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 z-10 size-[18px] -translate-y-1/2 text-primary transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] group-focus-within/search:-translate-y-[60%] group-focus-within/search:scale-110" />
        : <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 z-10 size-[18px] -translate-y-1/2 text-muted-foreground transition-transform duration-300 group-focus-within/search:scale-110" />}
      <ComboboxInput aria-label="Jadwal distribusi" placeholder="Cari kabupaten, kode, atau jadwal" onFocus={(event) => event.currentTarget.select()}
        className="konkit-search w-full rounded-full border-transparent bg-card pr-1.5 pl-9 shadow-[0_1px_2px_#173d2b14,0_0_0_1px_var(--border)] transition-shadow duration-300 group-hover/search:shadow-[0_6px_18px_-8px_#173d2b40,0_0_0_1px_var(--input)] has-[[data-slot=input-group-control]:focus-visible]:border-transparent has-[[data-slot=input-group-control]:focus-visible]:shadow-[0_10px_28px_-12px_#173d2b59,0_0_0_1.5px_var(--primary)] has-[[data-slot=input-group-control]:focus-visible]:ring-0" />
    </div>
    <ComboboxContent anchor={field} className="rounded-2xl p-1 shadow-[0_24px_48px_-20px_#173d2b59]">
      <ComboboxEmpty>Jadwal tidak ditemukan.</ComboboxEmpty>
      <ComboboxList>{(item: ScheduleChoice & { label: string }) => <ComboboxItem key={item.id} value={item} aria-label={`${item.regency} / ${item.name}`} className="group/item gap-3 rounded-xl py-2 pr-9">
        <span className="grid h-9 w-11 shrink-0 place-items-center rounded-lg bg-secondary text-[11px] font-extrabold text-secondary-foreground transition-colors duration-200 group-data-highlighted/item:bg-primary group-data-highlighted/item:text-primary-foreground!">{item.code}</span>
        <span className="min-w-0 flex-1 transition-transform duration-200 group-data-highlighted/item:translate-x-0.5"><span className="block truncate font-semibold">{item.regency}</span><span className="block truncate text-xs text-muted-foreground">{shortName(item)}</span></span>
      </ComboboxItem>}</ComboboxList>
    </ComboboxContent>
  </Combobox>;
}
