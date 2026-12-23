import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  addBook,
  countMarks,
  deleteBook,
  getCover,
  getFile,
  getMarks,
  isQuotaError,
  listBooks,
  onSaveFailure,
  persist,
  putBook,
  putBooks,
  putMarks,
} from './store.ts';
import type { BookMeta, Stroke } from './types.ts';

const book = (id: string): BookMeta => ({ id, title: id, pages: 3, aspect: 0.7 });
const strokes: Stroke[] = [{ tool: 'pen', pts: [0.1, 0.1], w: 0.002 }];
const stops: (() => void)[] = [];
const listen = () => {
  const f = vi.fn();
  stops.push(onSaveFailure(f));
  return f;
};

beforeAll(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

describe('books', () => {
  it('keeps a book with its file and cover', async () => {
    await addBook(book('a'), new Blob(['pdf']), new Blob(['jpg']));
    await addBook(book('b'), new Blob(['pdf b']));
    expect((await listBooks()).map((m) => m.id)).toEqual(['a', 'b']);
    expect(await getFile('a')).toBeDefined();
    expect(await getCover('a')).toBeDefined();
    expect(await getCover('b')).toBeUndefined();
    expect(await getFile('nobody')).toBeUndefined();
  });
  it('saves changes, one book or several', async () => {
    await putBook({ ...book('a'), title: 'New' });
    await putBooks([{ ...book('b'), title: 'Also new' }, book('c')]);
    await putBooks([]);
    expect((await listBooks()).map((m) => m.title)).toEqual(['New', 'Also new', 'c']);
  });
});

describe('marks', () => {
  it('keeps strokes by page and counts marked pages per book', async () => {
    await putMarks('a', 1, strokes);
    await putMarks('a', 2, strokes);
    await putMarks('b', 1, strokes);
    expect(await getMarks('a')).toEqual(
      new Map([
        [1, strokes],
        [2, strokes],
      ]),
    );
    expect(await countMarks()).toEqual(
      new Map([
        ['a', 2],
        ['b', 1],
      ]),
    );
  });
  it.each([[[]], [null], [undefined]])('removes the page when saved with %o', async (nothing) => {
    await putMarks('a', 9, strokes);
    await putMarks('a', 9, nothing);
    expect((await getMarks('a')).has(9)).toBe(false);
  });
  it('goes away with its book, and only with it', async () => {
    await deleteBook('a');
    expect((await listBooks()).map((m) => m.id)).toEqual(['b', 'c']);
    expect(await getFile('a')).toBeUndefined();
    expect(await getCover('a')).toBeUndefined();
    expect((await getMarks('a')).size).toBe(0);
    expect((await getMarks('b')).size).toBe(1);
  });
});

describe('failed writes', () => {
  // @ts-expect-error: no id, which the store's key path demands
  const broken = (): Promise<void> => putBook({ title: 'no id' });

  it('rejects and tells whoever listens', async () => {
    const heard = listen();
    await expect(broken()).rejects.toThrow();
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    expect(heard.mock.calls[0][0]).toMatchObject({ stores: ['books'], full: false });
    expect(heard.mock.calls[0][0].error).toBeDefined();
  });
  it('tells the others even when one listener throws, and not those who stopped', async () => {
    stops.push(
      onSaveFailure(() => {
        throw new Error('bad listener');
      }),
    );
    const stopped = vi.fn();
    onSaveFailure(stopped)();
    const heard = listen();
    await expect(broken()).rejects.toThrow();
    await vi.waitFor(() => expect(heard).toHaveBeenCalled());
    expect(stopped).not.toHaveBeenCalled();
  });

  it('saves none of a batch when one book cannot be saved', async () => {
    // @ts-expect-error: second record has no id
    await expect(putBooks([book('half'), { title: 'no id' }])).rejects.toThrow();
    expect((await listBooks()).map((m) => m.id)).not.toContain('half');
  });
});

describe('isQuotaError', () => {
  it.each(['QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED'])('knows %s', (name) =>
    expect(isQuotaError({ name })).toBe(true),
  );
  it.each([new Error('x'), null, undefined, 'QuotaExceededError'])('is not fooled by %o', (e) =>
    expect(isQuotaError(e)).toBe(false),
  );
});

describe('persist', () => {
  afterEach(() => vi.unstubAllGlobals());
  it("passes on the browser's answer", async () => {
    vi.stubGlobal('navigator', { storage: { persist: async () => true } });
    expect(await persist()).toBe(true);
  });
  it('is false when it cannot be asked or the asking fails', async () => {
    vi.stubGlobal('navigator', {});
    expect(await persist()).toBe(false);
    vi.stubGlobal('navigator', {
      storage: {
        persist: async () => {
          throw new Error('no');
        },
      },
    });
    expect(await persist()).toBe(false);
  });
});
