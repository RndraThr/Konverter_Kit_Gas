import type { DistributionSlot } from './types';

/** Photos of the slot the central monitoring marked wrong: media id to reason. */
export function photoFlags(slot: Pick<DistributionSlot, 'revision_flags'>): Record<string, string> {
  return Object.fromEntries((slot.revision_flags ?? []).filter((flag) => !flag.field && flag.media_id).map((flag) => [flag.media_id, flag.reason]));
}
