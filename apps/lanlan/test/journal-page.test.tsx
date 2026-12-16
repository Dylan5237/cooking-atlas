// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Dish, Meal, Memory, Person, State } from '../contract'
import { computeAllDishStats } from '../src/lib/domainView'
import { JournalPage } from '../src/pages/JournalPage'
import { useApp } from '../src/state/AppContext'

vi.mock('../src/state/AppContext', () => ({ useApp: vi.fn() }))

const CHEF: Person = { id: 'p-chef', role: 'chef', name: '森几', avatar: null }
const TASTER: Person = { id: 'p-taster', role: 'taster', name: '晓兰', avatar: null }

function makeDish(id: string, title: string): Dish {
  return {
    id,
    title,
    category: '荤菜',
    photo: null,
    description: '',
    minutes: 15,
    servings: 2,
    manualKcal: null,
    ingredients: [],
    steps: [],
    signature: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    version: 1,
    archived: false,
  }
}

function makeMeal(
  id: string,
  date: string,
  dishIds: string[],
  memories: Memory[],
  extra: Partial<Meal> = {},
): Meal {
  const dishTitle = (dishId: string) =>
    dishId === 'd-fish' ? '清蒸鲈鱼' : dishId === 'd-ribs' ? '糖醋排骨' : '蒜蓉空心菜'
  return {
    id,
    date,
    slot: 'dinner',
    by: TASTER.id,
    note: '',
    requestedIds: extra.requestedIds ?? dishIds,
    dishIds,
    reply: '',
    status: 'completed',
    version: 2,
    createdAt: `${date}T10:00:00Z`,
    updatedAt: `${date}T12:00:00Z`,
    completedAt: `${date}T12:00:00Z`,
    snapshots: dishIds.map(did => ({
      id: did,
      title: dishTitle(did),
      photo: null,
    })),
    shopping: [],
    memories,
    ...extra,
  }
}

let mounted: { root: Root; host: HTMLElement } | null = null

afterEach(async () => {
  if (mounted) {
    await act(async () => mounted?.root.unmount())
    mounted.host.remove()
    mounted = null
  }
  sessionStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

async function waitFrames(count = 2) {
  for (let i = 0; i < count; i += 1) {
    await act(async () => {
      await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()))
    })
  }
}

function makeRect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 375,
    width: 375,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function installScrollGeometry(
  options: { topbarPosition?: 'sticky' | 'static'; topbarHeight?: number } = {},
) {
  const topbarPosition = options.topbarPosition ?? 'sticky'
  const topbarHeight = options.topbarHeight ?? 64.7
  let scrollY = 0
  const docTops = new Map<string, number>()
  const cardHeight = 760
  const defaultCardTop = (mealId: string) => {
    const cards = [...document.querySelectorAll<HTMLElement>('[data-meal-id]')]
    const index = cards.findIndex(card => card.dataset.mealId === mealId)
    return index >= 0 ? 360 + index * 430 : 0
  }
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY)
  vi.stubGlobal('scrollTo', (arg: ScrollToOptions | number) => {
    const top = typeof arg === 'number' ? arg : arg.top ?? 0
    scrollY = Math.max(0, top)
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.classList.contains('page-topbar')) return makeRect(0, topbarHeight)
    const mealId = this.dataset?.mealId
    if (mealId) {
      const docTop = docTops.get(mealId) ?? defaultCardTop(mealId)
      return makeRect(docTop - scrollY, cardHeight)
    }
    return makeRect(0, 0)
  })
  const realGetComputedStyle = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const style = realGetComputedStyle(el, pseudo)
    if (el instanceof HTMLElement && el.classList.contains('page-topbar')) {
      return new Proxy(style, {
        get(target, prop) {
          if (prop === 'position') return topbarPosition
          return Reflect.get(target, prop)
        },
      }) as CSSStyleDeclaration
    }
    return style
  })
  return {
    get scrollY() {
      return scrollY
    },
    shiftCard(mealId: string, delta: number) {
      docTops.set(mealId, (docTops.get(mealId) ?? defaultCardTop(mealId)) + delta)
    },
    cardDocTop(mealId: string) {
      return docTops.get(mealId) ?? defaultCardTop(mealId)
    },
  }
}

async function setupJournal(meals: Meal[], initialDishId: string | null = null) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('scrollTo', vi.fn())
  const state: State = {
    id: 'rest-j1',
    me: TASTER,
    name: '兰兰餐厅',
    hours: '主厨下班后',
    members: [CHEF, TASTER],
    pantry: [],
    dishes: [makeDish('d-fish', '清蒸鲈鱼'), makeDish('d-ribs', '糖醋排骨'), makeDish('d-greens', '蒜蓉空心菜')],
    meals,
    wishes: [],
    favorites: {},
    revision: 10,
    invite: null,
    ai: { text: false, vision: false },
  }

  const dishStats = computeAllDishStats(state)
  const setMemoryDrawer = vi.fn()
  const openLightbox = vi.fn()
  const onOpenDish = vi.fn()
  let currentDishFilter = initialDishId

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = { root, host }

  vi.mocked(useApp).mockReturnValue({
    state,
    dishStats,
    setMemoryDrawer,
    openLightbox,
  } as unknown as ReturnType<typeof useApp>)

  const renderWithDish = async (dishFilter: string | null) => {
    currentDishFilter = dishFilter
    await act(async () => {
      root.render(
        createElement(JournalPage, {
          initialDishId: currentDishFilter,
          onClearDishFilter: () => {
            void renderWithDish(null)
          },
          onOpenDish,
          onOpenSettings: vi.fn(),
          onGoMenu: vi.fn(),
        }),
      )
    })
  }

  await renderWithDish(initialDishId)
  return { host, setMemoryDrawer, onOpenDish, renderWithDish }
}

describe('JournalPage LL-22/23 按顿按次计数、同桌原餐入口、照片隔离与菜名热区', () => {
  test('全餐模式：按顿计数、自然中文调整措辞、区分已写/待写、分页与历史日期', async () => {
    const meals: Meal[] = Array.from({ length: 12 }, (_, idx) => {
      const day = String(20 - idx).padStart(2, '0')
      if (idx === 0) {
        return makeMeal(
          `m-${idx}`,
          `2026-12-${day}`,
          ['d-fish', 'd-ribs'],
          [
            {
              dishId: 'd-fish',
              by: TASTER.id,
              note: '鱼嫩',
              rating: 5,
              again: true,
              photo: 'fish-photo-1',
              updatedAt: `2026-12-${day}T12:00:00Z`,
            },
          ],
          {
            requestedIds: ['d-fish', 'd-greens'],
            scheduledDate: '2026-12-21',
          },
        )
      }
      return makeMeal(`m-${idx}`, `2026-12-${day}`, ['d-greens'], [])
    })

    const { host, onOpenDish, setMemoryDrawer } = await setupJournal(meals, null)

    // 1. 按顿计数 & 不出现「原点」生硬措辞
    expect(host.textContent).toContain('全部餐次12 顿')
    expect(host.textContent).toContain('下次还想吃1 顿')
    expect(host.textContent).toContain('有成品照片1 顿')
    expect(host.textContent).not.toContain('晓兰原点')
    expect(host.textContent).toContain('晓兰点了 2 道，调整后实际上了 2 道')
    expect(host.textContent).toContain('原定 2026-12-21')

    // 2. 区分本人已写/未写按钮：m-0 仅写了 d-fish 未写 d-ribs
    const firstCard = host.querySelector('[data-meal-id="m-0"]')!
    expect(firstCard.textContent).toContain('继续写记忆')
    expect(firstCard.textContent).toContain('改记录')
    expect(firstCard.textContent).toContain('记这道')

    await act(async () => {
      firstCard.querySelector<HTMLButtonElement>('button[aria-label*="修改「清蒸鲈鱼」"]')!.click()
    })
    expect(setMemoryDrawer).toHaveBeenCalledWith({ mealId: 'm-0', dishId: 'd-fish' })

    // 3. 菜名链接热区类名与点击打开详情
    const dishBtn = firstCard.querySelector<HTMLButtonElement>('button.df-journal-dish-title.clickable')!
    expect(dishBtn).not.toBeNull()
    expect(dishBtn.textContent).toBe('清蒸鲈鱼')
    await act(async () => dishBtn.click())
    expect(onOpenDish).toHaveBeenCalledWith('d-fish')

    // 4. 分页：默认展示 10 顿，可再看 2 顿
    expect(host.querySelectorAll('[data-meal-id]')).toHaveLength(10)
    expect(host.textContent).toContain('全餐日记已展示 10 / 12 顿')
    const moreBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('再看 2 顿'))!
    await act(async () => moreBtn.click())
    expect(host.querySelectorAll('[data-meal-id]')).toHaveLength(12)
  })

  test('单菜模式：按次计数、就近显示同桌菜名、严格隔离其他菜照片，点查看原餐可切回并定位该餐', async () => {
    // 构造 13 顿餐，其中含清蒸鲈鱼的一顿排在第 12 条（第 2 页历史位置），同时同桌有糖醋排骨的实拍图
    const meals: Meal[] = Array.from({ length: 12 }, (_, idx) => {
      const day = String(25 - idx).padStart(2, '0')
      return makeMeal(`m-fill-${idx}`, `2026-12-${day}`, ['d-greens'], [])
    })
    meals.push(
      makeMeal(
        'm-old-fish',
        '2026-12-01',
        ['d-fish', 'd-ribs'],
        [
          {
            dishId: 'd-ribs',
            by: TASTER.id,
            note: '排骨实拍很香',
            rating: 5,
            again: true,
            photo: 'ribs-only-photo',
            updatedAt: '2026-12-01T12:00:00Z',
          },
          {
            dishId: 'd-fish',
            by: CHEF.id,
            note: '鲈鱼蒸了8分钟',
            rating: 4,
            again: false,
            photo: 'fish-only-photo',
            updatedAt: '2026-12-01T12:00:00Z',
          },
        ],
      ),
    )

    const { host } = await setupJournal(meals, 'd-fish')

    // 1. 单菜按次计数（注意 m-old-fish 中 only d-ribs had again: true, so fish again is 0 次）
    expect(host.textContent).toContain('本菜全部1 次')
    expect(host.textContent).toContain('下次还想吃0 次')
    expect(host.textContent).toContain('本菜实拍1 次')
    expect(host.textContent).toContain('共做过 1 次')

    // 2. 同桌菜名可见，且糖醋排骨的照片绝不能出现在单菜卡片 DOM 中
    const card = host.querySelector('[data-meal-id="m-old-fish"]')!
    expect(card.textContent).toContain('同桌还有：糖醋排骨')
    const imgs = [...card.querySelectorAll('img')].map(img => img.getAttribute('src') ?? '')
    expect(imgs.some(src => src.includes('fish-only-photo'))).toBe(true)
    expect(imgs.some(src => src.includes('ribs-only-photo'))).toBe(false)

    // 3. 点击「查看原餐」切回全餐模式，自动展开至包含历史原餐并高亮该原餐的全部菜品
    const viewOrigBtn = card.querySelector<HTMLButtonElement>('button.df-journal-orig-btn')!
    await act(async () => viewOrigBtn.click())

    const focusedCard = host.querySelector('[data-meal-id="m-old-fish"]')!
    expect(focusedCard).not.toBeNull()
    expect(focusedCard.classList.contains('df-journal-meal-focused')).toBe(true)
    expect(focusedCard.textContent).toContain('糖醋排骨')
    expect(focusedCard.textContent).toContain('清蒸鲈鱼')
    const fullImgs = [...focusedCard.querySelectorAll('img')].map(img => img.getAttribute('src') ?? '')
    expect(fullImgs.some(src => src.includes('ribs-only-photo'))).toBe(true)
    expect(fullImgs.some(src => src.includes('fish-only-photo'))).toBe(true)
  })
})

describe('JournalPage 查看原餐定位回归', () => {
  test('筛选后查看原餐：对齐目标卡到粘性顶栏下方，异步重排后追焦且用户滚动后不再抢占', async () => {
    const meals: Meal[] = []
    const baseDay = Date.parse('2026-12-10T00:00:00Z')
    for (let i = 0; i < 40; i += 1) {
      const date = new Date(baseDay - i * 86400000).toISOString().slice(0, 10)
      if (i === 3) {
        meals.push(
          makeMeal('m-fish-new', date, ['d-fish', 'd-greens'], [
            {
              dishId: 'd-fish',
              by: CHEF.id,
              note: '清蒸',
              rating: 4,
              again: true,
              photo: null,
              updatedAt: `${date}T12:00:00Z`,
            },
          ]),
        )
      } else if (i === 32) {
        meals.push(
          makeMeal('m-fish-old', date, ['d-fish', 'd-ribs'], [
            {
              dishId: 'd-fish',
              by: TASTER.id,
              note: '11月8日的清蒸鲈鱼',
              rating: 5,
              again: true,
              photo: 'fish-photo-old',
              updatedAt: `${date}T12:00:00Z`,
            },
          ]),
        )
      } else {
        meals.push(makeMeal(`m-fill-${i}`, date, ['d-greens'], []))
      }
    }

    const { host } = await setupJournal(meals, 'd-fish')
    expect(host.textContent).toContain('本菜全部2 次')
    const photoChip = [
      ...host.querySelectorAll<HTMLButtonElement>('button.ux-journal-filter-chip'),
    ].find(btn => btn.textContent?.includes('本菜实拍'))!
    await act(async () => photoChip.click())
    expect(host.querySelectorAll('[data-meal-id]')).toHaveLength(1)

    const geo = installScrollGeometry()
    const oldCard = host.querySelector('[data-meal-id="m-fish-old"]')!
    const viewOriginalBtn = oldCard.querySelector<HTMLButtonElement>('button.df-journal-orig-btn')!
    await act(async () => viewOriginalBtn.click())
    await waitFrames(4)

    expect(host.querySelectorAll('[data-meal-id]')).toHaveLength(40)
    const focused = host.querySelector('[data-meal-id="m-fish-old"]')!
    expect(focused.classList.contains('df-journal-meal-focused')).toBe(true)
    const topbarBottom = host.querySelector('.page-topbar')!.getBoundingClientRect().bottom
    expect(topbarBottom).toBeCloseTo(64.7)
    expect(focused.getBoundingClientRect().top).toBeCloseTo(topbarBottom + 12, 1)
    expect(focused.getBoundingClientRect().top).toBeGreaterThanOrEqual(topbarBottom)
    expect(geo.scrollY).toBeCloseTo(geo.cardDocTop('m-fish-old') - (topbarBottom + 12), 1)

    const scrollBeforeShift = geo.scrollY
    geo.shiftCard('m-fish-old', 585)
    const img = focused.querySelector('img')!
    expect(img).not.toBeNull()
    await act(async () => {
      img.dispatchEvent(new Event('load'))
    })
    await waitFrames(2)
    expect(focused.getBoundingClientRect().top).toBeCloseTo(topbarBottom + 12, 1)
    expect(geo.scrollY).toBeCloseTo(scrollBeforeShift + 585, 1)

    await act(async () => {
      window.dispatchEvent(new Event('wheel'))
    })
    const scrollAfterUser = geo.scrollY
    geo.shiftCard('m-fish-old', 300)
    await act(async () => {
      img.dispatchEvent(new Event('load'))
    })
    await waitFrames(2)
    expect(geo.scrollY).toBe(scrollAfterUser)
    expect(focused.getBoundingClientRect().top).toBeCloseTo(topbarBottom + 12 + 300, 1)
  })

  test('桌面静态顶栏：查看原餐只对齐到视口上方，不预留顶栏高度', async () => {
    const meals: Meal[] = Array.from({ length: 12 }, (_, idx) => {
      const date = new Date(Date.parse('2026-12-20T00:00:00Z') - idx * 86400000)
        .toISOString()
        .slice(0, 10)
      if (idx === 11) {
        return makeMeal('m-old-fish', date, ['d-fish', 'd-ribs'], [])
      }
      return makeMeal(`m-fill-${idx}`, date, ['d-greens'], [])
    })
    const { host } = await setupJournal(meals, 'd-fish')
    const geo = installScrollGeometry({ topbarPosition: 'static' })
    const viewOriginalBtn = host.querySelector<HTMLButtonElement>('button.df-journal-orig-btn')!
    await act(async () => viewOriginalBtn.click())
    await waitFrames(4)

    expect(host.querySelectorAll('[data-meal-id]')).toHaveLength(12)
    const focused = host.querySelector('[data-meal-id="m-old-fish"]')!
    expect(focused.classList.contains('df-journal-meal-focused')).toBe(true)
    expect(focused.getBoundingClientRect().top).toBeCloseTo(12, 1)
    expect(geo.scrollY).toBeCloseTo(geo.cardDocTop('m-old-fish') - 12, 1)
  })
})
