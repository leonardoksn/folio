// What reading leaves on a book: which leaves were turned by hand, and how many turns in all (books wear as you
// read them, years.js). The leaves are one bit each, kept on the book's record as base64 (meta.handled); the
// count is meta.turns. A turn is saved a moment later, so that a run of turns is one write.
import * as store from './store.ts';
import type { BookMeta } from './types.ts';

type Handled = Pick<BookMeta, 'pages' | 'handled' | 'turns'>;

/** How long after a turn it is saved (ms). */
const SAVE_AFTER = 2000;

/** Wear from reading (0…1): grows with the pages turned by hand, ≈ 0.15 after reading a 600-page book once. */
export function livedWear(meta: Pick<BookMeta, 'turns'>): number {
  return 1 - Math.exp(-(meta.turns || 0) / 1800);
}

/** A book's handled leaves as bits, from what is kept (a record that won't decode starts afresh). */
export function decodeHandled(meta: Handled): Uint8Array {
  const n = Math.ceil(Math.ceil((meta.pages || 1) / 2) / 8);
  const bits = new Uint8Array(n);
  try {
    if (meta.handled) {
      const raw = atob(meta.handled);
      for (let i = 0; i < Math.min(n, raw.length); i++) bits[i] = raw.charCodeAt(i);
    }
  } catch {
    /* start afresh */
  }
  return bits;
}

export const encodeHandled = (bits: Uint8Array): string => btoa(String.fromCharCode(...bits));

export class Wear {
  private readonly cache = new WeakMap<Handled, { src: string | undefined; bits: Uint8Array }>();
  private pendingSave: (() => void) | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  /** Whether leaf k of a book has been turned by hand. */
  handled(meta: Handled, k: number): boolean {
    const bits = this.bits(meta);
    return k >= 0 && (bits[k >> 3] & (1 << (k & 7))) !== 0;
  }

  /** A leaf turned by hand: remember it and count the turn (saved a moment later). */
  noteTurn(meta: BookMeta, k: number): void {
    const bits = this.bits(meta);
    if (k >= 0 && k >> 3 < bits.length) bits[k >> 3] |= 1 << (k & 7);
    meta.handled = encodeHandled(bits);
    this.cache.set(meta, { src: meta.handled, bits });
    meta.turns = (meta.turns || 0) + 1;
    clearTimeout(this.saveTimer);
    this.pendingSave = () => {
      this.pendingSave = null;
      // (a failure is told by the store: store.onSaveFailure)
      store.putBook(meta).catch(() => {});
    };
    this.saveTimer = setTimeout(() => this.pendingSave?.(), SAVE_AFTER);
  }

  /** Whatever turn is still waiting, saved now (the app is being put away). */
  saveNow(): void {
    clearTimeout(this.saveTimer);
    this.pendingSave?.();
  }

  private bits(meta: Handled): Uint8Array {
    let c = this.cache.get(meta);
    if (!c || c.src !== meta.handled) {
      c = { src: meta.handled, bits: decodeHandled(meta) };
      this.cache.set(meta, c);
    }
    return c.bits;
  }
}
