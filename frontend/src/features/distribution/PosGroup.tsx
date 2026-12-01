import { CheckCircle2, ChevronDown, Circle, CircleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { captured } from './identity';
import type { SlotSummary } from './types';

/** Grey: nothing yet. Gold: something is missing. Green: done. */
export type GroupState = 'empty' | 'partial' | 'done';
export const groupState = (done: boolean, some: boolean): GroupState => done ? 'done' : some ? 'partial' : 'empty';

/** The photos of a group: done once every required one is there. */
export function photoState(docs: SlotSummary[]): GroupState {
  const required = docs.filter((d) => d.required);
  return groupState(required.length ? required.every(captured) : docs.some(captured), docs.some(captured));
}
export function photoNote(docs: SlotSummary[]): string | undefined {
  const n = docs.filter((d) => d.required && !captured(d)).length;
  return n ? `kurang ${n} foto` : undefined;
}
export function progressOf(states: GroupState[]): string {
  const done = states.filter((s) => s === 'done').length;
  return done === states.length ? 'Semua bagian lengkap' : `${done} dari ${states.length} bagian`;
}

const looks = {
  done: { frame: 'border-[#4fad42]', bar: 'bg-[#4fad42]/10', ink: 'text-[#28733a]', Icon: CheckCircle2 },
  partial: { frame: 'border-[#c89b39]', bar: 'bg-[#c89b39]/10', ink: 'text-[#76591a]', Icon: CircleAlert },
  empty: { frame: 'border-input', bar: 'bg-muted/50', ink: 'text-muted-foreground', Icon: Circle },
} as const;

const reveal = 'konkit:reveal';

/**
 * One group of a POS card: a frame with its name, what is missing, and a tick
 * once it is done. Folded by hand only, unless folded from the start.
 */
export function PosGroup({ id, title, state, note, folded = false, children }: { id?: string; title: string; state: GroupState; note?: string; folded?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(!folded);
  const bodyId = useId();
  const frame = useRef<HTMLElement>(null);
  const wasFolded = useRef(folded);
  useEffect(() => {
    // Something has to be filled in again.
    if (wasFolded.current && !folded) setOpen(true);
    wasFolded.current = folded;
  }, [folded]);
  useEffect(() => {
    const node = frame.current;
    const show = () => setOpen(true);
    node?.addEventListener(reveal, show);
    return () => node?.removeEventListener(reveal, show);
  }, []);
  const { frame: border, bar, ink, Icon } = looks[state];
  return <section ref={frame} id={id} aria-label={title} data-group className={cn('scroll-mt-[calc(var(--app-header)+5rem)] overflow-hidden rounded-2xl border bg-card', border)}>
    <h4><button type="button" aria-expanded={open} aria-controls={bodyId} className={cn('flex min-h-11 w-full items-center gap-2 px-3.5 py-2 text-left text-sm focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50', bar)} onClick={() => setOpen(!open)}>
      <Icon className={cn('size-[18px] shrink-0', ink)} aria-hidden="true" />
      <span className="min-w-0 flex-1"><span className="font-extrabold">{title}</span>{note ? <span className={cn('font-semibold', ink)}> · {note}</span> : null}</span>
      <ChevronDown className={cn('size-5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden="true" />
    </button></h4>
    <div id={bodyId} hidden={!open} className="@container space-y-3 p-2.5 sm:p-3.5">{children}</div>
  </section>;
}

/** Straight to the camera of a document on the page. */
export function askPhoto(code: string) {
  jumpTo([`doc-${code}`]);
  document.querySelector(`#doc-${code} article`)?.dispatchEvent(new Event('konkit:capture'));
}

/** Opens the group of the first section on the page and scrolls to it. */
export function jumpTo(ids: string[]) {
  const target = ids.map((id) => document.getElementById(id)).find((node) => node !== null);
  if (!target) return;
  const group = target.closest('[data-group]');
  group?.dispatchEvent(new Event(reveal));
  window.setTimeout(() => {
    target.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    target.classList.add('konkit-flash');
    window.setTimeout(() => target.classList.remove('konkit-flash'), 1400);
  }, 30);
}
