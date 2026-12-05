import { toast } from 'sonner';

// Foto HEIC/HEIF (bawaan iPhone) diubah ke JPEG di browser sebelum diunggah,
// jadi server tetap hanya menerima JPEG/PNG/WebP dan tidak ikut terbebani.
// Pustaka pengonversi (heic-to, libheif) besar, maka baru dimuat saat ada
// berkas HEIC yang dipilih.

/** Tambahan untuk atribut `accept` pada input berkas gambar. */
export const HEIC_ACCEPT = '.heic,.heif,image/heic,image/heif';
export const HEIC_CONVERTING_MESSAGE = 'Mengonversi HEIC…';
export const HEIC_CONVERT_ERROR = 'Foto HEIC tidak dapat diubah ke JPG. Ubah foto ke JPG di ponsel atau ambil ulang, lalu unggah lagi.';
const JPEG_QUALITY = 0.9;

export class HeicConversionError extends Error {
  constructor(cause?: unknown) {
    super(HEIC_CONVERT_ERROR, { cause });
    this.name = 'HeicConversionError';
  }
}

const HEIC_TYPES = new Set(['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence']);
const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs']);
// Merek umum HEIF; dipakai juga oleh AVIF, jadi dilihat merek pendampingnya.
const GENERIC_BRANDS = new Set(['mif1', 'mif2', 'msf1']);
const AVIF_BRANDS = new Set(['avif', 'avis']);

const ascii = (bytes: Uint8Array, from: number) => String.fromCharCode(...bytes.subarray(from, from + 4));

/** Reads the ISO-BMFF `ftyp` box: a HEIC/HEIF photo, whatever type or name the browser gave it. */
async function hasHeicHeader(file: Blob): Promise<boolean> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  } catch {
    return false;
  }
  if (bytes.length < 12 || ascii(bytes, 4) !== 'ftyp') return false;
  const boxSize = Math.min(bytes.length, ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0 || bytes.length);
  const major = ascii(bytes, 8);
  const compatible: string[] = [];
  for (let at = 16; at + 4 <= boxSize; at += 4) compatible.push(ascii(bytes, at));
  const brands = [major, ...compatible];
  if (brands.some((brand) => HEIC_BRANDS.has(brand))) return true;
  return GENERIC_BRANDS.has(major) && !brands.some((brand) => AVIF_BRANDS.has(brand));
}

/** HEIC/HEIF by MIME type, by extension, or by its first bytes (Windows browsers often report an empty or wrong type). */
export async function isHeicFile(file: File): Promise<boolean> {
  if (HEIC_TYPES.has(file.type.toLowerCase())) return true;
  if (/\.hei[cf]$/i.test(file.name)) return true;
  const type = file.type.toLowerCase();
  if (type.startsWith('video/') || type === 'application/pdf') return false;
  return hasHeicHeader(file);
}

const jpegName = (name: string) => `${name.replace(/\.[^./\\]*$/, '') || 'foto'}.jpg`;

/** Converts a HEIC/HEIF file to JPEG (the primary image when it holds several). */
export async function convertHeicToJpeg(file: File): Promise<File> {
  try {
    const { heicTo } = await import('heic-to');
    const jpeg = await heicTo({ blob: file, type: 'image/jpeg', quality: JPEG_QUALITY });
    if (!jpeg.size) throw new Error('empty result');
    return new File([jpeg], jpegName(file.name), { type: 'image/jpeg', lastModified: file.lastModified });
  } catch (cause) {
    throw new HeicConversionError(cause);
  }
}

// One loading toast while any conversion runs.
const TOAST_ID = 'heic-convert';
let converting = 0;
function startConverting() {
  if (converting++ === 0) toast.loading(HEIC_CONVERTING_MESSAGE, { id: TOAST_ID });
}
function stopConverting() {
  if (--converting === 0) toast.dismiss(TOAST_ID);
}

/** The file as it should be uploaded: HEIC/HEIF becomes JPEG, anything else is returned untouched. */
export async function toUploadableImage(file: File): Promise<File> {
  if (!(await isHeicFile(file))) return file;
  startConverting();
  try {
    return await convertHeicToJpeg(file);
  } finally {
    stopConverting();
  }
}

type PrepareOptions = {
  /** Where the error is shown; a toast by default. */
  onError?: (message: string) => void;
};

const showError = (options: PrepareOptions, message: string) => (options.onError ? options.onError(message) : toast.error(message));

/** Like toUploadableImage, but shows the error itself and returns null when the HEIC cannot be converted. */
export async function prepareImageUpload(file: File, options: PrepareOptions = {}): Promise<File | null> {
  try {
    return await toUploadableImage(file);
  } catch (error) {
    const message = error instanceof Error ? error.message : HEIC_CONVERT_ERROR;
    showError(options, message);
    return null;
  }
}

/** Prepares several files one after another (HEIC decoding takes a lot of memory); the ones that fail are left out. */
export async function prepareImageUploads(files: Iterable<File> | ArrayLike<File> | null | undefined, options: PrepareOptions = {}): Promise<File[]> {
  const ready: File[] = [];
  let failed = '';
  for (const file of Array.from(files ?? [])) {
    const prepared = await prepareImageUpload(file, { onError: (message) => { failed = message; } });
    if (prepared) ready.push(prepared);
  }
  if (failed) showError(options, failed);
  return ready;
}
