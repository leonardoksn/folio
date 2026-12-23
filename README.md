# Folio

A personal PDF library: a 3D bookshelf and reader with highlighter, pen and pencil. It runs in the browser as an
installable PWA, fully offline; the PDFs and everything written in them stay on the device (IndexedDB).

## Develop

```bash
npm install
npm run dev          # http://localhost:5173 (no service worker in dev)
npm run lint         # Biome: lint + format check (npm run fix to apply)
npm run type-check   # tsc, strict, on the .ts modules
npm test             # vitest
npm run build        # dist/, with dist/sw.js generated (build/vite-plugin-sw.ts)
npm run preview      # serve dist/ (service worker on)
```

Add `?dev` to the URL of a built copy to let go of a service worker from an earlier visit.

## Layout

- `src/main.ts` — entry: styles, then `app.js`.
- `src/app.js` — the app: renderer, scene, camera, the frame loop (drawn only while something changes), library state.
- `src/input.ts`, `src/importer.ts`, `src/bookcase.ts`, `src/wear.ts` — input on the shelf; books in and out (import,
  export, backup); your own shelves; wear from reading. Each states what it needs of the app as an interface.
- `src/store.ts` — IndexedDB. A failed write is reported to `onSaveFailure` listeners (the app shows a message).
- `src/types.ts` — the records kept: `BookMeta`, `Stroke`, `ShelfRecord`.
- `src/reader.js` and its parts (`turning.js`, `gestures.js`, `pages.js`, …) — the open book.
- `public/` — served as is: textures, fonts, icons, manifest, pdf.js cMaps and standard fonts.

## TypeScript

The migration is gradual: `.ts` modules are checked strictly; `.js` modules are still plain JavaScript
(`allowJs`, not checked). Convert a module by renaming it to `.ts`, updating its importers to the `.ts` path, and
typing it until `npm run type-check` passes.
