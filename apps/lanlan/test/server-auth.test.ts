import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, scryptSync } from 'node:crypto'
import { createRequire } from 'node:module'
import type * as NodeSqlite from 'node:sqlite'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import { buildApp } from '../server/app'
import { verifyPassword } from '../server/auth'

const nodeRequire = createRequire(import.meta.url)
const { DatabaseSync } = nodeRequire('node:sqlite') as typeof NodeSqlite

const mockState = vi.hoisted(() => ({
  calls: [] as Array<{ type: string; actorId: string }>,
}))

vi.mock('../server/modules', () => ({
  applyCommand(store: any, actor: any, input: any, ownsPhoto: (id: string) => boolean) {
    mockState.calls.push({ type: input?.type, actorId: actor.id })
    if (input.type === 'profile') {
      if (input.avatar !== null && input.avatar !== undefined && !ownsPhoto(input.avatar)) {
        throw Object.assign(new Error('头像照片不存在'), { statusCode: 404, code: 'PHOTO_NOT_FOUND' })
      }
      const member = store.members.find((m: any) => m.id === actor.id)
      if (!member) throw Object.assign(new Error('成员不存在'), { statusCode: 403, code: 'FORBIDDEN' })
      if (typeof input.name === 'string' && input.name.trim()) member.name = input.name.trim()
      if (input.avatar !== undefined) member.avatar = input.avatar
      return
    }
    if (input.type === 'pantry') {
      store.pantry = input.items
      return
    }
    if (input.type === 'restaurant') {
      if (actor.role !== 'chef') throw Object.assign(new Error('仅主厨可改餐厅资料'), { statusCode: 403, code: 'CHEF_ONLY' })
      store.name = input.name
      store.hours = input.hours
      return
    }
    throw Object.assign(new Error('不支持的操作'), { statusCode: 400, code: 'UNKNOWN_COMMAND' })
  },
  aiCapabilities: () => ({ text: true, vision: true }),
  assist: async () => ({ source: 'local', message: 'ok' }),
}))

const apps: FastifyInstance[] = []
const tempDirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanlan-auth-'))
  tempDirs.push(dir)
  return dir
}

async function openApp(
  options: { setupCode?: string; secureCookie?: boolean; singleRestaurant?: boolean } = {},
) {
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

function rawCookieHeader(res: LightMyRequestResponse): string {
  const raw = res.headers['set-cookie']
  return String(Array.isArray(raw) ? raw[0] : raw)
}

function postJson(
  app: FastifyInstance,
  url: string,
  payload: unknown,
  cookie?: string,
  extra: Record<string, string> = {},
) {
  return app.inject({
    method: 'POST',
    url,
    payload: payload as any,
    headers: {
      'content-type': 'application/json',
      'x-lanlan': '1',
      ...(cookie ? { cookie } : {}),
      ...extra,
    },
  })
}

async function createChef(
  app: FastifyInstance,
  username: string,
  password = 'password123',
  extra: Record<string, unknown> = {},
) {
  const res = await postJson(app, '/lanlan-api/auth', { action: 'create', username, password, ...extra })
  expect(res.statusCode).toBe(200)
  const state = res.json()
  return { res, cookie: cookieOf(res), state }
}

async function joinTaster(
  app: FastifyInstance,
  username: string,
  code: string,
  password = 'password123',
  extra: Record<string, unknown> = {},
) {
  const res = await postJson(app, '/lanlan-api/auth', { action: 'join', username, password, code, ...extra })
  const state = res.statusCode === 200 ? res.json() : undefined
  return { res, cookie: res.statusCode === 200 ? cookieOf(res) : '', state }
}

beforeEach(() => {
  mockState.calls.length = 0
})

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop()!
    try {
      await app.close()
    } catch {
      // ignore double close in failure paths
    }
  }
})

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('config 与开店码', () => {
  it('GET /health 与 /lanlan-api/config 无需登录，setupRequired 只取决于部署者开店码', async () => {
    const { app } = await openApp()
    const health = await app.inject({ method: 'GET', url: '/health' })
    expect(health.statusCode).toBe(200)
    expect(health.json()).toEqual({ ok: true })
    const cfg = await app.inject({ method: 'GET', url: '/lanlan-api/config' })
    expect(cfg.statusCode).toBe(200)
    expect(cfg.json()).toEqual({ setupRequired: false })

    const secure = await openApp({ setupCode: 'OPEN-SESAME', secureCookie: true })
    const cfg2 = await secure.app.inject({ method: 'GET', url: '/lanlan-api/config' })
    expect(cfg2.json()).toEqual({ setupRequired: true })
    const bad = await postJson(secure.app, '/lanlan-api/auth', {
      action: 'create',
      username: 'chef_setup',
      password: 'password123',
    })
    expect(bad.statusCode).toBe(403)
    expect(bad.json().error).toBe('SETUP_CODE_INVALID')
    const wrong = await postJson(secure.app, '/lanlan-api/auth', {
      action: 'create',
      username: 'chef_setup',
      password: 'password123',
      setupCode: 'wrong',
    })
    expect(wrong.statusCode).toBe(403)
    const ok = await postJson(secure.app, '/lanlan-api/auth', {
      action: 'create',
      username: 'chef_setup',
      password: 'password123',
      setupCode: 'OPEN-SESAME',
    })
    expect(ok.statusCode).toBe(200)
    expect(rawCookieHeader(ok)).toContain('Secure')
    expect(rawCookieHeader(ok)).toContain('HttpOnly')
    expect(rawCookieHeader(ok)).toContain('SameSite=Lax')
  })

  it('创建主厨返回默认餐厅字段、限时邀请码与 HttpOnly 会话，不暴露凭据', async () => {
    const { app } = await openApp()
    const { res, state, cookie } = await createChef(app, 'Chef_One')
    expect(cookie).toMatch(/^lanlan_session=/)
    const rawCookie = rawCookieHeader(res)
    expect(rawCookie).toContain('HttpOnly')
    expect(rawCookie).toContain('SameSite=Lax')
    expect(rawCookie).toContain('Path=/lanlan-api/')
    expect(rawCookie).not.toContain('Path=/api/')
    expect(rawCookie).not.toContain('Path=/;')
    expect(rawCookie).not.toContain('Secure')
    expect(state.id).toMatch(/^r_/)
    expect(state.name).toBe('兰兰餐厅')
    expect(state.hours).toBe('主厨下班后')
    expect(state.pantry).toEqual([])
    expect(state.dishes).toEqual([])
    expect(state.meals).toEqual([])
    expect(state.wishes).toEqual([])
    expect(state.revision).toBe(0)
    expect(state.members).toHaveLength(1)
    expect(state.members[0]).toMatchObject({ id: state.me.id, role: 'chef', name: '森几', avatar: null })
    expect(state.me).toEqual(state.members[0])
    expect(state.invite.code).toMatch(/^[A-Z0-9]{8}$/)
    expect(Date.parse(state.invite.expiresAt)).toBeGreaterThan(Date.now())
    expect(state.ai).toEqual({ text: true, vision: true })
    const text = res.body
    expect(text).not.toContain('password')
    expect(text).not.toContain('Chef_One')
    expect(text).not.toContain('chef_one')

    const stateRes = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie } })
    expect(stateRes.statusCode).toBe(200)
    const stateBody = stateRes.json()
    expect(stateBody.id).toBe(state.id)
    expect(stateBody.me.id).toBe(state.me.id)
    expect(stateBody.revision).toBe(0)

    // 自定义昵称与餐厅名；空格被裁剪
    const custom = await createChef(app, 'chef_two', 'password123', { name: ' 小明 ', restaurant: ' 小馆 ' })
    expect(custom.state.me.name).toBe('小明')
    expect(custom.state.name).toBe('小馆')
    expect(custom.state.hours).toBe('主厨下班后')
  })

  it('账号/口令格式校验与重名冲突', async () => {
    const { app } = await openApp()
    const shortUser = await postJson(app, '/lanlan-api/auth', { action: 'create', username: 'ab', password: 'password123' })
    expect(shortUser.statusCode).toBe(400)
    expect(shortUser.json().error).toBe('INVALID_USERNAME')
    const badChars = await postJson(app, '/lanlan-api/auth', { action: 'create', username: 'abc def', password: 'password123' })
    expect(badChars.statusCode).toBe(400)
    const shortPass = await postJson(app, '/lanlan-api/auth', { action: 'create', username: 'chef_ok', password: '1234567' })
    expect(shortPass.statusCode).toBe(400)
    expect(shortPass.json().error).toBe('INVALID_PASSWORD')
    const longPass = await postJson(app, '/lanlan-api/auth', {
      action: 'create',
      username: 'chef_ok',
      password: 'x'.repeat(129),
    })
    expect(longPass.statusCode).toBe(400)

    await createChef(app, 'Chef_Case')
    const dup = await postJson(app, '/lanlan-api/auth', { action: 'create', username: 'chef_case', password: 'password123' })
    expect(dup.statusCode).toBe(409)
    expect(dup.json().error).toBe('USERNAME_TAKEN')
    const dupLogin = await postJson(app, '/lanlan-api/auth', { action: 'login', username: 'CHEF_CASE', password: 'password123' })
    expect(dupLogin.statusCode).toBe(200)
  })

  it('注册昵称上限 30、餐厅名上限 40，超出返回 400', async () => {
    const { app } = await openApp()
    const nameTooLong = await postJson(app, '/lanlan-api/auth', {
      action: 'create',
      username: 'chef_namemax',
      password: 'password123',
      name: '名'.repeat(31),
    })
    expect(nameTooLong.statusCode).toBe(400)
    expect(nameTooLong.json().error).toBe('INVALID_INPUT')
    const restaurantTooLong = await postJson(app, '/lanlan-api/auth', {
      action: 'create',
      username: 'chef_namemax',
      password: 'password123',
      restaurant: '店'.repeat(41),
    })
    expect(restaurantTooLong.statusCode).toBe(400)
    expect(restaurantTooLong.json().error).toBe('INVALID_INPUT')

    const chef = await createChef(app, 'chef_namemax', 'password123', {
      name: '名'.repeat(30),
      restaurant: '店'.repeat(40),
    })
    expect(chef.state.me.name).toBe('名'.repeat(30))
    expect(chef.state.name).toBe('店'.repeat(40))

    const tasterNameTooLong = await joinTaster(app, 'taster_namemax', chef.state.invite.code, 'password123', {
      name: '兰'.repeat(31),
    })
    expect(tasterNameTooLong.res.statusCode).toBe(400)
    expect(tasterNameTooLong.res.json().error).toBe('INVALID_INPUT')
    const taster = await joinTaster(app, 'taster_namemax', chef.state.invite.code, 'password123', {
      name: '兰'.repeat(30),
    })
    expect(taster.res.statusCode).toBe(200)
    expect(taster.state.me.name).toBe('兰'.repeat(30))
  })
})

describe('匿名首开 state 401 附带公开配置', () => {
  it('未登录 GET /state 保留原 error/message 并附带与 /config 相同的公开配置，no-store 且不下发 Cookie', async () => {
    const { app } = await openApp({ setupCode: 'OPEN-BOOT' })
    const config = await app.inject({ method: 'GET', url: '/lanlan-api/config' })
    const res = await app.inject({ method: 'GET', url: '/lanlan-api/state' })
    expect(res.statusCode).toBe(401)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.headers['set-cookie']).toBeUndefined()
    const body = res.json()
    expect(body).toEqual({
      error: 'UNAUTHENTICATED',
      message: '请先登录',
      config: { setupRequired: true },
    })
    expect(body.config).toEqual(config.json())
    expect(Object.keys(body).sort()).toEqual(['config', 'error', 'message'])
    expect(Object.keys(body.config)).toEqual(['setupRequired'])
    expect(typeof body.config.setupRequired).toBe('boolean')

    const plain = await openApp()
    const plainState = await plain.app.inject({ method: 'GET', url: '/lanlan-api/state' })
    expect(plainState.statusCode).toBe(401)
    expect(plainState.json()).toEqual({
      error: 'UNAUTHENTICATED',
      message: '请先登录',
      config: { setupRequired: false },
    })
  })

  it('单店已开张时 401 配置带 registrationClosed 隐藏开店，多店不带；正文不泄露账号与餐厅信息', async () => {
    const { app, dbPath } = await openApp({ setupCode: 'OPEN-ONE-BOOT', singleRestaurant: true })
    const before = await app.inject({ method: 'GET', url: '/lanlan-api/state' })
    expect(before.statusCode).toBe(401)
    expect(before.json().config).toEqual({ setupRequired: true })

    const chef = await createChef(app, 'secret_chef_boot', 'password123', {
      setupCode: 'OPEN-ONE-BOOT',
      restaurant: '秘密小馆',
    })
    const after = await app.inject({ method: 'GET', url: '/lanlan-api/state' })
    expect(after.statusCode).toBe(401)
    expect(after.headers['set-cookie']).toBeUndefined()
    expect(after.headers['cache-control']).toBe('no-store')
    const body = after.json()
    const config = await app.inject({ method: 'GET', url: '/lanlan-api/config' })
    expect(body).toEqual({
      error: 'UNAUTHENTICATED',
      message: '请先登录',
      config: { setupRequired: true, registrationClosed: true },
    })
    expect(body.config).toEqual(config.json())
    expect(Object.keys(body.config).sort()).toEqual(['registrationClosed', 'setupRequired'])
    const text = after.body
    expect(text).not.toContain('秘密小馆')
    expect(text).not.toContain('secret_chef_boot')
    expect(text).not.toContain('password123')
    expect(text).not.toContain(chef.state.id)
    expect(text).not.toContain(chef.state.me.id)
    expect(text).not.toContain(chef.state.invite.code)

    // 无成员头的过期会话仍按原错误返回，并附带同一份公开配置
    const token = chef.cookie.slice('lanlan_session='.length)
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const db = new DatabaseSync(dbPath)
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 1000, tokenHash)
    db.close()
    const expired = await app.inject({
      method: 'GET',
      url: '/lanlan-api/state',
      headers: { cookie: chef.cookie },
    })
    expect(expired.statusCode).toBe(401)
    expect(expired.headers['set-cookie']).toBeUndefined()
    expect(expired.json()).toEqual({
      error: 'SESSION_EXPIRED',
      message: '登录已过期，请重新登录',
      config: { setupRequired: true, registrationClosed: true },
    })

    const multi = await openApp({ setupCode: 'OPEN-MULTI-BOOT' })
    await createChef(multi.app, 'multi_chef_boot', 'password123', { setupCode: 'OPEN-MULTI-BOOT' })
    const multiState = await multi.app.inject({ method: 'GET', url: '/lanlan-api/state' })
    expect(multiState.statusCode).toBe(401)
    expect(multiState.json().config).toEqual({ setupRequired: true })
  })

  it('带 X-Lanlan-Member 的换号不匹配、会话失效与普通 API 401 均不附带公开配置', async () => {
    const { app, dbPath } = await openApp({ setupCode: 'OPEN-HEADER' })
    const chefA = await createChef(app, 'chef_boot_a', 'password123', { setupCode: 'OPEN-HEADER' })
    const chefB = await createChef(app, 'chef_boot_b', 'password123', { setupCode: 'OPEN-HEADER' })

    // 跨标签换号：共享 Cookie 已是 B，旧标签仍声明 A
    const swapped = await app.inject({
      method: 'GET',
      url: '/lanlan-api/state',
      headers: { cookie: chefB.cookie, 'x-lanlan-member': chefA.state.me.id },
    })
    expect(swapped.statusCode).toBe(401)
    expect(swapped.json()).toEqual({ error: 'SESSION_CHANGED', message: '登录身份已变化，请重新登录' })
    expect('config' in swapped.json()).toBe(false)
    expect(swapped.headers['set-cookie']).toBeUndefined()

    // 匿名或空成员头同样不走启动快捷路径
    const anonymousWithHeader = await app.inject({
      method: 'GET',
      url: '/lanlan-api/state',
      headers: { 'x-lanlan-member': chefA.state.me.id },
    })
    expect(anonymousWithHeader.statusCode).toBe(401)
    expect(anonymousWithHeader.json()).toEqual({
      error: 'SESSION_CHANGED',
      message: '登录身份已变化，请重新登录',
    })
    expect('config' in anonymousWithHeader.json()).toBe(false)
    const emptyHeader = await app.inject({
      method: 'GET',
      url: '/lanlan-api/state',
      headers: { 'x-lanlan-member': '' },
    })
    expect(emptyHeader.statusCode).toBe(401)
    expect('config' in emptyHeader.json()).toBe(false)

    // 已登录页面会话失效但带成员头：仍是原错误，不附带配置
    const token = chefA.cookie.slice('lanlan_session='.length)
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const db = new DatabaseSync(dbPath)
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 1000, tokenHash)
    db.close()
    const expiredWithHeader = await app.inject({
      method: 'GET',
      url: '/lanlan-api/state',
      headers: { cookie: chefA.cookie, 'x-lanlan-member': chefA.state.me.id },
    })
    expect(expiredWithHeader.statusCode).toBe(401)
    expect(expiredWithHeader.json()).toEqual({
      error: 'SESSION_CHANGED',
      message: '登录身份已变化，请重新登录',
    })
    expect('config' in expiredWithHeader.json()).toBe(false)

    // 普通 API 401 不附带配置
    const wrongLogin = await postJson(app, '/lanlan-api/auth', {
      action: 'login',
      username: 'chef_boot_a',
      password: 'wrongpass1',
    })
    expect(wrongLogin.statusCode).toBe(401)
    expect(wrongLogin.json()).toEqual({ error: 'INVALID_CREDENTIALS', message: '账号或口令不正确' })
    expect('config' in wrongLogin.json()).toBe(false)

    for (const url of ['/lanlan-api/revision', '/lanlan-api/export', '/lanlan-api/photo/ph_x']) {
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode).toBe(401)
      expect('config' in res.json()).toBe(false)
    }
    const command = await postJson(app, '/lanlan-api/command', {
      requestId: 'boot-command',
      revision: 0,
      command: { type: 'profile', name: '新名字', avatar: null },
    })
    expect(command.statusCode).toBe(401)
    expect(command.json()).toEqual({ error: 'UNAUTHENTICATED', message: '请先登录' })
    expect('config' in command.json()).toBe(false)
  })
})

describe('口令、会话与注销', () => {
  it('密码使用独立随机盐 scrypt；会话只存哈希；注销在服务端失效', async () => {
    const { app, dbPath } = await openApp()
    const chef = await createChef(app, 'chef_hash', 'password123')
    const invite = chef.state.invite.code
    const taster = await joinTaster(app, 'taster_hash', invite, 'password123')
    expect(taster.res.statusCode).toBe(200)

    const db = new DatabaseSync(dbPath, { readOnly: true })
    const users = db.prepare('SELECT username, password_hash FROM users ORDER BY username').all() as Array<{
      username: string
      password_hash: string
    }>
    expect(users).toHaveLength(2)
    expect(users[0].username).toBe('chef_hash')
    expect(users[1].username).toBe('taster_hash')
    for (const user of users) {
      expect(user.password_hash).toMatch(/^scrypt\$16384\$8\$5\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/)
      expect(user.password_hash).not.toContain('password123')
    }
    const chefSalt = users[0].password_hash.split('$')[4]
    const tasterSalt = users[1].password_hash.split('$')[4]
    expect(chefSalt).not.toBe(tasterSalt)
    expect(users[0].password_hash).not.toBe(users[1].password_hash)

    const sessions = db.prepare('SELECT token_hash, user_id, expires_at FROM sessions').all() as Array<{
      token_hash: string
      user_id: string
      expires_at: number
    }>
    db.close()
    expect(sessions).toHaveLength(2)
    const chefToken = chef.cookie.slice('lanlan_session='.length)
    expect(chefToken.length).toBeGreaterThanOrEqual(40)
    for (const session of sessions) {
      expect(session.token_hash).toMatch(/^[0-9a-f]{64}$/)
      expect(session.token_hash).not.toBe(chefToken)
      expect(session.expires_at).toBeGreaterThan(Date.now())
    }
    const expectedHash = createHash('sha256').update(chefToken).digest('hex')
    expect(sessions.some((s) => s.token_hash === expectedHash)).toBe(true)

    const logout = await postJson(app, '/lanlan-api/logout', {}, chef.cookie)
    expect(logout.statusCode).toBe(200)
    expect(logout.json()).toEqual({ ok: true })
    expect(rawCookieHeader(logout)).toContain('Max-Age=0')
    expect(rawCookieHeader(logout)).toContain('Path=/lanlan-api/')
    expect(rawCookieHeader(logout)).not.toContain('Path=/api/')
    expect(rawCookieHeader(logout)).toContain('HttpOnly')

    const afterLogout = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chef.cookie } })
    expect(afterLogout.statusCode).toBe(401)
    const checkDb = new DatabaseSync(dbPath, { readOnly: true })
    const remaining = checkDb.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?').get(expectedHash) as {
      n: number
    }
    checkDb.close()
    expect(remaining.n).toBe(0)
    // 另一成员的会话不受影响
    const tasterState = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: taster.cookie } })
    expect(tasterState.statusCode).toBe(200)
  })

  it('旧版 p=1 合成散列仍可登录，正确口令通过、错误口令被拒', async () => {
    const legacySalt = Buffer.from('synthetic-legacy-salt-01')
    const legacyHash = scryptSync('synthetic-old-pass-1', legacySalt, 64, {
      N: 16384,
      r: 8,
      p: 1,
      maxmem: 64 * 1024 * 1024,
    })
    const legacyStored = [
      'scrypt',
      '16384',
      '8',
      '1',
      legacySalt.toString('base64url'),
      legacyHash.toString('base64url'),
    ].join('$')
    expect(legacyStored).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/)
    expect(await verifyPassword('synthetic-old-pass-1', legacyStored)).toBe(true)
    expect(await verifyPassword('synthetic-old-pass-2', legacyStored)).toBe(false)

    const { app, dbPath } = await openApp()
    const chef = await createChef(app, 'chef_legacy_hash')
    const db = new DatabaseSync(dbPath)
    db.prepare('UPDATE users SET password_hash = ? WHERE username = ?').run(legacyStored, 'chef_legacy_hash')
    db.close()

    const wrong = await postJson(app, '/lanlan-api/auth', {
      action: 'login',
      username: 'chef_legacy_hash',
      password: 'synthetic-old-pass-2',
    })
    expect(wrong.statusCode).toBe(401)
    expect(wrong.json().error).toBe('INVALID_CREDENTIALS')
    const ok = await postJson(app, '/lanlan-api/auth', {
      action: 'login',
      username: 'chef_legacy_hash',
      password: 'synthetic-old-pass-1',
    })
    expect(ok.statusCode).toBe(200)
    expect(ok.json().id).toBe(chef.state.id)
    expect(ok.json().me.role).toBe('chef')
  })

  it('错误口令 401、未登录 401、过期会话失效并被清理', async () => {
    const { app, dbPath } = await openApp()
    const chef = await createChef(app, 'chef_exp')
    const wrong = await postJson(app, '/lanlan-api/auth', { action: 'login', username: 'chef_exp', password: 'wrongpass1' })
    expect(wrong.statusCode).toBe(401)
    expect(wrong.json().error).toBe('INVALID_CREDENTIALS')
    const missing = await postJson(app, '/lanlan-api/auth', { action: 'login', username: 'nobody_here', password: 'password123' })
    expect(missing.statusCode).toBe(401)
    expect(missing.json().error).toBe('INVALID_CREDENTIALS')

    const noCookie = await app.inject({ method: 'GET', url: '/lanlan-api/state' })
    expect(noCookie.statusCode).toBe(401)
    expect(noCookie.json().error).toBe('UNAUTHENTICATED')

    const token = chef.cookie.slice('lanlan_session='.length)
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const db = new DatabaseSync(dbPath)
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 1000, tokenHash)
    db.close()
    const expired = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chef.cookie } })
    expect(expired.statusCode).toBe(401)
    expect(expired.json().error).toBe('SESSION_EXPIRED')
    const check = new DatabaseSync(dbPath, { readOnly: true })
    const row = check.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?').get(tokenHash) as { n: number }
    check.close()
    expect(row.n).toBe(0)
  })

  it('登录不会自动开店或新增成员，重启后会话与数据仍在', async () => {
    const dir = tempDir()
    const dbPath = path.join(dir, 'persist.sqlite')
    const app1 = await buildApp({ dbPath })
    apps.push(app1)
    const chef = await createChef(app1, 'chef_persist')
    const taster = await joinTaster(app1, 'taster_persist', chef.state.invite.code)
    expect(taster.res.statusCode).toBe(200)
    const revRes = await app1.inject({ method: 'GET', url: '/lanlan-api/revision', headers: { cookie: chef.cookie } })
    expect(revRes.json()).toEqual({ revision: 1 })
    await app1.close()
    apps.pop()

    const app2 = await buildApp({ dbPath })
    apps.push(app2)
    const relogin = await postJson(app2, '/lanlan-api/auth', {
      action: 'login',
      username: 'taster_persist',
      password: 'password123',
    })
    expect(relogin.statusCode).toBe(200)
    const state = relogin.json()
    expect(state.id).toBe(taster.state.id)
    expect(state.members).toHaveLength(2)
    expect(state.me.role).toBe('taster')
    expect(state.invite).toBeNull()
    expect(state.revision).toBe(1)
    // 重启前签发的 cookie 仍有效（会话存库）
    const persistedSession = await app2.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chef.cookie } })
    expect(persistedSession.statusCode).toBe(200)
    expect(persistedSession.json().id).toBe(chef.state.id)
  })

  it('/lanlan-api/revision 轻量鉴权不解析整本餐厅文档，但仍校验有效成员与所属门店', async () => {
    const { app, dbPath } = await openApp()
    const chef = await createChef(app, 'chef_rev')
    const taster = await joinTaster(app, 'taster_rev', chef.state.invite.code)
    const other = await createChef(app, 'chef_rev_other')

    const parseSpy = vi.spyOn(JSON, 'parse')
    try {
      const rev = await app.inject({ method: 'GET', url: '/lanlan-api/revision', headers: { cookie: taster.cookie } })
      expect(rev.statusCode).toBe(200)
      expect(rev.json()).toEqual({ revision: 1 })
      expect(
        parseSpy.mock.calls.some(([text]) => typeof text === 'string' && text.includes('"favorites"')),
      ).toBe(false)
    } finally {
      parseSpy.mockRestore()
    }

    // 从餐厅文档移除成员但保留 users/sessions 行：仍按无效成员返回 401
    const db = new DatabaseSync(dbPath)
    const row = db.prepare('SELECT doc FROM restaurants WHERE id = ?').get(chef.state.id) as { doc: string }
    const doc = JSON.parse(row.doc)
    doc.members = doc.members.filter((m: { id: string }) => m.id !== taster.state.me.id)
    db.prepare('UPDATE restaurants SET doc = ? WHERE id = ?').run(JSON.stringify(doc), chef.state.id)
    const removedRev = await app.inject({ method: 'GET', url: '/lanlan-api/revision', headers: { cookie: taster.cookie } })
    expect(removedRev.statusCode).toBe(401)
    expect(removedRev.json().error).toBe('UNAUTHENTICATED')
    const removedState = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: taster.cookie } })
    expect(removedState.statusCode).toBe(401)

    // 账号指向另一家店但并非该店成员：不能只凭客户端 id 或门店归属通过
    db.prepare('UPDATE users SET restaurant_id = ? WHERE username = ?').run(other.state.id, 'taster_rev')
    db.close()
    const movedRev = await app.inject({ method: 'GET', url: '/lanlan-api/revision', headers: { cookie: taster.cookie } })
    expect(movedRev.statusCode).toBe(401)
    expect(movedRev.json().error).toBe('UNAUTHENTICATED')
    const chefRev = await app.inject({ method: 'GET', url: '/lanlan-api/revision', headers: { cookie: chef.cookie } })
    expect(chefRev.statusCode).toBe(200)
    expect(chefRev.json()).toEqual({ revision: 1 })
  })
})

describe('邀请码与双人加入', () => {
  it('邀请码限时单次：第二人加入后失效，第三人不能加入，主厨/品鉴官可见性不同', async () => {
    const { app } = await openApp()
    const chef = await createChef(app, 'chef_join')
    const code = chef.state.invite.code

    const wrongCode = await joinTaster(app, 'taster_x', 'ZZZZZZZZ')
    expect(wrongCode.res.statusCode).toBe(400)
    expect(wrongCode.res.json().error).toBe('INVITE_INVALID')
    const badUser = await joinTaster(app, 'x', code)
    expect(badUser.res.statusCode).toBe(400)

    const taster = await joinTaster(app, 'taster_join', code.toLowerCase())
    expect(taster.res.statusCode).toBe(200)
    expect(taster.state.id).toBe(chef.state.id)
    expect(taster.state.members).toHaveLength(2)
    expect(taster.state.members.map((m: any) => m.role).sort()).toEqual(['chef', 'taster'])
    expect(taster.state.me.role).toBe('taster')
    expect(taster.state.me.name).toBe('晓兰')
    expect(taster.state.invite).toBeNull()
    expect(taster.state.revision).toBe(1)
    expect(taster.state.favorites[taster.state.me.id]).toEqual([])
    expect(taster.state.favorites[chef.state.me.id]).toEqual([])

    const chefState = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chef.cookie } })
    expect(chefState.statusCode).toBe(200)
    const chefNow = chefState.json()
    expect(chefNow.invite).toBeNull()
    expect(chefNow.revision).toBe(1)
    expect(chefNow.members).toHaveLength(2)
    expect(chefNow.favorites[taster.state.me.id]).toEqual([])

    const third = await joinTaster(app, 'taster_third', code)
    expect(third.res.statusCode).toBe(400)
    expect(third.res.json().error).toBe('INVITE_INVALID')

    // 品鉴官尝试重置邀请码/完成邀请均被拒绝
    const tasterInvite = await postJson(
      app,
      '/lanlan-api/command',
      { requestId: 'invite-taster', revision: 1, command: { type: 'invite' } },
      taster.cookie,
    )
    expect(tasterInvite.statusCode).toBe(403)
    expect(tasterInvite.json().error).toBe('FORBIDDEN')

    // 主厨在已有两人后也不能再发码
    const chefInvite = await postJson(
      app,
      '/lanlan-api/command',
      { requestId: 'invite-chef-full', revision: 1, command: { type: 'invite' } },
      chef.cookie,
    )
    expect(chefInvite.statusCode).toBe(409)
    expect(chefInvite.json().error).toBe('INVITE_CLOSED')
    expect(mockState.calls.some((c) => c.type === 'invite')).toBe(false)
  })

  it('主厨重置邀请码后旧码立即失效，新码可加入；过期码不可用且不再显示', async () => {
    const { app, dbPath } = await openApp()
    const chef = await createChef(app, 'chef_reset')
    const oldCode = chef.state.invite.code
    const reset = await postJson(
      app,
      '/lanlan-api/command',
      { requestId: 'reset-1', revision: 0, command: { type: 'invite' } },
      chef.cookie,
    )
    expect(reset.statusCode).toBe(200)
    const afterReset = reset.json()
    expect(afterReset.revision).toBe(1)
    expect(afterReset.invite.code).not.toBe(oldCode)
    expect(afterReset.invite.code).toMatch(/^[A-Z0-9]{8}$/)
    expect(mockState.calls).toHaveLength(0)

    const oldJoin = await joinTaster(app, 'taster_old', oldCode)
    expect(oldJoin.res.statusCode).toBe(400)
    const newJoin = await joinTaster(app, 'taster_new', afterReset.invite.code)
    expect(newJoin.res.statusCode).toBe(200)
    expect(newJoin.state.revision).toBe(2)

    // 第二个餐厅：验证过期邀请码
    const chef2 = await createChef(app, 'chef_expire')
    const db = new DatabaseSync(dbPath)
    db.prepare('UPDATE restaurants SET invite_expires_at = ? WHERE id = ?').run(
      new Date(Date.now() - 2000).toISOString(),
      chef2.state.id,
    )
    db.close()
    const expiredState = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chef2.cookie } })
    expect(expiredState.json().invite).toBeNull()
    const expiredJoin = await joinTaster(app, 'taster_late', chef2.state.invite.code)
    expect(expiredJoin.res.statusCode).toBe(400)
    expect(expiredJoin.res.json().error).toBe('INVITE_INVALID')
  })

  it('不同餐厅互相隔离，账号全局唯一', async () => {
    const { app } = await openApp()
    const chefA = await createChef(app, 'chef_iso_a')
    const tasterA = await joinTaster(app, 'taster_iso_a', chefA.state.invite.code)
    const chefB = await createChef(app, 'chef_iso_b')

    expect(tasterA.state.id).toBe(chefA.state.id)
    expect(chefB.state.id).not.toBe(chefA.state.id)
    expect(chefB.state.members).toHaveLength(1)
    expect(chefB.state.members[0].id).toBe(chefB.state.me.id)
    expect(chefB.state.members.some((m: any) => m.id === chefA.state.me.id)).toBe(false)
    // A 店重置邀请码不影响 B 店可见状态
    const reset = await postJson(
      app,
      '/lanlan-api/command',
      { requestId: 'iso-reset', revision: 0, command: { type: 'invite' } },
      chefB.cookie,
    )
    expect(reset.statusCode).toBe(200)
    const resetCode = reset.json().invite.code
    expect(resetCode).not.toBe(chefB.state.invite.code)
    const stateA = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chefA.cookie } })
    expect(stateA.json().invite).toBeNull()
    expect(stateA.json().revision).toBe(1)

    const takenJoin = await joinTaster(app, 'taster_iso_a', resetCode)
    expect(takenJoin.res.statusCode).toBe(409)
    expect(takenJoin.res.json().error).toBe('USERNAME_TAKEN')
  })
})

describe('单店模式与 API 前缀隔离', () => {
  it('singleRestaurant 下已有餐厅后 config 返回 registrationClosed，再建店返回 409 中文引导，join/login 仍正常', async () => {
    const { app, dbPath } = await openApp({ setupCode: 'OPEN-ONE', singleRestaurant: true })
    const cfg0 = await app.inject({ method: 'GET', url: '/lanlan-api/config' })
    expect(cfg0.json()).toEqual({ setupRequired: true })

    const chef = await createChef(app, 'chef_single', 'password123', { setupCode: 'OPEN-ONE' })
    expect(rawCookieHeader(chef.res)).toContain('Path=/lanlan-api/')
    const cfg1 = await app.inject({ method: 'GET', url: '/lanlan-api/config' })
    expect(cfg1.json()).toEqual({ setupRequired: true, registrationClosed: true })

    const second = await postJson(app, '/lanlan-api/auth', {
      action: 'create',
      username: 'chef_single_2',
      password: 'password123',
      setupCode: 'OPEN-ONE',
    })
    expect(second.statusCode).toBe(409)
    expect(second.json().error).toBe('REGISTRATION_CLOSED')
    expect(second.json().message).toContain('已有餐厅开张')
    expect(second.json().message).toContain('登录')
    expect(second.headers['set-cookie']).toBeUndefined()

    const db = new DatabaseSync(dbPath, { readOnly: true })
    const counts = db
      .prepare('SELECT (SELECT COUNT(*) FROM restaurants) AS r, (SELECT COUNT(*) FROM users) AS u')
      .get() as { r: number; u: number }
    db.close()
    expect(counts).toEqual({ r: 1, u: 1 })

    const taster = await joinTaster(app, 'taster_single', chef.state.invite.code)
    expect(taster.res.statusCode).toBe(200)
    expect(taster.state.id).toBe(chef.state.id)
    const login = await postJson(app, '/lanlan-api/auth', {
      action: 'login',
      username: 'chef_single',
      password: 'password123',
    })
    expect(login.statusCode).toBe(200)
    expect(login.json().id).toBe(chef.state.id)
  })

  it('singleRestaurant 并发两个合法 create 只成功一个', async () => {
    const { app, dbPath } = await openApp({ setupCode: 'OPEN-RACE', singleRestaurant: true })
    const results = await Promise.all([
      postJson(app, '/lanlan-api/auth', {
        action: 'create',
        username: 'race_chef_a',
        password: 'password123',
        setupCode: 'OPEN-RACE',
      }),
      postJson(app, '/lanlan-api/auth', {
        action: 'create',
        username: 'race_chef_b',
        password: 'password123',
        setupCode: 'OPEN-RACE',
      }),
    ])
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409])
    const closed = results.find((r) => r.statusCode === 409)!
    expect(closed.json().error).toBe('REGISTRATION_CLOSED')
    expect(closed.json().message).toContain('仅开放一家餐厅')

    const db = new DatabaseSync(dbPath, { readOnly: true })
    const counts = db
      .prepare('SELECT (SELECT COUNT(*) FROM restaurants) AS r, (SELECT COUNT(*) FROM users) AS u')
      .get() as { r: number; u: number }
    db.close()
    expect(counts).toEqual({ r: 1, u: 1 })
    const cfg = await app.inject({ method: 'GET', url: '/lanlan-api/config' })
    expect(cfg.json()).toEqual({ setupRequired: true, registrationClosed: true })
  })

  it('未指定 singleRestaurant 时保持多店', async () => {
    const { app } = await openApp({ setupCode: 'OPEN-MULTI' })
    await createChef(app, 'multi_a', 'password123', { setupCode: 'OPEN-MULTI' })
    const cfg = await app.inject({ method: 'GET', url: '/lanlan-api/config' })
    expect(cfg.json()).toEqual({ setupRequired: true })
    const second = await postJson(app, '/lanlan-api/auth', {
      action: 'create',
      username: 'multi_b',
      password: 'password123',
      setupCode: 'OPEN-MULTI',
    })
    expect(second.statusCode).toBe(200)
  })

  it('旧 /api 前缀不再受理，不写库也不下发 Cookie', async () => {
    const { app, dbPath } = await openApp({ setupCode: 'OPEN-LEGACY' })
    const oldConfig = await app.inject({ method: 'GET', url: '/api/config' })
    expect(oldConfig.statusCode).toBe(404)
    expect(oldConfig.json()).toEqual({ error: 'NOT_FOUND', message: '接口不存在' })
    const oldAuth = await postJson(app, '/api/auth', {
      action: 'create',
      username: 'legacy_chef',
      password: 'password123',
      setupCode: 'OPEN-LEGACY',
    })
    expect(oldAuth.statusCode).toBe(404)
    expect(oldAuth.headers['set-cookie']).toBeUndefined()
    const oldState = await app.inject({ method: 'GET', url: '/api/state' })
    expect(oldState.statusCode).toBe(404)
    expect(oldState.headers['set-cookie']).toBeUndefined()

    const db = new DatabaseSync(dbPath, { readOnly: true })
    const counts = db
      .prepare('SELECT (SELECT COUNT(*) FROM restaurants) AS r, (SELECT COUNT(*) FROM users) AS u')
      .get() as { r: number; u: number }
    db.close()
    expect(counts).toEqual({ r: 0, u: 0 })
  })
})
