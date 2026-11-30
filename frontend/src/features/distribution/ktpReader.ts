/**
 * Reads the KTP on a photo in the browser itself: the photo is not sent
 * anywhere, and the reader's files come from our own server. Loaded only once
 * a KTP is photographed.
 */
import { parseKtps, type KtpLine, type KtpText } from './ktpText';

// Copied there by the build (vite.config.ts).
const FILES = '/static/app/ocr';

type Pass = { mode: '6' | '11'; side: number; red?: boolean };
// The blue pattern of the card disappears in the red channel. One way of
// reading misses what another finds, so the upright photo is read several times.
const passes: Pass[] = [{ mode: '6', side: 2000, red: true }, { mode: '6', side: 2600 }, { mode: '6', side: 1600 }, { mode: '11', side: 2000 }, { mode: '6', side: 2000 }];

/** What several passes read of the same card, the first that found a field counting. */
export function mergeReads(reads: KtpText[][]): KtpText[] {
  // Two cards on one photo are not mixed: the pass that told most of them counts.
  const most = reads.reduce((a, b) => (b.filter((k) => k.nik).length > a.filter((k) => k.nik).length ? b : a), [] as KtpText[]);
  if (most.filter((k) => k.nik).length > 1) return most;
  const merged: KtpText = { nik: '', name: '', occupation: '', address: '', village: '', district: '' };
  for (const [one] of reads) {
    if (!one) continue;
    for (const key of Object.keys(merged) as (keyof KtpText)[]) merged[key] ||= one[key];
  }
  return merged.nik || merged.occupation ? [merged] : [];
}

function draw(image: ImageBitmap, turn: number, { side, red }: Pass): HTMLCanvasElement {
  const scale = side / Math.max(image.width, image.height);
  const w = Math.round(image.width * scale), h = Math.round(image.height * scale);
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = turn % 180 ? [h, w] : [w, h];
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas tidak didukung');
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((turn * Math.PI) / 180);
  ctx.drawImage(image, -w / 2, -h / 2, w, h);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const p = data.data;
  for (let i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = red ? p[i] : p[i] * 0.3 + p[i + 1] * 0.59 + p[i + 2] * 0.11;
  ctx.putImageData(data, 0, 0);
  return canvas;
}

/** Every KTP read off the photo; nothing when it cannot be read. */
export async function readKtp(photo: Blob, cancelled: () => boolean = () => false): Promise<KtpText[]> {
  const { createWorker, PSM } = await import('tesseract.js');
  const worker = await createWorker('ind', 1, { workerPath: `${FILES}/worker.min.js`, corePath: FILES, langPath: FILES, workerBlobURL: false, cacheMethod: 'none' });
  try {
    const image = await createImageBitmap(photo, { imageOrientation: 'from-image' });
    const read = async (turn: number, pass: Pass) => {
      await worker.setParameters({ tessedit_pageseg_mode: pass.mode === '6' ? PSM.SINGLE_BLOCK : PSM.SPARSE_TEXT });
      const { data } = await worker.recognize(draw(image, turn, pass), {}, { blocks: true });
      const lines: KtpLine[] = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines))
        .map(({ text, bbox }) => ({ text: text.trim(), left: bbox.x0, top: bbox.y0, right: bbox.x1, bottom: bbox.y1 }));
      return parseKtps(lines);
    };
    const reads: KtpText[][] = [];
    for (const pass of passes) {
      if (cancelled()) return [];
      reads.push(await read(0, pass));
      const [k] = mergeReads(reads);
      if (k?.nik && k.name && k.occupation) break;
    }
    // A card that lies sideways or upside down.
    for (const turn of [90, 270, 180]) {
      if (cancelled() || reads.some((r) => r.some((k) => k.nik))) break;
      const turned = await read(turn, passes[0]);
      if (turned.some((k) => k.nik)) return turned;
    }
    return mergeReads(reads);
  } finally {
    await worker.terminate();
  }
}
