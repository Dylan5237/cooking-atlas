import sharp from 'sharp'

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const PROCESSED_MIME = 'image/jpeg'

const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp'])
const FULL_MAX_EDGE = 1600
const THUMB_MAX_EDGE = 320
const MAX_INPUT_PIXELS = 40_000_000

export class InvalidImageError extends Error {
  constructor() {
    super('仅支持 JPEG、PNG 或 WebP 图片')
    this.name = 'InvalidImageError'
  }
}

export type ProcessedImage = {
  bytes: Buffer
  thumb: Buffer
  width: number
  height: number
  mime: typeof PROCESSED_MIME
}

/**
 * 校验真实图片格式，自动按 EXIF 方向旋转，去元数据，限制边长，统一输出 JPEG 并生成缩略图。
 * 数据只存在数据库 BLOB，不落盘到公开目录。
 */
export async function processImage(input: Buffer): Promise<ProcessedImage> {
  if (!Buffer.isBuffer(input) || input.length === 0) throw new InvalidImageError()

  let format: string | undefined
  try {
    const meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, animated: false }).metadata()
    format = meta.format
    if (!meta.width || !meta.height) throw new InvalidImageError()
  } catch (err) {
    if (err instanceof InvalidImageError) throw err
    throw new InvalidImageError()
  }
  if (!format || !ALLOWED_FORMATS.has(format)) throw new InvalidImageError()

  try {
    const full = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, animated: false })
      .rotate()
      .resize({ width: FULL_MAX_EDGE, height: FULL_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82, chromaSubsampling: '4:2:0' })
      .toBuffer({ resolveWithObject: true })

    const thumb = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, animated: false })
      .rotate()
      .resize({ width: THUMB_MAX_EDGE, height: THUMB_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 75 })
      .toBuffer()

    return {
      bytes: full.data,
      thumb,
      width: full.info.width,
      height: full.info.height,
      mime: PROCESSED_MIME,
    }
  } catch {
    throw new InvalidImageError()
  }
}
