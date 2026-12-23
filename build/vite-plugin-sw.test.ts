import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { offlineFiles, serviceWorker } from './vite-plugin-sw.ts';

describe('offlineFiles', () => {
  it('puts the page first, then the rest sorted', () => {
    expect(offlineFiles(['index.html', 'build/b.js', 'assets/a.webp'])).toEqual([
      './',
      'assets/a.webp',
      'build/b.js',
      'index.html',
    ]);
  });
  it('is just the page for an empty build', () => {
    expect(offlineFiles([])).toEqual(['./']);
  });
  it.each([
    'sw.js',
    'LICENSE',
    'fonts/LICENSE-FolioSerif.txt',
    'build/app.js.map',
    '.nojekyll',
    'vendor/pdfjs/cmaps/H.bcmap',
  ])('skips %s', (path) => {
    expect(offlineFiles([path])).toEqual(['./']);
  });
  it.each(['build/sw.js', 'vendor/pdfjs/standard_fonts/a.pfb', 'maps.json'])('keeps %s', (path) => {
    expect(offlineFiles([path])).toEqual(['./', path]);
  });
  it('leaves the list given to it alone', () => {
    const paths = ['b', 'a'];
    offlineFiles(paths);
    expect(paths).toEqual(['b', 'a']);
  });
});

describe('serviceWorker plugin', () => {
  let root = '';
  afterEach(() => rm(root, { recursive: true, force: true }));

  const build = async (app: string) => {
    await mkdir(join(root, 'dist', 'build'), { recursive: true });
    await writeFile(join(root, 'dist', 'build', 'app.js'), app);
    const plugin = serviceWorker() as unknown as { configResolved(c: unknown): void; closeBundle(): Promise<void> };
    plugin.configResolved({ root, build: { outDir: 'dist' }, logger: { info: () => {} } });
    await plugin.closeBundle();
    return readFile(join(root, 'dist', 'sw.js'), 'utf8');
  };

  it('writes a worker listing the files, with a version that follows their contents', async () => {
    root = await mkdtemp(join(tmpdir(), 'sw-'));
    const first = await build('one');
    expect(first).toContain('["./","build/app.js"]');
    expect(first).not.toContain('__FILES__');
    expect(await build('one')).toBe(first);
    expect(await build('two')).not.toBe(first);
  });
});
