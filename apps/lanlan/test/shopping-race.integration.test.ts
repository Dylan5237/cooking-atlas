import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { AuthInput, Command, Dish, DishInput, Mutation, State, ShoppingItem } from '../contract'
import { buildApp } from '../server/app'
import {
  runShopStatusChange,
  type ShopMutationOutcome,
  type ShopStatusOutcome,
  type ShopStatusRequest,
} from '../src/lib/shoppingSync'

type LoggedCommand = { status: number; code: string | null; type: Command['type'] }

function createClient(origin: string) {
  let cookie = ''
  let memberId: string | null = null

  async function request(path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { 'X-Lanlan': '1', Origin: origin }
    if (cookie) headers.Cookie = cookie
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (memberId && path !== 'auth') headers['X-Lanlan-Member'] = memberId
    const response = await fetch(origin + '/lanlan-api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const setCookie = response.headers.get('set-cookie')
    if (setCookie) cookie = setCookie.split(';')[0]
    return response
  }

  async function read<T>(path: string, body?: unknown): Promise<T> {
    const res = await request(path, body)
    const result = (await res.json()) as { error?: string }
    expect(res.status, path + ' ' + (result.error ?? '')).toBe(200)
    return result as T
  }

  return {
    async authenticate(fields: AuthInput): Promise<State> {
      memberId = null
      const state = await read<State>('auth', fields)
      memberId = state.me.id
      return state
    },
    async state(): Promise<State> {
      return read<State>('state')
    },
    async post(command: Command, revision: number): Promise<{ status: number; body: unknown }> {
      const mutation: Mutation = { requestId: randomUUID(), revision, command }
      const response = await request('command', mutation)
      return { status: response.status, body: await response.json() }
    },
  }
}

function createActor(client: ReturnType<typeof createClient>, initialState: State) {
  let latest = initialState
  const log: LoggedCommand[] = []

  async function execute(command: Command): Promise<ShopMutationOutcome> {
    const { status, body } = await client.post(command, latest.revision)
    if (status === 200) {
      const next = body as State
      latest = next
      log.push({ status, code: null, type: command.type })
      return { ok: true, state: next }
    }
    const failure = body as { error?: string; message?: string }
    const error = {
      status,
      code: failure.error ?? `HTTP_${status}`,
      message: failure.message ?? '',
    }
    log.push({ status, code: error.code, type: command.type })
    if (status === 409) {
      let latestState: State | undefined
      try {
        const fetched = await client.state()
        latestState = fetched
        if (
          fetched.id === latest.id &&
          fetched.me.id === latest.me.id &&
          fetched.revision >= latest.revision
        ) {
          latest = fetched
        }
      } catch {
        latestState = undefined
      }
      return { ok: false, conflict: true, error, latestState }
    }
    return { ok: false, error }
  }

  async function setup(command: Command): Promise<State> {
    const result = await execute(command)
    expect(result.ok, `setup ${command.type}`).toBe(true)
    return latest
  }

  async function runShop(request: ShopStatusRequest): Promise<ShopStatusOutcome> {
    const outcome = await runShopStatusChange(
      request,
      () => latest,
      async command => {
        const res = await execute(command)
        if (res.ok) latest = res.state
        else if (res.latestState) latest = res.latestState
        return res
      },
    )
    if (outcome.state) latest = outcome.state
    return outcome
  }

  return {
    get latest() {
      return latest
    },
    log,
    async sync(): Promise<State> {
      latest = await client.state()
      return latest
    },
    setup,
    runShop,
  }
}

function itemByName(state: State, mealId: string, name: string): ShoppingItem {
  const item = state.meals.find(m => m.id === mealId)?.shopping.find(entry => entry.name === name)
  expect(item, name).toBeTruthy()
  return item!
}

async function createFixture() {
  const directory = await mkdtemp(join(tmpdir(), 'lanlan-shop-race-'))
  const app = await buildApp({ dbPath: join(directory, 'shopping.sqlite'), secureCookie: false })
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  const chefClient = createClient(origin)
  const tasterClient = createClient(origin)
  const account = () => ({
    username: 'shop_' + randomBytes(5).toString('hex'),
    password: randomBytes(18).toString('base64url'),
  })

  const chefAuth = await chefClient.authenticate({ action: 'create', ...account() })
  const tasterAuth = await tasterClient.authenticate({
    action: 'join',
    ...account(),
    code: chefAuth.invite!.code,
  })
  const chef = createActor(chefClient, await chefClient.state())
  const taster = createActor(tasterClient, tasterAuth)

  async function addDish(dish: DishInput): Promise<Dish> {
    const next = await chef.setup({ type: 'addDish', dish })
    return next.dishes.find(entry => entry.title === dish.title)!
  }

  const greens = await addDish({
    title: '蒜蓉空心菜',
    ingredients: [
      { name: '空心菜', quantity: 2, unit: '把' },
      { name: '大蒜', quantity: 1, unit: '头' },
    ],
  })
  const porridge = await addDish({
    title: '鱿鱼瘦肉粥',
    ingredients: [
      { name: '瘦肉', quantity: 1, unit: '块' },
      { name: '食用油', quantity: null, unit: '适量' },
    ],
  })
  const tomatoStir = await addDish({
    title: '番茄炒蛋',
    ingredients: [{ name: '番茄', quantity: 2, unit: '个' }],
  })
  const tomatoSoup = await addDish({
    title: '番茄浓汤',
    ingredients: [{ name: '番茄', quantity: 3, unit: '个' }],
  })

  await taster.sync()
  const ordered = await taster.setup({
    type: 'order',
    date: '2026-12-16',
    slot: 'dinner',
    dishIds: [greens.id, porridge.id, tomatoStir.id],
  })
  const mealId = ordered.meals[0].id
  await chef.sync()
  const mealVersion = () => chef.latest.meals.find(m => m.id === mealId)!.version
  await chef.setup({ type: 'accept', id: mealId, version: mealVersion() })
  await chef.setup({ type: 'confirm', id: mealId, version: mealVersion() })
  await Promise.all([chef.sync(), taster.sync()])

  return {
    mealId,
    greens,
    porridge,
    tomatoStir,
    tomatoSoup,
    chef,
    taster,
    chefClient,
    tasterClient,
    async close() {
      await app.close()
      await rm(directory, { recursive: true, force: true })
    },
  }
}

test('双端并发勾选不同食材：409 后按最新版本安全重试，两项都进入已买且两端一致', async () => {
  const fixture = await createFixture()
  try {
    const { mealId, chef, taster, chefClient, tasterClient } = fixture
    const spinach = itemByName(chef.latest, mealId, '空心菜')
    const garlic = itemByName(chef.latest, mealId, '大蒜')
    const [first, second] = await Promise.all([
      chef.runShop({
        mealId,
        itemId: spinach.id,
        itemName: spinach.name,
        nextStatus: 'purchased',
      }),
      taster.runShop({
        mealId,
        itemId: garlic.id,
        itemName: garlic.name,
        nextStatus: 'purchased',
      }),
    ])
    expect(first.kind).toBe('applied')
    expect(second.kind).toBe('applied')
    const shopLogs = [...chef.log, ...taster.log].filter(entry => entry.type === 'shop')
    expect(shopLogs).toHaveLength(3)
    expect(shopLogs.filter(entry => entry.status === 409)).toHaveLength(1)

    const finalState = await chefClient.state()
    const finalMeal = finalState.meals.find(m => m.id === mealId)!
    expect(itemByName(finalState, mealId, '空心菜').status).toBe('purchased')
    expect(itemByName(finalState, mealId, '大蒜').status).toBe('purchased')
    expect(finalMeal.shopping.filter(entry => entry.status === 'purchased')).toHaveLength(2)
    const tasterView = await tasterClient.state()
    expect(tasterView.meals.find(m => m.id === mealId)!.shopping).toEqual(finalMeal.shopping)
  } finally {
    await fixture.close()
  }
}, 30_000)

test('双端并发把同一食材标为不同状态：不自动覆盖，未保存端收到具体核对文案', async () => {
  const fixture = await createFixture()
  try {
    const { mealId, chef, taster, chefClient } = fixture
    const oil = itemByName(chef.latest, mealId, '食用油')
    const [chefResult, tasterResult] = await Promise.all([
      chef.runShop({ mealId, itemId: oil.id, itemName: oil.name, nextStatus: 'have' }),
      taster.runShop({ mealId, itemId: oil.id, itemName: oil.name, nextStatus: 'purchased' }),
    ])
    const applied = [chefResult, tasterResult].filter(entry => entry.kind === 'applied')
    const blocked = [chefResult, tasterResult].filter(entry => entry.kind === 'blocked')
    expect(applied).toHaveLength(1)
    expect(blocked).toHaveLength(1)
    const winnerStatus = chefResult.kind === 'applied' ? 'have' : 'purchased'
    const blockedOutcome = blocked[0]
    if (blockedOutcome.kind !== 'blocked') throw new Error('expected blocked')
    expect(blockedOutcome.message).toContain('食用油')
    expect(blockedOutcome.message).toContain('未保存')
    expect(blockedOutcome.message).toContain(winnerStatus === 'have' ? '本顿家有' : '已买')
    expect(blockedOutcome.message).toContain('请核对')
    expect([...chef.log, ...taster.log].filter(entry => entry.type === 'shop')).toHaveLength(2)

    const finalState = await chefClient.state()
    expect(itemByName(finalState, mealId, '食用油').status).toBe(winnerStatus)
    const loser = chefResult.kind === 'blocked' ? chef : taster
    expect(itemByName(loser.latest, mealId, '食用油').status).toBe(winnerStatus)
  } finally {
    await fixture.close()
  }
}, 30_000)

test('另一端调菜改了用量：过期勾选收到 409 后不重发不覆盖，并提示具体用量待核对', async () => {
  const fixture = await createFixture()
  try {
    const { mealId, greens, porridge, tomatoSoup, chef, taster, chefClient } = fixture
    const staleState = taster.latest
    const tomato = itemByName(staleState, mealId, '番茄')
    expect(tomato.displayQuantity).toBe('2个')

    const adjustedState = await chef.setup({
      type: 'adjust',
      id: mealId,
      version: chef.latest.meals.find(m => m.id === mealId)!.version,
      dishIds: [greens.id, porridge.id, tomatoSoup.id],
      reply: '',
    })
    const adjustedMeal = adjustedState.meals.find(m => m.id === mealId)!
    const adjustedItem = itemByName(adjustedState, mealId, '番茄')
    expect(adjustedItem.id).toBe(tomato.id)
    expect(adjustedItem.displayQuantity).toBe('3个 · 用量增加，待核对')
    expect(adjustedItem.status).toBe('needed')

    // taster 尚未轮询到调菜，仍按旧版本点击“买到了”
    const outcome = await taster.runShop({
      mealId,
      itemId: tomato.id,
      itemName: tomato.name,
      nextStatus: 'purchased',
    })
    expect(outcome.kind).toBe('blocked')
    if (outcome.kind !== 'blocked') throw new Error('expected blocked')
    expect(outcome.message).toContain('番茄')
    expect(outcome.message).toContain('未保存')
    expect(outcome.message).toContain('用量')
    expect(outcome.message).toContain('3个')
    const tasterShopLogs = taster.log.filter(entry => entry.type === 'shop')
    expect(tasterShopLogs).toHaveLength(1)
    expect(tasterShopLogs[0].status).toBe(409)

    const finalState = await chefClient.state()
    const finalMeal = finalState.meals.find(m => m.id === mealId)!
    const finalItem = itemByName(finalState, mealId, '番茄')
    expect(finalItem.displayQuantity).toBe('3个 · 用量增加，待核对')
    expect(finalItem.status).toBe('needed')
    expect(finalMeal.version).toBe(adjustedMeal.version)

    // 冲突回读已推进本端版本，后续手动操作不会重复撞旧版本
    const retryAfterReadback = await taster.runShop({
      mealId,
      itemId: tomato.id,
      itemName: tomato.name,
      nextStatus: 'purchased',
    })
    expect(retryAfterReadback.kind).toBe('applied')
    expect(itemByName(taster.latest, mealId, '番茄').status).toBe('purchased')
    expect(finalState.revision).toBeLessThan(taster.latest.revision)
  } finally {
    await fixture.close()
  }
}, 30_000)
