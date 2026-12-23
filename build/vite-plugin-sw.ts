// Writes dist/sw.js after the build: the template (sw.template.js) with every file the app needs offline and a
// version made from their contents, so a new build always replaces the old cache and nothing is listed by hand.
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';

const TEMPLATE = new URL('./sw.template.js', import.meta.url);

/** What is never cached: the worker itself, licences, source maps, and pdf.js's CJK maps (large, fetched when a book needs them). */
const SKIPPED = [/^sw\.js$/, /(^|\/)LICENSE[^/]*$/, /\.map$/, /^\.nojekyll$/, /^vendor\/pdfjs\/cmaps\//];

/** The files to cache, in a stable order, the page itself first. */
export function offlineFiles(paths: readonly string[]): string[] {
  const kept = paths.filter((p) => !SKIPPED.some((re) => re.test(p))).sort();
  return ['./', ...kept];
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((e) => (e.isDirectory() ? walk(join(dir, e.name)) : Promise.resolve([join(dir, e.name)]))),
  );
  return nested.flat();
}

export function serviceWorker(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'folio-service-worker',
    apply: 'build',
    configResolved(resolved) {
      config = resolved;
    },
    async closeBundle() {
      const outDir = join(config.root, config.build.outDir);
      const absolute = await walk(outDir);
      const byPath = new Map(absolute.map((a) => [relative(outDir, a).split(sep).join('/'), a]));
      const files = offlineFiles([...byPath.keys()]);
      const hash = createHash('sha256');
      for (const f of files.slice(1)) {
        hash.update(f);
        const path = byPath.get(f);
        if (!path) throw new Error(`missing build file: ${f}`);
        hash.update(await readFile(path));
      }
      const version = hash.digest('hex').slice(0, 12);
      const template = await readFile(TEMPLATE, 'utf8');
      const sw = template.replace('__VERSION__', JSON.stringify(version)).replace('__FILES__', JSON.stringify(files));
      await writeFile(join(outDir, 'sw.js'), sw);
      config.logger.info(`sw.js: ${files.length} files, version ${version}`);
    },
  };
}
