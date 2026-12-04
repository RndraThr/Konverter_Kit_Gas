import { describe, expect, it } from 'vitest';
import { moveTargets, planDrop, type MovablePhoto } from './photoMove';

const photo = (id: string, docId: string, extra: Partial<MovablePhoto> = {}): MovablePhoto => ({ id, label: id, video: false, docId, kind: 'image', file: {}, ...extra });
const empty = (docId: string, extra: Partial<MovablePhoto> = {}): MovablePhoto => ({ id: `empty:${docId}`, label: docId, video: false, docId, kind: 'image', room: true, ...extra });

describe('planDrop', () => {
  it('moves into an empty slot', () => {
    expect(planDrop(photo('ktp', 'a'), empty('b'))).toEqual({ action: 'move' });
  });
  it('moves into a slot that still has room, even when dropped on its photo', () => {
    expect(planDrop(photo('ktp', 'a'), photo('lahan1', 'b', { room: true }))).toEqual({ action: 'move' });
  });
  it('swaps with the photo of a full slot', () => {
    expect(planDrop(photo('ktp', 'a'), photo('kk', 'b'))).toEqual({ action: 'move', swapWith: 'kk' });
  });
  it('refuses the same slot, an empty source and a slot of another media kind', () => {
    expect(planDrop(photo('ktp', 'a'), photo('ktp2', 'a')).action).toBe('none');
    expect(planDrop(empty('a'), empty('b')).action).toBe('none');
    expect(planDrop(photo('ktp', 'a'), empty('v', { kind: 'video' })).action).toBe('none');
  });
  it('refuses a swap when the other photo does not fit the source slot', () => {
    expect(planDrop(photo('ktp', 'a'), photo('clip', 'v', { kind: 'image_video', video: true })).action).toBe('none');
  });
});

describe('moveTargets', () => {
  it('lists each slot with room once and each photo of a full slot', () => {
    const source = photo('ktp', 'a');
    const list = [source, empty('b'), photo('kk', 'c'), photo('l1', 'd', { room: true }), photo('l2', 'd', { room: true })];
    expect(moveTargets(source, list).map(({ target, plan }) => `${target.id}:${plan.swapWith ?? 'move'}`)).toEqual(['empty:b:move', 'kk:kk', 'l1:move']);
  });
});
