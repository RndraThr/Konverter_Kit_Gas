// What a photo really is, read from its first bytes. The type a phone reports
// can be wrong: an iPhone may hand over HEIC or an unreadable file labelled
// image/jpeg, which the server then refuses after it waited in the queue.

export type ImageKind = 'jpeg' | 'png' | 'webp' | 'heic' | 'other' | 'unreadable';

export const UNREADABLE_PHOTO_MESSAGE = 'Foto ini rusak atau formatnya tidak didukung. Hapus lalu ambil ulang fotonya.';

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

export async function imageKind(file: Blob): Promise<ImageKind> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  } catch {
    return 'unreadable';
  }
  if (bytes.length < 4) return 'unreadable';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes[0] === 0x89 && ascii(bytes, 1, 4) === 'PNG') return 'png';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'webp';
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp' && /^(hei|hev|mif|msf|avi)/.test(ascii(bytes, 8, 12))) return 'heic';
  return 'other';
}

export const sendableImage = (kind: ImageKind) => kind === 'jpeg' || kind === 'png' || kind === 'webp';

/** Draws the photo with the browser's own decoder (an <img>, which on iPhones
 * also reads HEIC) and returns it as JPEG. */
async function redrawAsJpeg(file: Blob, maxSide: number | null): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const longest = Math.max(image.naturalWidth, image.naturalHeight);
    if (!longest) throw new Error('empty image');
    const ratio = maxSide && longest > maxSide ? maxSide / longest : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * ratio);
    canvas.height = Math.round(image.naturalHeight * ratio);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('no canvas');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode failed'))), 'image/jpeg', 0.92));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * The photo as a file the server takes (JPEG, PNG or WebP by its bytes), or
 * null when it cannot be read: then the officer is asked to take it again
 * instead of finding out after it waited in the queue.
 */
export async function ensureSendableImage(file: File, maxSide: number | null = 2560): Promise<File | null> {
  const kind = await imageKind(file);
  if (sendableImage(kind)) return file;
  if (kind === 'unreadable') return null;
  try {
    const jpeg = await redrawAsJpeg(file, maxSide);
    if (!sendableImage(await imageKind(jpeg))) return null;
    return new File([jpeg], `${file.name.replace(/\.[^.]+$/, '') || 'foto'}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return null;
  }
}
