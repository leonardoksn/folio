import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeHandled, encodeHandled, livedWear, Wear } from './wear.ts';
import * as store from './store.ts';
import type { BookMeta } from './types.ts';

const book = (over: Partial<BookMeta> = {}): BookMeta => ({ id: 'b1', title: 'T', pages: 40, aspect: 0.7, ...over });

describe('livedWear', () => {
  it('is 0 for a book never turned', () => {
    expect(livedWear({})).toBe(0);
  });

  it('grows with turns and stays below 1', () => {
    const few = livedWear({ turns: 100 });
    const many = livedWear({ turns: 10000 });
    expect(few).toBeGreaterThan(0);
    expect(many).toBeGreaterThan(few);
    expect(many).toBeLessThan(1);
  });

  it('is about 0.15 after a 600-page book read once (300 leaves)', () => {
    expect(livedWear({ turns: 300 })).toBeCloseTo(0.154, 2);
  });
});

describe('decodeHandled / encodeHandled', () => {
  it('has one bit per leaf, rounded up to bytes', () => {
    expect(decodeHandled({ pages: 1 }).length).toBe(1);
    expect(decodeHandled({ pages: 16 }).length).toBe(1);
    expect(decodeHandled({ pages: 17 }).length).toBe(2);
  });

  it('round-trips', () => {
    const bits = new Uint8Array([0b101, 0xff, 0]);
    expect(decodeHandled({ pages: 48, handled: encodeHandled(bits) })).toEqual(bits);
  });

  it('starts afresh from something that is not base64', () => {
    expect(decodeHandled({ pages: 20, handled: '%%%not base64' })).toEqual(new Uint8Array(2));
  });

  it('ignores bytes beyond the book (a record from a longer book)', () => {
    const long = encodeHandled(new Uint8Array([1, 2, 3, 4]));
    expect(decodeHandled({ pages: 10, handled: long })).toEqual(new Uint8Array([1]));
  });
});

describe('Wear', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('remembers the leaves turned and counts every turn', () => {
    const wear = new Wear();
    const meta = book();
    wear.noteTurn(meta, 3);
    wear.noteTurn(meta, 3);
    wear.noteTurn(meta, 12);
    expect(meta.turns).toBe(3);
    expect(wear.handled(meta, 3)).toBe(true);
    expect(wear.handled(meta, 12)).toBe(true);
    expect(wear.handled(meta, 4)).toBe(false);
    expect(wear.handled(meta, -1)).toBe(false);
  });

  it('reads leaves from the record when another copy of it changed', () => {
    const wear = new Wear();
    const meta = book();
    expect(wear.handled(meta, 5)).toBe(false);
    meta.handled = encodeHandled(new Uint8Array([1 << 5, 0, 0]));
    expect(wear.handled(meta, 5)).toBe(true);
  });

  it('ignores a leaf beyond the book but still counts the turn', () => {
    const wear = new Wear();
    const meta = book({ pages: 4 });
    wear.noteTurn(meta, 400);
    expect(meta.turns).toBe(1);
    expect(wear.handled(meta, 400)).toBe(false);
  });

  it('saves once, a moment after a run of turns', () => {
    const put = vi.spyOn(store, 'putBook').mockResolvedValue();
    const wear = new Wear();
    const meta = book();
    wear.noteTurn(meta, 1);
    wear.noteTurn(meta, 2);
    expect(put).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(put).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledWith(meta);
    put.mockRestore();
  });

  it('saveNow saves what waits, and only once', () => {
    const put = vi.spyOn(store, 'putBook').mockResolvedValue();
    const wear = new Wear();
    wear.noteTurn(book(), 1);
    wear.saveNow();
    wear.saveNow();
    vi.advanceTimersByTime(5000);
    expect(put).toHaveBeenCalledTimes(1);
    put.mockRestore();
  });

  it('saveNow with nothing waiting does nothing', () => {
    const put = vi.spyOn(store, 'putBook').mockResolvedValue();
    new Wear().saveNow();
    expect(put).not.toHaveBeenCalled();
    put.mockRestore();
  });
});
