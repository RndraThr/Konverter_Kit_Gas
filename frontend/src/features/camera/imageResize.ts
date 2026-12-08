import { PHOTO_QUALITY_MAX_SIDE, type PhotoQuality } from './watermarkSettings'

const LOGO_MAX_SIDE = 512

function fitSize(width: number, height: number, maxSide: number | null): { width: number; height: number } {
  const longest = Math.max(width, height)
  if (maxSide === null || longest <= maxSide) return { width, height }
  const ratio = maxSide / longest
  return { width: Math.round(width * ratio), height: Math.round(height * ratio) }
}

type Drawable = { width: number; height: number; close?: () => void }

/** Decodes with createImageBitmap, or with an <img> when that fails. */
async function decodeBitmap(source: Blob): Promise<Drawable & CanvasImageSource> {
  return (await createImageBitmap(source)) as ImageBitmap
}

async function decodeElement(source: Blob): Promise<Drawable & CanvasImageSource> {
  const url = URL.createObjectURL(source)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return Object.assign(image, { width: image.naturalWidth, height: image.naturalHeight })
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * True when what was drawn is empty: every sampled pixel transparent or pure
 * black. Safari on iPhone sometimes draws a decoded photo as nothing, which
 * became an all-black JPEG without its watermark (Bangkalan, 2026-12-06).
 */
function looksBlank(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  if (typeof ctx.getImageData !== 'function') return false
  const steps = 8
  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps; j++) {
      const x = Math.min(width - 1, Math.floor((width * i) / steps))
      const y = Math.min(height - 1, Math.floor((height * j) / steps))
      const [r, g, b, a] = ctx.getImageData(x, y, 1, 1).data
      if (a > 0 && (r > 2 || g > 2 || b > 2)) return false
    }
  }
  return true
}

async function renderToBlob(source: Blob, maxSide: number | null, type: string, quality?: number): Promise<Blob> {
  const decoders = [decodeBitmap, decodeElement]
  for (const decode of decoders) {
    let picture: (Drawable & CanvasImageSource) | null = null
    try {
      picture = await decode(source)
    } catch {
      continue
    }
    try {
      const { width, height } = fitSize(picture.width, picture.height, maxSide)
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Canvas tidak didukung')
      ctx.drawImage(picture, 0, 0, width, height)
      if (looksBlank(ctx, width, height)) continue
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error('Gagal mengompres gambar'))),
          type,
          quality,
        )
      })
    } finally {
      picture.close?.()
    }
  }
  // Neither decoder drew it: keep a JPEG as it is rather than send a black one.
  if (source.type === type && source.size > 0) return source
  throw new Error('Foto gagal diproses. Coba ambil ulang.')
}

/** Re-encodes to JPEG `photo.jpg`, longest side capped by the quality preset (never upscaled). */
export async function resizeImage(source: Blob, quality: PhotoQuality): Promise<File> {
  const blob = await renderToBlob(source, PHOTO_QUALITY_MAX_SIDE[quality], 'image/jpeg', quality === 'asli' ? 0.95 : 0.92)
  return new File([blob], 'photo.jpg', { type: 'image/jpeg' })
}

/** Downscales a picked logo to at most 512px and returns it as a PNG data URL. */
export async function downscaleLogo(file: Blob): Promise<string> {
  const blob = await renderToBlob(file, LOGO_MAX_SIDE, 'image/png')
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('Gagal membaca logo'))
    reader.readAsDataURL(blob)
  })
}
