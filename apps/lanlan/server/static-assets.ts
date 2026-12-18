import fs from 'node:fs'
import path from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'

export type AssetEncoding = 'br' | 'gzip'

export type PrecompressedAsset = {
  contentType: string
  raw: Buffer
  br: Buffer
  gzip: Buffer
}

const ENTRY_ASSET_FILE_RE = /^(?:index|DiningRoom)-[A-Za-z0-9_-]+\.(js|css)$/
const ENTRY_ASSET_PATH_RE = /^\/assets\/(?:index|DiningRoom)-[A-Za-z0-9_-]+\.(?:js|css)$/
const CONTENT_TYPES: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

export function isHashedEntryAssetPath(pathname: string): boolean {
  return ENTRY_ASSET_PATH_RE.test(pathname)
}

/**
 * 启动时读取 dist/assets 下 Vite 入口与登录后 DiningRoom 分块的哈希资源并一次性预压缩到内存。
 * 只放行 index- 与 DiningRoom- 两种前缀；其余资源保持原始静态服务。只接受 dist 真实目录内的普通文件，符号链接或越界路径跳过。
 */
export function loadPrecompressedAssets(distDir: string): Map<string, PrecompressedAsset> {
  const assets = new Map<string, PrecompressedAsset>()
  const assetsDir = path.join(distDir, 'assets')
  let realDist: string
  let entries: fs.Dirent[]
  try {
    realDist = fs.realpathSync(distDir)
    entries = fs.readdirSync(assetsDir, { withFileTypes: true })
  } catch {
    return assets
  }

  for (const entry of entries) {
    if (!entry.isFile() || !ENTRY_ASSET_FILE_RE.test(entry.name)) continue
    const ext = path.extname(entry.name)
    const contentType = CONTENT_TYPES[ext]
    if (!contentType) continue
    try {
      const realFile = fs.realpathSync(path.join(assetsDir, entry.name))
      const relative = path.relative(realDist, realFile)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue
      const raw = fs.readFileSync(realFile)
      assets.set(`/assets/${entry.name}`, {
        contentType,
        raw,
        br: brotliCompressSync(raw, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 9 },
        }),
        gzip: gzipSync(raw, { level: 9 }),
      })
    } catch {
      // 读取失败的单个资源跳过，原始静态服务仍可兜底。
    }
  }
  return assets
}

/** 按 Accept-Encoding 选择 br/gzip；未声明、q=0 或不支持时返回 undefined 走原始字节。 */
export function negotiateEncoding(header: string | string[] | undefined): AssetEncoding | undefined {
  if (header === undefined) return undefined
  const value = Array.isArray(header) ? header.join(',') : header
  if (!value.trim()) return undefined

  const explicit = new Map<string, number>()
  let wildcard: number | undefined
  for (const part of value.split(',')) {
    const coding = part.split(';')[0].trim().toLowerCase()
    if (!coding) continue
    const match = /(?:^|;)\s*q\s*=\s*([^;\s]+)/i.exec(part)
    let q = 1
    if (match) {
      const parsed = Number(match[1])
      q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0
    }
    if (coding === '*') wildcard = q
    else explicit.set(coding, q)
  }

  const qBr = explicit.has('br') ? (explicit.get('br') as number) : (wildcard ?? 0)
  const qGzip = explicit.has('gzip') ? (explicit.get('gzip') as number) : (wildcard ?? 0)
  if (qBr <= 0 && qGzip <= 0) return undefined
  if (qBr <= 0) return 'gzip'
  if (qGzip <= 0) return 'br'
  return qBr >= qGzip ? 'br' : 'gzip'
}
