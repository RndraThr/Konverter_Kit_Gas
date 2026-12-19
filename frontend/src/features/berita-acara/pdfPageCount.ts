import * as pdfjs from 'pdfjs-dist';
import { pdfDocumentOptions } from '@/lib/pdfOptions';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** Number of pages of a PDF (loaded on demand: pdf.js stays out of the main bundle). */
export async function countPdfPages(blob: Blob): Promise<number> {
  const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), ...pdfDocumentOptions });
  try {
    return (await task.promise).numPages;
  } finally {
    void task.destroy();
  }
}
