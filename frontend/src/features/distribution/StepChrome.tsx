import { ArrowLeft, Check, Minus } from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

/** The green of the page headers, as in the app. */
export const headerGreen = 'bg-linear-to-br from-[#173d2b] to-[#245139] text-white';

export type ChromeStep = { label: string; state: 'done' | 'now' | 'todo' | 'skipped' };

/** Circles joined by a line: gold with a tick is done, white is now. */
export function StepDots({ steps, onStep, label }: { steps: ChromeStep[]; /** Null where a step cannot be gone to. */ onStep: (index: number) => (() => void) | null; label: string }) {
  return <ol aria-label={label} className="grid auto-cols-fr grid-flow-col">{steps.map((step, i) => {
    const go = onStep(i);
    const passed = step.state === 'done' || step.state === 'now';
    const next = steps[i + 1];
    return <li key={i} aria-current={step.state === 'now' ? 'step' : undefined}>
      <button type="button" disabled={!go} onClick={go ?? undefined} aria-label={`${step.label}${step.state === 'done' ? ', selesai' : step.state === 'skipped' ? ', dilewati' : ''}`} className="flex w-full flex-col items-center gap-1 rounded-xl py-1 enabled:hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d7b764]">
        <span className="flex w-full items-center">
          <span className={cn('h-0.5 flex-1', i === 0 ? 'bg-transparent' : passed || step.state === 'skipped' ? 'bg-[#d7b764]/60' : 'bg-white/20')} />
          <span className={cn('grid size-7 shrink-0 place-items-center rounded-full text-[13px] font-extrabold', step.state === 'now' ? 'bg-white text-[#173d2b]' : step.state === 'done' ? 'bg-[#d7b764] text-[#173d2b]' : 'border border-white/35 bg-white/10 text-white/75')}>
            {step.state === 'done' ? <Check className="size-4" strokeWidth={3} aria-hidden="true" /> : step.state === 'skipped' ? <Minus className="size-4" aria-hidden="true" /> : i + 1}
          </span>
          <span className={cn('h-0.5 flex-1', !next ? 'bg-transparent' : step.state === 'done' && next.state !== 'todo' ? 'bg-[#d7b764]/60' : 'bg-white/20')} />
        </span>
        <span className={cn('max-w-full truncate px-0.5 text-[11.5px]', step.state === 'now' ? 'font-extrabold text-white' : 'font-medium text-white/75')}>{step.label}</span>
      </button>
    </li>;
  })}</ol>;
}

/** Where a step puts its bar: below what scrolls, so it is always in sight. */
const FooterSlot = createContext<HTMLElement | null>(null);
export const FooterProvider = FooterSlot.Provider;

/** The bar under a step: back, on, and what may follow later. */
export function StepFooter({ label, onNext, onBack, onLater }: { label: ReactNode; onNext?: () => void; onBack?: () => void; onLater?: () => void }) {
  const target = useContext(FooterSlot);
  const bar = <div className="flex items-center gap-2.5 border-t bg-card px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] shadow-[0_-4px_14px_#173d2b14]">
    {onBack ? <Button type="button" variant="outline" size="icon" className="size-12 rounded-full" aria-label="Kembali" onClick={onBack}><ArrowLeft aria-hidden="true" /></Button> : null}
    <Button type="button" className="h-auto min-h-12 min-w-0 flex-1 py-2 text-base font-semibold whitespace-normal" disabled={!onNext} onClick={onNext}>{label}</Button>
    {onLater ? <Button type="button" variant="ghost" onClick={onLater}>Nanti</Button> : null}
  </div>;
  return target ? createPortal(bar, target) : bar;
}

export type PosProgress = { label: string; done: number; total: number };

/** The three POS: a ring fills with what is photographed, a tick once it is done. */
export function PosRings({ items, onOpen }: { items: PosProgress[]; onOpen: (index: number) => void }) {
  return <ol aria-label="POS" className="grid grid-cols-3">{items.map(({ label, done, total }, i) => {
    const complete = total > 0 && done === total;
    const share = total ? done / total : 0;
    const before = items[i - 1];
    return <li key={label} className="relative">
      {i > 0 ? <span aria-hidden="true" className="absolute top-[1.375rem] right-[calc(50%+1.75rem)] left-[calc(-50%+1.75rem)] h-px overflow-hidden rounded-full bg-white/15"><span className="block h-full bg-[#d7b764] transition-[width] duration-700 ease-out" style={{ width: before.total && before.done === before.total ? '100%' : '0%' }} /></span> : null}
      <button type="button" aria-label={`${label}, ${complete ? 'selesai' : `${done} dari ${total} foto`}`} className="group flex w-full cursor-pointer flex-col items-center gap-1.5 rounded-xl pb-1 outline-none" onClick={() => onOpen(i)}>
        <span className="relative grid size-11 place-items-center transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] group-hover:-translate-y-0.5 group-active:translate-y-0 group-active:scale-95 motion-reduce:transform-none">
          <svg viewBox="0 0 44 44" aria-hidden="true" className="absolute inset-0 -rotate-90">
            <circle cx="22" cy="22" r="19" fill="none" strokeWidth="2" className="stroke-white/15 transition-colors duration-300 group-hover:stroke-white/30" />
            <circle cx="22" cy="22" r="19" fill="none" stroke="#d7b764" strokeWidth="2.5" strokeLinecap="round" pathLength={100} strokeDasharray={`${share * 100} 100`} className="transition-[stroke-dasharray] duration-700 ease-out" style={{ opacity: share ? 1 : 0 }} />
          </svg>
          <span className={cn('grid size-[30px] place-items-center rounded-full text-[13px] font-extrabold tabular-nums transition-colors duration-300 group-focus-visible:ring-2 group-focus-visible:ring-[#d7b764]', complete ? 'bg-[#d7b764] text-[#173d2b]' : 'bg-white/10 text-white group-hover:bg-white group-hover:text-[#173d2b]')}>{complete ? <Check className="size-4" strokeWidth={3} aria-hidden="true" /> : i + 1}</span>
        </span>
        <span className="text-center leading-tight"><span className="relative block text-[12px] font-semibold text-white/80 transition-colors duration-300 group-hover:text-white">{label}<span aria-hidden="true" className="absolute inset-x-0 -bottom-0.5 h-px origin-center scale-x-0 bg-[#d7b764] transition-transform duration-300 ease-out group-hover:scale-x-100 motion-reduce:transition-none" /></span>
          <span className="mt-1 block text-[11px] text-white/55 tabular-nums">{complete ? 'Selesai' : `${done}/${total} foto`}</span></span>
      </button>
    </li>;
  })}</ol>;
}
