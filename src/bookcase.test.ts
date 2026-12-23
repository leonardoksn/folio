import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Bookcase, sectionName, shelfName } from './bookcase.ts';
import * as store from './store.ts';
import type { BookMeta, ShelfRecord } from './types.ts';

// saveShelves keeps the list in localStorage
const memory = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k),
  clear: () => memory.clear(),
});

const book = (id: string, over: Partial<BookMeta> = {}): BookMeta => ({
  id,
  title: id,
  pages: 10,
  aspect: 0.7,
  ...over,
});

function setup(shelves: ShelfRecord[] = [], metas: BookMeta[] = []) {
  const host = { shelves, metas, relayout: vi.fn() };
  return { host, bookcase: new Bookcase(host) };
}

beforeEach(() => {
  memory.clear();
  vi.restoreAllMocks();
  vi.spyOn(store, 'putBook').mockResolvedValue();
  vi.spyOn(store, 'putBooks').mockResolvedValue();
});

describe('names', () => {
  it('trims and cuts a shelf name to 40 letters', () => {
    expect(shelfName('  Poetry  ')).toBe('Poetry');
    expect(shelfName('x'.repeat(50))).toHaveLength(40);
    expect(shelfName(null)).toBe('');
  });

  it('gives null for an empty section name', () => {
    expect(sectionName('   ')).toBeNull();
    expect(sectionName(undefined)).toBeNull();
    expect(sectionName(' Part one ')).toBe('Part one');
    expect(sectionName('y'.repeat(70))).toHaveLength(60);
  });
});

describe('Bookcase', () => {
  it('creates a shelf, keeps it and shows it', () => {
    const { host, bookcase } = setup();
    const s = bookcase.create('  Novels ');
    expect(s.name).toBe('Novels');
    expect(host.shelves).toEqual([s]);
    expect(JSON.parse(memory.get('folio.shelves') ?? '[]')).toEqual([s]);
    expect(host.relayout).toHaveBeenCalledWith(null, true);
  });

  it('names a shelf without a name', () => {
    expect(setup().bookcase.create('   ').name).toBe('New shelf');
  });

  it('renames a shelf and the name its books carry', () => {
    const a = book('a', { shelf: 's1', shelfName: 'Old' });
    const b = book('b');
    const { host, bookcase } = setup([{ id: 's1', name: 'Old' }], [a, b]);
    bookcase.rename('s1', ' New ');
    expect(host.shelves[0].name).toBe('New');
    expect(a.shelfName).toBe('New');
    expect(b.shelfName).toBeUndefined();
    expect(store.putBooks).toHaveBeenCalledWith([a]);
  });

  it('does not rename to an empty name, or a shelf that is not there', () => {
    const { host, bookcase } = setup([{ id: 's1', name: 'Old' }]);
    bookcase.rename('s1', '   ');
    bookcase.rename('nope', 'X');
    expect(host.shelves[0].name).toBe('Old');
    expect(host.relayout).not.toHaveBeenCalled();
  });

  it('moves a shelf, but not past either end', () => {
    const shelves = [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
    ];
    const { host, bookcase } = setup(shelves);
    bookcase.move('a', 1);
    expect(host.shelves.map((s) => s.id)).toEqual(['b', 'a']);
    bookcase.move('a', 1);
    bookcase.move('b', -1);
    expect(host.shelves.map((s) => s.id)).toEqual(['b', 'a']);
    expect(host.relayout).toHaveBeenCalledTimes(1);
  });

  it('takes a shelf down and leaves its books on none', async () => {
    const a = book('a', { shelf: 's1', shelfName: 'S', section: 'One' });
    const { host, bookcase } = setup([{ id: 's1', name: 'S' }], [a]);
    await bookcase.remove('s1');
    expect(host.shelves).toEqual([]);
    expect(a).toMatchObject({ shelf: null, shelfName: null, section: null });
  });

  it('puts a book on a shelf, in a section', async () => {
    const a = book('a');
    const { host, bookcase } = setup([{ id: 's1', name: 'S' }], [a]);
    await bookcase.setBookShelf(a, 's1', 'Part');
    expect(a).toMatchObject({ shelf: 's1', shelfName: 'S', section: 'Part' });
    expect(host.relayout).toHaveBeenCalledWith('a');
  });

  it('leaves the section behind when the book changes shelves', async () => {
    const a = book('a', { shelf: 's1', shelfName: 'S', section: 'Part' });
    const { bookcase } = setup(
      [
        { id: 's1', name: 'S' },
        { id: 's2', name: 'T' },
      ],
      [a],
    );
    await bookcase.setBookShelf(a, 's2');
    expect(a).toMatchObject({ shelf: 's2', section: null });
  });

  it('takes a book off every shelf for an unknown or null shelf', async () => {
    const a = book('a', { shelf: 's1', shelfName: 'S' });
    const { bookcase } = setup([{ id: 's1', name: 'S' }], [a]);
    await bookcase.setBookShelf(a, null);
    expect(a).toMatchObject({ shelf: null, shelfName: null, section: null });
  });

  it('gives a book a section only on a shelf', async () => {
    const on = book('a', { shelf: 's1' });
    const off = book('b');
    const { bookcase } = setup([{ id: 's1', name: 'S' }], [on, off]);
    await bookcase.setBookSection(on, ' One ');
    await bookcase.setBookSection(off, 'Two');
    expect(on.section).toBe('One');
    expect(off.section).toBeNull();
  });

  it('does not save a section that did not change', async () => {
    const a = book('a', { shelf: 's1', section: 'One' });
    const { bookcase } = setup([{ id: 's1', name: 'S' }], [a]);
    await bookcase.setBookSection(a, 'One');
    expect(store.putBook).not.toHaveBeenCalled();
  });

  it('renames a section for every book in it, and dissolves it with an empty name', async () => {
    const a = book('a', { shelf: 's1', section: 'One' });
    const b = book('b', { shelf: 's1', section: 'One' });
    const c = book('c', { shelf: 's2', section: 'One' });
    const { bookcase } = setup([], [a, b, c]);
    await bookcase.renameSection('s1', 'One', 'Uno');
    expect([a.section, b.section, c.section]).toEqual(['Uno', 'Uno', 'One']);
    await bookcase.renameSection('s1', 'Uno', '');
    expect([a.section, b.section]).toEqual([null, null]);
  });
});
