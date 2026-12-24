import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  MENU_PAGE_BATCH,
  MENU_VIEW_SESSION_PREFIX,
  clampScrollTarget,
  clearAllMenuViewStates,
  clearMenuViewState,
  defaultMenuViewState,
  formatHoursLabel,
  isMenuLocationPath,
  menuViewStorageKey,
  parseMenuViewState,
  readMenuViewState,
  reconcileMenuViewState,
  resolveInitialMenuViewState,
  writeMenuViewState,
  type MenuViewState,
} from '../src/lib/menuViewState'

class MemoryStorage implements Storage {
  private readonly data = new Map<string, string>()

  get length() {
    return this.data.size
  }

  clear() {
    this.data.clear()
  }

  getItem(key: string) {
    return this.data.has(key) ? this.data.get(key)! : null
  }

  key(index: number) {
    return Array.from(this.data.keys())[index] ?? null
  }

  removeItem(key: string) {
    this.data.delete(key)
  }

  setItem(key: string, value: string) {
    this.data.set(key, String(value))
  }
}

function installWindowStorage() {
  const localStorage = new MemoryStorage()
  const sessionStorage = new MemoryStorage()
  ;(globalThis as unknown as { window: unknown }).window = { localStorage, sessionStorage }
  return { localStorage, sessionStorage }
}

describe('百菜菜单浏览状态持久化与会话隔离', () => {
  let sessionStorage: MemoryStorage
  let localStorage: MemoryStorage

  beforeEach(() => {
    const installed = installWindowStorage()
    sessionStorage = installed.sessionStorage
    localStorage = installed.localStorage
  })

  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window
  })

  test('按餐厅与成员身份在 sessionStorage 隔离存储，不读取旧全局 localStorage 视图键', () => {
    const chef = { restaurantId: 'r1', memberId: 'm-chef' }
    const taster = { restaurantId: 'r1', memberId: 'm-taster' }
    const otherShop = { restaurantId: 'r2', memberId: 'm-chef' }

    expect(menuViewStorageKey(chef)).not.toBe(menuViewStorageKey(taster))
    expect(menuViewStorageKey(chef)).not.toBe(menuViewStorageKey(otherShop))

    localStorage.setItem('lanlan:menu:viewMode:v1', JSON.stringify('list'))

    const savedChef: MenuViewState = {
      segment: 'signature',
      category: '水产',
      query: '芦笋',
      searchOpen: true,
      viewMode: 'list',
      visibleLimit: 80,
      scrollY: 1640,
    }
    writeMenuViewState(chef, savedChef)

    expect(readMenuViewState(taster)).toBeNull()
    expect(readMenuViewState(otherShop)).toBeNull()

    const restoredChef = resolveInitialMenuViewState(chef, {
      isChef: true,
      activeCount: 121,
      archivedCount: 2,
      categories: ['全部', '荤菜', '水产'],
    })
    expect(restoredChef).toEqual(savedChef)

    const defaultTaster = resolveInitialMenuViewState(taster, {
      isChef: false,
      activeCount: 121,
      archivedCount: 2,
      categories: ['全部', '荤菜', '水产'],
    })
    expect(defaultTaster).toEqual(defaultMenuViewState())
  })

  test('新开会话或重新登录调用 clearAllMenuViewStates 后不残留搜索词与滚距', () => {
    const chef = { restaurantId: 'r1', memberId: 'm1' }
    const taster = { restaurantId: 'r1', memberId: 'm2' }
    writeMenuViewState(chef, {
      ...defaultMenuViewState(),
      query: '芦笋',
      searchOpen: true,
      visibleLimit: 120,
      scrollY: 980,
    })
    writeMenuViewState(taster, {
      ...defaultMenuViewState(),
      segment: 'favorite',
      scrollY: 300,
    })
    sessionStorage.setItem('unrelated:key', 'keep-me')

    clearMenuViewState(taster)
    expect(readMenuViewState(taster)).toBeNull()
    expect(readMenuViewState(chef)?.query).toBe('芦笋')

    clearAllMenuViewStates()
    expect(readMenuViewState(chef)).toBeNull()
    expect(sessionStorage.getItem('unrelated:key')).toBe('keep-me')
    expect(
      Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)).filter(k =>
        k?.startsWith(MENU_VIEW_SESSION_PREFIX),
      ),
    ).toEqual([])
  })

  test('URL 显式传入 initialSegment 或 initialQuery 时覆盖并重置展开数与滚距', () => {
    const chef = { restaurantId: 'r1', memberId: 'm1' }
    writeMenuViewState(chef, {
      segment: 'frequent',
      category: '素菜',
      query: '清蒸',
      searchOpen: true,
      viewMode: 'list',
      visibleLimit: 120,
      scrollY: 2200,
    })

    const resolved = resolveInitialMenuViewState(chef, {
      initialSegment: 'signature',
      initialQuery: '鲈鱼',
      isChef: true,
      activeCount: 121,
      archivedCount: 0,
      categories: ['全部', '素菜', '水产'],
    })

    expect(resolved).toEqual({
      segment: 'signature',
      category: '素菜',
      query: '鲈鱼',
      searchOpen: true,
      viewMode: 'list',
      visibleLimit: MENU_PAGE_BATCH,
      scrollY: 0,
    })
  })

  test('零道在架菜、已归档全部恢复、非主厨访问归档与消失分类的归一化', () => {
    const base: MenuViewState = {
      segment: 'signature',
      category: '甜品',
      query: '红豆',
      searchOpen: true,
      viewMode: 'list',
      visibleLimit: 80,
      scrollY: 640,
    }

    // 零道菜且不在已归档页签：清空搜索与筛选，保留视图偏好
    expect(
      reconcileMenuViewState(base, {
        isChef: true,
        activeCount: 0,
        archivedCount: 1,
        categories: ['全部'],
      }),
    ).toEqual({
      segment: 'all',
      category: '全部',
      query: '',
      searchOpen: false,
      viewMode: 'list',
      visibleLimit: MENU_PAGE_BATCH,
      scrollY: 0,
    })

    // 主厨主动切到已归档即使在架 0 道菜也保留 archived
    const inArchived: MenuViewState = {
      ...defaultMenuViewState(),
      segment: 'archived',
      visibleLimit: 80,
      scrollY: 420,
    }
    expect(
      reconcileMenuViewState(inArchived, {
        isChef: true,
        activeCount: 0,
        archivedCount: 3,
        categories: ['全部'],
      }),
    ).toBe(inArchived)

    // 恢复完最后一道归档菜（archivedCount === 0）自动切回 all
    expect(
      reconcileMenuViewState(inArchived, {
        isChef: true,
        activeCount: 1,
        archivedCount: 0,
        categories: ['全部', '荤菜'],
      }),
    ).toEqual({
      ...defaultMenuViewState(),
      segment: 'all',
      visibleLimit: MENU_PAGE_BATCH,
      scrollY: 0,
    })

    // 非主厨不允许停留在 archived
    expect(
      reconcileMenuViewState(inArchived, {
        isChef: false,
        activeCount: 10,
        archivedCount: 2,
        categories: ['全部'],
      }).segment,
    ).toBe('all')

    // 分类被删后自动归回全部
    expect(
      reconcileMenuViewState(base, {
        isChef: true,
        activeCount: 10,
        archivedCount: 0,
        categories: ['全部', '荤菜'],
      }),
    ).toEqual({
      ...base,
      category: '全部',
      scrollY: 0,
    })
  })

  test('损坏或越界的持久化数据被安全拒绝', () => {
    expect(parseMenuViewState(null)).toBeNull()
    expect(parseMenuViewState('broken')).toBeNull()
    expect(parseMenuViewState({ ...defaultMenuViewState(), segment: 'unknown' })).toBeNull()
    expect(parseMenuViewState({ ...defaultMenuViewState(), viewMode: 'card' })).toBeNull()
    expect(parseMenuViewState({ ...defaultMenuViewState(), visibleLimit: 10 })).toBeNull()
    expect(parseMenuViewState({ ...defaultMenuViewState(), scrollY: -5 })).toBeNull()
    expect(parseMenuViewState({ ...defaultMenuViewState(), category: '' })).toBeNull()
  })

  test('菜单路径判定、滚动范围夹紧与营业文案辅助', () => {
    expect(isMenuLocationPath('/')).toBe(true)
    expect(isMenuLocationPath('/menu')).toBe(true)
    expect(isMenuLocationPath('/menu/')).toBe(true)
    expect(isMenuLocationPath('/menu/dish-1')).toBe(false)
    expect(isMenuLocationPath('/tonight')).toBe(false)

    expect(clampScrollTarget(1200, 3000, 800)).toBe(1200)
    expect(clampScrollTarget(2800, 3000, 800)).toBe(2200)
    expect(clampScrollTarget(-20, 3000, 800)).toBe(0)
    expect(clampScrollTarget(500, 400, 800)).toBe(0)

    expect(formatHoursLabel('')).toEqual({ text: '营业中', closed: false })
    expect(formatHoursLabel('主厨下班后')).toEqual({ text: '营业 · 主厨下班后', closed: false })
    expect(formatHoursLabel('正在营业')).toEqual({ text: '正在营业', closed: false })
    expect(formatHoursLabel('今日休息')).toEqual({ text: '今日休息', closed: true })
  })
})
