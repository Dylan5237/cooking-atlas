import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { AuthInput, Command, Meal, State } from '../../contract'
import {
  ApiError,
  authenticate,
  createRequestId,
  fetchRevision,
  fetchState,
  getConfig,
  logout as apiLogout,
  sendCommand,
} from '../lib/api'
import { chinaToday } from '../lib/date'
import { computeAllDishStats, detectStateChanges, type DishStats } from '../lib/domainView'
import { readStorageJson, writeStorageJson } from '../lib/storage'
import type { ToastMessage } from '../components/ToastHost'

export type OrderTray = {
  dishIds: string[]
  date: string
  slot: Meal['slot']
  note: string
}

export type CommandOptions = {
  lockKey?: string
  requestId?: string
  silentError?: boolean
  successText?: string
}

export type CommandOutcome =
  | { ok: true; state: State }
  | { ok: false; conflict?: boolean; error: ApiError; latestState?: State }

export type DishEditorTarget =
  | { mode: 'create'; initialTab?: 'manual' | 'ai'; wishId?: string; prefillTitle?: string; prefillNote?: string }
  | { mode: 'edit'; dishId: string; initialTab?: 'manual' | 'ai' }
  | null

type AppContextValue = {
  bootStatus: 'loading' | 'ready' | 'unauthenticated' | 'error'
  bootError: string | null
  setupRequired: boolean
  authNotice: string | null
  state: State | null
  dishStats: Map<string, DishStats>
  syncIssue: 'none' | 'slow' | 'offline'
  isOnline: boolean
  isCommandBusy: (lockKey: string) => boolean
  toasts: ToastMessage[]
  dismissToast: (id: string) => void
  pushToast: (toast: Omit<ToastMessage, 'id'>, durationMs?: number) => void
  reloadAll: () => Promise<void>
  syncNow: () => Promise<State | null>
  loginOrJoin: (input: AuthInput) => Promise<State>
  signOut: () => Promise<void>
  executeCommand: (command: Command, options?: CommandOptions) => Promise<CommandOutcome>
  tray: OrderTray
  toggleTrayDish: (dishId: string) => void
  setTrayDishes: (dishIds: string[]) => void
  updateTrayMeta: (patch: Partial<Pick<OrderTray, 'date' | 'slot' | 'note'>>) => void
  clearTray: () => void
  lightbox: { src: string; alt: string } | null
  openLightbox: (src: string, alt: string) => void
  closeLightbox: () => void
  orderSheetOpen: boolean
  setOrderSheetOpen: (open: boolean) => void
  aiRecommendOpen: boolean
  setAiRecommendOpen: (open: boolean) => void
  pantryOpen: boolean
  setPantryOpen: (open: boolean) => void
  dishEditor: DishEditorTarget
  setDishEditor: (target: DishEditorTarget) => void
  memoryDrawer: { mealId: string; dishId?: string } | null
  setMemoryDrawer: (target: { mealId: string; dishId?: string } | null) => void
  setNavigator: (fn: (to: string) => void) => void
}

const TRAY_STORAGE_KEY = 'lanlan:tray:v1'

const AppContext = createContext<AppContextValue | null>(null)

function createInitialTray(): OrderTray {
  const saved = readStorageJson<Partial<OrderTray>>(TRAY_STORAGE_KEY, {})
  const today = chinaToday()
  const savedDate = typeof saved.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(saved.date)
    ? saved.date >= today ? saved.date : today
    : today
  return {
    dishIds: Array.isArray(saved.dishIds) ? saved.dishIds.filter((v): v is string => typeof v === 'string') : [],
    date: savedDate,
    slot: saved.slot === 'lunch' ? 'lunch' : 'dinner',
    note: typeof saved.note === 'string' ? saved.note : '',
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [bootStatus, setBootStatus] = useState<'loading' | 'ready' | 'unauthenticated' | 'error'>('loading')
  const [bootError, setBootError] = useState<string | null>(null)
  const [setupRequired, setSetupRequired] = useState(false)
  const [authNotice, setAuthNotice] = useState<string | null>(null)
  const [state, setState] = useState<State | null>(null)
  const [syncIssue, setSyncIssue] = useState<'none' | 'slow' | 'offline'>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'none',
  )
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  )
  const [busyLocks, setBusyLocks] = useState<Record<string, boolean>>({})
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const [tray, setTray] = useState<OrderTray>(createInitialTray)
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null)
  const [orderSheetOpen, setOrderSheetOpen] = useState(false)
  const [aiRecommendOpen, setAiRecommendOpen] = useState(false)
  const [pantryOpen, setPantryOpen] = useState(false)
  const [dishEditor, setDishEditor] = useState<DishEditorTarget>(null)
  const [memoryDrawer, setMemoryDrawer] = useState<{ mealId: string; dishId?: string } | null>(null)

  const stateRef = useRef<State | null>(null)
  stateRef.current = state

  const inFlightSetRef = useRef<Set<string>>(new Set())
  const syncInFlightRef = useRef<Promise<State | null> | null>(null)
  const failCountRef = useRef(0)
  const navRef = useRef<(to: string) => void>(() => {})

  const setNavigator = useCallback((fn: (to: string) => void) => {
    navRef.current = fn
  }, [])

  const dismissToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(item => item.id !== id))
  }, [])

  const pushToast = useCallback(
    (toast: Omit<ToastMessage, 'id'>, durationMs = 3600) => {
      const id = createRequestId()
      setToasts(prev => [...prev.slice(-2), { ...toast, id }])
      if (durationMs > 0) {
        window.setTimeout(() => {
          setToasts(prev => prev.filter(item => item.id !== id))
        }, durationMs)
      }
    },
    [],
  )

  useEffect(() => {
    writeStorageJson(TRAY_STORAGE_KEY, tray)
  }, [tray])

  // 当菜单变化（如菜品被归档）时自动剔除托盘中不可点菜品
  useEffect(() => {
    if (!state) return
    const activeIds = new Set(state.dishes.filter(d => !d.archived).map(d => d.id))
    setTray(prev => {
      const filtered = prev.dishIds.filter(id => activeIds.has(id))
      if (filtered.length === prev.dishIds.length) return prev
      return { ...prev, dishIds: filtered }
    })
  }, [state])

  const handleUnauthorized = useCallback(async (notice?: string) => {
    setState(null)
    setAuthNotice(notice ?? '登录状态已失效，请重新登录（已填写内容会为你保留）')
    setBootStatus('unauthenticated')
    try {
      const cfg = await getConfig()
      setSetupRequired(cfg.setupRequired)
    } catch {
      // ignore config error on fallback
    }
  }, [])

  const applySyncedState = useCallback(
    (next: State, emitChangeToast: boolean) => {
      const prev = stateRef.current
      setState(next)
      setAuthNotice(null)
      setBootStatus('ready')
      setSyncIssue(isOnline ? 'none' : 'offline')
      failCountRef.current = 0
      if (emitChangeToast && prev && next.revision !== prev.revision) {
        const notice = detectStateChanges(prev, next)
        if (notice) {
          pushToast({
            kind: 'info',
            text: notice.text,
            actionLabel: notice.route ? '查看' : undefined,
            onAction: notice.route ? () => navRef.current(notice.route!) : undefined,
          })
        }
      }
    },
    [isOnline, pushToast],
  )

  const reloadAll = useCallback(async () => {
    setBootStatus('loading')
    setBootError(null)
    try {
      const next = await fetchState()
      applySyncedState(next, false)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setState(null)
        setBootStatus('unauthenticated')
        try {
          const cfg = await getConfig()
          setSetupRequired(cfg.setupRequired)
        } catch {
          // keep default
        }
        return
      }
      const msg = err instanceof ApiError ? err.message : '连接餐厅服务失败，请稍后重试'
      setBootError(msg)
      setBootStatus('error')
    }
  }, [applySyncedState])

  useEffect(() => {
    void reloadAll()
  }, [reloadAll])

  const syncNow = useCallback(async (): Promise<State | null> => {
    if (!stateRef.current) return null
    if (syncInFlightRef.current) return syncInFlightRef.current

    const promise = (async () => {
      try {
        const next = await fetchState()
        applySyncedState(next, true)
        return next
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          await handleUnauthorized('会话已过期，请登录后继续')
          return null
        }
        failCountRef.current += 1
        if (!navigator.onLine) {
          setSyncIssue('offline')
        } else if (failCountRef.current >= 2) {
          setSyncIssue('slow')
        }
        return null
      } finally {
        syncInFlightRef.current = null
      }
    })()

    syncInFlightRef.current = promise
    return promise
  }, [applySyncedState, handleUnauthorized])

  // 5 秒 revision 轮询 + 回前台/恢复联网立即同步
  useEffect(() => {
    if (bootStatus !== 'ready') return

    let disposed = false

    const pollRevision = async () => {
      if (disposed || document.visibilityState !== 'visible' || !navigator.onLine) return
      const current = stateRef.current
      if (!current) return
      try {
        const { revision } = await fetchRevision()
        if (disposed) return
        failCountRef.current = 0
        setSyncIssue('none')
        if (revision !== current.revision) {
          await syncNow()
        }
      } catch (err) {
        if (disposed) return
        if (err instanceof ApiError && err.status === 401) {
          await handleUnauthorized('会话已过期，请重新登录')
          return
        }
        failCountRef.current += 1
        if (!navigator.onLine) setSyncIssue('offline')
        else if (failCountRef.current >= 2) setSyncIssue('slow')
      }
    }

    const timer = window.setInterval(() => {
      void pollRevision()
    }, 5000)

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void pollRevision()
      }
    }

    const onOnline = () => {
      setIsOnline(true)
      setSyncIssue('none')
      void syncNow()
    }

    const onOffline = () => {
      setIsOnline(false)
      setSyncIssue('offline')
    }

    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)

    return () => {
      disposed = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [bootStatus, handleUnauthorized, syncNow])

  const loginOrJoin = useCallback(
    async (input: AuthInput): Promise<State> => {
      const next = await authenticate(input)
      applySyncedState(next, false)
      return next
    },
    [applySyncedState],
  )

  const signOut = useCallback(async () => {
    try {
      await apiLogout()
    } catch {
      // even if network fails, clear client view cleanly
    }
    setState(null)
    setAuthNotice(null)
    setOrderSheetOpen(false)
    setAiRecommendOpen(false)
    setDishEditor(null)
    setMemoryDrawer(null)
    setPantryOpen(false)
    setBootStatus('unauthenticated')
    try {
      const cfg = await getConfig()
      setSetupRequired(cfg.setupRequired)
    } catch {
      // ignore
    }
  }, [])

  const setLock = useCallback((lockKey: string, busy: boolean) => {
    if (busy) inFlightSetRef.current.add(lockKey)
    else inFlightSetRef.current.delete(lockKey)
    setBusyLocks(prev => {
      if (busy) return { ...prev, [lockKey]: true }
      const next = { ...prev }
      delete next[lockKey]
      return next
    })
  }, [])

  const isCommandBusy = useCallback(
    (lockKey: string) => Boolean(busyLocks[lockKey]),
    [busyLocks],
  )

  const executeCommand = useCallback(
    async (command: Command, options: CommandOptions = {}): Promise<CommandOutcome> => {
      const current = stateRef.current
      if (!current) {
        const err = new ApiError(401, 'UNAUTHORIZED', '尚未登录')
        return { ok: false, error: err }
      }
      const lockKey = options.lockKey ?? command.type
      if (inFlightSetRef.current.has(lockKey)) {
        return {
          ok: false,
          error: new ApiError(429, 'IN_FLIGHT', '正在处理刚才的操作，请稍等'),
        }
      }

      const requestId = options.requestId ?? createRequestId()
      const revision = current.revision
      setLock(lockKey, true)
      try {
        const next = await sendCommand({ requestId, revision, command })
        applySyncedState(next, false)
        if (options.successText) {
          pushToast({ kind: 'success', text: options.successText })
        }
        return { ok: true, state: next }
      } catch (err) {
        const apiErr =
          err instanceof ApiError
            ? err
            : new ApiError(0, 'UNKNOWN_ERROR', '请求未能完成，请稍后重试')

        if (apiErr.status === 401) {
          await handleUnauthorized('登录状态已失效，请重新登录后再试')
          return { ok: false, error: apiErr }
        }

        if (apiErr.status === 409) {
          let latestState: State | undefined
          try {
            latestState = await fetchState()
            applySyncedState(latestState, false)
          } catch {
            // keep latest undefined
          }
          if (!options.silentError) {
            pushToast({ kind: 'error', text: apiErr.message }, 4200)
          }
          return { ok: false, conflict: true, error: apiErr, latestState }
        }

        if (!options.silentError) {
          const retryable = apiErr.status === 0 || apiErr.status >= 500
          pushToast(
            {
              kind: 'error',
              text: apiErr.message,
              actionLabel: retryable ? '重试' : undefined,
              onAction: retryable
                ? () => {
                    void executeCommand(command, { ...options, requestId })
                  }
                : undefined,
            },
            retryable ? 6000 : 4000,
          )
        }
        return { ok: false, error: apiErr }
      } finally {
        setLock(lockKey, false)
      }
    },
    [applySyncedState, handleUnauthorized, pushToast, setLock],
  )

  const toggleTrayDish = useCallback((dishId: string) => {
    setTray(prev => {
      const exists = prev.dishIds.includes(dishId)
      return {
        ...prev,
        dishIds: exists
          ? prev.dishIds.filter(id => id !== dishId)
          : [...prev.dishIds, dishId],
      }
    })
  }, [])

  const setTrayDishes = useCallback((dishIds: string[]) => {
    setTray(prev => ({
      ...prev,
      dishIds: [...new Set(dishIds)].slice(0, 30),
    }))
  }, [])

  const updateTrayMeta = useCallback((patch: Partial<Pick<OrderTray, 'date' | 'slot' | 'note'>>) => {
    setTray(prev => ({ ...prev, ...patch }))
  }, [])

  const clearTray = useCallback(() => {
    setTray(prev => ({ ...prev, dishIds: [], note: '' }))
  }, [])

  const openLightbox = useCallback((src: string, alt: string) => {
    setLightbox({ src, alt })
  }, [])

  const closeLightbox = useCallback(() => {
    setLightbox(null)
  }, [])

  const dishStats = useMemo(() => {
    if (!state) return new Map<string, DishStats>()
    return computeAllDishStats(state)
  }, [state])

  const value: AppContextValue = {
    bootStatus,
    bootError,
    setupRequired,
    authNotice,
    state,
    dishStats,
    syncIssue,
    isOnline,
    isCommandBusy,
    toasts,
    dismissToast,
    pushToast,
    reloadAll,
    syncNow,
    loginOrJoin,
    signOut,
    executeCommand,
    tray,
    toggleTrayDish,
    setTrayDishes,
    updateTrayMeta,
    clearTray,
    lightbox,
    openLightbox,
    closeLightbox,
    orderSheetOpen,
    setOrderSheetOpen,
    aiRecommendOpen,
    setAiRecommendOpen,
    pantryOpen,
    setPantryOpen,
    dishEditor,
    setDishEditor,
    memoryDrawer,
    setMemoryDrawer,
    setNavigator,
  }

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp 必须在 AppProvider 内使用')
  return ctx
}
