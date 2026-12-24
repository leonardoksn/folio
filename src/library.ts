// Import PDFs into the library and export them back out with annotations flattened in.

import type { PDFPage } from 'pdf-lib';
import { bookDims } from './book3d.ts';
import { strokeLook, strokePolygons } from './ink.ts';
import { fromFor } from './leaves.ts';
import { analyseCover, canvasToBlob, openPdf, readMeta, readOutline, renderPageToCanvas } from './pdfdoc.ts';
import * as store from './store.ts';
import { coverCut } from './text.ts';
import { chooseLook } from './textures.ts';
import type { BookMeta } from './types.ts';

function newId(): string {
  return `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export interface ImportOptions {
  shelf?: string | null;
  shelfName?: string | null;
  order?: number | null;
  sectionFor?: ((file: File) => string | null | undefined) | null;
  onAdded?: ((meta: BookMeta) => void) | null;
}

export interface ImportResult {
  added: BookMeta[];
  skipped: string[];
  failed: string[];
  known: { meta: BookMeta; file: File }[];
}

/**
 * Import files one at a time (keeps memory low on iPad).
 *   shelf, shelfName  put the new books on one of your shelves
 *   sectionFor(file)  their section on it (a folder's subfolder), or null
 *   onAdded(meta)     after each book is stored
 * known: files that were already in the library, with the book they are
 */
export async function importFiles(
  files: Iterable<File>,
  existing: BookMeta[],
  onProgress: ((i: number, n: number, name: string) => void) | null | undefined,
  { shelf = null, shelfName = null, order = null, sectionFor = null, onAdded = null }: ImportOptions = {},
): Promise<ImportResult> {
  const added: BookMeta[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];
  const already: ImportResult['known'] = [];
  const byPrint = new Map(existing.flatMap((m) => (m.fingerprint ? [[m.fingerprint, m] as const] : [])));
  const known = new Set(byPrint.keys());
  const list = [...files];
  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    if (!/pdf/i.test(file.type) && !/\.pdf$/i.test(file.name)) {
      skipped.push(file.name);
      continue;
    }
    onProgress?.(i, list.length, file.name);
    let doc: Awaited<ReturnType<typeof openPdf>> | null = null;
    try {
      const buf = await file.arrayBuffer();
      doc = await openPdf(buf);
      const fp = `${doc.fingerprints?.[0] || ''}:${file.size}`;
      if (known.has(fp)) {
        skipped.push(file.name);
        const prior = byPrint.get(fp);
        if (prior) already.push({ meta: prior, file });
        continue;
      }
      const m = await readMeta(doc, file.name);
      const outline = await readOutline(doc);
      const coverW = 1024;
      const cover = await renderPageToCanvas(doc, 1, coverW, Math.round(coverW / m.coverAspect));
      const analysis = analyseCover(cover);
      const coverBlob = await canvasToBlob(cover, 'image/jpeg', 0.86);
      cover.width = cover.height = 1;
      const id = newId();
      const look = chooseLook(id, m.title, analysis);
      const meta: BookMeta = {
        id,
        title: m.title,
        author: m.author,
        pages: m.pages,
        aspect: m.aspect,
        pageW: m.pageW,
        pageH: m.pageH,
        size: file.size,
        fileName: file.name,
        addedAt: Date.now() + i,
        openedAt: 0,
        spread: 0,
        bookmarks: [],
        outline: outline.slice(0, 400),
        fingerprint: fp,
        look,
        shelf,
        shelfName,
        section: (shelf && sectionFor?.(file)) || null,
        ...(order != null ? { order: order + i } : {}),
      };
      if (look.coverMode === 'image') meta.cut = await coverCut(doc).catch(() => undefined);
      if (fromFor(meta) > 1) meta.from = fromFor(meta);
      await store.addBook(meta, new Blob([buf], { type: 'application/pdf' }), coverBlob);
      known.add(fp);
      added.push(meta);
      onAdded?.(meta);
    } catch (err) {
      console.error('import failed', file.name, err);
      failed.push(file.name);
    } finally {
      if (doc) doc.destroy();
    }
  }
  return { added, skipped, failed, known: already };
}

// ------------------------------------------------------------------ folders
const HIDDEN = (seg: string) => seg.startsWith('.') || seg === '__MACOSX';

/**
 * Sort a folder's files into shelves: the folder itself becomes a shelf (several dropped folders, several
 * shelves) and each subfolder a section on it ("Ancient / Greek" for a folder inside a folder). Hidden files
 * and macOS's "._" companions are left out. `pathOf(file)` gives "Folder/Sub/file.pdf".
 */
export interface FolderShelf {
  name: string;
  files: File[];
  sectionOf: Map<File, string | null>;
}

export function folderShelves(
  files: Iterable<File>,
  pathOf: (f: File) => string | undefined = (f) => f.webkitRelativePath || f.name,
): FolderShelf[] {
  const out = new Map<string, FolderShelf>();
  const isPdf = (f: File) => /pdf/i.test(f.type) || /\.pdf$/i.test(f.name);
  const list = [...files]
    .map((f) => ({ f, parts: (pathOf(f) ?? f.name).split('/').filter(Boolean) }))
    .filter(({ f, parts }) => isPdf(f) && !parts.some(HIDDEN))
    .sort((a, b) => collator.compare(a.parts.join('/'), b.parts.join('/')));
  for (const { f, parts } of list) {
    const name = parts.length > 1 ? parts[0] : '';
    if (!out.has(name)) out.set(name, { name, files: [], sectionOf: new Map() });
    const g = out.get(name) as FolderShelf;
    g.files.push(f);
    const sub = parts.slice(1, -1);
    g.sectionOf.set(f, sub.length ? sub.join(' / ') : null);
  }
  return [...out.values()];
}
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Every file under the folders dropped on the page (desktop browsers), as [File, "Folder/Sub/file.pdf"]. */
export async function filesFromDrop(
  items: Iterable<DataTransferItem>,
): Promise<{ pairs: [File, string][]; hasFolder: boolean }> {
  const entries = [...items]
    .map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null))
    .filter((e): e is FileSystemEntry => e !== null);
  const out: [File, string][] = [];
  const readAll = (dir: FileSystemDirectoryEntry) =>
    new Promise<FileSystemEntry[]>((resolve) => {
      const reader = dir.createReader();
      const all: FileSystemEntry[] = [];
      const more = () =>
        reader.readEntries(
          (batch) => {
            if (!batch.length) return resolve(all);
            all.push(...batch);
            more();
          },
          () => resolve(all),
        );
      more();
    });
  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File | null>((res) => (entry as FileSystemFileEntry).file(res, () => res(null)));
      if (file) out.push([file, path + entry.name]);
    } else if (entry.isDirectory && !HIDDEN(entry.name)) {
      for (const child of await readAll(entry as FileSystemDirectoryEntry)) await walk(child, `${path}${entry.name}/`);
    }
  };
  for (const e of entries) await walk(e, '');
  return { pairs: out, hasFolder: entries.some((e) => e.isDirectory) };
}

/** Map a point in the book's page box (u across, v down) to PDF user space for this page. */
function boxToPdf(u: number, v: number, page: PDFPage, boxAspect: number) {
  const crop = page.getCropBox();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  // size of the page as displayed (rotation applied)
  const vw = rot % 180 === 0 ? crop.width : crop.height;
  const vh = rot % 180 === 0 ? crop.height : crop.width;
  // the page was fitted (letterboxed) into the box when rendered
  const pageAspect = vw / vh;
  let fw = 1;
  let fh = 1;
  if (pageAspect > boxAspect) fh = boxAspect / pageAspect;
  else fw = pageAspect / boxAspect;
  const pu = (u - (1 - fw) / 2) / fw;
  const pv = (v - (1 - fh) / 2) / fh;
  let X: number;
  let Y: number;
  switch (rot) {
    case 90:
      X = crop.x + pv * crop.width;
      Y = crop.y + pu * crop.height;
      break;
    case 180:
      X = crop.x + crop.width - pu * crop.width;
      Y = crop.y + pv * crop.height;
      break;
    case 270:
      X = crop.x + crop.width - pv * crop.width;
      Y = crop.y + crop.height - pu * crop.height;
      break;
    default:
      X = crop.x + pu * crop.width;
      Y = crop.y + crop.height - pv * crop.height;
  }
  return { X, Y, boxW: vw / fw };
}

export async function exportAnnotated(meta: BookMeta): Promise<{ blob: Blob; name: string; count: number }> {
  const { PDFDocument, rgb, BlendMode } = await import('pdf-lib');
  const blob = await store.getFile(meta.id);
  if (!blob) throw new Error('The PDF file is missing.');
  const bytes = await blob.arrayBuffer();
  const marks = await store.getMarks(meta.id);
  const d = bookDims(meta.pages, meta.aspect);
  const boxAspect = d.Wp / d.Hp;
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  let count = 0;
  for (const [pageNum, strokes] of marks) {
    if (pageNum < 1 || pageNum > pdf.getPageCount()) continue;
    const page = pdf.getPage(pageNum - 1);
    // page box (u across, v down) → PDF user space is a similarity: fix it from three points
    const o = boxToPdf(0, 0, page, boxAspect);
    const ex = boxToPdf(1, 0, page, boxAspect);
    const ey = boxToPdf(0, 1, page, boxAspect);
    const W = o.boxW; // the stroke outlines are built in points, so their curves keep their detail
    const H = W / boxAspect;
    for (const s of strokes) {
      if (!s.pts || s.pts.length < 2) continue;
      const look = strokeLook(s);
      let path = '';
      for (const poly of strokePolygons(s, W, H)) {
        for (let i = 0; i < poly.length; i += 2) {
          const u = poly[i] / W;
          const v = poly[i + 1] / H;
          const X = o.X + (ex.X - o.X) * u + (ey.X - o.X) * v;
          const Y = o.Y + (ex.Y - o.Y) * u + (ey.Y - o.Y) * v;
          // drawSvgPath draws relative to (0,0) with y pointing down → negate Y
          path += `${i ? 'L' : 'M'}${X.toFixed(2)} ${(-Y).toFixed(2)}`;
        }
        path += 'Z';
      }
      // one nonzero fill per stroke: like on screen, a stroke never darkens where it crosses itself
      page.drawSvgPath(path, {
        x: 0,
        y: 0,
        color: rgb(look.rgb[0] / 255, look.rgb[1] / 255, look.rgb[2] / 255),
        // a pencil's grain stays on screen; in the PDF it is an even grey of the same weight
        opacity: look.alpha * look.cover,
        blendMode: look.kind === 'pen' ? BlendMode.Normal : BlendMode.Multiply,
      });
      count++;
    }
  }
  const out = await pdf.save();
  const base = (meta.fileName || meta.title || 'book').replace(/\.pdf$/i, '');
  return { blob: new Blob([out as BlobPart], { type: 'application/pdf' }), name: `${base} (annotated).pdf`, count };
}
