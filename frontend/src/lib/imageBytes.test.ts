import { expect, test } from 'vitest';
import { ensureSendableImage, imageKind } from './imageBytes';

const file = (parts: BlobPart[], name = 'image.jpg', type = 'image/jpeg') => new File(parts, name, { type });

test('reads the real kind from the first bytes, not from the reported type', async () => {
  expect(await imageKind(file([new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 0])]))).toBe('jpeg');
  expect(await imageKind(file([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])]))).toBe('png');
  expect(await imageKind(file(['RIFF\0\0\0\0WEBPVP8 ']))).toBe('webp');
  expect(await imageKind(file(['\0\0\0\x18ftypheic\0\0\0\0']))).toBe('heic');
  expect(await imageKind(file(['hello world, not a photo']))).toBe('other');
  expect(await imageKind(file([]))).toBe('unreadable');
});

test('keeps a real JPEG as it is', async () => {
  const jpeg = file([new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'rest']);
  expect(await ensureSendableImage(jpeg)).toBe(jpeg);
});

test('refuses a photo the browser cannot turn into JPEG', async () => {
  // jsdom cannot decode images, like a phone with a broken file.
  expect(await ensureSendableImage(file(['\0\0\0\x18ftypheic\0\0\0\0']))).toBeNull();
  expect(await ensureSendableImage(file([]))).toBeNull();
});
