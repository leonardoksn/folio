import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authorName,
  GROUPS,
  layout,
  loadShelves,
  newShelfId,
  ORDERS,
  orderBetween,
  reconcileShelves,
  saveShelves,
  sectionsOf,
  seedManualOrder,
  sortBooks,
  status,
  titleKey,
} from './arrange.ts';
import type { BookMeta, ShelfRecord } from './types.ts';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
});

const book = (id: string, extra: Partial<BookMeta> = {}): BookMeta => ({
  id,
  title: id,
  pages: 100,
  aspect: 0.7,
  addedAt: 0,
  ...extra,
});
const ids = (list: readonly { id: string }[]) => list.map((m) => m.id);

describe('titleKey', () => {
  it.each([
    ['The Iliad', 'Iliad'],
    ['An Essay', 'Essay'],
    ['Die Welt', 'Welt'],
    ['"Quoted"', 'Quoted"'],
    ['Theory', 'Theory'],
    ['', ''],
  ])('%s files under %s', (title, key) => expect(titleKey(title)).toBe(key));

  it("drops an elided l' article", () => expect(titleKey("L'Étranger")).toBe('Étranger'));
  it('drops an elided article written with a typographic apostrophe', () =>
    expect(titleKey('L’Étranger')).toBe('Étranger'));
  it('keeps a word that only begins like an article', () => expect(titleKey('Lolita')).toBe('Lolita'));
});

describe('authorName', () => {
  it.each([
    ['Henry David Thoreau', 'Thoreau', 'Thoreau'],
    ['Thoreau, Henry David', 'Thoreau', 'Thoreau'],
    ['Ludwig van Beethoven', 'Beethoven', 'van Beethoven'],
    ['Charles de la Vallée', 'Vallée', 'de la Vallée'],
    ['Martin Luther King, Jr.', 'King', 'King'],
    ['Sammy Davis Jr.', 'Davis', 'Davis'],
    ['Karl Marx and Friedrich Engels', 'Marx', 'Marx'],
    ['Plato; Aristotle', 'Plato', 'Plato'],
    ['Jane Austen, John Keats, Lord Byron', 'Austen', 'Austen'],
  ])('%s → %s', (input, surname, display) => expect(authorName(input)).toMatchObject({ surname, display }));

  it.each(['', '   ', undefined])('is null without an author (%o)', (a) => expect(authorName(a)).toBeNull());
});

describe('status', () => {
  it('is unread until opened past the first page', () => {
    expect(status(book('a', { spread: 5 }))).toBe('unread');
    expect(status(book('a', { openedAt: 1 }))).toBe('unread');
  });
  it('is reading, then finished near the end', () => {
    expect(status(book('a', { openedAt: 1, spread: 10 }))).toBe('reading');
    expect(status(book('a', { openedAt: 1, spread: 50 }))).toBe('finished');
  });
});

describe('sortBooks', () => {
  const a = book('a', {
    title: 'The Zebra',
    author: 'Ann Young',
    addedAt: 1,
    openedAt: 5,
    aspect: 0.8,
    pages: 50,
    order: 3,
  });
  const b = book('b', {
    title: 'Apple 10',
    author: 'Bob Abel',
    addedAt: 2,
    openedAt: 9,
    aspect: 0.6,
    pages: 100,
    order: 1,
  });
  const c = book('c', { title: 'Apple 9', author: 'Cid Abel', addedAt: 3, aspect: 0.6, pages: 300, order: 2 });
  const all = [a, b, c];

  it.each([
    ['added', ['a', 'b', 'c']],
    ['title', ['c', 'b', 'a']],
    ['author', ['b', 'c', 'a']],
    ['recent', ['b', 'a', 'c']],
    ['size', ['c', 'b', 'a']],
    ['manual', ['b', 'c', 'a']],
  ])('orders by %s', (order, expected) => expect(ids(sortBooks(all, order))).toEqual(expected));

  it('reverses without touching the input', () => {
    expect(ids(sortBooks(all, 'added', true))).toEqual(['c', 'b', 'a']);
    expect(ids(all)).toEqual(['a', 'b', 'c']);
  });
  it('puts colours around the wheel and neutrals last, light to dark', () => {
    const tint = (id: string, cloth: string) => book(id, { look: { cloth } });
    const list = [
      tint('black', '#000'),
      tint('blue', '#0000ff'),
      tint('white', '#ffffff'),
      tint('green', '#00ff00'),
      tint('red', '#ff0000'),
    ];
    expect(ids(sortBooks(list, 'colour'))).toEqual(['red', 'green', 'blue', 'white', 'black']);
  });
  it('orders progress: reading (furthest first), unread, finished', () => {
    const list = [
      book('done', { openedAt: 1, spread: 50 }),
      book('new'),
      book('some', { openedAt: 1, spread: 5 }),
      book('more', { openedAt: 1, spread: 20 }),
    ];
    expect(ids(sortBooks(list, 'progress'))).toEqual(['more', 'some', 'new', 'done']);
  });
  it('counts marked pages and bookmarks for most marked', () => {
    const list = [book('none'), book('flags', { bookmarks: [1, 2] }), book('inked')];
    expect(ids(sortBooks(list, 'marked', false, new Map([['inked', 5]])))).toEqual(['inked', 'flags', 'none']);
  });
});

describe('manual order', () => {
  it('seeds spaced numbers and returns only what changed', () => {
    const list = [book('a', { order: 1024 }), book('b'), book('c')];
    expect(ids(seedManualOrder(list))).toEqual(['b', 'c']);
    expect(list.map((m) => m.order)).toEqual([1024, 2048, 3072]);
    expect(seedManualOrder(list)).toEqual([]);
  });
  it('finds a number between neighbours, either of which may be missing', () => {
    const p = book('p', { order: 10 });
    const n = book('n', { order: 20 });
    expect(orderBetween(p, n)).toBe(15);
    expect(orderBetween(p, null)).toBe(1034);
    expect(orderBetween(null, n)).toBe(-1004);
    expect(orderBetween(null, null)).toBe(1024);
    expect(orderBetween(book('x', { addedAt: 4 }), book('y', { addedAt: 8 }))).toBe(6);
  });
});

describe('shelves', () => {
  it('saves and loads, dropping broken entries', () => {
    saveShelves([{ id: 's1', name: 'One' }]);
    expect(loadShelves()).toEqual([{ id: 's1', name: 'One' }]);
    store.set('folio.shelves', JSON.stringify([null, { id: 's' }, { name: 'n' }, { id: 'k', name: 'Keep' }]));
    expect(loadShelves()).toEqual([{ id: 'k', name: 'Keep' }]);
  });
  it.each(['not json', '{"a":1}'])('loads nothing from %s', (raw) => {
    store.set('folio.shelves', raw);
    expect(loadShelves()).toEqual([]);
  });
  it('survives a storage that refuses', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('full');
      },
    });
    expect(() => saveShelves([])).not.toThrow();
    expect(loadShelves()).toEqual([]);
  });
  it('brings back shelves named only on books, once', () => {
    const shelves: ShelfRecord[] = [{ id: 'a', name: 'A' }];
    const metas = [
      book('1', { shelf: 'a' }),
      book('2', { shelf: 'b', shelfName: 'B' }),
      book('3', { shelf: 'b' }),
      book('4', { shelf: 'c' }),
    ];
    expect(reconcileShelves(shelves, metas)).toBe(true);
    expect(shelves).toEqual([
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
      { id: 'c', name: 'Shelf' },
    ]);
    expect(reconcileShelves(shelves, metas)).toBe(false);
  });
  it('makes distinct ids', () => {
    expect(newShelfId()).toMatch(/^s-[0-9a-z]+$/);
    expect(newShelfId()).not.toBe(newShelfId());
  });
  it("lists a shelf's sections in number order", () => {
    const metas = [
      book('1', { shelf: 's', section: '10 Late' }),
      book('2', { shelf: 's', section: '2 Early' }),
      book('3', { shelf: 's', section: '2 Early' }),
      book('4', { shelf: 's' }),
      book('5', { shelf: 'o', section: 'Other' }),
    ];
    expect(sectionsOf(metas, 's')).toEqual(['2 Early', '10 Late']);
  });
});

describe('layout', () => {
  const sectionsBy = (metas: BookMeta[], group: string) => {
    const row = layout(metas, { group, order: 'title' }).rows[0];
    return (row.sections ?? []).map((s: { label: string; from: number; to: number }) => [
      s.label,
      ids(row.metas.slice(s.from, s.to)),
    ]);
  };

  it('offers each group and order once', () => {
    expect(new Set(GROUPS.map((g) => g.key)).size).toBe(GROUPS.length);
    expect(new Set(ORDERS.map((o) => o.key)).size).toBe(ORDERS.length);
  });
  it('is one unsectioned row by default', () => {
    const out = layout([book('b', { addedAt: 2 }), book('a', { addedAt: 1 })]);
    expect(out.mode).toBe('row');
    expect(out.rows).toHaveLength(1);
    expect(ids(out.rows[0].metas)).toEqual(['a', 'b']);
    expect(out.rows[0].sections).toBeNull();
  });
  it('groups by first letter without accents or articles, the rest under #', () => {
    const metas = [
      book('1', { title: 'Émile' }),
      book('2', { title: 'The Europeans' }),
      book('3', { title: '1984' }),
      book('4', { title: 'Anna' }),
    ];
    expect(sectionsBy(metas, 'letter')).toEqual([
      ['A', ['4']],
      ['E', ['1', '2']],
      ['#', ['3']],
    ]);
  });
  it('groups by status', () => {
    const metas = [book('new'), book('done', { openedAt: 1, spread: 50 }), book('now', { openedAt: 1, spread: 5 })];
    expect(sectionsBy(metas, 'status')).toEqual([
      ['Reading now', ['now']],
      ['Not started', ['new']],
      ['Finished', ['done']],
    ]);
  });
  it('gives authors with two books a section, the others their letter, unknowns last', () => {
    const metas = [
      book('h1', { author: 'G. W. F. Hegel' }),
      book('h2', { author: 'Georg Wilhelm Friedrich Hegel' }),
      book('hu', { author: 'David Hume' }),
      book('k', { author: 'Kant' }),
      book('x'),
      book('y'),
    ];
    expect(sectionsBy(metas, 'author')).toEqual([
      ['H', ['hu']],
      ['Hegel', ['h1', 'h2']],
      ['K', ['k']],
      ['No author', ['x', 'y']],
    ]);
  });
  it('stacks your shelves, with loose and orphaned books at the end', () => {
    const shelves = [{ id: 's', name: 'Mine' }];
    const metas = [
      book('a', { shelf: 's', section: 'Two' }),
      book('b', { shelf: 's', section: ' ' }),
      book('c'),
      book('d', { shelf: 'gone' }),
    ];
    const out = layout(metas, { group: 'shelves', shelves });
    expect(out.mode).toBe('case');
    expect(out.rows.map((r: { label: string; metas: BookMeta[] }) => [r.label, ids(r.metas)])).toEqual([
      ['Mine', ['b', 'a']],
      ['Not on a shelf', ['c', 'd']],
    ]);
    expect(out.rows[0].sections).toEqual([
      { label: '', from: 0, to: 1 },
      { label: 'Two', from: 1, to: 2 },
    ]);
  });
  it('shows a single "All books" shelf when there are none', () => {
    const out = layout([], { group: 'shelves' });
    expect(out.rows).toEqual([{ key: 'shelf:none', shelfId: null, label: 'All books', metas: [] }]);
  });
  it('keeps an empty shelf, with no sections', () => {
    const out = layout([], { group: 'shelves', shelves: [{ id: 's', name: 'Empty' }] });
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0].sections).toBeNull();
  });
});

describe('colour order with a look from elsewhere', () => {
  it('sorts a cloth that is not a colour as grey instead of failing', () => {
    const odd = (id: string, cloth: unknown): BookMeta => ({
      id,
      title: id,
      pages: 1,
      aspect: 0.7,
      look: { cloth } as unknown as BookMeta['look'],
    });
    const list = [odd('a', 42), odd('b', { r: 1 }), odd('c', '#ff0000'), odd('d', 'red')];
    expect(() => sortBooks(list, 'colour')).not.toThrow();
    expect(sortBooks(list, 'colour')).toHaveLength(4);
  });
});
