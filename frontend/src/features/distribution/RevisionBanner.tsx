import { Camera, ChevronRight, PencilLine, TriangleAlert } from 'lucide-react';
import { jumpTo } from './PosGroup';
import type { DistributionSlot, RevisionFlag } from './types';

/** Where a mark is put right: its photo, or the block that holds the data. */
const targetsOf = (flag: RevisionFlag) => flag.field
  ? (flag.field.endsWith('serial_number') ? ['slot-serials', 'pos-mesin'] : ['slot-recipient'])
  : [`doc-${flag.slot_code}`, `pos-${flag.stage}`];

const stageLabels = { mesin: 'POS Mesin', dokumen: 'POS Dokumen', penyerahan: 'POS Penyerahan' };

/** What the central monitoring sent back, at the top; a tap goes to it. */
export function RevisionBanner({ slot }: { slot: DistributionSlot }) {
  const flags = slot.revision_flags ?? [];
  if (!slot.needs_recompletion && !flags.length) return null;
  return <section aria-label="Revisi pusat" className="konkit-rise rounded-2xl border border-destructive/40 bg-destructive/5 p-3 text-destructive sm:px-5">
    <p className="flex items-center gap-2 text-sm font-bold"><TriangleAlert className="size-5 shrink-0" aria-hidden="true" />{slot.needs_recompletion ? `Perlu diselesaikan ulang${slot.reopened_stage ? ` · revisi ${stageLabels[slot.reopened_stage]}` : ''}` : 'Revisi pusat'}</p>
    {!slot.needs_recompletion && slot.status === 'completed' ? <p className="mt-1 text-sm">Ganti foto atau betulkan data yang ditandai. Tidak perlu diselesaikan ulang.</p> : null}
    {!flags.length && slot.revision_reason ? <p className="mt-1 text-sm">Alasan: {slot.revision_reason}</p> : null}
    {flags.length ? <ul className="mt-1.5">{flags.map((flag, i) => <li key={`${flag.media_id}-${flag.field ?? ''}-${i}`}><button type="button" className="flex min-h-11 w-full items-center gap-2 rounded-lg px-1 text-left text-sm hover:bg-destructive/10 focus-visible:ring-2 focus-visible:ring-destructive focus-visible:outline-none" onClick={() => jumpTo(targetsOf(flag))}>
      {flag.field ? <PencilLine className="size-4 shrink-0" aria-hidden="true" /> : <Camera className="size-4 shrink-0" aria-hidden="true" />}<span className="min-w-0 flex-1"><b>{flag.label}</b>{flag.reason ? `: ${flag.reason}` : ''}</span><ChevronRight className="size-4 shrink-0" aria-hidden="true" /></button></li>)}</ul> : null}
  </section>;
}
