import { describe, expect, it } from 'vitest';
import {
  firstInside,
  fromFor,
  fromOf,
  leavesOf,
  moved,
  onRight,
  pageOf,
  pagesAt,
  readTo,
  relay,
  spreadOf,
} from './leaves.ts';

type Meta = Parameters<typeof relay>[0];
const book = (extra: Partial<Meta> = {}): Meta => ({ pages: 10, ...extra });
const image = { coverMode: 'image' };

describe('fromOf / firstInside / leavesOf', () => {
  it('treats a missing from as 1', () => {
    expect(fromOf({})).toBe(1);
    expect(fromOf({ from: 3 })).toBe(3);
  });
  it('starts inside at page 2 when the cover is printed outside', () => {
    expect([1, 2, 3].map(firstInside)).toEqual([1, 2, 2]);
  });
  it('counts leaves, never less than one', () => {
    expect(leavesOf(10)).toBe(5);
    expect(leavesOf(9)).toBe(5);
    expect(leavesOf(10, 3)).toBe(4);
    expect(leavesOf(1, 3)).toBe(1);
  });
});

describe('pagesAt', () => {
  it('has nothing on the left at the front of a plain book', () => {
    expect(pagesAt(1, 10, 0)).toEqual({ left: null, right: 1 });
    expect(pagesAt(1, 10, 1)).toEqual({ left: 2, right: 3 });
    expect(pagesAt(1, 10, 5)).toEqual({ left: 10, right: null });
  });
  it('shows page 2 pasted inside the front board when from is 3', () => {
    expect(pagesAt(3, 10, 0)).toEqual({ left: 2, right: 3 });
  });
  it('opens with page 2 on the right when from is 2', () => {
    expect(pagesAt(2, 10, 0)).toEqual({ left: null, right: 2 });
  });
});

describe('onRight / spreadOf / pageOf', () => {
  it.each([1, 2, 3])('finds every inside page at its own spread (from %i)', (from) => {
    for (let n = firstInside(from); n <= 10; n++) {
      const open = pagesAt(from, 10, spreadOf(from, n));
      expect(onRight(from, n) ? open.right : open.left).toBe(n);
    }
  });
  it('calls a place by its left page, kept inside the book', () => {
    expect(pageOf(1, 10, 0)).toBe(1);
    expect(pageOf(3, 10, 0)).toBe(2);
    expect(pageOf(1, 10, 2)).toBe(4);
    expect(pageOf(1, 10, 99)).toBe(10);
  });
  it('reads 0 for a book not begun, else the last page seen', () => {
    expect(readTo({ pages: 10 })).toBe(0);
    expect(readTo({ pages: 10, spread: 0 })).toBe(0);
    expect(readTo({ pages: 10, spread: 2 })).toBe(4);
    expect(readTo({ pages: 10, spread: 2, from: 3 })).toBe(6);
  });
});

describe('fromFor', () => {
  it('is 1 without a picture cover or with a single page', () => {
    expect(fromFor({ pages: 10 })).toBe(1);
    expect(fromFor({ pages: 10, look: { coverMode: 'stamped' } })).toBe(1);
    expect(fromFor({ pages: 1, look: image })).toBe(1);
  });
  it('is what was found out, else 3, never past the last page', () => {
    expect(fromFor({ pages: 10, look: image })).toBe(3);
    expect(fromFor({ pages: 10, look: image, cut: 2 })).toBe(2);
    expect(fromFor({ pages: 2, look: image })).toBe(2);
  });
});

describe('moved', () => {
  it.each([
    [1, 3],
    [1, 2],
    [3, 1],
    [2, 3],
  ])('keeps the same even page open (from %i to %i)', (from, to) => {
    for (let s = 1; s < 5; s++) {
      const l = 2 * s + from - 1;
      const even = l % 2 ? l + 1 : l;
      const open = pagesAt(to, 20, moved(s, from, to));
      expect([open.left, open.right]).toContain(even);
    }
  });
});

describe('relay', () => {
  it('does nothing when from stays the same', () => {
    const m = book({ spread: 2 });
    expect(relay(m, 1)).toBe(false);
    expect(m).toEqual(book({ spread: 2 }));
  });
  it('moves the place, bookmarks and names with the pages', () => {
    const m = book({ spread: 3, bookmarks: [4, 2], flagNames: { '2': 'two', '4': 'four' } });
    expect(relay(m, 3)).toBe(true);
    expect(m.from).toBe(3);
    expect(m.spread).toBe(2);
    expect(m.bookmarks).toEqual([1, 3]);
    expect(m.flagNames).toEqual({ '1': 'two', '3': 'four' });
  });
  it('deletes from when back at 1 and restores the places', () => {
    const m = book({ from: 3, spread: 2, bookmarks: [1] });
    relay(m, 1);
    expect('from' in m).toBe(false);
    expect(m.spread).toBe(3);
    expect(m.bookmarks).toEqual([2]);
  });
  it('drops bookmarks that land on the same spread', () => {
    const m = book({ bookmarks: [0, 1] });
    relay(m, 3);
    expect(m.bookmarks).toEqual([0]);
  });
  it('keeps exactly the page shown when reading one page at a time', () => {
    const spread = 2;
    const m = book({ spread, side: 1 }); // page 5
    relay(m, 2);
    const open = pagesAt(2, 10, spread);
    expect(m.side ? open.right : open.left).toBe(5);
  });
  it('shows the first inside page when the shown one became the cover', () => {
    const m = book({ from: 1, spread: 1, side: 0 }); // page 2
    relay(m, 3);
    expect(m.spread).toBe(0);
    expect(m.side).toBe(0);
  });
  it('forgets the inner margin only when pages change sides', () => {
    const odd = book({ inner: { a: 1 } });
    relay(odd, 2);
    expect(odd.inner).toBeUndefined();
    const even = book({ inner: { a: 1 } });
    relay(even, 3);
    expect(even.inner).toEqual({ a: 1 });
  });
});
