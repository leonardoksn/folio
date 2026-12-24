import { describe, expect, it, vi } from 'vitest';

// pdf.js wants a browser; only reading a page's words needs it
vi.mock('pdfjs-dist', () => ({ OPS: {}, Util: {} }));

const { fold, foldQuery, plain, printedNumbers, Numbers, BookText, wordAt, boxes, letterAt } = await import(
  './text.ts'
);

describe('folding for search', () => {
  it.each([
    ['ἄνθρωπος', 'ανθρωποσ'],
    ['Ὀδυσσεύς', 'οδυσσευσ'],
    ['ᾠδή', 'ωδη'],
    ['ΛΟΓΟΣ', 'λογοσ'],
    ['Juvenis', 'iuuenis'],
    ['Straße Æsir Œuvre', 'strasse aesir oeuure'],
    ['ﬁne café', 'fine cafe'],
    ['“don’t” well-known', 'dont wellknown'],
    ['', ''],
  ])('%s is compared as %s', (given, compared) => expect(foldQuery(given)).toBe(compared));

  it.each(['-', '\u2010', '\u00ad', '¬'])('joins a word broken at the line end with %j', (hyphen) => {
    expect(foldQuery(`philo${hyphen}\nsophy`)).toBe('philosophy');
  });
  it('keeps a plain line break as a space', () => {
    expect(foldQuery('two\nwords')).toBe('two words');
  });
  it('collapses spaces and drops them at the ends', () => {
    expect(foldQuery('  a \t\n  b  ')).toBe('a b');
  });
  it('says where each compared letter came from', () => {
    const { f, at } = fold(' Aß b-\nc');
    expect(f).toBe('ass bc');
    expect(at).toEqual([1, 2, 2, 3, 4, 7]);
  });
  it('copies text with broken words whole and lines run on', () => {
    expect(plain(' philo-\nsophy  and\nJean-\nPaul \n')).toBe('philosophy and Jean- Paul');
  });
});

describe('places on a page', () => {
  const str = "don't stop\nnow\n";
  const xs = [...str].map((_, i) => (i < 11 ? i : i - 11) / 20);
  const line = (a: number, b: number, y0: number) => ({
    a,
    b,
    x0: 0,
    x1: (b - a) / 20,
    y0,
    y1: y0 + 0.02,
    base: y0 + 0.015,
    h: 0.02,
    pitch: 0.03,
    turned: false,
  });
  const t = { str, xs, xe: xs.map((x) => x + 0.05), lines: [line(0, 10, 0.1), line(11, 14, 0.13)], place: 0.7 };

  it('finds the word around a letter, or just after it', () => {
    expect(wordAt(t, 2)).toEqual([0, 5]);
    expect(wordAt(t, 5)).toEqual([0, 5]);
    expect(wordAt(t, 12)).toEqual([11, 14]);
    expect(wordAt({ str: 'a  b' }, 2)).toBeNull();
    expect(wordAt({ str: '' }, 0)).toBeNull();
  });
  it('boxes a range line by line, without the spaces at its ends', () => {
    expect(boxes(t, 5, 13).map((b: { a: number; b: number }) => [b.a, b.b])).toEqual([
      [6, 10],
      [11, 13],
    ]);
    expect(boxes(t, 5, 6)).toEqual([]);
  });
  it('finds the letter at a spot', () => {
    expect(letterAt(t, 0.12, 0.11)).toMatchObject({ i: 2, line: t.lines[0] });
    expect(letterAt(t, 0.01, 0.14)).toMatchObject({ i: 11 });
  });
  it('is null far from any line, or without lines', () => {
    expect(letterAt(t, 0.1, 0.9, 1)).toBeNull();
    expect(letterAt({ ...t, lines: [] }, 0, 0)).toBeNull();
    expect(letterAt(null, 0, 0)).toBeNull();
  });
});

describe('searching a book', () => {
  const made = (pages: string[]) => {
    const b = new BookText({ id: 'x', pages: pages.length }, 0.7);
    Object.assign(b, { pages, done: pages.length });
    return b;
  };
  it('finds every place, across a broken word and accents', () => {
    const b = made(['Phi-\nlosophy', 'none', 'PHILOSOPHY, philosophy']);
    expect(b.find('philosophy').map((h: { n: number }) => h.n)).toEqual([1, 3, 3]);
    expect(b.find('philosophy')[0]).toEqual({ n: 1, a: 0, b: 12 });
  });
  it('takes a separate accent into the find', () => {
    expect(made(['cafe\u0301 noir']).find('cafe')[0]).toEqual({ n: 1, a: 0, b: 5 });
  });
  it('stops at the most asked for and finds nothing for nothing', () => {
    expect(made(['a a a', 'a']).find('a', 1).length).toBeGreaterThanOrEqual(1);
    expect(made(['a']).find('  ')).toEqual([]);
    expect(made(['a']).find('z')).toEqual([]);
  });
  it('shows the words around a find', () => {
    const b = made(['one two three four five']);
    expect(b.around(b.find('three')[0], 5)).toEqual(['', 'three', ' four']);
  });
  it('knows a scan without text', () => {
    expect(made(Array(12).fill('')).empty).toBe(true);
    expect(made(Array(12).fill('plenty of words here')).empty).toBe(false);
  });
});

describe('page numbers', () => {
  const printed = (offset: number, n = 30) =>
    Array.from({ length: n }, (_, i) => (i + 1 > offset ? `Title\nbody text\n${i + 1 - offset}` : 'preface'));

  it('says nothing is needed when print and PDF agree', () => {
    expect(printedNumbers(printed(0))).toEqual([]);
  });
  it('finds where the numbering begins and by how much it is shifted', () => {
    expect(printedNumbers(printed(8, 40))).toEqual([
      [1, null],
      [9, 8],
    ]);
  });
  it('gives up without enough numbers', () => {
    expect(printedNumbers([])).toBeNull();
    expect(printedNumbers(Array(20).fill('no numbers'))).toBeNull();
  });

  it('names and finds pages by the print', () => {
    const n = new Numbers({
      pages: 20,
      nums: {
        runs: [
          [1, null],
          [5, 4],
        ],
      },
    });
    expect(n.name(2)).toBe('(2)');
    expect(n.name(5)).toBe('1');
    expect(n.page('1')).toBe(5);
    expect(n.page('(3)')).toBe(3);
    expect(n.page('999')).toBe(20);
    expect(n.page('xyz')).toBeNull();
    expect(n.plain).toBe(false);
  });
  it('prefers the PDF labels, and the nearest of equal names', () => {
    const n = new Numbers({ pages: 4, nums: { labels: ['i', '1', 'i', ''] } });
    expect(n.page('I', 4)).toBe(3);
    expect(n.name(4)).toBe('(4)');
  });
  it('lets you correct a number and take it back', () => {
    const meta: { pages: number; own?: number[][] } = { pages: 10 };
    const n = new Numbers(meta);
    n.set(4, 1);
    expect([n.name(3), n.name(4), n.name(6)]).toEqual(['3', '1', '3']);
    n.set(4, null);
    expect(meta.own).toBeUndefined();
    expect(n.plain).toBe(true);
  });
});
