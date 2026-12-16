import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import sharp from 'sharp'
import { buildApp } from '../server/app'

const mockState = vi.hoisted(() => ({
  calls: [] as Array<{ type: string; actorId: string; command: any; ownsPhotoTrue?: string[] }>,
  assistCalls: [] as Array<{ storeJson: string; actor: any; input: any }>,
  assistImpl: null as
    | null
    | ((store: any, actor: any, input: any, readPhoto: (id: string) => Buffer | undefined) => Promise<any>),
  extraRead: {} as Record<string, number | undefined>,
}))

vi.mock('../server/modules', () => ({
  applyCommand(store: any, actor: any, input: any, ownsPhoto: (id: string) => boolean) {
    mockState.calls.push({ type: input?.type, actorId: actor.id, command: input })
    if (input.type === 'profile') {
      if (typeof input.name !== 'string' || !input.name.trim()) {
        throw Object.assign(new Error('昵称不能为空'), { statusCode: 400, code: 'BAD_NAME' })
      }
      if (input.avatar !== null && input.avatar !== undefined && !ownsPhoto(input.avatar)) {
        throw Object.assign(new Error('头像照片不存在'), { statusCode: 404, code: 'PHOTO_NOT_FOUND' })
      }
      const member = store.members.find((m: any) => m.id === actor.id)
      if (!member) throw Object.assign(new Error('成员不存在'), { statusCode: 403, code: 'FORBIDDEN' })
      member.name = input.name.trim()
      if (input.avatar !== undefined) member.avatar = input.avatar
      return
    }
    if (input.type === 'pantry') {
      store.pantry = input.items
      return
    }
    if (input.type === 'restaurant') {
      if (actor.role !== 'chef') {
        throw Object.assign(new Error('仅主厨可改餐厅资料'), { statusCode: 403, code: 'CHEF_ONLY' })
      }
      if (typeof input.name !== 'string' || typeof input.hours !== 'string') {
        throw Object.assign(new Error('餐厅资料不完整'), { statusCode: 400, code: 'BAD_RESTAURANT' })
      }
      store.name = input.name
      store.hours = input.hours
      return
    }
    if (input.type === 'wish') {
      if (typeof input.title !== 'string' || !input.title.trim()) {
        throw Object.assign(new Error('菜名不能为空'), { statusCode: 400, code: 'BAD_WISH' })
      }
      store.wishes.push({
        id: `w_${store.wishes.length + 1}`,
        title: input.title.trim(),
        note: typeof input.note === 'string' ? input.note : '',
        by: actor.id,
        createdAt: new Date().toISOString(),
        dishId: null,
        unlockedAt: null,
      })
      return
    }
    if (input.type === 'addDish') {
      if (input.dish && typeof input.dish.photo === 'string' && !ownsPhoto(input.dish.photo)) {
        throw Object.assign(new Error('菜品照片不存在'), { statusCode: 404, code: 'PHOTO_NOT_FOUND' })
      }
      const id = `d_${store.dishes.length + 1}`
      const now = new Date().toISOString()
      store.dishes.push({
        title: input.dish?.title ?? '',
        category: input.dish?.category ?? '',
        photo: input.dish?.photo ?? null,
        description: input.dish?.description ?? '',
        minutes: input.dish?.minutes ?? null,
        servings: input.dish?.servings ?? 2,
        ingredients: input.dish?.ingredients ?? [],
        steps: input.dish?.steps ?? [],
        signature: input.dish?.signature ?? false,
        id,
        createdAt: now,
        updatedAt: now,
        version: 1,
        archived: false,
      })
      if (typeof input.wishId === 'string') {
        const wish = store.wishes.find((w: any) => w.id === input.wishId)
        if (wish) {
          wish.dishId = id
          wish.unlockedAt = now
        }
      }
      return
    }
    if (input.type === 'mutate-then-throw') {
      store.name = '被污染的餐厅名'
      throw Object.assign(new Error('事务内失败'), { statusCode: 400, code: 'MUTATE_FAIL' })
    }
    if (input.type === 'reject') {
      throw Object.assign(new Error('不可执行的操作'), { statusCode: 409, code: 'DOMAIN_CONFLICT' })
    }
    if (input.type === 'boom') {
      throw new Error('SQLITE_ERROR: no such table /secret/path.sqlite')
    }
    throw Object.assign(new Error('不支持的操作'), { statusCode: 400, code: 'UNKNOWN_COMMAND' })
  },
  aiCapabilities: () => ({ text: true, vision: false }),
  async assist(store: any, actor: any, input: any, readPhoto: (id: string) => Buffer | undefined) {
    mockState.assistCalls.push({
      storeJson: JSON.stringify(store),
      actor: { ...actor },
      input,
    })
    if (mockState.assistImpl) return mockState.assistImpl(store, actor, input, readPhoto)
    return { source: 'local', message: '本地建议' }
  },
}))

const apps: FastifyInstance[] = []
const tempDirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanlan-command-'))
  tempDirs.push(dir)
  return dir
}

async function openApp() {
  const dir = tempDir()
  const dbPath = path.join(dir, 'lanlan.sqlite')
  const app = await buildApp({ dbPath })
  apps.push(app)
  return { app, dbPath, dir }
}

function cookieOf(res: LightMyRequestResponse): string {
  const raw = res.headers['set-cookie']
  const line = Array.isArray(raw) ? raw[0] : raw
  if (!line) throw new Error('missing set-cookie')
  return line.split(';')[0]
}

function headers(cookie?: string, extra: Record<string, string> = {}): Record<string, string> {
  return { 'x-lanlan': '1', ...(cookie ? { cookie } : {}), ...extra }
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

function command(
  app: FastifyInstance,
  cookie: string,
  requestId: string,
  revision: number,
  cmd: Record<string, unknown>,
) {
  return postJson(app, '/lanlan-api/command', { requestId, revision, command: cmd }, cookie)
}

async function createChef(app: FastifyInstance, username: string, password = 'password123') {
  const res = await postJson(app, '/lanlan-api/auth', { action: 'create', username, password })
  expect(res.statusCode).toBe(200)
  return { res, cookie: cookieOf(res), state: res.json() }
}

async function joinTaster(app: FastifyInstance, username: string, code: string, password = 'password123') {
  const res = await postJson(app, '/lanlan-api/auth', { action: 'join', username, password, code })
  expect(res.statusCode).toBe(200)
  return { res, cookie: cookieOf(res), state: res.json() }
}

async function tinyImage(): Promise<Buffer> {
  return sharp({ create: { width: 24, height: 16, channels: 3, background: { r: 200, g: 120, b: 40 } } })
    .jpeg()
    .toBuffer()
}

async function uploadPhoto(app: FastifyInstance, cookie: string, bytes: Buffer, filename = 'a.jpg', type = 'image/jpeg') {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(bytes)], { type }), filename)
  const req = new Request('http://localhost/lanlan-api/photo', { method: 'POST', body: form })
  const payload = Buffer.from(await req.arrayBuffer())
  const contentType = req.headers.get('content-type') || 'multipart/form-data'
  return app.inject({
    method: 'POST',
    url: '/lanlan-api/photo',
    payload,
    headers: { ...headers(cookie), 'content-type': contentType },
  })
}

beforeEach(() => {
  mockState.calls.length = 0
  mockState.assistCalls.length = 0
  mockState.assistImpl = null
})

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

describe('写请求防护与输入校验', () => {
  it('POST 必须带 X-Lanlan: 1、同源 Origin、JSON 类型；未登录拒绝', async () => {
    const { app } = await openApp()
    const chef = await createChef(app, 'chef_guard')
    const body = { requestId: 'guard-1', revision: 0, command: { type: 'pantry', items: ['葱'] } }

    const noHeader = await app.inject({
      method: 'POST',
      url: '/lanlan-api/command',
      payload: body,
      headers: { 'content-type': 'application/json', cookie: chef.cookie },
    })
    expect(noHeader.statusCode).toBe(403)
    expect(noHeader.json().error).toBe('CSRF_HEADER')

    const wrongHeader = await postJson(app, '/lanlan-api/command', body, chef.cookie, { 'x-lanlan': '0' })
    expect(wrongHeader.statusCode).toBe(403)

    const badOrigin = await postJson(app, '/lanlan-api/command', body, chef.cookie, { origin: 'http://evil.example' })
    expect(badOrigin.statusCode).toBe(403)
    expect(badOrigin.json().error).toBe('CROSS_ORIGIN')
    const nullOrigin = await postJson(app, '/lanlan-api/command', body, chef.cookie, { origin: 'null' })
    expect(nullOrigin.statusCode).toBe(403)
    const crossSite = await postJson(app, '/lanlan-api/command', body, chef.cookie, { 'sec-fetch-site': 'cross-site' })
    expect(crossSite.statusCode).toBe(403)
    const sameSite = await postJson(app, '/lanlan-api/command', body, chef.cookie, { 'sec-fetch-site': 'same-site' })
    expect(sameSite.statusCode).toBe(403)

    const sameOrigin = await postJson(app, '/lanlan-api/command', body, chef.cookie, {
      host: 'lanlan.test',
      origin: 'http://lanlan.test',
      'sec-fetch-site': 'same-origin',
    })
    expect(sameOrigin.statusCode).toBe(200)
    expect(sameOrigin.json().pantry).toEqual(['葱'])
    mockState.calls.length = 0

    const badType = await app.inject({
      method: 'POST',
      url: '/lanlan-api/command',
      payload: JSON.stringify(body),
      headers: { ...headers(chef.cookie), 'content-type': 'text/plain' },
    })
    expect(badType.statusCode).toBe(415)
    expect(badType.json().error).toBe('UNSUPPORTED_MEDIA_TYPE')

    const malformed = await app.inject({
      method: 'POST',
      url: '/lanlan-api/command',
      payload: '{"requestId":',
      headers: { ...headers(chef.cookie), 'content-type': 'application/json' },
    })
    expect(malformed.statusCode).toBe(400)
    expect(malformed.json().error).toBe('INVALID_JSON')

    const noAuth = await postJson(app, '/lanlan-api/command', body)
    expect(noAuth.statusCode).toBe(401)

    const badId = await command(app, chef.cookie, '', 1, { type: 'pantry', items: [] })
    expect(badId.statusCode).toBe(400)
    const badRev = await command(app, chef.cookie, 'r-bad-rev', -1, { type: 'pantry', items: [] })
    expect(badRev.statusCode).toBe(400)
    const badCmd = await postJson(app, '/lanlan-api/command', { requestId: 'r-bad-cmd', revision: 1, command: 'x' }, chef.cookie)
    expect(badCmd.statusCode).toBe(400)
    const logoutNoHeader = await app.inject({
      method: 'POST',
      url: '/lanlan-api/logout',
      payload: {},
      headers: { 'content-type': 'application/json' },
    })
    expect(logoutNoHeader.statusCode).toBe(403)
    const authNoHeader = await app.inject({
      method: 'POST',
      url: '/lanlan-api/auth',
      payload: { action: 'login', username: 'chef_guard', password: 'password123' },
      headers: { 'content-type': 'application/json' },
    })
    expect(authNoHeader.statusCode).toBe(403)
  })
})

describe('命令执行、版本与权限', () => {
  it('领域修改变更持久化并递增 revision；旧 revision 冲突先回读且不覆盖', async () => {
    const { app } = await openApp()
    const chef = await createChef(app, 'chef_cmd')
    expect(chef.state.revision).toBe(0)

    const profile = await command(app, chef.cookie, 'cmd-1', 0, { type: 'profile', name: ' 新主厨 ', avatar: null })
    expect(profile.statusCode).toBe(200)
    const state1 = profile.json()
    expect(state1.revision).toBe(1)
    expect(state1.me.name).toBe('新主厨')
    expect(state1.members[0].name).toBe('新主厨')
    expect(mockState.calls).toHaveLength(1)
    expect(mockState.calls[0].actorId).toBe(chef.state.me.id)

    const pantry = await command(app, chef.cookie, 'cmd-2', 1, { type: 'pantry', items: ['鸡蛋', '番茄'] })
    expect(pantry.statusCode).toBe(200)
    expect(pantry.json().revision).toBe(2)
    expect(pantry.json().pantry).toEqual(['鸡蛋', '番茄'])

    const stale = await command(app, chef.cookie, 'cmd-stale', 1, { type: 'pantry', items: ['被覆盖'] })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().error).toBe('REVISION_CONFLICT')
    expect(mockState.calls).toHaveLength(2)
    const current = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chef.cookie } })
    expect(current.json().revision).toBe(2)
    expect(current.json().pantry).toEqual(['鸡蛋', '番茄'])
    const rev = await app.inject({ method: 'GET', url: '/lanlan-api/revision', headers: { cookie: chef.cookie } })
    expect(rev.json()).toEqual({ revision: 2 })

    // 领域抛错的事务回滚：内存中已改字段不落库
    const mutateThrow = await command(app, chef.cookie, 'cmd-mt', 2, { type: 'mutate-then-throw' })
    expect(mutateThrow.statusCode).toBe(400)
    expect(mutateThrow.json()).toEqual({ error: 'MUTATE_FAIL', message: '事务内失败' })
    const afterRollback = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chef.cookie } })
    expect(afterRollback.json().name).toBe('兰兰餐厅')
    expect(afterRollback.json().revision).toBe(2)

    // 失败请求不占用 requestId
    const retry = await command(app, chef.cookie, 'cmd-mt', 2, { type: 'pantry', items: ['姜'] })
    expect(retry.statusCode).toBe(200)
    expect(retry.json().revision).toBe(3)
  })

  it('领域错误码透传；未知异常返回通用 500 且不泄漏内部信息', async () => {
    const { app } = await openApp()
    const chef = await createChef(app, 'chef_err')
    const domainConflict = await command(app, chef.cookie, 'err-1', 0, { type: 'reject' })
    expect(domainConflict.statusCode).toBe(409)
    expect(domainConflict.json()).toEqual({ error: 'DOMAIN_CONFLICT', message: '不可执行的操作' })

    const unknownCmd = await command(app, chef.cookie, 'err-2', 0, { type: 'nope' })
    expect(unknownCmd.statusCode).toBe(400)
    expect(unknownCmd.json()).toEqual({ error: 'UNKNOWN_COMMAND', message: '不支持的操作' })

    const boom = await command(app, chef.cookie, 'err-3', 0, { type: 'boom' })
    expect(boom.statusCode).toBe(500)
    expect(boom.json()).toEqual({ error: 'INTERNAL_ERROR', message: '服务器暂时无法处理请求，请稍后重试' })
    expect(boom.body).not.toContain('SQLITE')
    expect(boom.body).not.toContain('/secret/path.sqlite')
    expect(boom.body).not.toMatch(/at\s+\w+/)

    const state = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chef.cookie } })
    expect(state.json().revision).toBe(0)
  })

  it('资料修改校验照片归属：仅认可本店照片；跨店照片被拒绝', async () => {
    const { app } = await openApp()
    const chefA = await createChef(app, 'chef_photo_a')
    const chefB = await createChef(app, 'chef_photo_b')
    const image = await tinyImage()
    const uploadA = await uploadPhoto(app, chefA.cookie, image)
    expect(uploadA.statusCode).toBe(200)
    const photoA = uploadA.json().id
    const uploadB = await uploadPhoto(app, chefB.cookie, image)
    expect(uploadB.statusCode).toBe(200)
    const photoB = uploadB.json().id

    const own = await command(app, chefA.cookie, 'avatar-own', 0, { type: 'profile', name: '森几', avatar: photoA })
    expect(own.statusCode).toBe(200)
    expect(own.json().me.avatar).toBe(photoA)

    const cross = await command(app, chefA.cookie, 'avatar-cross', 1, { type: 'profile', name: '森几', avatar: photoB })
    expect(cross.statusCode).toBe(404)
    expect(cross.json().error).toBe('PHOTO_NOT_FOUND')
    const missing = await command(app, chefA.cookie, 'avatar-missing', 1, {
      type: 'profile',
      name: '森几',
      avatar: 'ph_not_exist',
    })
    expect(missing.statusCode).toBe(404)

    const dishCross = await command(app, chefA.cookie, 'dish-cross', 1, {
      type: 'addDish',
      dish: { title: '番茄炒蛋', photo: photoB },
    })
    expect(dishCross.statusCode).toBe(404)
    const dishOwn = await command(app, chefA.cookie, 'dish-own', 1, {
      type: 'addDish',
      dish: { title: '番茄炒蛋', photo: photoA },
    })
    expect(dishOwn.statusCode).toBe(200)
    expect(dishOwn.json().dishes[0].photo).toBe(photoA)
    expect(dishOwn.json().revision).toBe(2)
  })

  it('主厨/品鉴官权限由领域与成员角色判定（成员以 store.members 为准）', async () => {
    const { app } = await openApp()
    const chef = await createChef(app, 'chef_role')
    const taster = await joinTaster(app, 'taster_role', chef.state.invite.code)
    expect(taster.state.revision).toBe(1)

    const tasterRestaurant = await command(app, taster.cookie, 'role-1', 1, {
      type: 'restaurant',
      name: '篡改',
      hours: '全天',
    })
    expect(tasterRestaurant.statusCode).toBe(403)
    expect(tasterRestaurant.json().error).toBe('CHEF_ONLY')
    const chefRestaurant = await command(app, chef.cookie, 'role-2', 1, {
      type: 'restaurant',
      name: '兰兰小馆',
      hours: '晚餐',
    })
    expect(chefRestaurant.statusCode).toBe(200)
    expect(chefRestaurant.json().name).toBe('兰兰小馆')
    expect(chefRestaurant.json().hours).toBe('晚餐')
    expect(chefRestaurant.json().revision).toBe(2)

    const wish = await command(app, taster.cookie, 'role-3', 2, { type: 'wish', title: '红烧肉', note: '想吃' })
    expect(wish.statusCode).toBe(200)
    expect(wish.json().wishes).toHaveLength(1)
    expect(wish.json().wishes[0].by).toBe(taster.state.me.id)
    expect(wish.json().revision).toBe(3)
  })
})

describe('幂等、重放与并发', () => {
  it('同一 requestId 绑定操作者与请求内容；重放早于版本校验且不重复执行', async () => {
    const { app, dbPath } = await openApp()
    const chef = await createChef(app, 'chef_idem')
    const taster = await joinTaster(app, 'taster_idem', chef.state.invite.code)
    // 加入后 revision=1
    const mutation = { requestId: 'same-1', revision: 1, command: { type: 'profile', name: '阿兰', avatar: null } }
    const first = await postJson(app, '/lanlan-api/command', mutation, chef.cookie)
    expect(first.statusCode).toBe(200)
    expect(first.json().revision).toBe(2)
    expect(first.json().me.name).toBe('阿兰')
    expect(mockState.calls).toHaveLength(1)

    const replay = await postJson(app, '/lanlan-api/command', mutation, chef.cookie)
    expect(replay.statusCode).toBe(200)
    expect(replay.json().revision).toBe(2)
    expect(replay.json().me.name).toBe('阿兰')
    expect(mockState.calls).toHaveLength(1)

    // 别人继续修改，版本前进后再重放旧请求：仍按重放处理，返回最新 State
    const next = await command(app, taster.cookie, 'next-1', 2, { type: 'pantry', items: ['牛肉'] })
    expect(next.statusCode).toBe(200)
    expect(next.json().revision).toBe(3)
    const replayOld = await postJson(app, '/lanlan-api/command', mutation, chef.cookie)
    expect(replayOld.statusCode).toBe(200)
    expect(replayOld.json().revision).toBe(3)
    expect(replayOld.json().pantry).toEqual(['牛肉'])
    expect(mockState.calls).toHaveLength(2)

    // 同一 requestId 换内容 -> 409
    const different = await postJson(
      app,
      '/lanlan-api/command',
      { requestId: 'same-1', revision: 1, command: { type: 'profile', name: '别的名字', avatar: null } },
      chef.cookie,
    )
    expect(different.statusCode).toBe(409)
    expect(different.json().error).toBe('REQUEST_CONFLICT')
    expect(mockState.calls).toHaveLength(2)

    // 另一操作者复用同一 requestId（即使内容恰好相同）-> 409，非版本冲突
    const otherActor = await postJson(app, '/lanlan-api/command', mutation, taster.cookie)
    expect(otherActor.statusCode).toBe(409)
    expect(otherActor.json().error).toBe('REQUEST_CONFLICT')
    expect(mockState.calls).toHaveLength(2)

    const state = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chef.cookie } })
    expect(state.json().me.name).toBe('阿兰')
    expect(state.json().pantry).toEqual(['牛肉'])

    // 重启后幂等记录仍有效
    await app.close()
    apps.pop()
    const app2 = await buildApp({ dbPath })
    apps.push(app2)
    const replayRestart = await postJson(app2, '/lanlan-api/command', mutation, chef.cookie)
    expect(replayRestart.statusCode).toBe(200)
    expect(replayRestart.json().revision).toBe(3)
    expect(mockState.calls).toHaveLength(2)
  })

  it('并发同 requestId 只执行一次；并发不同请求同 revision 只有一个成功', async () => {
    const { app } = await openApp()
    const chef = await createChef(app, 'chef_race')

    const samePayload = { requestId: 'race-same', revision: 0, command: { type: 'pantry', items: ['同一次'] } }
    const sameResults = await Promise.all(
      Array.from({ length: 12 }, () => postJson(app, '/lanlan-api/command', samePayload, chef.cookie)),
    )
    expect(sameResults.every((r) => r.statusCode === 200)).toBe(true)
    expect(sameResults.every((r) => r.json().revision === 1)).toBe(true)
    expect(mockState.calls).toHaveLength(1)

    const competing = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        command(app, chef.cookie, `race-${i}`, 1, { type: 'pantry', items: [`货架-${i}`] }),
      ),
    )
    const ok = competing.filter((r) => r.statusCode === 200)
    const conflicts = competing.filter((r) => r.statusCode === 409)
    expect(ok).toHaveLength(1)
    expect(conflicts).toHaveLength(9)
    expect(conflicts.every((r) => r.json().error === 'REVISION_CONFLICT')).toBe(true)
    expect(mockState.calls).toHaveLength(2)
    const state = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chef.cookie } })
    expect(state.json().revision).toBe(2)
    expect(ok[0].json().pantry).toEqual(state.json().pantry)

    // 两个不同账号抢同一邀请码，只能加入一人
    const chef2 = await createChef(app, 'chef_join_race')
    const racers = await Promise.all(
      ['racer_one', 'racer_two'].map((username) =>
        postJson(app, '/lanlan-api/auth', { action: 'join', username, password: 'password123', code: chef2.state.invite.code }),
      ),
    )
    const winners = racers.filter((r) => r.statusCode === 200)
    const losers = racers.filter((r) => r.statusCode !== 200)
    expect(winners).toHaveLength(1)
    expect(losers).toHaveLength(1)
    expect(losers[0].statusCode).toBe(400)
    const finalState = await app.inject({ method: 'GET', url: '/lanlan-api/state', headers: { cookie: chef2.cookie } })
    expect(finalState.json().members).toHaveLength(2)
    expect(finalState.json().revision).toBe(1)
  })
})

describe('导出与 AI 接口', () => {
  it('仅主厨可导出脱敏 JSON：不含口令、会话、邀请码与账号', async () => {
    const dir = tempDir()
    const dbPath = path.join(dir, 'export.sqlite')
    const app = await buildApp({ dbPath, setupCode: 'SECRET-SETUP-CODE' })
    apps.push(app)
    const created = await postJson(app, '/lanlan-api/auth', {
      action: 'create',
      username: 'chef_export',
      password: 'password123',
      setupCode: 'SECRET-SETUP-CODE',
    })
    expect(created.statusCode).toBe(200)
    const chefCookie = cookieOf(created)
    const chefState = created.json()
    const inviteCode = chefState.invite.code

    const beforeJoin = await app.inject({ method: 'GET', url: '/lanlan-api/export', headers: { cookie: chefCookie } })
    expect(beforeJoin.statusCode).toBe(200)
    expect(beforeJoin.headers['content-disposition']).toMatch(/^attachment; filename="lanlan-export-\d{8}\.json"$/)
    expect(beforeJoin.headers['content-type']).toContain('application/json')
    expect(beforeJoin.body).not.toContain(inviteCode)
    expect(beforeJoin.body).not.toContain('SECRET-SETUP-CODE')
    expect(beforeJoin.body).not.toContain('chef_export')
    expect(beforeJoin.body).not.toContain('password123')
    expect(beforeJoin.body).not.toContain('lanlan_session')

    const taster = await joinTaster(app, 'taster_export', inviteCode)
    const tasterExport = await app.inject({ method: 'GET', url: '/lanlan-api/export', headers: { cookie: taster.cookie } })
    expect(tasterExport.statusCode).toBe(403)
    expect(tasterExport.json().error).toBe('FORBIDDEN')
    const unauth = await app.inject({ method: 'GET', url: '/lanlan-api/export' })
    expect(unauth.statusCode).toBe(401)

    await command(app, chefCookie, 'exp-1', 1, { type: 'wish', title: '汤圆', note: '冬至' })
    await command(app, taster.cookie, 'exp-2', 2, { type: 'pantry', items: ['糯米粉'] })
    const res = await app.inject({ method: 'GET', url: '/lanlan-api/export', headers: { cookie: chefCookie } })
    expect(res.statusCode).toBe(200)
    const payload = res.json()
    expect(payload.format).toBe('lanlan-export')
    expect(payload.version).toBe(1)
    expect(Number.isNaN(Date.parse(payload.exportedAt))).toBe(false)
    expect(payload.restaurant.id).toBe(chefState.id)
    expect(payload.restaurant.members).toHaveLength(2)
    expect(payload.restaurant.wishes).toHaveLength(1)
    expect(payload.restaurant.wishes[0].title).toBe('汤圆')
    expect(payload.restaurant.wishes[0].by).toBe(chefState.me.id)
    expect(payload.restaurant.pantry).toEqual(['糯米粉'])
    expect(payload.restaurant).not.toHaveProperty('invite')
    expect(payload.restaurant).not.toHaveProperty('users')
    expect(res.body).not.toContain(inviteCode)
    expect(res.body).not.toContain('taster_export')
    expect(res.body).not.toContain('chef_export')
    expect(res.body).not.toContain('scrypt')
    expect(res.body).not.toContain('session')
    expect(res.body).not.toContain('SECRET-SETUP-CODE')
  })

  it('AI 接口服务端鉴权，readPhoto 只读本店图片，错误按约定透传', async () => {
    const { app } = await openApp()
    const chef = await createChef(app, 'chef_ai')
    const taster = await joinTaster(app, 'taster_ai', chef.state.invite.code)
    const chef2 = await createChef(app, 'chef_ai_other')
    const image = await tinyImage()
    const photoSelf = (await uploadPhoto(app, chef.cookie, image)).json().id
    const photoOther = (await uploadPhoto(app, chef2.cookie, image)).json().id

    mockState.assistImpl = async (_store, _actor, _input, readPhoto) => {
      mockState.extraRead.self = readPhoto(photoSelf)?.length
      mockState.extraRead.other = readPhoto(photoOther)?.length
      mockState.extraRead.missing = readPhoto('ph_unknown')?.length
      return {
        source: 'ai',
        message: '可以试试番茄炒蛋',
        draft: { title: '番茄炒蛋' },
      }
    }
    const res = await postJson(
      app,
      '/lanlan-api/ai',
      { task: 'draft', text: '番茄炒蛋', photo: photoSelf, consent: true },
      taster.cookie,
    )
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ source: 'ai', message: '可以试试番茄炒蛋', draft: { title: '番茄炒蛋' } })
    expect(mockState.assistCalls).toHaveLength(1)
    expect(mockState.assistCalls[0].actor).toMatchObject({ id: taster.state.me.id, role: 'taster' })
    expect(mockState.assistCalls[0].input).toMatchObject({ task: 'draft', consent: true, photo: photoSelf })
    expect(mockState.extraRead.self).toBeGreaterThan(0)
    expect(mockState.extraRead.other).toBeUndefined()
    expect(mockState.extraRead.missing).toBeUndefined()
    const storeJson = mockState.assistCalls[0].storeJson
    expect(storeJson).not.toContain('password')
    expect(storeJson).not.toContain('scrypt')
    expect(storeJson).not.toContain('chef_ai')
    expect(storeJson).not.toContain('taster_ai')
    expect(storeJson).not.toContain('invite_code')
    // 只传契约内 Restaurant 字段
    expect(JSON.parse(storeJson).members).toHaveLength(2)

    const noAuth = await postJson(app, '/lanlan-api/ai', { task: 'recommend', text: '清淡', consent: true })
    expect(noAuth.statusCode).toBe(401)
    const badHeader = await app.inject({
      method: 'POST',
      url: '/lanlan-api/ai',
      payload: { task: 'recommend', text: '清淡', consent: true },
      headers: { 'content-type': 'application/json', cookie: taster.cookie },
    })
    expect(badHeader.statusCode).toBe(403)
    const badTask = await postJson(app, '/lanlan-api/ai', { task: 'other', text: '清淡', consent: true }, taster.cookie)
    expect(badTask.statusCode).toBe(400)

    mockState.assistImpl = async () => {
      throw Object.assign(new Error('需要明确授权后再外发'), { statusCode: 403, code: 'CONSENT_REQUIRED' })
    }
    const denied = await postJson(
      app,
      '/lanlan-api/ai',
      { task: 'recommend', text: '清淡', consent: false },
      taster.cookie,
    )
    expect(denied.statusCode).toBe(403)
    expect(denied.json()).toEqual({ error: 'CONSENT_REQUIRED', message: '需要明确授权后再外发' })

    mockState.assistImpl = async () => {
      throw new Error('upstream sk-secret /internal/path failed')
    }
    const broken = await postJson(app, '/lanlan-api/ai', { task: 'recommend', text: '清淡', consent: true }, taster.cookie)
    expect(broken.statusCode).toBe(500)
    expect(broken.json()).toEqual({ error: 'INTERNAL_ERROR', message: '服务器暂时无法处理请求，请稍后重试' })
    expect(broken.body).not.toContain('sk-secret')
  })
})
