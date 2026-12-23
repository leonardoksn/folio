// Pages that take long to prepare (a scan's: unpacking one can take a second), kept as pictures once they are done, so
// that a book you know opens at once. In a store of its own: nothing here that couldn't be made again, so when anything
// goes wrong it just isn't there.

const NAME = 'folio-pages';
const LIMIT = 500e6; // all of them together (bytes): the ones longest unused go first
let dbp: Promise<IDBDatabase> | null = null;

interface PageRecord {
  /** "<book>|<page>|<height>" */
  key: string;
  /** when last used */
  at: number;
  size: number;
  blob: Blob;
}

function open(): Promise<IDBDatabase> {
  return (dbp ||= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('pages', { keyPath: 'key' }).createIndex('at', 'at');
    req.onsuccess = () => resolve(req.result);
    req.onerror = req.onblocked = () => reject(req.error || new Error('blocked'));
  }));
}
const done = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
const pages = async (mode: IDBTransactionMode): Promise<IDBObjectStore> =>
  (await open()).transaction('pages', mode).objectStore('pages');
const of = (book: string, page = ''): IDBKeyRange => IDBKeyRange.bound(`${book}|${page}`, `${book}|${page}\uffff`);

/** What there is of a book: Map(page → how many pixels high). */
export async function list(book: string): Promise<Map<number, number>> {
  try {
    const keys = await done((await pages('readonly')).getAllKeys(of(book)));
    return new Map(keys.map((k) => (k as string).split('|').slice(1).map(Number) as [number, number]));
  } catch {
    return new Map();
  }
}

/** One page's picture (Blob), or null. */
export async function get(book: string, page: number, h: number): Promise<Blob | null> {
  try {
    const s = await pages('readwrite');
    const rec = await done<PageRecord | undefined>(s.get(`${book}|${page}|${h}`));
    if (!rec) return null;
    if (Date.now() - rec.at > 864e5) s.put({ ...rec, at: Date.now() });
    return rec.blob;
  } catch {
    return null;
  }
}

/** Keep a page's picture, instead of a smaller one there may be. */
export async function put(book: string, page: number, h: number, blob: Blob): Promise<boolean> {
  try {
    const s = await pages('readwrite');
    s.delete(of(book, page + '|'));
    await done(s.put({ key: `${book}|${page}|${h}`, at: Date.now(), size: blob.size, blob }));
    return true;
  } catch {
    return false;
  }
}

/** A book is gone, and its pages with it. */
export async function drop(book: string): Promise<void> {
  try {
    await done((await pages('readwrite')).delete(of(book)));
  } catch {}
}

/** Down to the limit again. */
export async function trim(): Promise<void> {
  try {
    const s = await pages('readonly');
    const all = await new Promise<[key: IDBValidKey, size: number][]>((resolve, reject) => {
      const out: [IDBValidKey, number][] = [];
      const req = s.index('at').openCursor(null, 'prev');
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return resolve(out);
        out.push([c.primaryKey, c.value.size]);
        c.continue();
      };
      req.onerror = () => reject(req.error);
    });
    let sum = 0;
    const over = all.filter(([, size]) => (sum += size) > LIMIT);
    if (!over.length) return;
    const w = await pages('readwrite');
    for (const [key] of over) w.delete(key);
  } catch {}
}
