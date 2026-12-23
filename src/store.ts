// IndexedDB persistence. Everything stays on the device: PDF bytes, covers, reading position, annotations.
//
// stores
//   books  BookMeta (types.ts)
//   files  { id, blob }                 — the original PDF
//   covers { id, blob }                 — JPEG of page 1, rendered once at import
//   marks  { key:"<id>|<page>", bookId, page, strokes[] }
//
// A write that fails (the device full, Safari having cleared the site's data, a transaction aborted) is told to
// whoever listens (onSaveFailure), whatever the caller does with the rejection: losing where you were or what you
// wrote must never pass in silence.

import { drop } from './pagestore.ts';
import { drop as dropText } from './textstore.ts';
import type { BookMeta, MarksRecord, Stroke } from './types.ts';

const DB_NAME = 'folio-library';
const DB_VERSION = 1;
let dbp: Promise<IDBDatabase> | null = null;

type StoreName = 'books' | 'files' | 'covers' | 'marks';

export interface SaveFailure {
  /** what was being written */
  stores: StoreName[];
  error: unknown;
  /** the device has no room left */
  full: boolean;
}

const failureListeners = new Set<(f: SaveFailure) => void>();

/** Be told of every write that failed. Returns a function that stops it. */
export function onSaveFailure(listener: (f: SaveFailure) => void): () => void {
  failureListeners.add(listener);
  return () => failureListeners.delete(listener);
}

export function isQuotaError(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
}

function reportFailure(stores: StoreName[], error: unknown): void {
  const failure: SaveFailure = { stores, error, full: isQuotaError(error) };
  console.warn('save failed', stores.join(','), error);
  for (const listener of failureListeners) {
    try {
      listener(failure);
    } catch (err) {
      console.error(err);
    }
  }
}

function open(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('covers')) db.createObjectStore('covers', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('marks')) {
        const s = db.createObjectStore('marks', { keyPath: 'key' });
        s.createIndex('bookId', 'bookId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      // a newer version of the database (from a newer Folio) still opens, at its own version
      if (req.error && req.error.name === 'VersionError') {
        const again = indexedDB.open(DB_NAME);
        again.onsuccess = () => resolve(again.result);
        again.onerror = () => reject(again.error);
      } else reject(req.error);
    };
  });
  // (a database that would not open is tried again next time, instead of failing for the rest of the visit)
  dbp.catch(() => (dbp = null));
  return dbp;
}

function tx<T>(
  storeNames: StoreName[],
  mode: IDBTransactionMode,
  fn: (t: IDBTransaction) => T | Promise<T>,
): Promise<T> {
  const run = open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(storeNames, mode);
        let result: T;
        // a request that throws (a record without its key, say) takes the whole transaction with it: all or nothing
        const fail = (err: unknown) => {
          try {
            t.abort();
          } catch {
            // (already finished or aborted)
          }
          reject(err);
        };
        try {
          Promise.resolve(fn(t)).then((r) => (result = r), fail);
        } catch (err) {
          fail(err);
          return;
        }
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error || new Error('transaction aborted'));
      }),
  );
  if (mode === 'readwrite') run.catch((err) => reportFailure(storeNames, err));
  return run;
}

const reqP = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

export async function persist(): Promise<boolean> {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch {
    // (only a request: without it the browser may clear the data under pressure, and says so by refusing)
  }
  return false;
}

export function listBooks(): Promise<BookMeta[]> {
  return tx(['books'], 'readonly', (t) => reqP<BookMeta[]>(t.objectStore('books').getAll()));
}

// (`commit`: written even if the app is closed the next moment)
const commit = (t: IDBTransaction) => t.commit && t.commit();

export function putBook(book: BookMeta): Promise<void> {
  return tx(['books'], 'readwrite', (t) => {
    t.objectStore('books').put(book);
    commit(t);
  });
}

/** Save several books in one transaction. */
export function putBooks(books: readonly BookMeta[]): Promise<void> {
  if (!books.length) return Promise.resolve();
  return tx(['books'], 'readwrite', (t) => {
    const s = t.objectStore('books');
    for (const b of books) s.put(b);
  });
}

export function addBook(book: BookMeta, fileBlob: Blob, coverBlob?: Blob | null): Promise<void> {
  return tx(['books', 'files', 'covers'], 'readwrite', (t) => {
    t.objectStore('books').put(book);
    t.objectStore('files').put({ id: book.id, blob: fileBlob });
    if (coverBlob) t.objectStore('covers').put({ id: book.id, blob: coverBlob });
  });
}

export function getFile(id: string): Promise<Blob | undefined> {
  return tx(['files'], 'readonly', (t) => reqP<{ blob: Blob } | undefined>(t.objectStore('files').get(id))).then(
    (r) => r && r.blob,
  );
}

export function getCover(id: string): Promise<Blob | undefined> {
  return tx(['covers'], 'readonly', (t) => reqP<{ blob: Blob } | undefined>(t.objectStore('covers').get(id))).then(
    (r) => r && r.blob,
  );
}

export async function deleteBook(id: string): Promise<void> {
  drop(id);
  dropText(id);
  const keys = await tx(['marks'], 'readonly', (t) =>
    reqP(t.objectStore('marks').index('bookId').getAllKeys(IDBKeyRange.only(id))),
  );
  return tx(['books', 'files', 'covers', 'marks'], 'readwrite', (t) => {
    t.objectStore('books').delete(id);
    t.objectStore('files').delete(id);
    t.objectStore('covers').delete(id);
    const m = t.objectStore('marks');
    for (const k of keys) m.delete(k);
  });
}

export async function getMarks(bookId: string): Promise<Map<number, Stroke[]>> {
  const rows = await tx(['marks'], 'readonly', (t) =>
    reqP<MarksRecord[]>(t.objectStore('marks').index('bookId').getAll(IDBKeyRange.only(bookId))),
  );
  const map = new Map<number, Stroke[]>();
  for (const r of rows) if (r.strokes && r.strokes.length) map.set(r.page, r.strokes);
  return map;
}

export function putMarks(bookId: string, page: number, strokes: readonly Stroke[] | null | undefined): Promise<void> {
  const key = `${bookId}|${page}`;
  return tx(['marks'], 'readwrite', (t) => {
    const s = t.objectStore('marks');
    if (!strokes || !strokes.length) s.delete(key);
    else s.put({ key, bookId, page, strokes: [...strokes] } satisfies MarksRecord);
    commit(t);
  });
}

/** How many pages of each book carry marks: Map(bookId → count). Keys only, so it stays cheap. */
export async function countMarks(): Promise<Map<string, number>> {
  const keys = await tx(['marks'], 'readonly', (t) => reqP(t.objectStore('marks').getAllKeys()));
  const out = new Map<string, number>();
  for (const k of keys) {
    const id = String(k).split('|')[0];
    out.set(id, (out.get(id) || 0) + 1);
  }
  return out;
}
