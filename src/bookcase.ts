// Your own shelves: made, named, moved, taken down, and the books put on them and into their sections. The list of
// shelves is kept in localStorage (arrange.ts); every book carries its shelf's id and name, so it always finds it again.
//
// What it needs of the app is spelled out below (BookcaseHost).

import { newShelfId, saveShelves } from './arrange.ts';
import * as store from './store.ts';
import type { BookMeta, ShelfRecord } from './types.ts';

interface BookcaseHost {
  shelves: ShelfRecord[];
  metas: BookMeta[];
  /** stand the books again after a change, keeping the face-out one (or `selectId`) */
  relayout(selectId?: string | null, toNewShelf?: boolean): void;
}

/** A shelf's name, as kept: trimmed, at most 40 letters. */
export const shelfName = (name: string | null | undefined): string => (name || '').trim().slice(0, 40);
/** A section's name, as kept: trimmed, at most 60 letters; empty means none. */
export const sectionName = (name: string | null | undefined): string | null => (name || '').trim().slice(0, 60) || null;

export class Bookcase {
  constructor(private readonly app: BookcaseHost) {}

  create(name: string | null | undefined): ShelfRecord {
    const s = { id: newShelfId(), name: shelfName(name) || 'New shelf' };
    this.app.shelves.push(s);
    saveShelves(this.app.shelves);
    this.app.relayout(null, true);
    return s;
  }

  rename(id: string, name: string): void {
    const { app } = this;
    const s = app.shelves.find((x) => x.id === id);
    const n = shelfName(name);
    if (!s || !n) return;
    s.name = n;
    saveShelves(app.shelves);
    const books = app.metas.filter((m) => m.shelf === id);
    for (const m of books) m.shelfName = n;
    // (a failure is told by the store: store.onSaveFailure)
    store.putBooks(books).catch(() => {});
    app.relayout();
  }

  move(id: string, dir: -1 | 1): void {
    const { shelves } = this.app;
    const i = shelves.findIndex((x) => x.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= shelves.length) return;
    [shelves[i], shelves[j]] = [shelves[j], shelves[i]];
    saveShelves(shelves);
    this.app.relayout();
  }

  /** Take a shelf down; its books stay in the library, on no shelf. */
  async remove(id: string): Promise<void> {
    const { app } = this;
    const changed = app.metas.filter((m) => m.shelf === id);
    for (const m of changed) {
      m.shelf = null;
      m.shelfName = null;
      m.section = null;
    }
    await store.putBooks(changed);
    app.shelves = app.shelves.filter((x) => x.id !== id);
    saveShelves(app.shelves);
    app.relayout();
  }

  /** Put a book on one of your shelves (null: on none). One shelf per book. */
  async setBookShelf(meta: BookMeta, shelfId: string | null, section: string | null = null): Promise<void> {
    const s = this.app.shelves.find((x) => x.id === shelfId);
    // sections belong to a shelf: a book changing shelves leaves its section behind
    if ((meta.shelf || null) !== (s ? s.id : null) || section != null) meta.section = s && section ? section : null;
    meta.shelf = s ? s.id : null;
    meta.shelfName = s ? s.name : null;
    await store.putBook(meta);
    this.app.relayout(meta.id);
  }

  /** A book's section on its shelf ('' or null: none). */
  async setBookSection(meta: BookMeta, name: string | null): Promise<void> {
    const v = sectionName(name);
    if ((meta.section || null) === v) return;
    meta.section = meta.shelf ? v : null;
    await store.putBook(meta);
    this.app.relayout(meta.id);
  }

  /** Rename a section of a shelf (every book in it); an empty name dissolves it. */
  async renameSection(shelfId: string, from: string, to: string | null): Promise<void> {
    const v = sectionName(to);
    const books = this.app.metas.filter((m) => m.shelf === shelfId && m.section === from);
    if (!books.length || v === from) return;
    for (const m of books) m.section = v;
    await store.putBooks(books);
    this.app.relayout();
  }
}
