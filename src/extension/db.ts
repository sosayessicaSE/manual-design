/** Tiny IndexedDB wrapper shared by the extension's service worker and its editor page. */
const DB = 'manual-design', VERSION = 1;
/** snapshots: full Snapshot by name · edits: EditsDoc by name · index: small list entries by name */
export type StoreName = 'snapshots' | 'edits' | 'index';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => { for (const s of ['snapshots', 'edits', 'index']) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(store, mode); const req = fn(t.objectStore(store));
      t.oncomplete = () => resolve(req.result as T); t.onerror = () => reject(t.error); t.onabort = () => reject(t.error ?? new Error('IndexedDB transaction aborted'));
    });
  } finally { db.close(); }
}
export const idbGet = <T>(store: StoreName, key: string) => tx<T | undefined>(store, 'readonly', s => s.get(key));
export const idbPut = (store: StoreName, key: string, value: unknown) => tx<IDBValidKey>(store, 'readwrite', s => s.put(value, key)).then(() => undefined);
export const idbList = <T>(store: StoreName) => tx<T[]>(store, 'readonly', s => s.getAll());
export const idbDelete = (store: StoreName, key: string) => tx<undefined>(store, 'readwrite', s => s.delete(key));

const safeName = (s: string) => s.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'snapshot';
/** Same naming as the local server's snapshots/ folder: host + path + capture time. */
export function snapshotName(url: string, capturedAt: string): string {
  let base = 'page';
  try { const u = new URL(url); base = u.protocol === 'file:' ? u.pathname.split('/').pop() || 'file' : `${u.hostname}${u.pathname === '/' ? '' : u.pathname}`; } catch { /* keep default */ }
  return safeName(base) + '-' + capturedAt.slice(0, 19).replace(/[:T]/g, '-');
}
