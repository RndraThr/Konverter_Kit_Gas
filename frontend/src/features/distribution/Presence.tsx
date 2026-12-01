import { cn } from '@/lib/utils';
import { apiRequest } from '@/lib/api';
import type { Confirmation, DataResponse, DistributionSlot } from './types';

/** Who comes to receive the package. */
export type Presence = 'self' | 'represented' | 'substitute';
export const presenceLabels: Record<Presence, string> = { self: 'Sendiri', represented: 'Diwakilkan', substitute: 'Pengganti' };
export const presenceOf = (c?: Confirmation): Presence | null => c?.substitute ? 'substitute' : c?.represented ? 'represented' : c?.represented === false && c.substitute === false ? 'self' : null;

/** Answers one moment's questions; the others stay as they are. */
export const saveConfirmation = (slot: DistributionSlot, answers: Partial<Confirmation>) =>
  apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${slot.slot_number}/confirmation?schedule_id=${encodeURIComponent(slot.schedule_id)}`, { method: 'PUT', body: JSON.stringify(answers) }).then((r) => r.data);

/** Choices in one row, whatever the width of the phone; none is picked until the officer does. */
export function OneRowChoice<T extends string>({ label, options, value, onPick, disabled }: { label: string; options: { value: T; label: string }[]; value: T | null; onPick: (value: T) => void; disabled?: boolean }) {
  return <div className="grid auto-cols-fr grid-flow-col overflow-hidden rounded-full border border-input bg-card" role="group" aria-label={label}>{options.map((option) => <button key={option.value} type="button" disabled={disabled} aria-pressed={value === option.value}
    className={cn('min-h-10 truncate border-r border-input px-2 text-sm font-semibold transition-colors last:border-r-0 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50 disabled:opacity-60', value === option.value ? 'bg-accent text-accent-foreground' : 'hover:bg-muted')} onClick={() => onPick(option.value)}>{option.label}</button>)}</div>;
}
