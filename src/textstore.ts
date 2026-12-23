// What a book's PDF had to be read for, kept so it needn't be again: its words (text.js) and small pictures of its pages
// (thumbs.js). In a store of its own: nothing here that couldn't be made again, so when anything goes wrong it just isn't
// there.

const NAME = 'folio-text';
const VERSION = 1; // (of the way a page is read: text kept by another is read anew)
let dbp: Promise<IDBDatabase> | null = null;

type StoreName = 'text' | 'thumbs';

function open(): Promise<IDBDatabase> {
  return (dbp ||= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('text', { keyPath: 'id' });
      req.result.createObjectStore('thumbs', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = req.onblocked = () => reject(req.error || new Error('blocked'));
  }));
}
const done = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
const store = async (name: StoreName, mode: IDBTransactionMode): Promise<IDBObjectStore> =>
  (await open()).transaction(name, mode).objectStore(name);
const of = (book: string): IDBKeyRange => IDBKeyRange.bound(`${book}|`, `${book}|\uffff`);

/** Every page's text, or null. */
export async function getText(id: string): Promise<unknown[] | null> {
  try {
    const r = await done<{ v: number; pages: unknown[] } | undefined>((await store('text', 'readonly')).get(id));
    return r && r.v === VERSION ? r.pages : null;
  } catch {
    return null;
  }
}

export async function putText(id: string, pages: readonly unknown[]): Promise<void> {
  try {
    await done((await store('text', 'readwrite')).put({ id, v: VERSION, pages }));
  } catch {}
}

/** The small pictures there are of a book's pages: Map(page → Blob). */
export async function getThumbs(id: string): Promise<Map<number, Blob>> {
  try {
    const all = await done<{ key: string; blob: Blob }[]>((await store('thumbs', 'readonly')).getAll(of(id)));
    return new Map(all.map((r) => [+r.key.split('|')[1], r.blob]));
  } catch {
    return new Map();
  }
}

export async function putThumb(id: string, n: number, blob: Blob): Promise<void> {
  try {
    await done((await store('thumbs', 'readwrite')).put({ key: `${id}|${n}`, blob }));
  } catch {}
}

export async function drop(id: string): Promise<void> {
  try {
    await done((await store('text', 'readwrite')).delete(id));
    await done((await store('thumbs', 'readwrite')).delete(of(id)));
  } catch {}
}
