import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { AiResult, AuthInput, Command, Mutation, State } from '../contract'
import { buildApp } from '../server/app'

// 不共享 Cookie、业务状态或数据连接。所有检查经过真实 HTTP，重启后只复用 SQLite 文件。
test('从两人入座到下一次做菜，刷新、重登、重启及第三人隔离', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'lanlan-dinner-'))
  const options = { dbPath: join(directory, 'dinner.sqlite'), secureCookie: false }
  let app = await buildApp(options)
  let origin = await app.listen({ host: '127.0.0.1', port: 0 })

  function browser() {
    let cookie = ''
    async function request(path: string, body?: unknown) {
      const form = body instanceof FormData
      const response = await fetch(origin + '/lanlan-api/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          'X-Lanlan': '1', Origin: origin,
          ...(cookie ? { Cookie: cookie } : {}),
          ...(form || body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: form ? body : JSON.stringify(body),
      })
      const setCookie = response.headers.get('set-cookie')
      if (setCookie) cookie = setCookie.split(';')[0]
      return response
    }
    async function read<T>(path: string, body?: unknown): Promise<T> {
      const res = await request(path, body)
      const result = await res.json() as { error?: string }
      expect(res.status, path + ' ' + (result.error ?? '')).toBe(200)
      return result as T
    }
    return {
      request, read,
      auth: (fields: AuthInput) => read<State>('auth', fields),
      state: () => read<State>('state'),
      send: (state: State, command: Command) => read<State>('command', mutation(state, command)),
    }
  }
  function mutation(state: State, command: Command): Mutation {
    return { requestId: randomUUID(), revision: state.revision, command }
  }
  const account = () => ({
    username: 'dinner_' + randomBytes(5).toString('hex'),
    password: randomBytes(18).toString('base64url'),
  })
  const chefLogin = account()
  const tasterLogin = account()
  const chef = browser(), taster = browser(), stranger = browser()
  try {
    let a = await chef.auth({ action: 'create', ...chefLogin })
    expect(a.dishes).toEqual([])
    expect(a.me.role).toBe('chef')
    const code = a.invite!.code
    let b = await taster.auth({ action: 'join', ...tasterLogin, code })
    expect(b.id).toBe(a.id)
    expect(b.me.role).toBe('taster')
    expect(b.invite).toBeNull()
    expect((await stranger.request('auth', { action: 'join', ...account(), code })).ok).toBe(false)
    const c = await stranger.auth({ action: 'create', ...account() })
    expect(c.id).not.toBe(a.id)
    a = await chef.state()
    expect(a.members).toHaveLength(2)
    expect(a.invite).toBeNull()

    const file = await readFile(new URL('../../miniprogram/src/assets/sample-noodles.jpg', import.meta.url))
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(file)], { type: 'image/jpeg' }), 'noodles.jpg')
    const { id: photo } = await chef.read<{ id: string }>('photo', form)
    const originalName = a.me.name
    a = await chef.send(a, { type: 'avatar', avatar: photo })
    expect(a.me).toMatchObject({ name: originalName, avatar: photo })
    expect((await stranger.request('command', mutation(c, { type: 'avatar', avatar: photo }))).status).toBe(400)
    const add = mutation(a, { type: 'addDish', dish: {
      title: '鲜虾鸡蛋面', photo, minutes: 15, category: '主食',
      ingredients: [{ name: '鸡蛋', quantity: 2, unit: '个' }, { name: '虾', quantity: null, unit: '适量' }],
      steps: ['煮面', '放虾和鸡蛋'],
    } })
    // 同一请求回复丢失后重发，必须仍然只有一道菜。
    await chef.read('command', add)
    a = await chef.read<State>('command', add)
    expect(a.dishes).toHaveLength(1)
    const noodles = a.dishes[0].id
    a = await chef.send(a, { type: 'addDish', dish: { title: '米饭' } })
    const rice = a.dishes.find(d => d.title === '米饭')!.id
    a = await chef.send(a, { type: 'addDish', dish: {
      title: '蒜蓉空心菜', minutes: 8,
      ingredients: [{ name: '空心菜', quantity: 1, unit: '把' }, { name: '蒜', quantity: null, unit: '适量' }],
    } })
    const greens = a.dishes.find(d => d.title === '蒜蓉空心菜')!.id
    b = await taster.state()
    expect(b.dishes).toEqual(a.dishes)
    const picture = await taster.request('photo/' + photo)
    expect(picture.status).toBe(200)
    expect(picture.headers.get('content-type')).toMatch(/^image\//)
    const bytes = await picture.arrayBuffer()
    expect(bytes.byteLength).toBeGreaterThan(1000)
    expect([403, 404]).toContain((await stranger.request('photo/' + photo)).status)
    expect((await stranger.state()).dishes).toEqual([])
    expect((await stranger.request('command', mutation(c, { type: 'favorite', dishId: noodles, on: true }))).ok).toBe(false)
    expect((await taster.request('command', mutation(b, { type: 'addDish', dish: { title: '无权上架' } }))).status).toBe(403)

    const local = await taster.read<AiResult>('ai', {
      task: 'recommend', consent: false, text: '两个人，清淡一些', maxMinutes: 30, excludeIds: [rice],
    })
    expect(local.source).toBe('local')
    expect(local.dishIds?.length).toBeGreaterThan(0)
    expect(local.dishIds?.every(id => [noodles, greens].includes(id))).toBe(true)
    b = await taster.send(b, { type: 'order', date: '2026-12-16', slot: 'dinner', dishIds: [noodles, rice], note: '想吃面' })
    const order = b.meals[0].id
    const meal = (s: State) => s.meals.find(m => m.id === order)!
    function change(s: State, type: 'accept' | 'confirm' | 'complete'): Command {
      return { type, id: order, version: meal(s).version }
    }
    a = await chef.state()
    expect(meal(a).note).toBe('想吃面')
    a = await chef.send(a, change(a, 'accept'))
    a = await chef.send(a, {
      type: 'adjust', id: order, version: meal(a).version, dishIds: [noodles, greens], reply: '换成时蔬',
    })
    a = await chef.send(a, change(a, 'confirm'))
    b = await taster.state()
    expect(meal(b)).toEqual(meal(a))
    expect(meal(b).dishIds).toEqual([noodles, greens])
    const item = meal(a).shopping.find(x => x.name === '鸡蛋')!
    const shop: Command = { type: 'shop', id: order, version: meal(a).version, itemId: item.id, status: 'have' }
    const race = await Promise.all([
      chef.request('command', mutation(a, shop)),
      taster.request('command', mutation(b, { ...shop, status: 'purchased' })),
    ])
    expect(race.map(r => r.status).sort()).toEqual([200, 409])
    a = await chef.state()
    for (const entry of meal(a).shopping.filter(x => x.status === 'needed')) {
      a = await chef.send(a, { ...shop, itemId: entry.id, status: 'purchased', version: meal(a).version })
    }
    expect(meal(await taster.state()).shopping.every(x => x.status !== 'needed')).toBe(true)
    a = await chef.send(a, change(a, 'complete'))
    b = await taster.state()
    b = await taster.send(b, {
      type: 'memory', id: order, version: meal(b).version, dishId: noodles, rating: 5, again: true, note: '面条很合口',
    })
    a = await chef.state()
    a = await chef.send(a, {
      type: 'memory', id: order, version: meal(a).version, dishId: noodles, note: '下次晚一点放虾', photo,
    })
    b = await taster.state()
    expect(meal(b).memories).toHaveLength(2)
    const report = mutation(b, { type: 'feedback', page: '菜单首页 / 录菜', viewport: '390×844', text: '这个按钮太大了' })
    await taster.read('command', report)
    b = await taster.read<State>('command', report)
    expect(b.feedback).toHaveLength(1)
    const entry = b.feedback![0]
    expect(entry).toMatchObject({ by: b.me.id, resolved: false, text: '这个按钮太大了' })
    expect((await stranger.state()).feedback).toEqual([])
    const resolve = { type: 'resolveFeedback', id: entry.id, resolved: true } as const
    expect((await taster.request('command', mutation(b, resolve))).status).toBe(403)
    a = await chef.send(await chef.state(), resolve)
    expect(a.feedback?.[0].resolved).toBe(true)
    await taster.read('logout', {})
    expect((await taster.request('state')).status).toBe(401)
    await app.close()
    app = await buildApp(options)
    origin = await app.listen({ host: '127.0.0.1', port: 0 })
    const again = await browser().auth({ action: 'login', ...tasterLogin })
    expect(meal(again)).toEqual(meal(b))
    expect(again.feedback).toEqual(a.feedback)
    const otherDevice = browser()
    const loggedIn = await otherDevice.auth({ action: 'login', ...chefLogin })
    expect(loggedIn.dishes).toEqual(a.dishes)
    expect(loggedIn.me.avatar).toBe(photo)
    expect((await otherDevice.send(loggedIn, { type: 'avatar', avatar: null })).me.avatar).toBeNull()
    const restored = await otherDevice.request('photo/' + photo)
    expect(Buffer.compare(Buffer.from(await restored.arrayBuffer()), Buffer.from(bytes))).toBe(0)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)
