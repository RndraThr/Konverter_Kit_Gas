import { beforeEach, expect, test, vi } from 'vitest';

const heicTo = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ loading: vi.fn(), dismiss: vi.fn(), error: vi.fn() }));
vi.mock('heic-to', () => ({ heicTo }));
vi.mock('sonner', () => ({ toast }));

import { convertHeicToJpeg, HEIC_CONVERT_ERROR, HEIC_CONVERTING_MESSAGE, HeicConversionError, isHeicFile, prepareImageUpload, prepareImageUploads, toUploadableImage } from './heic';

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
// ftyp box: size 24, major brand, minor version, compatible brands.
const ftyp = (major: string, ...compatible: string[]) => {
  const size = 16 + compatible.length * 4;
  return `\0\0\0${String.fromCharCode(size)}ftyp${major}\0\0\0\0${compatible.join('')}rest-of-file`;
};
const file = (parts: BlobPart[], name: string, type = '') => new File(parts, name, { type, lastModified: 1_700_000_000_000 });

beforeEach(() => {
  heicTo.mockReset();
  heicTo.mockResolvedValue(new Blob([JPEG_BYTES], { type: 'image/jpeg' }));
  Object.values(toast).forEach((fn) => fn.mockReset());
});

test('detects HEIC/HEIF by MIME type', async () => {
  expect(await isHeicFile(file(['x'], 'foto', 'image/heic'))).toBe(true);
  expect(await isHeicFile(file(['x'], 'foto', 'image/HEIF'))).toBe(true);
  expect(await isHeicFile(file(['x'], 'foto', 'image/heic-sequence'))).toBe(true);
});

test('detects HEIC/HEIF by extension when the type is empty or odd', async () => {
  expect(await isHeicFile(file(['x'], 'IMG_0001.HEIC'))).toBe(true);
  expect(await isHeicFile(file(['x'], 'IMG_0001.heif', 'application/octet-stream'))).toBe(true);
});

test('detects HEIC/HEIF by the file header whatever its name and type', async () => {
  expect(await isHeicFile(file([ftyp('heic', 'mif1', 'heic')], 'upload', ''))).toBe(true);
  expect(await isHeicFile(file([ftyp('mif1', 'mif1', 'heic')], 'foto.jpg', 'image/jpeg'))).toBe(true);
  expect(await isHeicFile(file([ftyp('msf1', 'msf1')], 'blob', 'application/octet-stream'))).toBe(true);
});

test('does not take other files for HEIC', async () => {
  expect(await isHeicFile(file([JPEG_BYTES], 'foto.jpg', 'image/jpeg'))).toBe(false);
  expect(await isHeicFile(file([ftyp('avif', 'avif', 'mif1', 'miaf')], 'foto.avif', 'image/avif'))).toBe(false);
  expect(await isHeicFile(file([ftyp('mif1', 'avif', 'mif1')], 'foto', ''))).toBe(false);
  expect(await isHeicFile(file([ftyp('isom', 'isom', 'mp41')], 'video.mp4', 'video/mp4'))).toBe(false);
  expect(await isHeicFile(file([ftyp('qt  ', 'qt  ')], 'video.mov', ''))).toBe(false);
  expect(await isHeicFile(file(['%PDF-1.7'], 'scan.pdf', 'application/pdf'))).toBe(false);
  expect(await isHeicFile(file([], 'kosong', ''))).toBe(false);
});

test('passes non-HEIC files through untouched without loading the converter', async () => {
  const jpeg = file([JPEG_BYTES], 'foto.jpg', 'image/jpeg');
  const pdf = file(['%PDF-1.7'], 'scan.pdf', 'application/pdf');
  expect(await toUploadableImage(jpeg)).toBe(jpeg);
  expect(await prepareImageUpload(pdf)).toBe(pdf);
  expect(await prepareImageUploads([jpeg, pdf])).toEqual([jpeg, pdf]);
  expect(heicTo).not.toHaveBeenCalled();
  expect(toast.loading).not.toHaveBeenCalled();
});

test('converts HEIC to a JPEG file named .jpg, keeping its timestamp', async () => {
  const heic = file([ftyp('heic', 'mif1', 'heic')], 'IMG_0001.HEIC', 'image/heic');
  const result = await toUploadableImage(heic);
  expect(heicTo).toHaveBeenCalledWith({ blob: heic, type: 'image/jpeg', quality: 0.9 });
  expect(result).not.toBe(heic);
  expect(result.name).toBe('IMG_0001.jpg');
  expect(result.type).toBe('image/jpeg');
  expect(result.lastModified).toBe(heic.lastModified);
  expect(new Uint8Array(await result.arrayBuffer())).toEqual(JPEG_BYTES);
  expect(toast.loading).toHaveBeenCalledWith(HEIC_CONVERTING_MESSAGE, expect.anything());
  expect(toast.dismiss).toHaveBeenCalled();
});

test('converts a HEIC with an empty type and no extension, as Windows browsers may hand it over', async () => {
  const result = await convertHeicToJpeg(file([ftyp('heix', 'mif1')], 'blob'));
  expect(result.name).toBe('blob.jpg');
});

test('mixed batches keep order and convert only the HEIC files', async () => {
  const jpeg = file([JPEG_BYTES], 'a.jpg', 'image/jpeg');
  const heic = file([ftyp('heic')], 'b.heic', 'image/heic');
  const [first, second] = await prepareImageUploads([jpeg, heic]);
  expect(first).toBe(jpeg);
  expect(second.name).toBe('b.jpg');
  expect(heicTo).toHaveBeenCalledTimes(1);
});

test('a failed conversion gives a clear Indonesian error', async () => {
  heicTo.mockRejectedValue(new Error('HEIF image not found'));
  const heic = file([ftyp('heic')], 'rusak.heic', 'image/heic');
  await expect(toUploadableImage(heic)).rejects.toBeInstanceOf(HeicConversionError);
  await expect(toUploadableImage(heic)).rejects.toThrow(HEIC_CONVERT_ERROR);
  expect(toast.dismiss).toHaveBeenCalled();

  expect(await prepareImageUpload(heic)).toBeNull();
  expect(toast.error).toHaveBeenCalledWith(HEIC_CONVERT_ERROR);

  const onError = vi.fn();
  const jpeg = file([JPEG_BYTES], 'ok.jpg', 'image/jpeg');
  expect(await prepareImageUploads([heic, jpeg], { onError })).toEqual([jpeg]);
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError).toHaveBeenCalledWith(HEIC_CONVERT_ERROR);
});

test('an empty conversion result counts as a failure', async () => {
  heicTo.mockResolvedValue(new Blob([], { type: 'image/jpeg' }));
  await expect(convertHeicToJpeg(file([ftyp('heic')], 'x.heic', 'image/heic'))).rejects.toThrow(HEIC_CONVERT_ERROR);
});
