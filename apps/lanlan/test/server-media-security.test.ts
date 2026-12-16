import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import type * as NodeSqlite from 'node:sqlite'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import sharp from 'sharp'
import { buildApp } from '../server/app'

const nodeRequire = createRequire(import.meta.url)
const { DatabaseSync } = nodeRequire('node:sqlite') as typeof NodeSqlite

vi.mock('../server/modules', () => ({
  applyCommand() {},
  aiCapabilities: () => ({ text: false, vision: false }),
  assist: async () => ({ source: 'local', message: '本地建议' }),
}))

const apps: FastifyInstance[] = []
const tempDirs: string[] = []

function tempDir(prefix = 'lanlan-media-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function openApp(options: { distDir?: string } = {}) {
  const dir = tempDir()
  const dbPath = path.join(dir, 'lanlan.sqlite')
  const app = await buildApp({ dbPath, ...options })
  apps.push(app)
  return { app, dbPath, dir }
}

function cookieOf(res: LightMyRequestResponse): string {
  const raw = res.headers['set-cookie']
  const line = Array.isArray(raw) ? raw[0] : raw
  if (!line) throw new Error('missing set-cookie')
  return line.split(';')[0]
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

async function createChef(app: FastifyInstance, username: string) {
  const res = await postJson(app, '/lanlan-api/auth', { action: 'create', username, password: 'password123' })
  expect(res.statusCode).toBe(200)
  return { cookie: cookieOf(res), state: res.json() }
}

async function joinTaster(app: FastifyInstance, username: string, code: string) {
  const res = await postJson(app, '/lanlan-api/auth', { action: 'join', username, password: 'password123', code })
  expect(res.statusCode).toBe(200)
  return { cookie: cookieOf(res), state: res.json() }
}

async function uploadPart(
  app: FastifyInstance,
  cookie: string | undefined,
  parts: Array<{ field: string; bytes: Buffer; filename: string; type: string }>,
) {
  const form = new FormData()
  for (const part of parts) {
    form.append(part.field, new Blob([new Uint8Array(part.bytes)], { type: part.type }), part.filename)
  }
  const request = new Request('http://localhost/lanlan-api/photo', { method: 'POST', body: form })
  const payload = Buffer.from(await request.arrayBuffer())
  const contentType = request.headers.get('content-type') || 'multipart/form-data'
  return app.inject({
    method: 'POST',
    url: '/lanlan-api/photo',
    payload,
    headers: {
      'content-type': contentType,
      'x-lanlan': '1',
      ...(cookie ? { cookie } : {}),
    },
  })
}

async function uploadImage(app: FastifyInstance, cookie: string, bytes: Buffer, filename = 'dish.jpg', type = 'image/jpeg') {
  return uploadPart(app, cookie, [{ field: 'file', bytes, filename, type }])
}

async function orientedJpeg(): Promise<Buffer> {
  return sharp({
    create: { width: 2000, height: 1000, channels: 3, background: { r: 120, g: 80, b: 60 } },
  })
    .jpeg()
    .withMetadata({ orientation: 6, exif: { IFD0: { Make: 'TestCam', Model: 'ModelX' } } })
    .toBuffer()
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

describe('私有图片：上传、旋转、去元数据、缩放与缩略图', () => {
  it('JPEG 按 EXIF 旋转并去元数据，输出入库 BLOB 与缩略图；支持 PNG/WebP', async () => {
    const { app, dbPath } = await openApp()
    const chef = await createChef(app, 'chef_img')
    const taster = await joinTaster(app, 'taster_img', chef.state.invite.code)

    const original = await orientedJpeg()
    const originalMeta = await sharp(original).metadata()
    expect(originalMeta.orientation).toBe(6)
    expect(originalMeta.exif).toBeDefined()
    expect(originalMeta.width).toBe(2000)
    expect(originalMeta.height).toBe(1000)

    const upload = await uploadImage(app, chef.cookie, original, 'dish.jpg', 'image/jpeg')
    expect(upload.statusCode).toBe(200)
    const id = upload.json().id
    expect(id).toMatch(/^ph_/)

    const fullRes = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${id}`, headers: { cookie: taster.cookie } })
    expect(fullRes.statusCode).toBe(200)
    expect(fullRes.headers['content-type']).toBe('image/jpeg')
    expect(fullRes.headers['x-content-type-options']).toBe('nosniff')
    expect(String(fullRes.headers['cache-control'])).toBe('private, no-store')
    expect(fullRes.headers['vary']).toBeUndefined()
    expect(fullRes.headers['x-frame-options']).toBe('DENY')
    expect(fullRes.headers['x-robots-tag']).toBe('noindex, nofollow')
    expect(fullRes.headers['cross-origin-resource-policy']).toBe('same-origin')
    expect(String(fullRes.headers['content-security-policy'])).toContain("frame-ancestors 'none'")
    const fullMeta = await sharp(fullRes.rawPayload).metadata()
    expect(fullMeta.format).toBe('jpeg')
    expect(fullMeta.width).toBe(800)
    expect(fullMeta.height).toBe(1600)
    expect(fullMeta.orientation).toBeUndefined()
    expect(fullMeta.exif).toBeUndefined()
    expect(fullMeta.icc).toBeUndefined()
    expect(fullMeta.hasProfile).toBe(false)

    const thumbRes = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${id}?size=thumb`, headers: { cookie: chef.cookie } })
    expect(thumbRes.statusCode).toBe(200)
    const thumbMeta = await sharp(thumbRes.rawPayload).metadata()
    expect(thumbMeta.format).toBe('jpeg')
    expect(thumbMeta.width).toBe(160)
    expect(thumbMeta.height).toBe(320)
    expect(thumbMeta.exif).toBeUndefined()
    expect(thumbRes.rawPayload.length).toBeLessThan(fullRes.rawPayload.length)

    const otherSize = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${id}?size=large`, headers: { cookie: chef.cookie } })
    expect(otherSize.statusCode).toBe(200)
    expect(otherSize.rawPayload.equals(fullRes.rawPayload)).toBe(true)

    const db = new DatabaseSync(dbPath, { readOnly: true })
    const row = db
      .prepare('SELECT restaurant_id, mime, width, height, length(bytes) AS blen, length(thumb) AS tlen, typeof(bytes) AS btype FROM photos WHERE id = ?')
      .get(id) as { restaurant_id: string; mime: string; width: number; height: number; blen: number; tlen: number; btype: string }
    db.close()
    expect(row.restaurant_id).toBe(chef.state.id)
    expect(row.mime).toBe('image/jpeg')
    expect(row.width).toBe(800)
    expect(row.height).toBe(1600)
    expect(row.btype).toBe('blob')
    expect(row.blen).toBe(fullRes.rawPayload.length)
    expect(row.tlen).toBe(thumbRes.rawPayload.length)
    expect(row.blen).toBeGreaterThan(0)
    expect(row.tlen).toBeGreaterThan(0)

    const png = await sharp({ create: { width: 120, height: 80, channels: 4, background: { r: 10, g: 200, b: 30, alpha: 1 } } })
      .png()
      .toBuffer()
    const pngUp = await uploadImage(app, taster.cookie, png, 'a.png', 'image/png')
    expect(pngUp.statusCode).toBe(200)
    const pngOut = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${pngUp.json().id}`, headers: { cookie: chef.cookie } })
    expect(pngOut.statusCode).toBe(200)
    expect(pngOut.headers['content-type']).toBe('image/jpeg')
    const pngMeta = await sharp(pngOut.rawPayload).metadata()
    expect(pngMeta.width).toBe(120)
    expect(pngMeta.height).toBe(80)

    const webp = await sharp({ create: { width: 90, height: 60, channels: 3, background: { r: 30, g: 40, b: 220 } } })
      .webp()
      .toBuffer()
    const webpUp = await uploadImage(app, chef.cookie, webp, 'a.webp', 'image/webp')
    expect(webpUp.statusCode).toBe(200)
    const webpOut = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${webpUp.json().id}`, headers: { cookie: chef.cookie } })
    expect(webpOut.statusCode).toBe(200)
    expect((await sharp(webpOut.rawPayload).metadata()).format).toBe('jpeg')
  })

  it('不合规文件：非图片/不支持格式 415，超 10 MiB 413，多文件/无文件/字段错误 400', async () => {
    const { app } = await openApp()
    const chef = await createChef(app, 'chef_badimg')

    const notImage = await uploadImage(app, chef.cookie, Buffer.from('hello not an image'), 'a.jpg', 'image/jpeg')
    expect(notImage.statusCode).toBe(415)
    expect(notImage.json().error).toBe('INVALID_IMAGE')

    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>')
    const svgRes = await uploadImage(app, chef.cookie, svg, 'a.svg', 'image/svg+xml')
    expect(svgRes.statusCode).toBe(415)

    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
    const gifRes = await uploadImage(app, chef.cookie, gif, 'a.gif', 'image/gif')
    expect(gifRes.statusCode).toBe(415)

    const tooBig = Buffer.alloc(10 * 1024 * 1024 + 16, 1)
    const bigRes = await uploadImage(app, chef.cookie, tooBig, 'big.jpg', 'image/jpeg')
    expect(bigRes.statusCode).toBe(413)
    expect(bigRes.json().error).toBe('FILE_TOO_LARGE')

    const tiny = await sharp({ create: { width: 10, height: 10, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .jpeg()
      .toBuffer()
    const multi = await uploadPart(app, chef.cookie, [
      { field: 'file', bytes: tiny, filename: 'a.jpg', type: 'image/jpeg' },
      { field: 'file', bytes: tiny, filename: 'b.jpg', type: 'image/jpeg' },
    ])
    expect(multi.statusCode).toBe(400)
    expect(multi.json().error).toBe('MULTIPLE_FILES')

    const none = await uploadPart(app, chef.cookie, [])
    expect(none.statusCode).toBe(400)
    expect(none.json().error).toBe('NO_FILE')

    const wrongField = await uploadPart(app, chef.cookie, [
      { field: 'image', bytes: tiny, filename: 'a.jpg', type: 'image/jpeg' },
    ])
    expect(wrongField.statusCode).toBe(400)
    expect(wrongField.json().error).toBe('INVALID_UPLOAD')

    const notMultipart = await postJson(app, '/lanlan-api/photo', { file: 'x' }, chef.cookie)
    expect(notMultipart.statusCode).toBe(415)
    expect(notMultipart.json().error).toBe('UNSUPPORTED_MEDIA_TYPE')

    const unauth = await uploadImage(app, '', tiny)
    expect(unauth.statusCode).toBe(401)
  })

  it('图片读取轻量鉴权不解析整本文档且按需取原片/缩略图；成员失效或跨店不可读', async () => {
    const { app, dbPath } = await openApp()
    const chef = await createChef(app, 'chef_light')
    const taster = await joinTaster(app, 'taster_light', chef.state.invite.code)
    const other = await createChef(app, 'chef_light_other')
    const image = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 80, g: 120, b: 60 } } })
      .jpeg()
      .toBuffer()
    const up = await uploadImage(app, chef.cookie, image)
    expect(up.statusCode).toBe(200)
    const id = up.json().id

    const parseSpy = vi.spyOn(JSON, 'parse')
    try {
      const full = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${id}`, headers: { cookie: taster.cookie } })
      const thumb = await app.inject({
        method: 'GET',
        url: `/lanlan-api/photo/${id}?size=thumb`,
        headers: { cookie: taster.cookie },
      })
      expect(full.statusCode).toBe(200)
      expect(thumb.statusCode).toBe(200)
      expect(full.headers['content-length']).toBe(String(full.rawPayload.length))
      expect(thumb.headers['content-length']).toBe(String(thumb.rawPayload.length))
      expect(thumb.rawPayload.length).toBeLessThan(full.rawPayload.length)
      expect(thumb.headers['cache-control']).toBe('private, no-store')
      expect(
        parseSpy.mock.calls.some(([text]) => typeof text === 'string' && text.includes('"favorites"')),
      ).toBe(false)
    } finally {
      parseSpy.mockRestore()
    }

    const db = new DatabaseSync(dbPath)
    const stored = db.prepare('SELECT doc FROM restaurants WHERE id = ?').get(chef.state.id) as { doc: string }
    const doc = JSON.parse(stored.doc)
    doc.members = doc.members.filter((m: { id: string }) => m.id !== taster.state.me.id)
    db.prepare('UPDATE restaurants SET doc = ? WHERE id = ?').run(JSON.stringify(doc), chef.state.id)
    const removed = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${id}`, headers: { cookie: taster.cookie } })
    expect(removed.statusCode).toBe(401)
    expect(removed.json().error).toBe('UNAUTHENTICATED')
    const removedThumb = await app.inject({
      method: 'GET',
      url: `/lanlan-api/photo/${id}?size=thumb`,
      headers: { cookie: taster.cookie },
    })
    expect(removedThumb.statusCode).toBe(401)

    db.prepare('UPDATE users SET restaurant_id = ? WHERE username = ?').run(other.state.id, 'taster_light')
    db.close()
    const moved = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${id}`, headers: { cookie: taster.cookie } })
    expect(moved.statusCode).toBe(401)
    const chefRead = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${id}`, headers: { cookie: chef.cookie } })
    expect(chefRead.statusCode).toBe(200)
  })

  it('图片仅本店可读：跨店 403、未知 404、未登录 401、注销后不可读', async () => {
    const { app } = await openApp()
    const chefA = await createChef(app, 'chef_priv_a')
    const tasterA = await joinTaster(app, 'taster_priv_a', chefA.state.invite.code)
    const chefB = await createChef(app, 'chef_priv_b')
    const image = await sharp({ create: { width: 30, height: 20, channels: 3, background: { r: 50, g: 50, b: 50 } } })
      .jpeg()
      .toBuffer()
    const up = await uploadImage(app, chefA.cookie, image)
    expect(up.statusCode).toBe(200)
    const id = up.json().id

    const sameStore = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${id}`, headers: { cookie: tasterA.cookie } })
    expect(sameStore.statusCode).toBe(200)

    const cross = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${id}`, headers: { cookie: chefB.cookie } })
    expect(cross.statusCode).toBe(403)
    expect(cross.json().error).toBe('FORBIDDEN')
    const crossThumb = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${id}?size=thumb`, headers: { cookie: chefB.cookie } })
    expect(crossThumb.statusCode).toBe(403)

    const unknown = await app.inject({ method: 'GET', url: '/lanlan-api/photo/ph_does_not_exist', headers: { cookie: chefB.cookie } })
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json().error).toBe('PHOTO_NOT_FOUND')

    const noAuth = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${id}` })
    expect(noAuth.statusCode).toBe(401)

    await postJson(app, '/lanlan-api/logout', {}, chefA.cookie)
    const afterLogout = await app.inject({ method: 'GET', url: `/lanlan-api/photo/${id}`, headers: { cookie: chefA.cookie } })
    expect(afterLogout.statusCode).toBe(401)
  })
})

describe('静态 dist、错误处理、限流与安全头', () => {
  it('只服务 dist：根页、静态资源与 SPA 回退，API 未知路径仍是 JSON 404，不穿越目录', async () => {
    const distDir = tempDir('lanlan-dist-')
    fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true })
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><div id="lanlan-app">LANLAN_INDEX</div>')
    fs.writeFileSync(path.join(distDir, 'assets', 'app.js'), 'console.log("lanlan-asset")')
    fs.writeFileSync(
      path.join(distDir, 'manifest.webmanifest'),
      JSON.stringify({ name: '兰兰餐厅', display: 'standalone' }),
    )
    const { app } = await openApp({ distDir })

    const index = await app.inject({ method: 'GET', url: '/' })
    expect(index.statusCode).toBe(200)
    expect(index.headers['content-type']).toContain('text/html')
    expect(index.body).toContain('LANLAN_INDEX')
    const csp = String(index.headers['content-security-policy'])
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain("style-src 'self' 'unsafe-inline'")
    expect(csp).toContain("img-src 'self' data: blob:")
    expect(csp).toContain("manifest-src 'self'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(index.headers['x-frame-options']).toBe('DENY')
    expect(index.headers['x-robots-tag']).toBe('noindex, nofollow')
    expect(index.headers['cross-origin-resource-policy']).toBe('same-origin')

    const manifest = await app.inject({ method: 'GET', url: '/manifest.webmanifest' })
    expect(manifest.statusCode).toBe(200)
    expect(manifest.body).toContain('兰兰餐厅')

    const asset = await app.inject({ method: 'GET', url: '/assets/app.js' })
    expect(asset.statusCode).toBe(200)
    expect(asset.body).toContain('lanlan-asset')

    const spa = await app.inject({ method: 'GET', url: '/meals/lunch' })
    expect(spa.statusCode).toBe(200)
    expect(spa.body).toContain('LANLAN_INDEX')

    const missingAsset = await app.inject({ method: 'GET', url: '/assets/missing.js' })
    expect(missingAsset.statusCode).toBe(404)
    expect(missingAsset.body).not.toContain('LANLAN_INDEX')

    const unknownApi = await app.inject({ method: 'GET', url: '/lanlan-api/not-a-real-route' })
    expect(unknownApi.statusCode).toBe(404)
    expect(unknownApi.json()).toEqual({ error: 'NOT_FOUND', message: '接口不存在' })
    expect(unknownApi.headers['cache-control']).toBe('no-store')

    const legacyApi = await app.inject({ method: 'GET', url: '/api/config' })
    expect(legacyApi.statusCode).toBe(404)
    expect(legacyApi.body).not.toContain('LANLAN_INDEX')

    for (const url of ['/../package.json', '/..%2fpackage.json', '/assets/..%2f..%2fpackage.json']) {
      const traversal = await app.inject({ method: 'GET', url })
      expect(traversal.body).not.toContain('@cooking-atlas/lanlan')
    }

    const health = await app.inject({ method: 'GET', url: '/health' })
    expect(health.json()).toEqual({ ok: true })

    const noDistDir = await openApp()
    const root = await noDistDir.app.inject({ method: 'GET', url: '/' })
    expect(root.statusCode).toBe(404)
    expect(root.body).not.toContain('LANLAN_INDEX')
  })

  it('限流返回 429 与 ApiFailure；大请求 413；OPTIONS 拒绝', async () => {
    const { app } = await openApp()
    const results: LightMyRequestResponse[] = []
    for (let i = 0; i < 21; i += 1) {
      results.push(
        await postJson(app, '/lanlan-api/auth', { action: 'noop', username: 'aaa', password: 'password123' }),
      )
    }
    expect(results.slice(0, 20).every((r) => r.statusCode === 400)).toBe(true)
    const limited = results[20]
    expect(limited.statusCode).toBe(429)
    expect(limited.json()).toEqual({ error: 'RATE_LIMITED', message: '操作太快了，请稍后再试' })

    const fresh = await openApp()
    const bigPayload = JSON.stringify({ action: 'create', username: 'chef_big', password: 'password123', pad: 'x'.repeat(1024 * 1024 + 10) })
    const big = await fresh.app.inject({
      method: 'POST',
      url: '/lanlan-api/auth',
      payload: bigPayload,
      headers: { 'content-type': 'application/json', 'x-lanlan': '1' },
    })
    expect(big.statusCode).toBe(413)
    expect(big.json().error).toBe('PAYLOAD_TOO_LARGE')

    const options = await fresh.app.inject({ method: 'OPTIONS', url: '/lanlan-api/state' })
    expect(options.statusCode).toBe(403)
    expect(options.json().error).toBe('CROSS_ORIGIN')
  })

  it('安全响应头与错误响应不泄漏堆栈', async () => {
    const { app } = await openApp()
    const health = await app.inject({ method: 'GET', url: '/health' })
    expect(health.headers['x-content-type-options']).toBe('nosniff')
    const chef = await createChef(app, 'chef_headers')
    const state = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chef.cookie } })
    expect(state.headers['x-content-type-options']).toBe('nosniff')
    expect(state.headers['cache-control']).toBe('no-store')
    expect(state.headers['referrer-policy']).toBe('same-origin')
    expect(state.headers['x-robots-tag']).toBe('noindex, nofollow')
    expect(String(state.headers['content-security-policy'])).toContain("frame-ancestors 'none'")
    expect(state.headers['x-frame-options']).toBe('DENY')
    expect(state.headers['cross-origin-resource-policy']).toBe('same-origin')
    const stateBody = JSON.stringify(state.json())
    expect(stateBody).not.toContain('password')
    expect(stateBody).not.toContain('scrypt')
    expect(stateBody).not.toContain('chef_headers')
    expect(stateBody).not.toContain('token')
    expect(state.json().ai).toEqual({ text: false, vision: false })
  })
})
