import type { StorageIdentity } from './storage'

export type MenuFilterSegment =
  | 'all'
  | 'signature'
  | 'favorite'
  | 'recent'
  | 'frequent'
  | 'archived'

export type MenuViewMode = 'grid' | 'list'

export type MenuViewState = {
  segment: MenuFilterSegment
  category: string
  query: string
  searchOpen: boolean
  viewMode: MenuViewMode
  visibleLimit: number
  scrollY: number
}

export type MenuReconcileContext = {
  isChef: boolean
  activeCount: number
  archivedCount: number
  categories: readonly string[]
}

export type InitialMenuResolveOptions = MenuReconcileContext & {
  initialSegment?: string | null
  initialQuery?: string | null
}

export const MENU_PAGE_BATCH = 40
export const MENU_VIEW_SESSION_PREFIX = 'lanlan:menu-view:v1:'

const VALID_SEGMENTS: ReadonlySet<MenuFilterSegment> = new Set([
  'all',
  'signature',
  'favorite',
  'recent',
  'frequent',
  'archived',
])

export function isMenuSegment(value: unknown): value is MenuFilterSegment {
  return typeof value === 'string' && VALID_SEGMENTS.has(value as MenuFilterSegment)
}

export function menuViewStorageKey(identity: StorageIdentity): string {
  return `${MENU_VIEW_SESSION_PREFIX}${encodeURIComponent(identity.restaurantId)}:${encodeURIComponent(identity.memberId)}`
}

export function defaultMenuViewState(): MenuViewState {
  return {
    segment: 'all',
    category: '全部',
    query: '',
    searchOpen: false,
    viewMode: 'grid',
    visibleLimit: MENU_PAGE_BATCH,
    scrollY: 0,
  }
}

export function parseMenuViewState(raw: unknown): MenuViewState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>

  if (!isMenuSegment(record.segment)) return null
  if (record.viewMode !== 'grid' && record.viewMode !== 'list') return null
  if (typeof record.category !== 'string' || !record.category.trim()) return null
  if (typeof record.query !== 'string') return null
  if (typeof record.searchOpen !== 'boolean') return null
  if (
    typeof record.visibleLimit !== 'number' ||
    !Number.isFinite(record.visibleLimit) ||
    !Number.isInteger(record.visibleLimit) ||
    record.visibleLimit < MENU_PAGE_BATCH
  ) {
    return null
  }
  if (
    typeof record.scrollY !== 'number' ||
    !Number.isFinite(record.scrollY) ||
    record.scrollY < 0
  ) {
    return null
  }

  return {
    segment: record.segment,
    category: record.category.trim(),
    query: record.query,
    searchOpen: record.searchOpen || Boolean(record.query.trim()),
    viewMode: record.viewMode,
    visibleLimit: record.visibleLimit,
    scrollY: Math.round(record.scrollY),
  }
}

export function readMenuViewState(identity: StorageIdentity): MenuViewState | null {
  try {
    const raw = window.sessionStorage.getItem(menuViewStorageKey(identity))
    if (!raw) return null
    return parseMenuViewState(JSON.parse(raw))
  } catch {
    return null
  }
}

export function writeMenuViewState(identity: StorageIdentity, view: MenuViewState): void {
  try {
    window.sessionStorage.setItem(menuViewStorageKey(identity), JSON.stringify(view))
  } catch {
    // ignore storage quota errors
  }
}

export function clearMenuViewState(identity: StorageIdentity): void {
  try {
    window.sessionStorage.removeItem(menuViewStorageKey(identity))
  } catch {
    // ignore storage access errors
  }
}

/** 清空本标签页会话内所有身份的菜单浏览态，保证退出重登或切换账号不残留旧搜索与滚距。 */
export function clearAllMenuViewStates(): void {
  try {
    const storage = window.sessionStorage
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key !== null && key.startsWith(MENU_VIEW_SESSION_PREFIX)) {
        keys.push(key)
      }
    }
    for (const key of keys) {
      storage.removeItem(key)
    }
  } catch {
    // ignore storage access errors
  }
}

export function isSameMenuViewState(a: MenuViewState, b: MenuViewState): boolean {
  return (
    a.segment === b.segment &&
    a.category === b.category &&
    a.query === b.query &&
    a.searchOpen === b.searchOpen &&
    a.viewMode === b.viewMode &&
    a.visibleLimit === b.visibleLimit &&
    a.scrollY === b.scrollY
  )
}

export function reconcileMenuViewState(
  view: MenuViewState,
  ctx: MenuReconcileContext,
): MenuViewState {
  let nextSegment = view.segment
  let nextCategory = view.category
  let nextQuery = view.query
  let nextSearchOpen = view.searchOpen || Boolean(view.query.trim())
  let nextVisibleLimit = Math.max(MENU_PAGE_BATCH, Math.round(view.visibleLimit))
  let nextScrollY = Math.max(0, Math.round(view.scrollY))

  if (!ctx.isChef && nextSegment === 'archived') {
    nextSegment = 'all'
    nextScrollY = 0
  }

  if (nextSegment === 'archived' && ctx.archivedCount === 0) {
    nextSegment = 'all'
    nextVisibleLimit = MENU_PAGE_BATCH
    nextScrollY = 0
  }

  if (ctx.activeCount === 0 && nextSegment !== 'archived') {
    nextSegment = 'all'
    nextCategory = '全部'
    nextQuery = ''
    nextSearchOpen = false
    nextVisibleLimit = MENU_PAGE_BATCH
    nextScrollY = 0
  }

  if (nextSegment !== 'archived' && nextCategory !== '全部' && !ctx.categories.includes(nextCategory)) {
    nextCategory = '全部'
    nextScrollY = 0
  }

  const candidate: MenuViewState = {
    segment: nextSegment,
    category: nextCategory,
    query: nextQuery,
    searchOpen: nextSearchOpen,
    viewMode: view.viewMode,
    visibleLimit: nextVisibleLimit,
    scrollY: nextScrollY,
  }

  return isSameMenuViewState(view, candidate) ? view : candidate
}

export function resolveInitialMenuViewState(
  identity: StorageIdentity,
  opts: InitialMenuResolveOptions,
): MenuViewState {
  const base = readMenuViewState(identity) ?? defaultMenuViewState()
  let next = base

  if (isMenuSegment(opts.initialSegment)) {
    next = {
      ...next,
      segment: opts.initialSegment,
      visibleLimit: MENU_PAGE_BATCH,
      scrollY: 0,
    }
  }

  if (opts.initialQuery !== null && opts.initialQuery !== undefined) {
    next = {
      ...next,
      query: opts.initialQuery,
      searchOpen: Boolean(opts.initialQuery.trim()),
      visibleLimit: MENU_PAGE_BATCH,
      scrollY: 0,
    }
  }

  return reconcileMenuViewState(next, opts)
}

export function isMenuLocationPath(pathname: string): boolean {
  const clean = pathname.replace(/\/+$/, '') || '/'
  return clean === '/' || clean === '/menu'
}

export function clampScrollTarget(
  targetY: number,
  scrollHeight: number,
  innerHeight: number,
): number {
  if (!Number.isFinite(targetY) || targetY <= 0) return 0
  const maxScroll = Math.max(0, scrollHeight - innerHeight)
  return Math.min(Math.round(targetY), Math.round(maxScroll))
}

export function formatHoursLabel(hours: string): { text: string; closed: boolean } {
  const trimmed = hours.trim()
  if (!trimmed) return { text: '营业中', closed: false }
  if (/休|停|关/.test(trimmed)) return { text: trimmed, closed: true }
  if (/营业/.test(trimmed)) return { text: trimmed, closed: false }
  return { text: `营业 · ${trimmed}`, closed: false }
}
