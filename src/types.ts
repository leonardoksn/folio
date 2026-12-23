// The shapes Folio keeps: a book's record (IndexedDB `books`), its marks (`marks`), your shelves (localStorage).
// Every field but the first few is optional: records written by older versions of Folio lack the newer ones, and
// whatever reads them must take that.

/** How a book's cover and binding look (textures.js `chooseLook`, the panel). */
export interface BookLook {
  coverMode?: 'image' | 'stamped' | string;
  color?: string;
  /** the binding's colour, '#rrggbb' */
  cloth?: string;
  [key: string]: unknown;
}

/** One entry of a PDF's outline (pdfdoc.js `readOutline`). */
export interface OutlineEntry {
  title: string;
  page: number | null;
  items?: OutlineEntry[];
}

export interface BookMeta {
  id: string;
  title: string;
  author?: string;
  pages: number;
  /** page width / height, the usual shape of its pages */
  aspect: number;
  /** bytes of the PDF */
  size?: number;
  fileName?: string;
  /** a hash of the PDF's bytes: the same book on another device, or in a backup */
  fingerprint?: string;
  addedAt?: number;
  openedAt?: number;
  /** where you were: how many leaves lie on the left (leaves.ts) */
  spread?: number;
  /** read one page at a time: which side of the spread (0 left, 1 right) */
  side?: number;
  /** the page on the front of the first leaf (leaves.ts); absent means 1 */
  from?: number;
  /** what was found out about where the cover ends (leaves.ts `fromFor`) */
  cut?: number;
  inner?: unknown;
  /** bookmarked places, as spreads */
  bookmarks?: number[];
  flagNames?: Record<string, string>;
  look?: BookLook;
  outline?: OutlineEntry[];
  /** one of your shelves (arrange.ts) */
  shelf?: string | null;
  shelfName?: string | null;
  /** a section inside the shelf (a folder's subfolder) */
  section?: string | null;
  /** your own order (fractional keys, arrange.ts `orderBetween`) */
  order?: number;
  /** the page number printed on a given PDF page, as you corrected it */
  own?: unknown;
  /** the usual size of its pages, in PDF points */
  pageW?: number;
  pageH?: number;
  /** the colour of a scan's paper, '#rrggbb', and the way it was measured */
  pageTone?: string;
  toneV?: number;
  /** page numbers as read from the print or the PDF (words.js) */
  nums?: { v?: number; labels?: string[]; runs?: [number, number | null][] };
  /** which leaves were turned by hand (bits, base64), and how many turns */
  handled?: string;
  turns?: number;
  /** this book's own paper (paper.js); absent: the library's */
  paper?: Record<string, unknown>;
  [key: string]: unknown;
}

/** A shelf of your own. */
export interface ShelfRecord {
  id: string;
  name: string;
}

/**
 * One stroke of pen, pencil or highlighter, in page-relative coordinates (u across, v down from the top), carrying
 * everything needed to draw it again (ink.js).
 */
export interface Stroke {
  tool: string;
  /** u, v, u, v, … */
  pts: number[];
  /** base width, as a fraction of the page's width */
  w: number;
  c?: [number, number, number];
  a?: number;
  tip?: 'round' | 'chisel';
  /** width factor per point */
  wf?: number[];
  /** pencil: graphite cover per point, 0…1 */
  gf?: number[];
  /** pencil: lead grade */
  g?: string;
}

/** A page's marks, as stored. */
export interface MarksRecord {
  key: string;
  bookId: string;
  page: number;
  strokes: Stroke[];
}
