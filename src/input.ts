// Input on the shelf and around it: pointer (touch, Pencil, mouse), wheel, keys, files chosen or dropped, the window
// resized or hidden. An open book takes its own pointer, wheel and keys (gestures.js, reader.js); the shelf's are here:
// browse sideways, move between the bookcase's shelves, press and hold a book to carry it, tap to bring forward or open.
//
// What it needs of the app is spelled out below (InputHost), so that the dependency is all in one place.
import { Vector2 } from 'three';
import { filesFromDrop } from './library.js';

/** A book or a part of the shelf under a point (shelf.js `pick`). */
interface ShelfHit {
  entry?: { row: number; yaw: number; meta: { id: string } };
  tab?: { section: { from: number } };
  plate?: { row: number };
}

interface ShelfForInput {
  r: number;
  mode: string;
  selected: number;
  pick(ndc: Vector2): ShelfHit | null;
  pickFlag(x: number, y: number): unknown;
  liftStart(entry: NonNullable<ShelfHit['entry']>, x: number): boolean;
  liftMove(x: number): void;
  liftEnd(): unknown;
  dragStart(): void;
  dragMove(dx: number): void;
  dragEnd(velocity: number): void;
  rowDragStart(): void;
  rowDragMove(dy: number): void;
  rowDragEnd(velocity: number): void;
  select(i: number): void;
  selectById(id: string): void;
  entryIndex(entry: NonNullable<ShelfHit['entry']>): number;
  step(dir: number): void;
  stepRow(dir: number): void;
  wheel(delta: number): void;
}

interface ReaderForInput {
  isOpen: boolean;
  tool: string | null;
  hitBook(x: number, y: number): unknown;
  pointerDown(e: PointerEvent): void;
  pointerMove(e: PointerEvent): void;
  pointerUp(e: PointerEvent): void;
  wheel(e: WheelEvent): void;
  key(e: KeyboardEvent): boolean;
}

interface UIForInput {
  chromeHidden: boolean;
  panelMode: string | null;
  pokeChrome(): void;
  closePanel(): void;
  closePopovers(): boolean;
  escape(): boolean;
  openSearch(): void;
  toggleLightPop(): void;
  openDetails(meta: unknown): void;
  openIndex(): void;
  openShelfPanel(row: number): void;
}

interface LoupeForInput {
  enabled: boolean;
  target: { x: number; y: number };
  holds(x: number, y: number): boolean;
  point(x: number, y: number): void;
}

export interface InputHost {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  lastT: number;
  metas: readonly unknown[];
  peek: unknown;
  shelf: ShelfForInput;
  reader: ReaderForInput;
  ui: UIForInput;
  magnifier: LoupeForInput;
  resize(): void;
  saveNow(): void;
  invalidate(): void;
  importer: {
    addFiles(files: File[]): unknown;
    addFolder(files: File[], pathOf?: (f: File) => string | undefined): unknown;
    bringBack(file: File): unknown;
    pickFiles(): void;
  };
  clearPeek(): void;
  flagTap(hit: unknown, where: 'shelf'): void;
  openSelected(): void;
  placeLifted(res: unknown): unknown;
  currentMeta(): unknown;
  toggleMagnifier(): void;
}

/** A finger, pen or mouse button down on the shelf. */
interface ShelfPointer {
  id: number;
  x0: number;
  y0: number;
  t0: number;
  moved: boolean;
  lx: number;
  ly: number;
  lt: number;
  vx: number;
  vy: number;
  type: string;
  axis: 'x' | 'y' | null;
  lift: boolean;
}

/** Press and hold a book this long (ms) to lift it. */
const LIFT_MS = 430;

export class Input {
  /** Is Ctrl (⌘) really held? A pinch on a touchpad only says so (gestures.js `wheelZoom`). */
  ctrlDown = false;
  private shelfPointer: ShelfPointer | null = null;
  private liftTimer: ReturnType<typeof setTimeout> | undefined;
  /** The loupe held by a finger: which, and how far the lens is from it. */
  private lens: { id: number; dx: number; dy: number } | null = null;
  private rowWheelT = 0;

  constructor(private readonly app: InputHost) {}

  bind(): void {
    const app = this.app;
    const c = app.canvas;
    window.addEventListener('resize', () => app.resize());
    // moved to another screen: the same size, but other pixels
    const watch = (): void =>
      matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener(
        'change',
        () => {
          app.resize();
          watch();
        },
        { once: true },
      );
    watch();
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    this.bindFileInputs();

    c.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    window.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    window.addEventListener('keydown', (e) => this.onKey(e));
    for (const type of ['keydown', 'keyup'] as const)
      window.addEventListener(type, (e) => (this.ctrlDown = e.ctrlKey || e.metaKey), true);
    window.addEventListener('blur', () => (this.ctrlDown = false));
    window.addEventListener('pagehide', () => app.saveNow());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) app.saveNow();
      else {
        app.lastT = performance.now() / 1000;
        app.invalidate();
      }
    });
    this.bindDrop();
  }

  private bindFileInputs(): void {
    const app = this.app;
    const input = byId<HTMLInputElement>('file-input');
    input.addEventListener('change', () => {
      const files = [...(input.files || [])];
      input.value = ''; // (so that the same file can be chosen again)
      if (files.length) app.importer.addFiles(files);
    });
    const back = byId<HTMLInputElement>('backup-input');
    back.addEventListener('change', () => {
      const [file] = back.files || [];
      back.value = '';
      if (file) app.importer.bringBack(file);
    });
    const folder = byId<HTMLInputElement>('folder-input');
    folder.addEventListener('change', () => {
      const files = [...(folder.files || [])];
      folder.value = '';
      if (files.length) app.importer.addFolder(files);
    });
  }

  private bindDrop(): void {
    const app = this.app;
    let dragDepth = 0;
    const drop = byId('drop');
    window.addEventListener('dragenter', (e) => {
      if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
      dragDepth++;
      drop.hidden = false;
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) drop.hidden = true;
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      drop.hidden = true;
      const files = [...(e.dataTransfer?.files || [])];
      const items = e.dataTransfer?.items;
      // a dropped folder becomes a shelf (the entries must be taken while the event lasts)
      const walk = items?.length && typeof items[0].webkitGetAsEntry === 'function' ? filesFromDrop(items) : null;
      if (walk)
        walk
          .then(({ pairs, hasFolder }: { pairs: [File, string][]; hasFolder: boolean }) => {
            if (!hasFolder) return files.length && app.importer.addFiles(files);
            const paths = new Map(pairs);
            return app.importer.addFolder(
              pairs.map((p) => p[0]),
              (f) => paths.get(f),
            );
          })
          .catch(() => files.length && app.importer.addFiles(files));
      else if (files.length) app.importer.addFiles(files);
    });
  }

  /** A point on the screen in normalized device coordinates. */
  ndc(x: number, y: number): Vector2 {
    return new Vector2((x / this.app.width) * 2 - 1, -(y / this.app.height) * 2 + 1);
  }

  private onPointerDown(e: PointerEvent): void {
    const { app } = this;
    const { reader, ui, magnifier } = app;
    if (
      reader.isOpen &&
      ui.chromeHidden &&
      (e.clientY < 70 || e.clientY > app.height - 90) &&
      !reader.hitBook(e.clientX, e.clientY)
    ) {
      ui.pokeChrome(); // a touch at the top or bottom edge brings the bars back (but a page's corner is there to be taken hold of)
      return;
    }
    try {
      app.canvas.setPointerCapture?.(e.pointerId);
    } catch {
      /* a pointer the browser no longer tracks: carry on without capture */
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) active.blur();
    if (ui.panelMode && e.pointerType !== 'mouse') ui.closePanel();
    // a touch beside a popover closes it, and does nothing else (but a pen that comes down writes at once)
    if (ui.closePopovers() && !(reader.isOpen && reader.tool)) return;
    if (magnifier.enabled && reader.isOpen && e.pointerType === 'touch' && !reader.tool) {
      // take hold of it where the finger is; anywhere else, it comes to the finger
      const on = magnifier.holds(e.clientX, e.clientY);
      this.lens = {
        id: e.pointerId,
        dx: on ? magnifier.target.x - e.clientX : 0,
        dy: on ? magnifier.target.y - e.clientY : -70,
      };
      magnifier.point(e.clientX + this.lens.dx, e.clientY + this.lens.dy);
      app.invalidate();
      return;
    }
    if (reader.isOpen) {
      reader.pointerDown(e);
      return;
    }
    const now = performance.now();
    const sp: ShelfPointer = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      t0: now,
      moved: false,
      lx: e.clientX,
      ly: e.clientY,
      lt: now,
      vx: 0,
      vy: 0,
      type: e.pointerType,
      axis: null,
      lift: false,
    };
    this.shelfPointer = sp;
    // press and hold a book to lift it and carry it to a new place
    clearTimeout(this.liftTimer);
    this.liftTimer = setTimeout(() => {
      if (this.shelfPointer !== sp || sp.moved || reader.isOpen) return;
      const hit = app.shelf.pick(this.ndc(sp.x0, sp.y0));
      if (!hit?.entry || hit.entry.row !== app.shelf.r) return;
      if (app.shelf.liftStart(hit.entry, sp.x0)) {
        sp.lift = true;
        navigator.vibrate?.(8);
      }
    }, LIFT_MS);
  }

  private onPointerMove(e: PointerEvent): void {
    const { app } = this;
    const { reader, magnifier, shelf } = app;
    if (reader.isOpen && e.pointerType === 'mouse' && !e.buttons && (e.clientY < 80 || e.clientY > app.height - 110))
      app.ui.pokeChrome();
    if (magnifier.enabled && reader.isOpen) {
      if (this.lens && this.lens.id === e.pointerId) {
        magnifier.point(e.clientX + this.lens.dx, e.clientY + this.lens.dy);
        app.invalidate();
        return;
      }
      if (e.pointerType === 'mouse') {
        magnifier.point(e.clientX, e.clientY);
        app.invalidate();
      }
    }
    if (reader.isOpen) {
      reader.pointerMove(e);
      return;
    }
    const sp = this.shelfPointer;
    if (sp && sp.id === e.pointerId) {
      const dx = e.clientX - sp.x0;
      const dy = e.clientY - sp.y0;
      const now = performance.now();
      const dt = Math.max(1, now - sp.lt);
      sp.vx = sp.vx * 0.5 + ((e.clientX - sp.lx) / dt) * 1000 * 0.5;
      sp.vy = sp.vy * 0.5 + ((e.clientY - sp.ly) / dt) * 1000 * 0.5;
      sp.lx = e.clientX;
      sp.ly = e.clientY;
      sp.lt = now;
      if (sp.lift) {
        shelf.liftMove(e.clientX);
        return;
      }
      if (!sp.moved && Math.hypot(dx, dy) > 6) {
        sp.moved = true;
        clearTimeout(this.liftTimer);
        app.clearPeek();
        // up and down moves between the bookcase's shelves; sideways browses
        sp.axis = shelf.mode === 'case' && Math.abs(dy) > Math.abs(dx) * 1.2 ? 'y' : 'x';
        if (sp.axis === 'y') shelf.rowDragStart();
        else shelf.dragStart();
      }
      if (sp.moved) {
        if (sp.axis === 'y') shelf.rowDragMove(dy);
        else shelf.dragMove(dx);
      }
      return;
    }
    if (e.pointerType === 'mouse' && !e.buttons) this.shelfHover(e.clientX, e.clientY);
  }

  private onPointerUp(e: PointerEvent): void {
    const { app } = this;
    const { reader, shelf } = app;
    if (this.lens && this.lens.id === e.pointerId) {
      this.lens = null;
      return;
    }
    if (reader.isOpen) {
      reader.pointerUp(e);
      return;
    }
    const sp = this.shelfPointer;
    if (!sp || sp.id !== e.pointerId) return;
    this.shelfPointer = null;
    clearTimeout(this.liftTimer);
    if (sp.lift) {
      app.placeLifted(shelf.liftEnd());
      return;
    }
    if (sp.moved) {
      const still = performance.now() - sp.lt > 80;
      if (sp.axis === 'y') shelf.rowDragEnd(still ? 0 : sp.vy);
      else shelf.dragEnd(still ? 0 : sp.vx);
      return;
    }
    if (e.type === 'pointercancel') return;
    // tap / click on the shelf: the face-out book opens; a spine is brought forward first; a section's label
    // brings that section; a shelf's name plate opens the shelf's settings
    // a flag on the face-out book: the first tap raises it, a second opens the book there
    const fh = shelf.pickFlag(e.clientX, e.clientY);
    if (fh) return void app.flagTap(fh, 'shelf');
    app.clearPeek();
    const hit = shelf.pick(this.ndc(e.clientX, e.clientY));
    if (!hit) return;
    if (hit.tab) return void shelf.select(hit.tab.section.from);
    if (hit.plate) return void app.ui.openShelfPanel(hit.plate.row);
    if (!hit.entry) return;
    if (hit.entry.row !== shelf.r) {
      // a book on another shelf of the bookcase: go there
      shelf.selectById(hit.entry.meta.id);
      return;
    }
    const i = shelf.entryIndex(hit.entry);
    if (i === shelf.selected && Math.abs(hit.entry.yaw) < 0.3) app.openSelected();
    else shelf.select(i);
  }

  private shelfHover(x: number, y: number): void {
    const hit = this.app.shelf.pickFlag(x, y) || this.app.shelf.pick(this.ndc(x, y));
    this.app.canvas.style.cursor = hit ? 'pointer' : 'default';
  }

  private onWheel(e: WheelEvent): void {
    const { reader, shelf } = this.app;
    e.preventDefault();
    if (reader.isOpen) {
      reader.wheel(e);
      return;
    }
    // in the bookcase, a vertical wheel moves between shelves (one shelf per gesture)
    if (shelf.mode === 'case' && Math.abs(e.deltaY) > Math.abs(e.deltaX) * 1.5) {
      const now = performance.now();
      if (Math.abs(e.deltaY) > 4 && now - this.rowWheelT > 380) shelf.stepRow(e.deltaY > 0 ? 1 : -1);
      if (Math.abs(e.deltaY) > 4) this.rowWheelT = now;
      return;
    }
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    shelf.wheel(e.deltaMode === 1 ? d * 30 : d);
  }

  private onKey(e: KeyboardEvent): void {
    const { app } = this;
    const { reader, ui, shelf } = app;
    const tag = e.target instanceof HTMLElement ? e.target.tagName : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (reader.isOpen && !['ArrowLeft', 'ArrowRight', ' ', 'PageUp', 'PageDown'].includes(e.key)) ui.pokeChrome();
    if (e.key === 'Escape') {
      if (ui.escape()) return;
      if (app.peek) {
        app.clearPeek();
        return;
      }
    }
    if (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) {
      if (app.metas.length) ui.openSearch();
      e.preventDefault();
      return;
    }
    const plain = !e.ctrlKey && !e.metaKey;
    if (plain && (e.key === 'l' || (e.key === 'c' && reader.isOpen))) {
      ui.toggleLightPop();
      e.preventDefault();
      return;
    }
    if (reader.isOpen) {
      if (e.key === 'm') {
        app.toggleMagnifier();
        e.preventDefault();
        return;
      }
      if (reader.key(e)) e.preventDefault();
      return;
    }
    switch (e.key) {
      case 'ArrowRight':
        shelf.step(1);
        e.preventDefault();
        break;
      case 'ArrowLeft':
        shelf.step(-1);
        e.preventDefault();
        break;
      case 'ArrowDown':
      case 'ArrowUp':
        if (shelf.mode === 'case') {
          shelf.stepRow(e.key === 'ArrowDown' ? 1 : -1);
          e.preventDefault();
        }
        break;
      case 'Enter':
      case ' ':
        app.openSelected();
        e.preventDefault();
        break;
      case 'd':
        ui.openDetails(app.currentMeta());
        break;
      case 'i':
        ui.openIndex();
        break;
      case 'o':
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          app.importer.pickFiles();
        }
        break;
    }
  }
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is missing from index.html`);
  return el as T;
}
