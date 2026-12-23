// The whole library in one file, to keep somewhere safe or take to another device: a ZIP with every PDF as it is (it can
// be opened without Folio, too), and library.json with everything Folio knows about them: titles, covers, shelves, where
// you were, bookmarks, all you marked and wrote, and the settings. Bringing one back never takes anything away.
import { loadShelves, saveShelves } from './arrange.ts';
import { fromOf, relay } from './leaves.ts';
import * as store from './store.ts';
import type { BookMeta, ShelfRecord, Stroke } from './types.ts';
import { unzip, zip } from './zip.ts';

const VERSION = 1;
const NOT_KEPT = /^folio\.(hint\.|test)/;

/** library.json as read from a file: nothing in it is to be trusted until looked at. */
export interface BackupLibrary {
  folio: number;
  made?: string;
  books: unknown[];
  marks?: Record<string, [page: number, strokes: Stroke[]][]>;
  shelves?: (Partial<ShelfRecord> | null)[];
  settings?: Record<string, unknown>;
}

export interface Backup {
  parts: Map<string, Blob>;
  lib: BackupLibrary;
}

export interface RestoreResult {
  added: BookMeta[];
  joined: number;
  lost: string[];
  settings: boolean;
  marked: string[];
}

type Step = (i: number, n: number, title: string) => unknown;

const STRINGS = ['author', 'fileName', 'fingerprint', 'pageTone', 'handled'] as const;
const NULLABLE_STRINGS = ['shelf', 'shelfName', 'section'] as const;
const NUMBERS = [
  'size',
  'addedAt',
  'openedAt',
  'spread',
  'side',
  'from',
  'cut',
  'inner',
  'order',
  'pageW',
  'pageH',
  'toneV',
  'turns',
] as const;
const OBJECTS = ['look', 'nums', 'paper'] as const;

const isObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A book's record out of a backup, with only what Folio knows, of the right kind; null when it is no book's record. */
/**
 * A book's marks from a backup, as Map(page → strokes): only whole page numbers, and strokes that have a tool and
 * an even list of finite points. A page left with none is dropped; anything else in the file is passed over.
 */
export function sanitizeMarks(raw: unknown): Map<number, Stroke[]> {
  const out = new Map<number, Stroke[]>();
  if (!Array.isArray(raw)) return out;
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [page, strokes] = entry as [unknown, unknown];
    if (!Number.isInteger(page) || (page as number) < 1 || !Array.isArray(strokes)) continue;
    const kept = strokes.filter(
      (st): st is Stroke =>
        isObject(st) &&
        typeof st.tool === 'string' &&
        isNumber(st.w) &&
        Array.isArray(st.pts) &&
        st.pts.length % 2 === 0 &&
        st.pts.every(isNumber),
    );
    if (kept.length) out.set(page as number, kept);
  }
  return out;
}

export function sanitizeBookRecord(raw: unknown): BookMeta | null {
  if (!isObject(raw)) return null;
  const { id, title, pages, aspect, bookmarks, flagNames, outline, own } = raw;
  if (typeof id !== 'string' || !id || typeof title !== 'string' || !isNumber(pages)) return null;
  // (0.7: the shape taken for a book that doesn't say, as when shelves are ordered by size)
  const out: Record<string, unknown> = { id, title, pages, aspect: isNumber(aspect) ? aspect : 0.7 };
  for (const k of STRINGS) if (typeof raw[k] === 'string') out[k] = raw[k];
  for (const k of NULLABLE_STRINGS) if (typeof raw[k] === 'string' || raw[k] === null) out[k] = raw[k];
  for (const k of NUMBERS) if (isNumber(raw[k])) out[k] = raw[k];
  for (const k of OBJECTS) if (isObject(raw[k])) out[k] = raw[k];
  if (Array.isArray(bookmarks)) out.bookmarks = bookmarks.filter((s) => Number.isInteger(s));
  if (isObject(flagNames))
    out.flagNames = Object.fromEntries(Object.entries(flagNames).filter(([, name]) => typeof name === 'string'));
  if (Array.isArray(outline)) out.outline = outline.filter((o) => isObject(o) && typeof o.title === 'string');
  if (Array.isArray(own)) out.own = own.filter((o) => Array.isArray(o) && o.length === 2 && o.every(isNumber));
  return out as BookMeta;
}

/** → a File. `step(i, n, title)` as it goes. */
export async function makeBackup(metas: readonly BookMeta[], step: Step = () => {}): Promise<File> {
  const files: { name: string; blob: Blob; title: string }[] = [];
  const books: (BookMeta & { file: string })[] = [];
  const marks: Record<string, [number, Stroke[]][]> = {};
  const names = new Set<string>();
  for (const m of metas) {
    const pdf = await store.getFile(m.id);
    if (!pdf) continue;
    const base =
      [m.author, m.title]
        .filter(Boolean)
        .join(' - ')
        // biome-ignore lint/suspicious/noControlCharactersInRegex: strip control characters from file names
        .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 110) || m.id;
    let name = base;
    for (let k = 2; names.has(name.toLowerCase()); k++) name = `${base} (${k})`;
    names.add(name.toLowerCase());
    const cover = await store.getCover(m.id);
    files.push({ name: `PDFs/${name}.pdf`, blob: pdf, title: m.title });
    if (cover) files.push({ name: `covers/${m.id}.jpg`, blob: cover, title: m.title });
    books.push({ ...m, file: `PDFs/${name}.pdf` });
    const its = await store.getMarks(m.id);
    if (its.size) marks[m.id] = [...its];
  }
  const settings: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    const v = k === null ? null : localStorage.getItem(k);
    if (k && v !== null && k.startsWith('folio.') && !NOT_KEPT.test(k)) settings[k] = v;
  }
  const made = new Date();
  const json = new Blob(
    [JSON.stringify({ folio: VERSION, made: made.toISOString(), books, marks, shelves: loadShelves(), settings })],
    { type: 'application/json' },
  );
  const out = await zip([{ name: 'library.json', blob: json }, ...files], (i) =>
    step(i, files.length + 1, i ? files[i - 1].title : ''),
  );
  const day = [made.getFullYear(), made.getMonth() + 1, made.getDate()]
    .map((x) => String(x).padStart(2, '0'))
    .join('-');
  return new File([out], `Folio ${day}.zip`, { type: 'application/zip' });
}

/** Is this file a backup? → what is in it, or null. */
export async function openBackup(file: Blob): Promise<Backup | null> {
  try {
    const parts = await unzip(file);
    const json = parts.get('library.json');
    if (!json) return null;
    const lib = JSON.parse(await json.text()) as BackupLibrary | null;
    if (!(lib?.folio && Array.isArray(lib.books))) return null;
    // (the records stay as they are: where each one's PDF is, `file`, is not part of a book's record)
    return { parts, lib: { ...lib, books: lib.books.filter((b) => sanitizeBookRecord(b)) } };
  } catch {
    return null;
  }
}

/**
 * Bring a backup back. Books that aren't here are added as they were. Those that are keep what they have, and get what is
 * only in the backup: marks on pages without any, bookmarks, their names; your place is the one you read at last. The
 * settings come along only into an empty library. `metas` are changed in place. → { added, joined, lost: titles of books
 * whose PDF is missing from the file, settings: true if they were taken over }
 */
export async function restoreBackup(
  { parts, lib }: Backup,
  metas: readonly BookMeta[],
  step: Step = () => {},
): Promise<RestoreResult> {
  const fresh = !metas.length;
  const res: RestoreResult = { added: [], joined: 0, lost: [], settings: false, marked: [] };
  const shelves = loadShelves();
  const shelfOf = new Map<string, ShelfRecord>(); // the backup's shelf → the one here
  const shelfFor = (id?: string | null, name?: string | null): ShelfRecord | null => {
    if (!id) return null;
    const known = shelfOf.get(id);
    if (known) return known;
    let s = shelves.find((x) => x.id === id) || shelves.find((x) => name && x.name === name);
    if (!s) shelves.push((s = { id, name: name || 'Shelf' }));
    shelfOf.set(id, s);
    return s;
  };
  if (fresh && Array.isArray(lib.shelves))
    for (const s of lib.shelves)
      if (s && typeof s.id === 'string' && s.id) shelfFor(s.id, typeof s.name === 'string' ? s.name : null);
  const here = new Map(metas.filter((m) => m.fingerprint).map((m) => [m.fingerprint, m]));
  const ids = new Set(metas.map((m) => m.id));
  let i = 0;
  for (const raw of lib.books) {
    const was = sanitizeBookRecord(raw);
    if (!was) continue;
    const { file } = raw as { file?: unknown };
    step(i++, lib.books.length, was.title);
    const marks = sanitizeMarks(isObject(lib.marks) ? lib.marks[was.id] : undefined);
    const mine = here.get(was.fingerprint) || metas.find((m) => m.id === was.id && m.size === was.size);
    if (mine) {
      if (await join(mine, was, marks)) res.marked.push(mine.id);
      res.joined++;
      continue;
    }
    const pdf = typeof file === 'string' ? parts.get(file) : undefined;
    if (!pdf) {
      res.lost.push(was.title);
      continue;
    }
    const s = shelfFor(was.shelf, was.shelfName);
    const meta: BookMeta = { ...was, shelf: s ? s.id : null, shelfName: s ? s.name : null };
    if (ids.has(meta.id) || meta.id.includes('|'))
      meta.id = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    ids.add(meta.id);
    const cover = parts.get(`covers/${was.id}.jpg`);
    // (copies: slices of the chosen file would be gone with it)
    await store.addBook(
      meta,
      new Blob([await pdf.arrayBuffer()], { type: 'application/pdf' }),
      cover && new Blob([await cover.arrayBuffer()], { type: 'image/jpeg' }),
    );
    for (const [page, strokes] of marks) await store.putMarks(meta.id, page, strokes);
    if (meta.fingerprint) here.set(meta.fingerprint, meta);
    res.added.push(meta);
  }
  if (fresh && res.added.length) {
    for (const [k, v] of Object.entries(lib.settings || {}))
      if (typeof v === 'string' && k.startsWith('folio.') && !NOT_KEPT.test(k)) localStorage.setItem(k, v);
    res.settings = true;
  }
  saveShelves(shelves);
  return res;
}

async function join(mine: BookMeta, was: BookMeta, marks: ReadonlyMap<number, Stroke[]>): Promise<boolean> {
  relay(was, fromOf(mine)); // (its places counted as they are here)
  const flags = new Set([...(mine.bookmarks || []), ...(was.bookmarks || [])]);
  mine.bookmarks = [...flags].sort((a, b) => a - b);
  const names = { ...(was.flagNames || {}), ...(mine.flagNames || {}) };
  if (Object.keys(names).length) mine.flagNames = names;
  if (!mine.own && was.own) mine.own = was.own;
  if ((was.openedAt || 0) > (mine.openedAt || 0)) {
    mine.spread = was.spread;
    mine.openedAt = was.openedAt;
  }
  await store.putBook(mine);
  let added = 0;
  if (marks.size) {
    const have = await store.getMarks(mine.id);
    for (const [page, strokes] of marks)
      if (!have.has(page)) {
        await store.putMarks(mine.id, page, strokes);
        added++;
      }
  }
  return added > 0;
}
