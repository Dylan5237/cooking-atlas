import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import type * as NodeSqlite from 'node:sqlite'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import { buildApp } from '../server/app'
import { STATE_COMPRESS_MIN_BYTES, isCompressibleState } from '../server/state-transfer'

const nodeRequire = createRequire(import.meta.url)
const { DatabaseSync } = nodeRequire('node:sqlite') as typeof NodeSqlite

const zlibState = vi.hoisted(() => ({ fail: false }))

vi.mock('node:zlib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:zlib')>()
  return {
    ...actual,
    gzip(...args: any[]) {
      const callback = args[args.length - 1] as (err: Error | null) => void
      if (zlibState.fail) {
        callback(new Error('forced gzip failure'))
        return
      }
      return (actual.gzip as (...input: any[]) => unknown)(...args)
    },
    brotliCompress(...args: any[]) {
      const callback = args[args.length - 1] as (err: Error | null) => void
      if (zlibState.fail) {
        callback(new Error('forced brotli failure'))
        return
      }
      return (actual.brotliCompress as (...input: any[]) => unknown)(...args)
    },
  }
})

const apps: FastifyInstance[] = []
const tempDirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanlan-state-transfer-'))
  tempDirs.push(dir)
  return dir
}

async function openApp() {
  const dir = tempDir()
  const dbPath = path.join(dir, 'lanlan.sqlite')
  const app = await buildApp({ dbPath })
  apps.push(app)
  return { app, dbPath }
}

function headers(cookie?: string, extra: Record<string, string> = {}): Record<string, string> {
  return { 'x-lanlan': '1', ...(cookie ? { cookie } : {}), ...extra }
}

function cookieOf(res: LightMyRequestResponse): string {
  const raw = res.headers['set-cookie']
  const line = Array.isArray(raw) ? raw[0] : raw
  if (!line) throw new Error('missing set-cookie')
  return String(line).split(';')[0]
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
    headers: { 'content-type': 'application/json', ...headers(cookie, extra) },
  })
}

function getReq(app: FastifyInstance, url: string, cookie?: string, acceptEncoding?: string) {
  return app.inject({
    method: 'GET',
    url,
    headers: { ...(cookie ? { cookie } : {}), ...(acceptEncoding ? { 'accept-encoding': acceptEncoding } : {}) },
  })
}

function command(
  app: FastifyInstance,
  cookie: string,
  requestId: string,
  revision: number,
  cmd: Record<string, unknown>,
  acceptEncoding?: string,
) {
  return postJson(
    app,
    '/lanlan-api/command',
    { requestId, revision, command: cmd },
    cookie,
    acceptEncoding ? { 'accept-encoding': acceptEncoding } : {},
  )
}

async function createChef(app: FastifyInstance, username: string) {
  const res = await postJson(app, '/lanlan-api/auth', {
    action: 'create',
    username,
    password: 'password123',
  })
  expect(res.statusCode).toBe(200)
  return { res, cookie: cookieOf(res), state: res.json() }
}

async function joinTaster(app: FastifyInstance, username: string, code: string) {
  const res = await postJson(app, '/lanlan-api/auth', {
    action: 'join',
    username,
    password: 'password123',
    code,
  })
  expect(res.statusCode).toBe(200)
  return { res, cookie: cookieOf(res), state: res.json() }
}

function buildLargeDoc(doc: Record<string, any>) {
  const createdAt = '2025-01-01T00:00:00.000Z'
  const dishes = Array.from({ length: 121 }, (_, i) => ({
    id: `d_seed_${i + 1}`,
    title: `家庭料理-${i + 1}`,
    category: i % 2 === 0 ? '热菜' : '汤羹',
    photo: null,
    description: `周末家庭菜单第 ${i + 1} 道，少油少盐，适合两人慢慢吃。${'保留锅气与食材本味。'.repeat(2)}`,
    minutes: 20 + (i % 40),
    servings: 2,
    ingredients: [
      { name: '主食材', quantity: 1, unit: '份', note: '新鲜' },
      { name: '配菜', quantity: 2, unit: '份', note: '切小块' },
      { name: '调料', quantity: 1, unit: '勺', note: '按口味调整' },
    ],
    steps: [
      `处理食材并备好第 ${i + 1} 道菜需要的配料。`,
      '热锅后依次下锅翻炒，保持中小火。',
      '调味出锅，趁热装盘。',
    ],
    signature: i < 3,
    archived: false,
    createdAt,
    updatedAt: createdAt,
    version: 1,
  }))
  const meals = Array.from({ length: 108 }, (_, i) => {
    const dayOffset = Math.floor(i / 2)
    const date = new Date(Date.UTC(2025, 0, 1 + dayOffset)).toISOString().slice(0, 10)
    const dishIds = [`d_seed_${(i % 121) + 1}`, `d_seed_${((i + 1) % 121) + 1}`]
    return {
      id: `m_seed_${i + 1}`,
      date,
      slot: i % 2 === 0 ? 'lunch' : 'dinner',
      by: doc.members[i % doc.members.length].id,
      note: `第 ${i + 1} 顿家庭餐，菜单已确认。`,
      requestedIds: dishIds,
      dishIds,
      reply: '好的，今晚吃这个',
      status: 'completed',
      version: 2,
      createdAt: `${date}T12:00:00.000Z`,
      updatedAt: `${date}T12:30:00.000Z`,
      completedAt: `${date}T12:30:00.000Z`,
      snapshots: [],
      shopping: [],
      memories: [],
    }
  })
  return { ...doc, dishes, meals }
}

function seedLargeRestaurant(dbPath: string, restaurantId: string) {
  const db = new DatabaseSync(dbPath)
  try {
    const row = db.prepare('SELECT doc FROM restaurants WHERE id = ?').get(restaurantId) as
      | { doc: string }
      | undefined
    if (!row) throw new Error('restaurant missing')
    const doc = buildLargeDoc(JSON.parse(row.doc))
    db.prepare('UPDATE restaurants SET doc = ? WHERE id = ?').run(JSON.stringify(doc), restaurantId)
  } finally {
    db.close()
  }
}

async function openTwoMemberLarge() {
  const { app, dbPath } = await openApp()
  const chef = await createChef(app, 'chef_transfer')
  const taster = await joinTaster(app, 'taster_transfer', chef.state.invite.code)
  seedLargeRestaurant(dbPath, chef.state.id)
  return { app, dbPath, chef, taster }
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
  zlibState.fail = false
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

describe('State 压缩传输', () => {
  it('两成员大 State：不同成员 me 正确，原始/br/gzip 解压字节等价且明显变小', async () => {
    const { app, chef, taster } = await openTwoMemberLarge()
    expect(
      isCompressibleState({ members: [{}, {}], invite: null } as any),
    ).toBe(true)

    const rawChef = await getReq(app, '/lanlan-api/state', chef.cookie)
    expect(rawChef.statusCode).toBe(200)
    expect(rawChef.headers['content-encoding']).toBeUndefined()
    expect(rawChef.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(rawChef.headers['content-length']).toBe(String(rawChef.rawPayload.length))
    expect(rawChef.headers['cache-control']).toBe('no-store')
    expect(rawChef.headers['vary']).toBe('Accept-Encoding')
    expectSecurityHeaders(rawChef.headers)
    expect(rawChef.rawPayload.length).toBeGreaterThan(STATE_COMPRESS_MIN_BYTES)
    const chefState = JSON.parse(rawChef.body)
    expect(chefState.me.id).toBe(chef.state.me.id)
    expect(chefState.me.role).toBe('chef')
    expect(chefState.members).toHaveLength(2)
    expect(chefState.invite).toBeNull()
    expect(chefState.dishes).toHaveLength(121)
    expect(chefState.meals).toHaveLength(108)

    const brChef = await getReq(app, '/lanlan-api/state', chef.cookie, 'gzip, deflate, br')
    expect(brChef.statusCode).toBe(200)
    expect(brChef.headers['content-encoding']).toBe('br')
    expect(brChef.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(brChef.headers['vary']).toBe('Accept-Encoding')
    expect(brChef.headers['content-length']).toBe(String(brChef.rawPayload.length))
    expect(brChef.headers['cache-control']).toBe('no-store')
    expectSecurityHeaders(brChef.headers)
    expect(brChef.rawPayload.length).toBeLessThan(rawChef.rawPayload.length)
    const brRaw = brotliDecompressSync(brChef.rawPayload)
    expect(brRaw.equals(rawChef.rawPayload)).toBe(true)
    expect(JSON.parse(brRaw.toString('utf8')).me.id).toBe(chef.state.me.id)

    const gzipChef = await getReq(app, '/lanlan-api/state', chef.cookie, 'gzip, br;q=0')
    expect(gzipChef.statusCode).toBe(200)
    expect(gzipChef.headers['content-encoding']).toBe('gzip')
    expect(gzipChef.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(gzipChef.headers['vary']).toBe('Accept-Encoding')
    expect(gzipChef.headers['content-length']).toBe(String(gzipChef.rawPayload.length))
    expect(gzipChef.headers['cache-control']).toBe('no-store')
    expectSecurityHeaders(gzipChef.headers)
    expect(gzipChef.rawPayload.length).toBeLessThan(rawChef.rawPayload.length)
    const gzipRaw = gunzipSync(gzipChef.rawPayload)
    expect(gzipRaw.equals(rawChef.rawPayload)).toBe(true)

    const rawTaster = await getReq(app, '/lanlan-api/state', taster.cookie)
    expect(rawTaster.statusCode).toBe(200)
    expect(rawTaster.headers['content-encoding']).toBeUndefined()
    expect(rawTaster.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(rawTaster.headers['content-length']).toBe(String(rawTaster.rawPayload.length))
    expect(rawTaster.headers['cache-control']).toBe('no-store')
    expectSecurityHeaders(rawTaster.headers)
    const tasterState = JSON.parse(rawTaster.body)
    expect(tasterState.me.id).toBe(taster.state.me.id)
    expect(tasterState.me.role).toBe('taster')
    expect(tasterState.me.id).not.toBe(chefState.me.id)
    expect(tasterState.invite).toBeNull()
    expect(tasterState.dishes).toEqual(chefState.dishes)
    expect(tasterState.meals).toEqual(chefState.meals)

    const gzipTaster = await getReq(app, '/lanlan-api/state', taster.cookie, 'br;q=0.2, gzip;q=0.9')
    expect(gzipTaster.statusCode).toBe(200)
    expect(gzipTaster.headers['content-encoding']).toBe('gzip')
    expect(gzipTaster.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(gzipTaster.headers['vary']).toBe('Accept-Encoding')
    expect(gzipTaster.headers['content-length']).toBe(String(gzipTaster.rawPayload.length))
    expect(gzipTaster.rawPayload.length).toBeLessThan(rawTaster.rawPayload.length)
    const tasterGzipRaw = gunzipSync(gzipTaster.rawPayload)
    expect(tasterGzipRaw.equals(rawTaster.rawPayload)).toBe(true)
    expect(JSON.parse(tasterGzipRaw.toString('utf8')).me.id).toBe(taster.state.me.id)
    expect(tasterGzipRaw.equals(brRaw)).toBe(false)
  })

  it('协商优先级、拒绝压缩与低于阈值的小 State 返回原文', async () => {
    const { app, chef, taster } = await openTwoMemberLarge()

    const chefRaw = await getReq(app, '/lanlan-api/state', chef.cookie)
    const brPreferred = await getReq(app, '/lanlan-api/state', chef.cookie, 'gzip;q=0.5, br;q=0.9')
    expect(brPreferred.headers['content-encoding']).toBe('br')
    expect(brotliDecompressSync(brPreferred.rawPayload).equals(chefRaw.rawPayload)).toBe(true)

    const gzipPreferred = await getReq(app, '/lanlan-api/state', chef.cookie, 'br;q=0.1, gzip;q=0.9')
    expect(gzipPreferred.headers['content-encoding']).toBe('gzip')
    expect(gunzipSync(gzipPreferred.rawPayload).equals(chefRaw.rawPayload)).toBe(true)

    const refused = await getReq(app, '/lanlan-api/state', taster.cookie, 'gzip;q=0, br;q=0')
    expect(refused.statusCode).toBe(200)
    expect(refused.headers['content-encoding']).toBeUndefined()
    expect(refused.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(refused.headers['content-length']).toBe(String(refused.rawPayload.length))
    expect(refused.headers['vary']).toBe('Accept-Encoding')
    expect(refused.headers['cache-control']).toBe('no-store')
    expectSecurityHeaders(refused.headers)
    expect(refused.rawPayload.length).toBeGreaterThan(STATE_COMPRESS_MIN_BYTES)

    const identity = await getReq(app, '/lanlan-api/state', taster.cookie, 'identity')
    expect(identity.headers['content-encoding']).toBeUndefined()
    expect(identity.rawPayload.equals(refused.rawPayload)).toBe(true)

    const smallChef = await createChef(app, 'chef_small')
    const smallTaster = await joinTaster(app, 'taster_small', smallChef.state.invite.code)
    const smallState = await getReq(app, '/lanlan-api/state', smallChef.cookie, 'gzip, br')
    expect(smallState.statusCode).toBe(200)
    expect(smallState.headers['content-encoding']).toBeUndefined()
    expect(smallState.headers['vary']).toBeUndefined()
    expect(smallState.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(smallState.headers['content-length']).toBe(String(smallState.rawPayload.length))
    expect(smallState.rawPayload.length).toBeLessThan(STATE_COMPRESS_MIN_BYTES)
    expect(smallState.json().me.id).toBe(smallChef.state.me.id)

    const smallCommand = await command(
      app,
      smallTaster.cookie,
      'small-cmd-1',
      1,
      { type: 'wish', title: '小状态愿望' },
      'br',
    )
    expect(smallCommand.statusCode).toBe(200)
    expect(smallCommand.headers['content-encoding']).toBeUndefined()
    expect(smallCommand.headers['vary']).toBeUndefined()
    expect(smallCommand.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(smallCommand.json().revision).toBe(2)
  })

  it('命令响应解压后与状态原文一致；幂等去重、权限与错误保持原文', async () => {
    const { app, chef, taster } = await openTwoMemberLarge()

    const first = await command(
      app,
      taster.cookie,
      'cmd-wish-1',
      1,
      { type: 'wish', title: '周末炖汤', note: '清淡一点' },
      'br',
    )
    expect(first.statusCode).toBe(200)
    expect(first.headers['content-encoding']).toBe('br')
    expect(first.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(first.headers['vary']).toBe('Accept-Encoding')
    expect(first.headers['content-length']).toBe(String(first.rawPayload.length))
    expect(first.headers['cache-control']).toBe('no-store')
    expectSecurityHeaders(first.headers)
    const firstRaw = brotliDecompressSync(first.rawPayload)
    expect(firstRaw.length).toBeGreaterThan(STATE_COMPRESS_MIN_BYTES)
    expect(firstRaw.length).toBeGreaterThan(first.rawPayload.length)
    const firstState = JSON.parse(firstRaw.toString('utf8'))
    expect(firstState.revision).toBe(2)
    expect(firstState.me.id).toBe(taster.state.me.id)
    expect(firstState.wishes).toHaveLength(1)
    expect(firstState.wishes[0].title).toBe('周末炖汤')
    const wishId = firstState.wishes[0].id

    const rawAfter = await getReq(app, '/lanlan-api/state', taster.cookie)
    expect(rawAfter.statusCode).toBe(200)
    expect(rawAfter.headers['content-encoding']).toBeUndefined()
    expect(rawAfter.rawPayload.equals(firstRaw)).toBe(true)

    const replay = await command(
      app,
      taster.cookie,
      'cmd-wish-1',
      1,
      { type: 'wish', title: '周末炖汤', note: '清淡一点' },
      'gzip',
    )
    expect(replay.statusCode).toBe(200)
    expect(replay.headers['content-encoding']).toBe('gzip')
    expect(replay.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(replay.headers['vary']).toBe('Accept-Encoding')
    expect(replay.headers['content-length']).toBe(String(replay.rawPayload.length))
    expect(replay.headers['cache-control']).toBe('no-store')
    expectSecurityHeaders(replay.headers)
    const replayRaw = gunzipSync(replay.rawPayload)
    expect(replayRaw.equals(firstRaw)).toBe(true)
    const replayState = JSON.parse(replayRaw.toString('utf8'))
    expect(replayState.revision).toBe(2)
    expect(replayState.wishes).toHaveLength(1)
    expect(replayState.wishes[0].id).toBe(wishId)

    const conflictPayload = await command(
      app,
      taster.cookie,
      'cmd-wish-1',
      2,
      { type: 'wish', title: '另一个愿望' },
      'br',
    )
    expect(conflictPayload.statusCode).toBe(409)
    expect(conflictPayload.headers['content-encoding']).toBeUndefined()
    expect(conflictPayload.headers['vary']).toBeUndefined()
    expect(conflictPayload.json().error).toBe('REQUEST_CONFLICT')
    expectSecurityHeaders(conflictPayload.headers)

    const stale = await command(
      app,
      taster.cookie,
      'cmd-stale-1',
      1,
      { type: 'wish', title: '过期版本' },
      'br',
    )
    expect(stale.statusCode).toBe(409)
    expect(stale.headers['content-encoding']).toBeUndefined()
    expect(stale.json().error).toBe('REVISION_CONFLICT')

    const forbidden = await command(
      app,
      taster.cookie,
      'cmd-role-1',
      2,
      { type: 'restaurant', name: '篡改', hours: '全天' },
      'gzip',
    )
    expect(forbidden.statusCode).toBe(403)
    expect(forbidden.headers['content-encoding']).toBeUndefined()
    expect(forbidden.headers['vary']).toBeUndefined()
    expect(forbidden.json().error).toBe('FORBIDDEN')

    const inviteClosed = await command(app, chef.cookie, 'cmd-invite-1', 2, { type: 'invite' }, 'br')
    expect(inviteClosed.statusCode).toBe(409)
    expect(inviteClosed.headers['content-encoding']).toBeUndefined()
    expect(inviteClosed.json().error).toBe('INVITE_CLOSED')

    const tasterExport = await getReq(app, '/lanlan-api/export', taster.cookie, 'gzip, br')
    expect(tasterExport.statusCode).toBe(403)
    expect(tasterExport.headers['content-encoding']).toBeUndefined()
    expect(tasterExport.headers['vary']).toBeUndefined()

    const rawCommand = await command(app, chef.cookie, 'cmd-pantry-1', 2, {
      type: 'pantry',
      items: ['番茄', '鸡蛋'],
    })
    expect(rawCommand.statusCode).toBe(200)
    expect(rawCommand.headers['content-encoding']).toBeUndefined()
    expect(rawCommand.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(rawCommand.headers['vary']).toBe('Accept-Encoding')
    expect(rawCommand.headers['content-length']).toBe(String(rawCommand.rawPayload.length))
    expect(rawCommand.headers['cache-control']).toBe('no-store')
    expectSecurityHeaders(rawCommand.headers)
    expect(rawCommand.json().revision).toBe(3)
    expect(rawCommand.json().pantry).toEqual(['番茄', '鸡蛋'])
    expect(rawCommand.json().wishes).toHaveLength(1)

    const chefRawAfter = await getReq(app, '/lanlan-api/state', chef.cookie)
    expect(chefRawAfter.rawPayload.equals(rawCommand.rawPayload)).toBe(true)
  })

  it('压缩失败时返回已保存状态的原文，写操作不误报失败', async () => {
    const { app, chef } = await openTwoMemberLarge()
    zlibState.fail = true

    for (const [revision, encoding, name] of [
      [1, 'br', '失败回退一'],
      [2, 'gzip', '失败回退二'],
    ] as const) {
      const res = await command(
        app,
        chef.cookie,
        `cmd-fail-${revision}`,
        revision,
        { type: 'profile', name, avatar: null },
        encoding,
      )
      expect(res.statusCode).toBe(200)
      expect(res.headers['content-encoding']).toBeUndefined()
      expect(res.headers['content-type']).toBe('application/json; charset=utf-8')
      expect(res.headers['vary']).toBe('Accept-Encoding')
      expect(res.headers['content-length']).toBe(String(res.rawPayload.length))
      expect(res.headers['cache-control']).toBe('no-store')
      expectSecurityHeaders(res.headers)
      expect(res.rawPayload.length).toBeGreaterThan(STATE_COMPRESS_MIN_BYTES)
      const state = res.json()
      expect(state.revision).toBe(revision + 1)
      expect(state.me.name).toBe(name)
      expect(state.dishes).toHaveLength(121)
    }

    zlibState.fail = false
    const persisted = await getReq(app, '/lanlan-api/state', chef.cookie)
    expect(persisted.statusCode).toBe(200)
    expect(persisted.headers['content-encoding']).toBeUndefined()
    expect(persisted.json().revision).toBe(3)
    expect(persisted.json().me.name).toBe('失败回退二')

    const recovered = await getReq(app, '/lanlan-api/state', chef.cookie, 'br')
    expect(recovered.statusCode).toBe(200)
    expect(recovered.headers['content-encoding']).toBe('br')
    expect(brotliDecompressSync(recovered.rawPayload).equals(persisted.rawPayload)).toBe(true)
  })

  it('/auth、/export、/revision、未登录错误与单人有活跃邀请的大 State 均不压缩', async () => {
    const { app, dbPath } = await openApp()

    // 单人、活跃邀请、大 State 的对照样本。
    const solo = await createChef(app, 'chef_solo_large')
    seedLargeRestaurant(dbPath, solo.state.id)
    const soloState = await getReq(app, '/lanlan-api/state', solo.cookie, 'gzip, br')
    expect(soloState.statusCode).toBe(200)
    expect(soloState.headers['content-encoding']).toBeUndefined()
    expect(soloState.headers['vary']).toBeUndefined()
    expect(soloState.headers['content-length']).toBe(String(soloState.rawPayload.length))
    expect(soloState.headers['cache-control']).toBe('no-store')
    expectSecurityHeaders(soloState.headers)
    expect(soloState.rawPayload.length).toBeGreaterThan(STATE_COMPRESS_MIN_BYTES)
    expect(soloState.json().members).toHaveLength(1)
    expect(soloState.json().invite.code).toBe(solo.state.invite.code)

    const soloCommand = await command(
      app,
      solo.cookie,
      'solo-profile-1',
      0,
      { type: 'profile', name: '独自开火', avatar: null },
      'gzip',
    )
    expect(soloCommand.statusCode).toBe(200)
    expect(soloCommand.headers['content-encoding']).toBeUndefined()
    expect(soloCommand.headers['vary']).toBeUndefined()
    expect(soloCommand.headers['content-length']).toBe(String(soloCommand.rawPayload.length))
    expect(soloCommand.rawPayload.length).toBeGreaterThan(STATE_COMPRESS_MIN_BYTES)
    expect(soloCommand.json().invite.code).toBe(solo.state.invite.code)

    // 两成员大 State，用于 /auth、/export、/revision 与错误对照。
    const chef = await createChef(app, 'chef_controls')
    const taster = await joinTaster(app, 'taster_controls', chef.state.invite.code)
    seedLargeRestaurant(dbPath, chef.state.id)

    const login = await postJson(
      app,
      '/lanlan-api/auth',
      { action: 'login', username: 'chef_controls', password: 'password123' },
      undefined,
      { 'accept-encoding': 'gzip, br' },
    )
    expect(login.statusCode).toBe(200)
    expect(login.headers['content-encoding']).toBeUndefined()
    expect(login.headers['vary']).toBeUndefined()
    expect(login.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(login.headers['content-length']).toBe(String(login.rawPayload.length))
    expect(login.headers['cache-control']).toBe('no-store')
    expectSecurityHeaders(login.headers)
    expect(login.rawPayload.length).toBeGreaterThan(STATE_COMPRESS_MIN_BYTES)
    expect(login.json().dishes).toHaveLength(121)
    expect(login.json().me.id).toBe(chef.state.me.id)

    const exported = await getReq(app, '/lanlan-api/export', chef.cookie, 'gzip, br')
    expect(exported.statusCode).toBe(200)
    expect(exported.headers['content-encoding']).toBeUndefined()
    expect(exported.headers['vary']).toBeUndefined()
    expect(exported.headers['content-length']).toBe(String(exported.rawPayload.length))
    expect(exported.headers['cache-control']).toBe('no-store')
    expectSecurityHeaders(exported.headers)
    expect(exported.rawPayload.length).toBeGreaterThan(STATE_COMPRESS_MIN_BYTES)
    expect(exported.json().restaurant.dishes).toHaveLength(121)

    const revision = await getReq(app, '/lanlan-api/revision', taster.cookie, 'gzip, br')
    expect(revision.statusCode).toBe(200)
    expect(revision.headers['content-encoding']).toBeUndefined()
    expect(revision.headers['vary']).toBeUndefined()
    expect(revision.headers['content-length']).toBe(String(revision.rawPayload.length))
    expect(revision.headers['cache-control']).toBe('no-store')
    expectSecurityHeaders(revision.headers)
    expect(revision.json()).toEqual({ revision: 1 })

    const unauth = await getReq(app, '/lanlan-api/state', undefined, 'gzip, br')
    expect(unauth.statusCode).toBe(401)
    expect(unauth.headers['content-encoding']).toBeUndefined()
    expect(unauth.headers['vary']).toBeUndefined()
    expect(unauth.json().error).toBe('UNAUTHENTICATED')

    const notFound = await getReq(app, '/lanlan-api/other', chef.cookie, 'gzip, br')
    expect(notFound.statusCode).toBe(404)
    expect(notFound.headers['content-encoding']).toBeUndefined()
    expect(notFound.headers['vary']).toBeUndefined()
  })
})
