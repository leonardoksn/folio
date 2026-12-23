import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeBackup, openBackup, restoreBackup, sanitizeBookRecord, sanitizeMarks } from './backup.ts';
import * as store from './store.ts';
import type { BookMeta, Stroke } from './types.ts';
import { zip } from './zip.ts';

const settings = new Map<string, string>();
beforeEach(() => {
  settings.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => settings.get(k) ?? null,
    setItem: (k: string, v: string) => void settings.set(k, v),
    key: (i: number) => [...settings.keys()][i] ?? null,
    get length() {
      return settings.size;
    },
  });
});

const valid: BookMeta = {
  id: 'a',
  title: 'T',
  pages: 10,
  aspect: 0.6,
  author: 'A',
  size: 3,
  spread: 2,
  shelf: null,
  look: { coverMode: 'image' },
  bookmarks: [1, 3],
  flagNames: { '1': 'one' },
  outline: [{ title: 'Ch', page: 1 }],
  own: [[3, 2]],
};

describe('sanitizeBookRecord', () => {
  it('passes a good record through', () => {
    expect(sanitizeBookRecord(valid)).toEqual(valid);
  });
  it.each([null, undefined, 'a book', 7, [], [valid], new Date()])('refuses %o', (raw) => {
    expect(sanitizeBookRecord(raw)).toBeNull();
  });
  it.each([
    { id: 1 },
    { id: '' },
    { id: undefined },
    { title: null },
    { pages: '10' },
    { pages: NaN },
    { pages: Infinity },
  ])('refuses a record with %o', (bad) => {
    expect(sanitizeBookRecord({ ...valid, ...bad })).toBeNull();
  });
  it('drops fields of the wrong kind and junk', () => {
    const raw = {
      id: 'a',
      title: 'T',
      pages: 1,
      aspect: 'wide',
      author: 5,
      spread: '2',
      shelf: 3,
      look: [],
      bookmarks: 'x',
      flagNames: [],
      outline: {},
      own: 1,
      evil: true,
    };
    expect(sanitizeBookRecord(raw)).toEqual({ id: 'a', title: 'T', pages: 1, aspect: 0.7 });
  });
  it('filters what is inside lists', () => {
    const out = sanitizeBookRecord({
      ...valid,
      bookmarks: [1, '2', 1.5, 4],
      flagNames: { '1': 'ok', '2': 9 },
      outline: [null, { title: 3 }, { title: 'ok', page: null }],
      own: [[1, 2], [1], ['1', 2], 5],
    });
    expect(out).toMatchObject({
      bookmarks: [1, 4],
      flagNames: { '1': 'ok' },
      outline: [{ title: 'ok', page: null }],
      own: [[1, 2]],
    });
    expect(out?.flagNames).toEqual({ '1': 'ok' });
  });
});

describe('openBackup', () => {
  const archive = (lib: unknown, name = 'library.json') =>
    zip([{ name, blob: new Blob([typeof lib === 'string' ? lib : JSON.stringify(lib)]) }]);

  it('keeps only the records that are books', async () => {
    const out = await openBackup(await archive({ folio: 1, books: [valid, { id: 'x' }, null] }));
    expect(out?.lib.books).toEqual([valid]);
  });
  it.each([{ books: [] }, { folio: 1 }, null, 'not json'])('is null for %o', async (lib) => {
    expect(await openBackup(await archive(lib))).toBeNull();
  });
  it('is null without library.json, or for a file that is no ZIP', async () => {
    expect(await openBackup(await archive({}, 'other.json'))).toBeNull();
    expect(await openBackup(new Blob(['nope']))).toBeNull();
  });
});

describe('backup round trip', () => {
  const strokes: Stroke[] = [{ tool: 'pen', pts: [0.5, 0.5], w: 0.002 }];
  const meta = (id: string): BookMeta => ({
    id,
    title: 'Same: name?',
    pages: 10,
    aspect: 0.7,
    size: 3,
    fingerprint: `f-${id}`,
    shelf: 's',
    shelfName: 'Mine',
  });

  it('restores books, marks, shelves and settings into an empty library, then joins without losing', async () => {
    const metas = [meta('one'), meta('two')];
    await store.addBook(metas[0], new Blob(['pdf']), new Blob(['jpg']));
    await store.addBook(metas[1], new Blob(['pd2']));
    await store.putMarks('one', 2, strokes);
    settings.set('folio.shelves', JSON.stringify([{ id: 's', name: 'Mine' }]));
    settings.set('folio.theme', 'dark');
    settings.set('folio.hint.seen', '1');
    settings.set('other', 'x');

    const file = await makeBackup([...metas, meta('no-pdf')]);
    expect(file.name).toMatch(/^Folio \d{4}-\d{2}-\d{2}\.zip$/);
    const backup = await openBackup(file);
    if (!backup) throw new Error('backup did not open');
    expect([...backup.parts.keys()]).toEqual([
      'library.json',
      'PDFs/Same name.pdf',
      'covers/one.jpg',
      'PDFs/Same name (2).pdf',
    ]);

    await store.deleteBook('one');
    await store.deleteBook('two');
    settings.clear();
    const restored = await restoreBackup(backup, []);
    expect(restored).toMatchObject({ joined: 0, lost: [], settings: true });
    expect(restored.added.map((m) => m.id)).toEqual(['one', 'two']);
    expect(await (await store.getFile('one'))?.text()).toBe('pdf');
    expect(await store.getMarks('one')).toEqual(new Map([[2, strokes]]));
    expect(settings.get('folio.theme')).toBe('dark');
    expect(settings.has('folio.hint.seen')).toBe(false);
    expect(settings.has('other')).toBe(false);

    const mine: BookMeta = { ...meta('one'), bookmarks: [4], openedAt: 1, spread: 1 };
    Object.assign(backup.lib.books[0] as BookMeta, {
      bookmarks: [2],
      openedAt: 9,
      spread: 3,
      flagNames: { '2': 'here' },
    });
    await store.putMarks('one', 2, []);
    const again = await restoreBackup(backup, [mine, meta('two')]);
    expect(again.added.map((m) => m.id)).toEqual([]);
    expect(again).toMatchObject({ joined: 2, marked: ['one'], settings: false });
    expect(mine).toMatchObject({ bookmarks: [2, 4], spread: 3, openedAt: 9, flagNames: { '2': 'here' } });
  });

  it('restores a book despite junk marks and shelves, and gives a safe id to one that would break the marks keys', async () => {
    const parts = new Map([['PDFs/x.pdf', new Blob(['pdf'])]]);
    const book = { ...valid, id: 'evil|1', fingerprint: 'fx', file: 'PDFs/x.pdf' };
    const lib = {
      folio: 1,
      books: [book],
      shelves: 'not a list' as never,
      marks: { 'evil|1': [[2, strokes], 'junk', [3, 'x']] } as never,
    };
    const res = await restoreBackup({ parts, lib }, []);
    expect(res.added).toHaveLength(1);
    const id = res.added[0].id;
    expect(id).not.toContain('|');
    expect(await store.getMarks(id)).toEqual(new Map([[2, strokes]]));
  });

  it('names the books whose PDF is missing', async () => {
    const res = await restoreBackup(
      { parts: new Map(), lib: { folio: 1, books: [{ ...valid, id: 'gone', fingerprint: 'g' }] } },
      [],
    );
    expect(res).toMatchObject({ lost: ['T'], added: [], settings: false });
  });
});

describe('sanitizeMarks', () => {
  const stroke = { tool: 'pen', w: 0.002, pts: [0.1, 0.2, 0.3, 0.4] };

  it('keeps whole pages with well-formed strokes', () => {
    const out = sanitizeMarks([[3, [stroke]]]);
    expect([...out.entries()]).toEqual([[3, [stroke]]]);
  });

  it('gives nothing for anything but an array', () => {
    for (const raw of [undefined, null, 'x', 7, { 3: [stroke] }]) expect(sanitizeMarks(raw).size).toBe(0);
  });

  it('passes over bad pages and bad entries', () => {
    const out = sanitizeMarks([
      [0, [stroke]],
      [1.5, [stroke]],
      ['2', [stroke]],
      [4, 'x'],
      'junk',
      [5],
      [6, [stroke], 'extra'],
    ]);
    expect(out.size).toBe(0);
  });

  it('drops strokes without a tool, width, or an even list of finite points', () => {
    const bad = [
      { w: 1, pts: [0, 0] },
      { tool: 'pen', pts: [0, 0] },
      { tool: 'pen', w: 1, pts: [0, 0, 1] },
      { tool: 'pen', w: 1, pts: [0, Number.NaN] },
      { tool: 'pen', w: 1, pts: 'no' },
      null,
    ];
    const out = sanitizeMarks([
      [2, [...bad, stroke]],
      [9, bad],
    ]);
    expect([...out.keys()]).toEqual([2]);
    expect(out.get(2)).toEqual([stroke]);
  });
});
