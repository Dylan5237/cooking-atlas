import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import type * as NodeSqlite from 'node:sqlite'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../server/app'
import { loadPrecompressedAssets, negotiateEncoding } from '../server/static-assets'

const nodeRequire = createRequire(import.meta.url)
const { DatabaseSync } = nodeRequire('node:sqlite') as typeof NodeSqlite

vi.mock('../server/modules', () => ({
  applyCommand() {},
  aiCapabilities: () => ({ text: false, vision: false }),
  assist: async () => ({ source: 'local', message: '本地建议' }),
}))

const apps: FastifyInstance[] = []
const tempDirs: string[] = []

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const JS_HASH = 'B7x9K2mQ'
const CSS_HASH = 'C4v8N1pR'
const ROOM_JS_HASH = 'D9x2K7mQ'
const ROOM_CSS_HASH = 'E5w3N8pR'
const JS_PATH = `/assets/index-${JS_HASH}.js`
const CSS_PATH = `/assets/index-${CSS_HASH}.css`
const ROOM_JS_PATH = `/assets/DiningRoom-${ROOM_JS_HASH}.js`
const ROOM_CSS_PATH = `/assets/DiningRoom-${ROOM_CSS_HASH}.css`

function makeFixture() {
  const distDir = tempDir('lanlan-static-dist-')
  fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true })
  const js = [
    '/* lanlan entry bundle fixture */',
    ...Array.from(
      { length: 1600 },
      (_, i) => `export const dish_${i} = { id: ${i}, name: "兰兰餐厅菜品-${i}", tags: ["主厨", "两人份"] }`,
    ),
    'export const marker = "LANLAN_ENTRY_JS"',
  ].join('\n')
  const css = [
    '/* lanlan entry css fixture */',
    ...Array.from(
      { length: 600 },
      (_, i) => `.dish-${i} { color: #6b4f3a; background: #f6f3ec; content: "兰兰餐厅-${i}"; }`,
    ),
    '.marker { content: "LANLAN_ENTRY_CSS"; }',
  ].join('\n')
  const indexHtml = [
    '<!doctype html><html lang="zh-CN"><head>',
    `<link rel="stylesheet" crossorigin href="${CSS_PATH}">`,
    '</head><body><div id="root"></div>',
    `<script type="module" crossorigin src="${JS_PATH}"></script>`,
    '</body></html>',
  ].join('\n')
  const roomJs = [
    '/* lanlan dining room bundle fixture */',
    ...Array.from(
      { length: 1200 },
      (_, i) => `export const meal_${i} = { id: ${i}, title: "兰兰餐厅晚餐-${i}", steps: ["备菜", "下锅"] }`,
    ),
    'export const marker = "LANLAN_DINING_ROOM_JS"',
  ].join('\n')
  const roomCss = [
    '/* lanlan dining room css fixture */',
    ...Array.from(
      { length: 500 },
      (_, i) => `.meal-${i} { color: #3f6148; background: #f6f3ec; content: "兰兰餐厅晚餐-${i}"; }`,
    ),
    '.marker { content: "LANLAN_DINING_ROOM_CSS"; }',
  ].join('\n')
  const chunk = 'export const chunk = "LANLAN_PLAIN_CHUNK"'
  const roomLikeChunk = 'export const roomLike = "LANLAN_ROOM_LIKE_CHUNK"'
  const manifest = JSON.stringify({ name: '兰兰餐厅', display: 'standalone' })
  fs.writeFileSync(path.join(distDir, 'index.html'), indexHtml)
  fs.writeFileSync(path.join(distDir, 'assets', `index-${JS_HASH}.js`), js)
  fs.writeFileSync(path.join(distDir, 'assets', `index-${CSS_HASH}.css`), css)
  fs.writeFileSync(path.join(distDir, 'assets', `DiningRoom-${ROOM_JS_HASH}.js`), roomJs)
  fs.writeFileSync(path.join(distDir, 'assets', `DiningRoom-${ROOM_CSS_HASH}.css`), roomCss)
  fs.writeFileSync(path.join(distDir, 'assets', 'chunk-Zz9.js'), chunk)
  fs.writeFileSync(path.join(distDir, 'assets', 'DiningRoomExtra-Zz9.js'), roomLikeChunk)
  fs.writeFileSync(path.join(distDir, 'manifest.webmanifest'), manifest)

  const outsideDir = tempDir('lanlan-static-outside-')
  const outsideFile = path.join(outsideDir, 'index-outside.js')
  fs.writeFileSync(outsideFile, 'export const secret = "OUTSIDE_DIST_SECRET"')

  return { distDir, js, css, roomJs, roomCss, indexHtml, chunk, roomLikeChunk, manifest, outsideFile }
}

async function openApp(distDir?: string) {
  const dir = tempDir('lanlan-static-db-')
  const dbPath = path.join(dir, 'lanlan.sqlite')
  const app = await buildApp({ dbPath, distDir })
  apps.push(app)
  return { app, dbPath }
}

function postJson(app: FastifyInstance, url: string, payload: unknown, cookie?: string) {
  return app.inject({
    method: 'POST',
    url,
    payload: payload as any,
    headers: {
      'content-type': 'application/json',
      'x-lanlan': '1',
      ...(cookie ? { cookie } : {}),
    },
  })
}

function expectSecurityHeaders(headers: Record<string, unknown>) {
  expect(headers['x-content-type-options']).toBe('nosniff')
  expect(headers['referrer-policy']).toBe('same-origin')
  expect(headers['x-frame-options']).toBe('DENY')
  expect(headers['cross-origin-resource-policy']).toBe('same-origin')
  const csp = String(headers['content-security-policy'])
  expect(csp).toContain("default-src 'self'")
  expect(csp).toContain("script-src 'self'")
  expect(csp).toContain("frame-ancestors 'none'")
}

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop()!
    try {
      await app.close()
    } catch {
      // ignore
    }
  }
})

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('静态入口与 DiningRoom 分块预压缩', () => {
  it('原始客户端拿到未压缩字节，br/gzip 按协商返回且解压一致', async () => {
    const fixture = makeFixture()
    const { app } = await openApp(fixture.distDir)

    const rawJs = await app.inject({ method: 'GET', url: JS_PATH })
    expect(rawJs.statusCode).toBe(200)
    expect(rawJs.headers['content-encoding']).toBeUndefined()
    expect(rawJs.headers['vary']).toBe('Accept-Encoding')
    expect(rawJs.headers['content-type']).toBe('application/javascript; charset=utf-8')
    expect(rawJs.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(Number(rawJs.headers['content-length'])).toBe(Buffer.byteLength(fixture.js))
    expect(rawJs.rawPayload.equals(Buffer.from(fixture.js))).toBe(true)
    expectSecurityHeaders(rawJs.headers)

    const brJs = await app.inject({
      method: 'GET',
      url: JS_PATH,
      headers: { 'accept-encoding': 'gzip, deflate, br' },
    })
    expect(brJs.statusCode).toBe(200)
    expect(brJs.headers['content-encoding']).toBe('br')
    expect(brJs.headers['vary']).toBe('Accept-Encoding')
    expect(brJs.headers['content-type']).toBe(rawJs.headers['content-type'])
    expect(brJs.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(Number(brJs.headers['content-length'])).toBe(brJs.rawPayload.length)
    expect(brJs.rawPayload.length).toBeLessThan(rawJs.rawPayload.length)
    expect(brotliDecompressSync(brJs.rawPayload).equals(rawJs.rawPayload)).toBe(true)
    expectSecurityHeaders(brJs.headers)

    const gzipJs = await app.inject({
      method: 'GET',
      url: JS_PATH,
      headers: { 'accept-encoding': 'gzip' },
    })
    expect(gzipJs.statusCode).toBe(200)
    expect(gzipJs.headers['content-encoding']).toBe('gzip')
    expect(gzipJs.headers['vary']).toBe('Accept-Encoding')
    expect(Number(gzipJs.headers['content-length'])).toBe(gzipJs.rawPayload.length)
    expect(gzipJs.rawPayload.length).toBeLessThan(rawJs.rawPayload.length)
    expect(gunzipSync(gzipJs.rawPayload).equals(rawJs.rawPayload)).toBe(true)
    expectSecurityHeaders(gzipJs.headers)

    const rawCss = await app.inject({ method: 'GET', url: CSS_PATH })
    expect(rawCss.statusCode).toBe(200)
    expect(rawCss.headers['content-type']).toBe('text/css; charset=utf-8')
    expect(rawCss.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(rawCss.rawPayload.equals(Buffer.from(fixture.css))).toBe(true)

    const brCss = await app.inject({ method: 'GET', url: CSS_PATH, headers: { 'accept-encoding': 'br' } })
    expect(brCss.headers['content-encoding']).toBe('br')
    expect(brCss.headers['content-type']).toBe('text/css; charset=utf-8')
    expect(brCss.headers['vary']).toBe('Accept-Encoding')
    expect(Number(brCss.headers['content-length'])).toBe(brCss.rawPayload.length)
    expect(brotliDecompressSync(brCss.rawPayload).equals(rawCss.rawPayload)).toBe(true)

    const gzipCss = await app.inject({ method: 'GET', url: CSS_PATH, headers: { 'accept-encoding': 'gzip' } })
    expect(gzipCss.headers['content-encoding']).toBe('gzip')
    expect(gunzipSync(gzipCss.rawPayload).equals(rawCss.rawPayload)).toBe(true)

    // 原始文件始终是实体对照：压缩响应明显变小且解压后完全一致。
    expect(brJs.rawPayload.length).toBeLessThan(gzipJs.rawPayload.length)
    expect(brCss.rawPayload.length).toBeLessThan(gzipCss.rawPayload.length)

    const rawRoomJs = await app.inject({ method: 'GET', url: ROOM_JS_PATH })
    expect(rawRoomJs.statusCode).toBe(200)
    expect(rawRoomJs.headers['content-encoding']).toBeUndefined()
    expect(rawRoomJs.headers['vary']).toBe('Accept-Encoding')
    expect(rawRoomJs.headers['content-type']).toBe('application/javascript; charset=utf-8')
    expect(rawRoomJs.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(rawRoomJs.rawPayload.equals(Buffer.from(fixture.roomJs))).toBe(true)
    expectSecurityHeaders(rawRoomJs.headers)

    const brRoomJs = await app.inject({
      method: 'GET',
      url: ROOM_JS_PATH,
      headers: { 'accept-encoding': 'gzip, deflate, br' },
    })
    expect(brRoomJs.statusCode).toBe(200)
    expect(brRoomJs.headers['content-encoding']).toBe('br')
    expect(brRoomJs.headers['vary']).toBe('Accept-Encoding')
    expect(brRoomJs.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(Number(brRoomJs.headers['content-length'])).toBe(brRoomJs.rawPayload.length)
    expect(brRoomJs.rawPayload.length).toBeLessThan(rawRoomJs.rawPayload.length)
    expect(brotliDecompressSync(brRoomJs.rawPayload).equals(rawRoomJs.rawPayload)).toBe(true)
    expectSecurityHeaders(brRoomJs.headers)

    const gzipRoomJs = await app.inject({
      method: 'GET',
      url: ROOM_JS_PATH,
      headers: { 'accept-encoding': 'gzip' },
    })
    expect(gzipRoomJs.statusCode).toBe(200)
    expect(gzipRoomJs.headers['content-encoding']).toBe('gzip')
    expect(gzipRoomJs.headers['vary']).toBe('Accept-Encoding')
    expect(gunzipSync(gzipRoomJs.rawPayload).equals(rawRoomJs.rawPayload)).toBe(true)
    expect(brRoomJs.rawPayload.length).toBeLessThan(gzipRoomJs.rawPayload.length)
    expectSecurityHeaders(gzipRoomJs.headers)

    const rawRoomCss = await app.inject({ method: 'GET', url: ROOM_CSS_PATH })
    expect(rawRoomCss.statusCode).toBe(200)
    expect(rawRoomCss.headers['content-encoding']).toBeUndefined()
    expect(rawRoomCss.headers['content-type']).toBe('text/css; charset=utf-8')
    expect(rawRoomCss.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(rawRoomCss.rawPayload.equals(Buffer.from(fixture.roomCss))).toBe(true)
    expectSecurityHeaders(rawRoomCss.headers)

    const brRoomCss = await app.inject({
      method: 'GET',
      url: ROOM_CSS_PATH,
      headers: { 'accept-encoding': 'br' },
    })
    expect(brRoomCss.statusCode).toBe(200)
    expect(brRoomCss.headers['content-encoding']).toBe('br')
    expect(brRoomCss.headers['content-type']).toBe('text/css; charset=utf-8')
    expect(brRoomCss.headers['vary']).toBe('Accept-Encoding')
    expect(brRoomCss.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(Number(brRoomCss.headers['content-length'])).toBe(brRoomCss.rawPayload.length)
    expect(brotliDecompressSync(brRoomCss.rawPayload).equals(rawRoomCss.rawPayload)).toBe(true)
    expectSecurityHeaders(brRoomCss.headers)

    const gzipRoomCss = await app.inject({
      method: 'GET',
      url: ROOM_CSS_PATH,
      headers: { 'accept-encoding': 'gzip' },
    })
    expect(gzipRoomCss.statusCode).toBe(200)
    expect(gzipRoomCss.headers['content-encoding']).toBe('gzip')
    expect(gzipRoomCss.headers['vary']).toBe('Accept-Encoding')
    expect(gunzipSync(gzipRoomCss.rawPayload).equals(rawRoomCss.rawPayload)).toBe(true)
    expect(brRoomCss.rawPayload.length).toBeLessThan(gzipRoomCss.rawPayload.length)
    expectSecurityHeaders(gzipRoomCss.headers)
  })

  it('Accept-Encoding 权重与 q=0 拒绝', async () => {
    const fixture = makeFixture()
    const { app } = await openApp(fixture.distDir)

    const cases: Array<[string | undefined, 'br' | 'gzip' | undefined]> = [
      [undefined, undefined],
      ['', undefined],
      ['identity', undefined],
      ['deflate', undefined],
      ['gzip', 'gzip'],
      ['br', 'br'],
      ['GZIP;q=0.8', 'gzip'],
      ['gzip, br', 'br'],
      ['br;q=0.5, gzip;q=0.9', 'gzip'],
      ['gzip;q=0.5, br;q=0.9', 'br'],
      ['br;q=0, gzip', 'gzip'],
      ['gzip;q=0, br', 'br'],
      ['br;q=0, gzip;q=0', undefined],
      ['br;q=0, gzip;q=0, identity', undefined],
      ['*;q=0', undefined],
      ['gzip;q=0', undefined],
      ['gzip;q=900', undefined],
    ]
    expect(negotiateEncoding('br;q=0, gzip')).toBe('gzip')
    expect(negotiateEncoding('br;q=0')).toBeUndefined()
    expect(negotiateEncoding('br, gzip;q=0')).toBe('br')
    expect(negotiateEncoding('*;q=0.5')).toBe('br')

    for (const [header, expected] of cases) {
      const res = await app.inject({
        method: 'GET',
        url: JS_PATH,
        headers: header === undefined ? {} : { 'accept-encoding': header },
      })
      expect(res.statusCode).toBe(200)
      expect(res.headers['vary']).toBe('Accept-Encoding')
      expect(res.headers['content-encoding']).toBe(expected)
      expect(Number(res.headers['content-length'])).toBe(res.rawPayload.length)
      if (expected === 'br') {
        expect(brotliDecompressSync(res.rawPayload).equals(Buffer.from(fixture.js))).toBe(true)
      } else if (expected === 'gzip') {
        expect(gunzipSync(res.rawPayload).equals(Buffer.from(fixture.js))).toBe(true)
      } else {
        expect(res.rawPayload.equals(Buffer.from(fixture.js))).toBe(true)
      }
    }
  })

  it('HEAD 返回与 GET 一致的协商头与长度且无响应体', async () => {
    const fixture = makeFixture()
    const { app } = await openApp(fixture.distDir)

    const getBr = await app.inject({ method: 'GET', url: JS_PATH, headers: { 'accept-encoding': 'br' } })
    const headBr = await app.inject({ method: 'HEAD', url: JS_PATH, headers: { 'accept-encoding': 'br' } })
    expect(headBr.statusCode).toBe(200)
    expect(headBr.rawPayload.length).toBe(0)
    expect(headBr.headers['content-encoding']).toBe('br')
    expect(headBr.headers['content-length']).toBe(getBr.headers['content-length'])
    expect(headBr.headers['content-type']).toBe(getBr.headers['content-type'])
    expect(headBr.headers['vary']).toBe('Accept-Encoding')
    expect(headBr.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expectSecurityHeaders(headBr.headers)

    const headRaw = await app.inject({ method: 'HEAD', url: CSS_PATH })
    expect(headRaw.statusCode).toBe(200)
    expect(headRaw.rawPayload.length).toBe(0)
    expect(headRaw.headers['content-encoding']).toBeUndefined()
    expect(headRaw.headers['content-type']).toBe('text/css; charset=utf-8')
    expect(Number(headRaw.headers['content-length'])).toBe(Buffer.byteLength(fixture.css))
    expect(headRaw.headers['vary']).toBe('Accept-Encoding')
    expect(headRaw.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expectSecurityHeaders(headRaw.headers)
  })

  it('index.html 与 SPA 回退可重新验证，不常驻缓存也不被压缩', async () => {
    const fixture = makeFixture()
    const { app } = await openApp(fixture.distDir)

    for (const url of ['/', '/index.html', '/meals/lunch']) {
      const res = await app.inject({ method: 'GET', url, headers: { 'accept-encoding': 'gzip, br' } })
      expect(res.statusCode).toBe(200)
      expect(res.headers['content-type']).toBe('text/html; charset=utf-8')
      expect(res.headers['content-encoding']).toBeUndefined()
      expect(res.headers['cache-control']).toBe('no-cache')
      expect(res.headers['etag']).toBeTruthy()
      expect(res.rawPayload.equals(Buffer.from(fixture.indexHtml))).toBe(true)
      expectSecurityHeaders(res.headers)

      const revalidated = await app.inject({
        method: 'GET',
        url,
        headers: { 'if-none-match': String(res.headers['etag']) },
      })
      expect(revalidated.statusCode).toBe(304)
      expect(revalidated.rawPayload.length).toBe(0)
    }

    const spaHead = await app.inject({ method: 'HEAD', url: '/meals/lunch' })
    expect(spaHead.statusCode).toBe(200)
    expect(spaHead.rawPayload.length).toBe(0)
    expect(spaHead.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(spaHead.headers['cache-control']).toBe('no-cache')
    expect(Number(spaHead.headers['content-length'])).toBe(Buffer.byteLength(fixture.indexHtml))
  })

  it('非入口静态资源、动态接口与私有照片不压缩并保持隔离与响应策略', async () => {
    const fixture = makeFixture()
    const { app, dbPath } = await openApp(fixture.distDir)

    const chunk = await app.inject({
      method: 'GET',
      url: '/assets/chunk-Zz9.js',
      headers: { 'accept-encoding': 'gzip, br' },
    })
    expect(chunk.statusCode).toBe(200)
    expect(chunk.headers['content-encoding']).toBeUndefined()
    expect(String(chunk.headers['cache-control'])).not.toContain('immutable')
    expect(chunk.body).toBe(fixture.chunk)

    const roomLike = await app.inject({
      method: 'GET',
      url: '/assets/DiningRoomExtra-Zz9.js',
      headers: { 'accept-encoding': 'gzip, br' },
    })
    expect(roomLike.statusCode).toBe(200)
    expect(roomLike.headers['content-encoding']).toBeUndefined()
    expect(String(roomLike.headers['cache-control'])).not.toContain('immutable')
    expect(roomLike.body).toBe(fixture.roomLikeChunk)

    const manifest = await app.inject({
      method: 'GET',
      url: '/manifest.webmanifest',
      headers: { 'accept-encoding': 'br' },
    })
    expect(manifest.statusCode).toBe(200)
    expect(manifest.headers['content-encoding']).toBeUndefined()
    expect(manifest.body).toBe(fixture.manifest)

    const config = await app.inject({
      method: 'GET',
      url: '/lanlan-api/config',
      headers: { 'accept-encoding': 'gzip, br' },
    })
    expect(config.statusCode).toBe(200)
    expect(config.headers['content-encoding']).toBeUndefined()
    expect(config.headers['cache-control']).toBe('no-store')
    expect(config.headers['vary']).toBeUndefined()
    expect(config.json()).toEqual({ setupRequired: false })
    expectSecurityHeaders(config.headers)

    const created = await postJson(app, '/lanlan-api/auth', {
      action: 'create',
      username: 'chef_static_compress',
      password: 'password123',
    })
    expect(created.statusCode).toBe(200)
    const rawSetCookie = created.headers['set-cookie']
    const setCookie = Array.isArray(rawSetCookie) ? rawSetCookie[0] : String(rawSetCookie)
    const cookie = setCookie.split(';')[0]
    const chef = created.json()

    const state = await app.inject({
      method: 'GET',
      url: '/lanlan-api/state',
      headers: { cookie, 'accept-encoding': 'gzip, br' },
    })
    expect(state.statusCode).toBe(200)
    expect(state.headers['content-encoding']).toBeUndefined()
    expect(state.headers['cache-control']).toBe('no-store')
    expect(state.headers['vary']).toBeUndefined()
    expect(state.json().id).toBe(chef.id)
    expectSecurityHeaders(state.headers)

    const photoBytes = Buffer.from('PRIVATE_PHOTO_BYTES_'.repeat(40))
    const db = new DatabaseSync(dbPath)
    try {
      db.prepare(
        'INSERT INTO photos (id, restaurant_id, mime, width, height, bytes, thumb, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run('ph_static_test', chef.id, 'image/jpeg', 1, 1, photoBytes, photoBytes, new Date().toISOString())
    } finally {
      db.close()
    }
    const photo = await app.inject({
      method: 'GET',
      url: '/lanlan-api/photo/ph_static_test',
      headers: { cookie, 'accept-encoding': 'gzip, br' },
    })
    expect(photo.statusCode).toBe(200)
    expect(photo.headers['content-type']).toBe('image/jpeg')
    expect(photo.headers['content-encoding']).toBeUndefined()
    expect(photo.headers['cache-control']).toBe('private, no-store')
    expect(photo.headers['vary']).toBeUndefined()
    expect(photo.rawPayload.equals(photoBytes)).toBe(true)
    expectSecurityHeaders(photo.headers)

    const noAuth = await app.inject({
      method: 'GET',
      url: '/lanlan-api/photo/ph_static_test',
      headers: { 'accept-encoding': 'br' },
    })
    expect(noAuth.statusCode).toBe(401)
    expect(noAuth.headers['content-encoding']).toBeUndefined()
    expect(noAuth.headers['cache-control']).toBe('private, no-store')
  })

  it('只从 dist 内读取真实入口文件，越界路径与外部符号链接不进入预压缩表', async () => {
    const fixture = makeFixture()
    const distAssets = path.join(fixture.distDir, 'assets')
    let symlinkCreated = false
    try {
      fs.symlinkSync(fixture.outsideFile, path.join(distAssets, 'index-outside1234.js'), 'file')
      symlinkCreated = true
    } catch {
      // Windows 无权限时跳过符号链接子断言
    }

    const assets = loadPrecompressedAssets(fixture.distDir)
    expect([...assets.keys()].sort()).toEqual([CSS_PATH, JS_PATH, ROOM_CSS_PATH, ROOM_JS_PATH].sort())
    if (symlinkCreated) expect(assets.has('/assets/index-outside1234.js')).toBe(false)

    const missing = loadPrecompressedAssets(path.join(fixture.distDir, 'does-not-exist'))
    expect(missing.size).toBe(0)

    const { app } = await openApp(fixture.distDir)
    const traversal = await app.inject({
      method: 'GET',
      url: '/assets/..%2f..%2findex-outside.js',
      headers: { 'accept-encoding': 'br' },
    })
    expect(traversal.body).not.toContain('OUTSIDE_DIST_SECRET')
    expect(traversal.headers['content-encoding']).toBeUndefined()

    const missingAsset = await app.inject({ method: 'GET', url: '/assets/index-missing1.js' })
    expect(missingAsset.statusCode).toBe(404)
    expect(String(missingAsset.headers['cache-control'] || '')).not.toContain('immutable')
  })

  it('sw.js 返回 no-cache 以便发版后浏览器及时检查更新', async () => {
    const fixture = makeFixture()
    fs.writeFileSync(path.join(fixture.distDir, 'sw.js'), 'self.addEventListener("fetch", () => {})')
    const { app } = await openApp(fixture.distDir)
    const res = await app.inject({ method: 'GET', url: '/sw.js' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('no-cache')
  })
})
