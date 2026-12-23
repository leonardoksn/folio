import { describe, expect, it, vi } from 'vitest';

// pdf.js wants a browser; marking finds only needs the words of a page
vi.mock('pdfjs-dist', () => ({ OPS: {}, Util: {} }));

const { Words } = await import('./words.js');

type Then = () => void;

/** A reader at its first spread, whose pages' words are still being read: `words()` keeps every callback it is given. */
function readerWithPendingWords(hitsPerPage: number, pages: number[]) {
  const waiting = new Map<number, Then[]>();
  const near = new Map<number, { lines: never[] }>();
  let asked = 0;
  const hits = pages.flatMap((n) => Array.from({ length: hitsPerPage }, (_, i) => ({ n, a: i * 4, b: i * 4 + 3 })));
  const reader = {
    ink: { setFinds: vi.fn() },
    app: { invalidate: vi.fn() },
    search: { q: 'f', hits, at: -1 },
    fan: null,
    s: 1,
    d: { from: 0 },
    text: {
      words(n: number, then: Then | null = null) {
        const t = near.get(n);
        if (t) return t;
        if (then) {
          // (the bug grew these without end; stop well before that hangs the test run)
          if (++asked > 1000) throw new Error('too many waits for words');
          waiting.set(n, [...(waiting.get(n) ?? []), then]);
        }
        return null;
      },
    },
    markFinds: Words.prototype.markFinds,
  };
  /** Page n's words arrive: every callback waiting on it runs. */
  const arrive = (n: number) => {
    near.set(n, { lines: [] });
    const list = waiting.get(n) ?? [];
    waiting.delete(n);
    for (const then of list) then();
  };
  const waitingOn = (n: number) => waiting.get(n)?.length ?? 0;
  return { reader, arrive, waitingOn };
}

describe('marking finds while the words are still being read', () => {
  it('waits once per page, however many finds stand on it', () => {
    const { reader, waitingOn } = readerWithPendingWords(40, [1, 2, 3, 4]);
    reader.markFinds();
    for (const n of [1, 2, 3, 4]) expect(waitingOn(n)).toBe(1);
  });

  it('does not pile up waits as the pages come in one by one', () => {
    const { reader, arrive, waitingOn } = readerWithPendingWords(40, [1, 2, 3, 4]);
    const mark = vi.spyOn(reader, 'markFinds');
    reader.markFinds();
    arrive(1);
    arrive(2);
    arrive(3);
    expect(waitingOn(4)).toBe(1);
    arrive(4);
    expect(mark.mock.calls.length).toBeLessThanOrEqual(5);
    expect(reader.ink.setFinds).toHaveBeenLastCalledWith(expect.any(Map));
  });
});
