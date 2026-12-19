import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';

// The KTP reader (features/distribution/ktpReader.ts) fetches its files by name
// from our own origin; a photo never leaves the browser.
const ocrFiles: Plugin = {
  name: 'konkit-ocr-files',
  apply: 'build',
  generateBundle() {
    const modules = path.resolve(__dirname, 'node_modules');
    for (const file of [
      'tesseract.js/dist/worker.min.js',
      ...['', '-simd', '-relaxedsimd'].map((kind) => `tesseract.js-core/tesseract-core${kind}-lstm.wasm.js`),
      '@tesseract.js-data/ind/4.0.0_best_int/ind.traineddata.gz',
    ]) this.emitFile({ type: 'asset', fileName: `ocr/${path.basename(file)}`, source: readFileSync(path.join(modules, file)) });
  },
};

// pdf.js decodes JBIG2 and JPEG 2000 images (what scanners write) with these
// files, fetched by name from pdfjs/ (src/lib/pdfOptions.ts). Without them a
// scanned page draws blank.
const pdfjsDecoders: Plugin = {
  name: 'konkit-pdfjs-decoders',
  apply: 'build',
  generateBundle() {
    const dir = path.resolve(__dirname, 'node_modules/pdfjs-dist/wasm');
    for (const file of readdirSync(dir).filter((name) => !name.startsWith('LICENSE'))) {
      this.emitFile({ type: 'asset', fileName: `pdfjs/${file}`, source: readFileSync(path.join(dir, file)) });
    }
  },
};

export default defineConfig(({ command }) => ({
  // Build disajikan Go di /static/app/; base ini dipakai Vite untuk URL aset
  // runtime (mis. worker pdf.js lewat ?url dan preload chunk lazy).
  base: command === 'build' ? '/static/app/' : '/',
  plugins: [react(), tailwindcss(), ocrFiles, pdfjsDecoders],
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(__dirname, './src') },
      // OpenCV.js shipped inside jscanify, served from our own origin by the
      // document scanner (the docs.opencv.org copy sends no CORS header, so
      // a browser blocks it whenever integrity checking is on). A regex so
      // the "?url" suffix is kept.
      { find: /^opencv-js-asset/, replacement: path.resolve(__dirname, './node_modules/jscanify/src/opencv.js') },
    ],
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    include: ['src/**/*.test.{ts,tsx}'],
    // The signature and NIK-suggestion tests take ~2 s alone but pass the 5 s default when the
    // whole suite runs in parallel on many cores.
    testTimeout: 15000,
  },
  build: {
    outDir: '../web/static/app',
    emptyOutDir: false,
    manifest: true,
  },
}));
