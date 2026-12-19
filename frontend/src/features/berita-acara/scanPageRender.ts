import * as pdfjs from 'pdfjs-dist';
import { pdfDocumentOptions } from '@/lib/pdfOptions';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * Draws the first page of a (one-page) PDF into canvas, [width] CSS pixels
 * wide, sharp on high-density screens. Loaded on demand with pdf.js.
 */
export async function renderScanPage(blob: Blob, canvas: HTMLCanvasElement, width: number, cancelled: () => boolean) {
  const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), ...pdfDocumentOptions });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const viewport = page.getViewport({ scale: (width / base.width) * ratio });
    if (cancelled()) return;
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, viewport }).promise;
  } finally {
    void task.destroy();
  }
}
