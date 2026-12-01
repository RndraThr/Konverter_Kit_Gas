import * as db from './db';

type Kept = { key: string; value: [string, unknown][]; at: number };
const KEEP = 3 * 24 * 3600_000;
const keyOf = (user: string) => `${user}|drafts`;

export const saveDrafts = (user: string, value: [string, unknown][]) => value.length ? db.put('kv', { key: keyOf(user), value, at: Date.now() } satisfies Kept) : db.remove('kv', keyOf(user));

export async function readDrafts<T>(user: string): Promise<[string, T][]> {
  const kept = await db.get<Kept>('kv', keyOf(user));
  return kept && Date.now() - kept.at < KEEP ? kept.value as [string, T][] : [];
}
