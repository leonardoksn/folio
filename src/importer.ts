// Books in and out of the library: PDFs and folders chosen or dropped (one lot at a time, each lot waiting its turn),
// a PDF exported with your marks in it, and the whole library backed up and brought back (backup.ts).
//
// What it needs of the app is spelled out below (ImporterHost).

import { loadShelves, newShelfId, saveShelves } from './arrange.ts';
import { makeBackup, openBackup, restoreBackup } from './backup.ts';
import { exportAnnotated, folderShelves, importFiles } from './library.js';
import { setPref } from './prefs.ts';
import * as store from './store.ts';
import type { BookMeta, ShelfRecord } from './types.ts';

interface ImporterHost {
  metas: BookMeta[];
  shelves: ShelfRecord[];
  group: string;
  sort: string;
  isTouch: boolean;
  /** the library changed while a book was open: stand the shelf again when it closes */
  libraryDirty: boolean;
  shelf: {
    mode: string;
    r: number;
    row: { shelfId: string | null };
    rows: { shelfId: string | null }[];
    entries: unknown[];
    lift: unknown;
    goToRow(i: number): void;
  };
  reader: {
    isOpen: boolean;
    meta: BookMeta;
    reloadMarks(): Promise<void>;
    syncFlags(): void;
  };
  ui: {
    toast(msg: string, ms?: number, progress?: number | null): void;
    hideToast(): void;
    offer(name: string): Promise<boolean>;
    setSortLabel(label: string): void;
    setCount(n: number): void;
  };
  saveNow(): void;
  arrange(selectId?: string | null, opts?: { animate?: boolean }): void;
  arrangeLabel(): string;
  loadLibrary(selectId?: string | null): Promise<void>;
  currentMeta(): BookMeta | null | undefined;
}

interface ImportReport {
  added?: number;
  skipped?: number;
  failed?: string[];
  /** about a folder's shelves */
  said?: string[];
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class Importer {
  /** lots still to be done */
  private importing = 0;
  private imports: Promise<unknown> = Promise.resolve();
  /** what finished lots had to say, kept while more wait */
  private imported: Required<ImportReport> | null = null;
  private importT: ReturnType<typeof setTimeout> | 0 = 0;
  private backing = false;

  constructor(private readonly app: ImporterHost) {}

  pickFiles(): void {
    pick('file-input');
  }

  pickFolder(): void {
    pick('folder-input');
  }

  addFiles(files: File[]): Promise<unknown> {
    const back = files.filter((f) => /\.zip$/i.test(f.name));
    for (const f of back) this.bringBack(f);
    const pdfs = files.filter((f) => !back.includes(f));
    if (!pdfs.length) return this.imports;
    // in the bookcase, new books go onto the shelf you are looking at (now, not when their turn comes)
    const shelfId = this.app.shelf.mode === 'case' ? this.app.shelf.row.shelfId : null;
    return this.queue(pdfs.length, () => this.takeFiles(pdfs, shelfId));
  }

  /**
   * Add a whole folder as one of your shelves; its subfolders become sections on it. Several folders (dropped
   * together) give several shelves. A shelf of the same name gets the new books; books already in the library
   * that stand on no shelf join it. The bookcase shows the shelf while it fills.
   */
  addFolder(files: File[], pathOf?: (f: File) => string | undefined): Promise<unknown> {
    return this.queue(files.length, () => this.takeFolder(files, pathOf));
  }

  /** Hand a file over: on a tablet to its share sheet, else as a download. False: it was turned down. */
  async giveFile(file: File, title: string, tapped = false): Promise<boolean> {
    if (navigator.canShare && this.app.isTouch && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title });
        return true;
      } catch (err) {
        const name = (err as { name?: string }).name;
        if (name === 'AbortError') return false;
        // (it took longer to make than a tap counts for: one more)
        if (name === 'NotAllowedError' && !tapped)
          return (await this.app.ui.offer(file.name)) ? this.giveFile(file, title, true) : false;
      }
    }
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 120000);
    return true;
  }

  async exportBook(meta: BookMeta): Promise<void> {
    const { ui } = this.app;
    try {
      ui.toast('Exporting…', 6000);
      const { blob, name, count } = await exportAnnotated(meta);
      if (await this.giveFile(new File([blob], name, { type: 'application/pdf' }), meta.title))
        ui.toast(count ? `Exported with ${count} mark${count === 1 ? '' : 's'}` : 'Exported');
    } catch (err) {
      console.error(err);
      ui.toast('Export failed: ' + message(err));
    }
  }

  /** Everything in one file (backup.ts). */
  async backUp(): Promise<void> {
    const { app } = this;
    if (this.backing) return;
    this.backing = true;
    try {
      app.saveNow();
      const file = await makeBackup(app.metas, (i: number, n: number, title?: string) =>
        app.ui.toast(title || 'Backup', 60000, (i + 0.5) / n),
      );
      app.ui.hideToast();
      if (await this.giveFile(file, 'Folio'))
        app.ui.toast(`${app.metas.length} ${app.metas.length === 1 ? 'book' : 'books'} saved`, 3000);
    } catch (err) {
      console.error('backup', err);
      app.ui.toast('The backup failed: ' + message(err), 7000);
    } finally {
      this.backing = false;
    }
  }

  /** … and brought back: what is missing here is added, nothing is taken away. */
  bringBack(file: File): Promise<unknown> {
    const { app } = this;
    return this.queue(1, async () => {
      const back = await openBackup(file);
      if (!back) return app.ui.toast('That is not a Folio backup', 5000);
      app.saveNow();
      const res = await restoreBackup(back, app.metas, (i: number, n: number, title: string) =>
        app.ui.toast(title, 60000, (i + 0.5) / n),
      );
      if (res.settings) {
        location.reload(); // (the settings came along: they count from the start)
        return;
      }
      app.shelves = loadShelves();
      const parts = [`${res.added.length} added`];
      if (res.joined) parts.push(`${res.joined} already here`);
      if (res.lost.length)
        parts.push(
          `no PDF for ${res.lost.slice(0, 2).join(', ')}${res.lost.length > 2 ? ` and ${res.lost.length - 2} more` : ''}`,
        );
      app.ui.toast(parts.join(', '), res.lost.length ? 9000 : 3000);
      if (app.reader.isOpen) {
        const all = await store.listBooks();
        app.metas = all.map((m) => app.metas.find((x) => x.id === m.id) || m); // (the open book stays the same object)
        app.libraryDirty = true;
        if (res.marked.includes(app.reader.meta.id)) await app.reader.reloadMarks();
        app.reader.syncFlags();
      } else await app.loadLibrary(res.added.length ? res.added[res.added.length - 1].id : null);
    });
  }

  /**
   * One lot of books comes in at a time. What is chosen meanwhile waits its turn, and says so.
   */
  private queue(count: number, job: () => Promise<unknown>): Promise<unknown> {
    if (this.importing) this.app.ui.toast(`${count} more to come`, 1600);
    this.importing++;
    this.imports = this.imports
      .then(job)
      .catch((err) => {
        console.error('import', err);
        this.app.ui.toast('Import failed: ' + message(err), 6000);
      })
      .finally(() => this.importing--);
    return this.imports;
  }

  private nextOrder(): number | null {
    return this.app.sort === 'manual' ? Math.max(0, ...this.app.metas.map((m) => m.order || 0)) + 1024 : null;
  }

  private async takeFiles(files: File[], shelfId: string | null): Promise<void> {
    const { app } = this;
    const s = app.shelves.find((x) => x.id === shelfId);
    const res = await importFiles(
      files,
      app.metas,
      (i: number, n: number, name: string) => app.ui.toast(name, 60000, (i + 0.5) / n),
      {
        shelf: s ? s.id : null,
        shelfName: s ? s.name : null,
        order: this.nextOrder(),
      },
    );
    this.done({ added: res.added.length, skipped: res.skipped.length, failed: res.failed }, 2200);
    if (!res.added.length) return;
    app.metas = await store.listBooks();
    if (!app.reader.isOpen) await app.loadLibrary(res.added[res.added.length - 1].id);
    else app.libraryDirty = true;
  }

  private async takeFolder(files: File[], pathOf?: (f: File) => string | undefined): Promise<void> {
    const { app } = this;
    let groups = folderShelves(files, pathOf);
    if (!groups.length) {
      app.ui.toast('No PDFs in that folder', 2600);
      return;
    }
    // without folder paths (an older iPad) the files still make one new shelf; loose files dropped beside
    // folders are added the ordinary way
    const loose = groups.find((g) => !g.name);
    if (loose && groups.length === 1) loose.name = 'New shelf';
    else if (loose) groups = groups.filter((g) => g !== loose);
    const total = groups.reduce((n, g) => n + g.files.length, 0);
    const reading = app.reader.isOpen;
    let done = 0;
    let lastId: string | null = null;
    const report = { added: 0, moved: 0, skipped: 0, failed: [] as string[], shelves: [] as ShelfRecord[] };
    try {
      if (app.group !== 'shelves') {
        app.group = 'shelves';
        setPref('group', app.group);
        app.ui.setSortLabel(app.arrangeLabel());
      }
      for (const g of groups) {
        const name = g.name.trim().slice(0, 40) || 'New shelf';
        let s = app.shelves.find((x) => x.name.toLowerCase() === name.toLowerCase());
        if (!s) {
          s = { id: newShelfId(), name };
          app.shelves.push(s);
          saveShelves(app.shelves);
        }
        const shelf = s;
        report.shelves.push(shelf);
        // show the shelf straight away, and let it fill
        if (!reading) {
          app.arrange(null, { animate: true });
          const ri = app.shelf.rows.findIndex((r) => r.shelfId === shelf.id);
          if (ri >= 0) app.shelf.goToRow(ri);
        }
        const res = await importFiles(
          g.files,
          app.metas,
          (i: number, _n: number, fname: string) => app.ui.toast(fname, 60000, (done + i + 0.5) / total),
          {
            shelf: shelf.id,
            shelfName: shelf.name,
            order: this.nextOrder(),
            sectionFor: (f: File) => g.sectionOf.get(f),
            onAdded: (m: BookMeta) => {
              app.metas.push(m);
              lastId = m.id;
              this.tick(m.id);
            },
          },
        );
        done += g.files.length;
        const moved: BookMeta[] = [];
        for (const { meta, file } of res.known) {
          if (meta.shelf) continue;
          meta.shelf = shelf.id;
          meta.shelfName = shelf.name;
          meta.section = g.sectionOf.get(file) || null;
          moved.push(meta);
        }
        if (moved.length) await store.putBooks(moved);
        report.added += res.added.length;
        report.moved += moved.length;
        report.skipped += res.skipped.length - moved.length;
        report.failed.push(...res.failed);
      }
      // the summary
      const said: string[] = [];
      const shelfNames = report.shelves.map((x) => `“${x.name}”`).join(', ');
      if (report.added || report.moved) {
        const n = report.added + report.moved;
        const secs = new Set(
          app.metas
            .filter((m) => report.shelves.some((x) => x.id === m.shelf) && m.section)
            .map((m) => m.shelf + '|' + m.section),
        ).size;
        said.push(`${n} added to ${shelfNames}${secs ? ` in ${secs} section${secs === 1 ? '' : 's'}` : ''}`);
      } else said.push(`Nothing new for ${shelfNames}`);
      this.done({ skipped: report.skipped, failed: report.failed, said }, 4200);
      this.stopTicking();
      if (reading) app.libraryDirty = true;
      else {
        await app.loadLibrary(lastId || app.currentMeta()?.id);
        const last = report.shelves[report.shelves.length - 1];
        const ri = app.shelf.rows.findIndex((r) => r.shelfId === last.id);
        if (ri >= 0 && ri !== app.shelf.r) app.shelf.goToRow(ri);
      }
    } finally {
      this.stopTicking();
    }
    if (loose && loose.name === '') this.addFiles(loose.files); // (next in the queue)
  }

  /** While a folder comes in: stand the new books on the shelf every couple of seconds. */
  private tick(id: string): void {
    const { app } = this;
    if (app.reader.isOpen || this.importT) return;
    this.importT = setTimeout(() => {
      this.importT = 0;
      if (app.reader.isOpen || app.shelf.lift) return;
      const cur = app.currentMeta();
      const r = app.shelf.r;
      app.arrange(app.shelf.entries.length ? cur && cur.id : id, { animate: true });
      if (app.shelf.r !== r && r < app.shelf.rows.length) app.shelf.goToRow(r);
      app.ui.setCount(app.metas.length);
    }, 1800);
  }

  private stopTicking(): void {
    if (this.importT) clearTimeout(this.importT);
    this.importT = 0;
  }

  /** What a finished import has to say; while more waits, it is kept for the end. */
  private done({ added = 0, skipped = 0, failed = [], said = [] }: ImportReport, ms: number): void {
    const t = (this.imported ||= { added: 0, skipped: 0, failed: [], said: [] });
    t.added += added;
    t.skipped += skipped;
    t.failed.push(...failed);
    t.said.push(...said);
    if (this.importing > 1) return;
    this.imported = null;
    const parts = t.said;
    if (t.added) parts.push(`${t.added} added`);
    if (t.skipped) parts.push(`${t.skipped} already here`);
    const n = t.failed.length;
    if (n) parts.push(`can’t read ${t.failed.slice(0, 2).join(', ')}${n > 2 ? ` and ${n - 2} more` : ''}`);
    const msg = parts.join(', ') || 'Nothing new';
    this.app.ui.toast(msg[0].toUpperCase() + msg.slice(1), n ? 9000 : ms);
  }
}

function pick(id: string): void {
  const input = document.getElementById(id);
  if (!(input instanceof HTMLInputElement)) throw new Error(`#${id} is missing from index.html`);
  input.value = '';
  input.click();
}
