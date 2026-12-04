/** What a documentation slot item needs to know for a move or a swap. */
export type MovablePhoto = {
  id: string; label: string; video: boolean;
  /** The documentation slot; its media kind; whether it can still take a photo. */
  docId?: string; kind?: string; room?: boolean;
  /** Set for a real photo, not for an empty slot. */
  file?: unknown;
};

/** A move into a slot with room, a swap with a photo of a full slot, or nothing (with why). */
export type DropPlan = { action: 'move'; swapWith?: string } | { action: 'none'; reason: string };

/** Whether a slot of this media kind takes a photo (or a video). */
export const kindFits = (kind: string | undefined, video: boolean) => !kind || kind === 'image_video' || (kind === 'video') === video;

/**
 * What dropping source on target does: into a slot with room the photo moves;
 * on a photo of a full slot the two trade places. Only within the recipient's
 * other documentation slots, and only where the media kind fits both ways.
 */
export function planDrop(source: MovablePhoto | undefined, target: MovablePhoto): DropPlan {
  if (!source?.file || !target.docId) return { action: 'none', reason: 'Foto tidak bisa dipindah ke sini' };
  if (source.docId === target.docId) return { action: 'none', reason: 'Foto sudah ada di slot ini' };
  if (!kindFits(target.kind, source.video)) return { action: 'none', reason: `${source.label} tidak bisa dipindah ke ${target.label}` };
  if (target.room) return { action: 'move' };
  if (!target.file) return { action: 'none', reason: `${target.label} sudah penuh` };
  if (!kindFits(source.kind, target.video)) return { action: 'none', reason: `${target.label} tidak bisa ditukar ke ${source.label}` };
  return { action: 'move', swapWith: target.id };
}

/** The places a photo can go from the menu: each other slot with room, each photo of a full slot. */
export function moveTargets<P extends MovablePhoto>(source: P, photos: P[]): { target: P; plan: DropPlan & { action: 'move' } }[] {
  const seen = new Set<string>();
  const out: { target: P; plan: DropPlan & { action: 'move' } }[] = [];
  for (const target of photos) {
    const plan = planDrop(source, target);
    if (plan.action !== 'move') continue;
    // A slot with room is listed once, whichever of its items is hit first.
    if (!plan.swapWith) {
      if (seen.has(target.docId!)) continue;
      seen.add(target.docId!);
    }
    out.push({ target, plan });
  }
  return out;
}
