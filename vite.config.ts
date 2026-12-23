import { defineConfig } from 'vitest/config';
import { serviceWorker } from './build/vite-plugin-sw.ts';

export default defineConfig({
  // relative, so the app works from any sub-path (GitHub Pages serves it under /folio/)
  base: './',
  build: {
    // (`assets/` is the app's own pictures, in public/)
    assetsDir: 'build',
    target: 'es2022',
    sourcemap: true,
    rolldownOptions: {
      output: {
        // the libraries change far less often than the app: in chunks of their own, a new version of Folio
        // leaves them in the browser's cache
        codeSplitting: {
          groups: [
            { name: 'three', test: /node_modules[\\/]three[\\/]/ },
            { name: 'pdfjs', test: /node_modules[\\/]pdfjs-dist[\\/]/ },
          ],
        },
      },
    },
    // three.js alone is ~700 kB minified; it is one module, cached apart from the app
    chunkSizeWarningLimit: 800,
  },
  plugins: [serviceWorker()],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'build/**/*.test.ts'],
    coverage: { include: ['src/**', 'build/**'], reporter: ['text-summary', 'text'] },
  },
});
