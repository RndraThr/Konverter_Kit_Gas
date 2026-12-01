/**
 * What the distribution page keeps on this device to work without a
 * connection. Small by design: one slot or person is read at a time, never a
 * whole list into memory, and everything but unsent work has a limit.
 */
const NAME = 'konkit-offline';

export type StoreName = 'kv' | 'slots' | 'people' | 'ops';

let opening: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  opening ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open(NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore('kv', { keyPath: 'key' });
        db.createObjectStore('slots', { keyPath: 'key' }).createIndex('seen', 'seen');
        db.createObjectStore('people', { keyPath: 'allocation_id' }).createIndex('nik', ['schedule', 'nik']);
        db.createObjectStore('ops', { keyPath: 'id' }).createIndex('created', 'created');
      };
      request.onsuccess = () => {
        // A newer version in another tab: let it, and open again when needed.
        request.result.onversionchange = () => { request.result.close(); opening = null; };
        resolve(request.result);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

/** Runs in one transaction; undefined when nothing can be kept here (private browsing, no room). */
async function run<T>(store: StoreName, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const transaction = db.transaction(store, mode);
      const request = work(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = () => resolve(undefined);
      transaction.onabort = () => resolve(undefined);
    } catch {
      opening = null;
      resolve(undefined);
    }
  });
}

export const available = async () => (await open()) !== null;
export const get = <T>(store: StoreName, key: string) => run<T>(store, 'readonly', (s) => s.get(key) as IDBRequest<T>);
export const all = async <T>(store: StoreName, index?: string) => (await run<T[]>(store, 'readonly', (s) => (index ? s.index(index) : s).getAll() as IDBRequest<T[]>)) ?? [];
export const remove = (store: StoreName, key: string) => run(store, 'readwrite', (s) => { s.delete(key); });
export const clear = (store: StoreName) => run(store, 'readwrite', (s) => { s.clear(); });

/** Whether it was really kept: a full device refuses. */
export async function put(store: StoreName, value: object): Promise<boolean> {
  return (await run(store, 'readwrite', (s) => s.put(value))) !== undefined;
}

/** Many at once, without the list ever standing twice in memory. */
export const bulk = (store: StoreName, values: Iterable<object>, gone: Iterable<string> = []) => run(store, 'readwrite', (s) => {
  for (const value of values) s.put(value);
  for (const key of gone) s.delete(key);
});

/** Walks through a store one by one; a truthy answer ends it. */
export async function walk<T>(store: StoreName, visit: (value: T, cursor: IDBCursorWithValue) => unknown, { index, range, mode = 'readonly' }: { index?: string; range?: IDBKeyRange; mode?: IDBTransactionMode } = {}): Promise<void> {
  await run(store, mode, (s) => {
    const request = (index ? s.index(index) : s).openCursor(range);
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor && !visit(cursor.value as T, cursor)) cursor.continue();
    };
  });
}
