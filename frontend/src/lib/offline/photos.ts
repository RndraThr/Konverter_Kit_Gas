import * as db from './db';

/**
 * The last camera photos, for an hour or a day in which something went wrong
 * on the way. Few and short-lived, so they take no room worth speaking of.
 */
const MAX = 20;
const KEEP = 24 * 3600_000;
type Kept = { key: string; at: number; label: string; photo: Blob };
const isPhoto = (key: string) => key.startsWith('photo|');

export async function keepPhoto(photo: Blob, label: string) {
  if (photo.size > 2 * 1024 * 1024 || !photo.type.startsWith('image/')) return;
  const at = Date.now();
  await db.put('kv', { key: `photo|${at}|${Math.random().toString(36).slice(2, 8)}`, at, label, photo } satisfies Kept);
  const keys: string[] = [];
  await db.walk<Kept>('kv', (kept) => { if (isPhoto(kept.key)) keys.push(kept.key); });
  for (const key of keys.sort().slice(0, Math.max(0, keys.length - MAX))) await db.remove('kv', key);
}

/** Newest first; what is too old goes. */
export async function keptPhotos(): Promise<Kept[]> {
  const found: Kept[] = [];
  await db.walk<Kept>('kv', (kept, cursor) => {
    if (!isPhoto(kept.key)) return;
    if (Date.now() - kept.at > KEEP) cursor.delete(); else found.push(kept);
  }, { mode: 'readwrite' });
  return found.sort((a, b) => b.at - a.at);
}
export type { Kept as KeptPhoto };
