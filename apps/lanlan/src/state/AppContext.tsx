import { clearThumbnails } from '../lib/thumbnailStore'
import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { AuthInput, Command, Meal, Mutation, State } from '../../contract'
import {
  ApiError,
  authenticate,
  buildCommandMutation,
  createRequestId,
  fetchRevision,
  fetchState,
  getConfig,
  isCurrentSession,
  logout as apiLogout,
  sendCommand,
  setExpectedMemberId,
  shouldRunCommandRetry,
  type SessionToken,
} from '../lib/api'
import { chinaToday } from '../lib/date'
import { computeAllDishStats, detectStateChanges, isMealActive, type DishStats } from '../lib/domainView'
import {
  clearIdentityStorage,
  readScopedJson,
  storageIdentityOf,
  writeScopedJson,
  type StorageIdentity,
} from '../lib/storage'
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
  registrationClosed: boolean
  tonightTargetMealId: string | null
  clearTonightTargetMealId: () => void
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

const TRAY_STORAGE_SUFFIX = 'tray'
const PROCUREMENT_FOLLOW_UP_MS = 900
const AppContext = createContext<AppContextValue | null>(null)

/** 会真实改动采购清单的命令成功后才安排一次短延迟 revision 核对。 */
function isProcurementChange(command: Command): boolean {
  return (
    command.type === 'shop' ||
    command.type === 'extra' ||
    command.type === 'confirm' ||
    command.type === 'adjust'
  )
}

export function sessionIdentityKey(state: Pick<State, 'id' | 'me'>): string {
  return JSON.stringify([state.id, state.me.id])
}

/** 同一身份的旧 revision（迟到同步/命令响应）不能覆盖已应用的新值；跨身份状态一律拒绝。 */
export function shouldAcceptSyncedState(current: State | null, next: State): boolean {
  if (!current) return true
  if (current.id !== next.id || current.me.id !== next.me.id) return false
  return next.revision >= current.revision
}

function createEmptyTray(): OrderTray {
  return {
    dishIds: [],
    date: chinaToday(),
    slot: 'dinner',
    note: '',
  }
}

function loadTrayForState(state: State, identity: StorageIdentity): OrderTray {
  const saved = readScopedJson<Partial<OrderTray>>(identity, TRAY_STORAGE_SUFFIX, {})
  const today = chinaToday()
  const savedDate = typeof saved.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(saved.date)
    ? saved.date >= today ? saved.date : today
    : today
  const activeIds = new Set(state.dishes.filter(d => !d.archived).map(d => d.id))
  return {
    dishIds: Array.isArray(saved.dishIds)
      ? saved.dishIds.filter((v): v is string => typeof v === 'string' && activeIds.has(v))
      : [],
    date: savedDate,
    slot: saved.slot === 'lunch' ? 'lunch' : 'dinner',
    note: typeof saved.note === 'string' ? saved.note : '',
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [bootStatus, setBootStatus] = useState<'loading' | 'ready' | 'unauthenticated' | 'error'>('loading')
  const [bootError, setBootError] = useState<string | null>(null)
  const [setupRequired, setSetupRequired] = useState(false)
  const [registrationClosed, setRegistrationClosed] = useState(false)
  const [tonightTargetMealId, setTonightTargetMealId] = useState<string | null>(null)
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
  const [trayState, setTrayState] = useState<{ ownerKey: string | null; tray: OrderTray }>(() => ({
    ownerKey: null,
    tray: createEmptyTray(),
  }))
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null)
  const [orderSheetOpen, setOrderSheetOpen] = useState(false)
  const [aiRecommendOpen, setAiRecommendOpen] = useState(false)
  const [pantryOpen, setPantryOpen] = useState(false)
  const [dishEditor, setDishEditor] = useState<DishEditorTarget>(null)
  const [memoryDrawer, setMemoryDrawer] = useState<{ mealId: string; dishId?: string } | null>(null)
  const [clientResetKey, setClientResetKey] = useState(0)

  const identityKey = state ? sessionIdentityKey(state) : null
  const identityKeyRef = useRef<string | null>(null)
  identityKeyRef.current = identityKey
  const storageIdentity = state ? storageIdentityOf(state) : null
  const storageIdentityRef = useRef<StorageIdentity | null>(null)
  storageIdentityRef.current = storageIdentity

  const isOnlineRef = useRef(typeof navigator === 'undefined' ? true : navigator.onLine)
  const stateRef = useRef<State | null>(null)
  stateRef.current = state
  const sessionEpochRef = useRef(0)
  const sessionIdentityRef = useRef<string | null>(null)

  const lockTokensRef = useRef<Map<string, symbol>>(new Map())
  const syncInFlightRef = useRef<Promise<State | null> | null>(null)
  const scheduledSyncRef = useRef<{ schedule: (session: SessionToken) => void; cancel: () => void } | null>(null)
  const failCountRef = useRef(0)
  const navRef = useRef<(to: string) => void>(() => {})

  const fallbackTray = useMemo(() => createEmptyTray(), [])
  const tray =
    identityKey !== null && trayState.ownerKey === identityKey ? trayState.tray : fallbackTray

  const clearTonightTargetMealId = useCallback(() => {
    setTonightTargetMealId(null)
  }, [])

  const syncPublicConfig = useCallback(async (epoch: number) => {
    try {
      const cfg = await getConfig()
      if (sessionEpochRef.current === epoch) {
        setSetupRequired(cfg.setupRequired)
        setRegistrationClosed(cfg.registrationClosed === true)
      }
    } catch {
      // ignore config error on fallback
    }
  }, [])

  const setNavigator = useCallback((fn: (to: string) => void) => {
    navRef.current = fn
  }, [])

  const dismissToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(item => item.id !== id))
  }, [])

  const pushToast = useCallback(
    (toast: Omit<ToastMessage, 'id'>, durationMs?: number) => {
      const id = createRequestId()
      const ms = durationMs ?? (toast.kind === 'error' ? 3600 : 2800)
      setToasts([{ ...toast, id }])
      if (ms > 0) {
        window.setTimeout(() => {
          setToasts(prev => prev.filter(item => item.id !== id))
        }, ms)
      }
    },
    [],
  )

  // 登录身份变化时按 restaurant + member 读取各自托盘；未登录/切换身份时不展示上一身份数据
  useEffect(() => {
    if (!state || !identityKey) {
      setTrayState(prev => (prev.ownerKey === null ? prev : { ownerKey: null, tray: createEmptyTray() }))
      return
    }
    setTrayState(prev => {
      if (prev.ownerKey === identityKey) return prev
      return { ownerKey: identityKey, tray: loadTrayForState(state, storageIdentityOf(state)) }
    })
  }, [identityKey, state])

  // 仅在托盘确实属于当前身份时写回该身份作用域
  useEffect(() => {
    if (!identityKey || trayState.ownerKey !== identityKey) return
    const owner = storageIdentityRef.current
    if (!owner) return
    writeScopedJson(owner, TRAY_STORAGE_SUFFIX, trayState.tray)
  }, [trayState, identityKey])

  // 当菜单变化（如菜品被归档）时自动剔除托盘中不可点菜品
  useEffect(() => {
    if (!state || !identityKey) return
    const activeIds = new Set(state.dishes.filter(d => !d.archived).map(d => d.id))
    setTrayState(prev => {
      if (prev.ownerKey !== identityKey) return prev
      const filtered = prev.tray.dishIds.filter(id => activeIds.has(id))
      if (filtered.length === prev.tray.dishIds.length) return prev
      return { ...prev, tray: { ...prev.tray, dishIds: filtered } }
    })
  }, [state, identityKey])

  const resetTransientClientState = useCallback(() => {
    setExpectedMemberId(null)
    lockTokensRef.current.clear()
    setBusyLocks({})
    scheduledSyncRef.current?.cancel()
    syncInFlightRef.current = null
    setToasts([])
    failCountRef.current = 0
    setTrayState({ ownerKey: null, tray: createEmptyTray() })
    setLightbox(null)
    setOrderSheetOpen(false)
    setAiRecommendOpen(false)
    setPantryOpen(false)
    setDishEditor(null)
    setMemoryDrawer(null)
    setTonightTargetMealId(null)
    // 会话结束时重挂载子树，清空抽屉/弹窗里未持久化的组件局部输入
    setClientResetKey(key => key + 1)
  }, [])

  const applySyncedState = useCallback(
    (next: State, emitChangeToast: boolean, expected: SessionToken): boolean => {
      const nextIdentity = sessionIdentityKey(next)
      if (expected.identityKey !== nextIdentity) return false
      const live = { epoch: sessionEpochRef.current, identityKey: sessionIdentityRef.current }
      if (!isCurrentSession(expected, live)) return false
      const prev = stateRef.current
      if (!shouldAcceptSyncedState(prev, next)) return false

      setExpectedMemberId(next.me.id)
      stateRef.current = next
      setState(next)
      setAuthNotice(null)
      setBootStatus('ready')
      setSyncIssue(isOnlineRef.current ? 'none' : 'offline')
      failCountRef.current = 0
      if (emitChangeToast && prev && next.revision !== prev.revision) {
        const notice = detectStateChanges(prev, next)
        if (notice) {
          pushToast({
            kind: 'info',
            text: notice.text,
            actionLabel: notice.route ? '查看' : undefined,
            onAction: notice.route
              ? () => {
                  if (notice.mealId) setTonightTargetMealId(notice.mealId)
                  navRef.current(notice.route!)
                }
              : undefined,
          })
        }
      }
      return true
    },
    [pushToast],
  )

  const handleUnauthorized = useCallback(
    async (notice?: string) => {
      sessionEpochRef.current += 1
      sessionIdentityRef.current = null
      stateRef.current = null
      resetTransientClientState()
      setState(null)
      setAuthNotice(notice ?? '登录状态已失效，请重新登录')
      setBootStatus('unauthenticated')
      const epoch = sessionEpochRef.current
      await syncPublicConfig(epoch)
    },
    [resetTransientClientState, syncPublicConfig],
  )

  const reloadAll = useCallback(async () => {
    const startedEpoch = sessionEpochRef.current
    setBootStatus('loading')
    setBootError(null)
    try {
      const next = await fetchState(undefined, { acceptBootConfig: true })
      if (sessionEpochRef.current !== startedEpoch) return
      const nextIdentity = sessionIdentityKey(next)
      if (sessionIdentityRef.current === null) {
        const epoch = sessionEpochRef.current + 1
        sessionEpochRef.current = epoch
        sessionIdentityRef.current = nextIdentity
        applySyncedState(next, false, { epoch, identityKey: nextIdentity })
      } else if (sessionIdentityRef.current === nextIdentity) {
        applySyncedState(next, false, { epoch: startedEpoch, identityKey: nextIdentity })
      }
    } catch (err) {
      if (sessionEpochRef.current !== startedEpoch) return
      if (err instanceof ApiError && err.status === 401) {
        const epoch = sessionEpochRef.current + 1
        sessionEpochRef.current = epoch
        sessionIdentityRef.current = null
        stateRef.current = null
        resetTransientClientState()
        setState(null)
        if (err.config) {
          setSetupRequired(err.config.setupRequired)
          setRegistrationClosed(err.config.registrationClosed === true)
        } else {
          await syncPublicConfig(epoch)
          if (sessionEpochRef.current !== epoch) return
        }
        setBootStatus('unauthenticated')
        return
      }
      const msg = err instanceof ApiError ? err.message : '连接餐厅服务失败，请稍后重试'
      setBootError(msg)
      setBootStatus('error')
    }
  }, [applySyncedState, resetTransientClientState, syncPublicConfig])

  useEffect(() => {
    void reloadAll()
  }, [reloadAll])

  const syncNow = useCallback(async (): Promise<State | null> => {
    const snapshot = stateRef.current
    if (!snapshot) return null
    if (syncInFlightRef.current) return syncInFlightRef.current
    const snapshotIdentity = sessionIdentityKey(snapshot)
    if (sessionIdentityRef.current !== snapshotIdentity) return null
    const session: SessionToken = {
      epoch: sessionEpochRef.current,
      identityKey: snapshotIdentity,
    }
    const currentSession = () => ({
      epoch: sessionEpochRef.current,
      identityKey: sessionIdentityRef.current,
    })

    let promise: Promise<State | null> | null = null
    promise = (async () => {
      try {
        const next = await fetchState()
        if (!isCurrentSession(session, currentSession())) return null
        const applied = applySyncedState(next, true, session)
        return applied ? next : null
      } catch (err) {
        if (!isCurrentSession(session, currentSession())) return null
        if (err instanceof ApiError && err.status === 401) {
          await handleUnauthorized('会话已过期，请登录后继续')
          return null
        }
        failCountRef.current += 1
        if (!isOnlineRef.current) {
          setSyncIssue('offline')
        } else if (failCountRef.current >= 2) {
          setSyncIssue('slow')
        }
        return null
      } finally {
        if (syncInFlightRef.current === promise) syncInFlightRef.current = null
      }
    })()

    syncInFlightRef.current = promise
    return promise
  }, [applySyncedState, handleUnauthorized])

  // 5 秒 revision 轮询 + 回前台/恢复联网立即同步；采购变更成功后追加一次合并的短延迟核对
  useEffect(() => {
    if (bootStatus !== 'ready') return

    let disposed = false
    let followUpTimer: number | null = null
    let revisionCheck: Promise<void> | null = null
    const currentSession = () => ({
      epoch: sessionEpochRef.current,
      identityKey: sessionIdentityRef.current,
    })

    const clearFollowUp = () => {
      if (followUpTimer !== null) {
        window.clearTimeout(followUpTimer)
        followUpTimer = null
      }
    }

    const pollRevision = (): Promise<void> => {
      if (disposed) return Promise.resolve()
      if (document.visibilityState !== 'visible' || !isOnlineRef.current) return Promise.resolve()
      const current = stateRef.current
      if (!current) return Promise.resolve()
      const identity = sessionIdentityKey(current)
      if (sessionIdentityRef.current !== identity) return Promise.resolve()
      if (revisionCheck) return revisionCheck
      const session: SessionToken = { epoch: sessionEpochRef.current, identityKey: identity }
      let task: Promise<void> | null = null
      task = (async () => {
        try {
          const { revision } = await fetchRevision()
          if (disposed || !isCurrentSession(session, currentSession())) return
          if (document.visibilityState !== 'visible' || !isOnlineRef.current) return
          const latest = stateRef.current
          if (!latest) return
          failCountRef.current = 0
          setSyncIssue(isOnlineRef.current ? 'none' : 'offline')
          if (revision !== latest.revision) {
            await syncNow()
          }
        } catch (err) {
          if (disposed || !isCurrentSession(session, currentSession())) return
          if (err instanceof ApiError && err.status === 401) {
            await handleUnauthorized('会话已过期，请重新登录')
            return
          }
          failCountRef.current += 1
          if (!isOnlineRef.current) setSyncIssue('offline')
          else if (failCountRef.current >= 2) setSyncIssue('slow')
        } finally {
          if (task !== null && revisionCheck === task) revisionCheck = null
        }
      })()
      revisionCheck = task
      return task
    }

    const scheduleFollowUp = (session: SessionToken) => {
      if (disposed) return
      clearFollowUp()
      if (!isOnlineRef.current || document.visibilityState !== 'visible') return
      if (!isCurrentSession(session, currentSession())) return
      followUpTimer = window.setTimeout(() => {
        followUpTimer = null
        if (disposed) return
        if (!isCurrentSession(session, currentSession())) return
        if (document.visibilityState !== 'visible' || !isOnlineRef.current) return
        void pollRevision()
      }, PROCUREMENT_FOLLOW_UP_MS)
    }

    const scheduledSync = { schedule: scheduleFollowUp, cancel: clearFollowUp }
    scheduledSyncRef.current = scheduledSync

    const timer = window.setInterval(() => {
      void pollRevision()
    }, 5000)

    const onVisibility = () => {
      clearFollowUp()
      if (document.visibilityState === 'visible') {
        void pollRevision()
      }
    }

    const onOnline = () => {
      clearFollowUp()
      isOnlineRef.current = true
      setIsOnline(true)
      setSyncIssue('none')
      void syncNow()
    }

    const onOffline = () => {
      clearFollowUp()
      isOnlineRef.current = false
      setIsOnline(false)
      setSyncIssue('offline')
    }

    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)

    return () => {
      disposed = true
      clearFollowUp()
      if (scheduledSyncRef.current === scheduledSync) scheduledSyncRef.current = null
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [bootStatus, handleUnauthorized, syncNow])

  const loginOrJoin = useCallback(
    async (input: AuthInput): Promise<State> => {
      scheduledSyncRef.current?.cancel()
      let next: State
      try {
        next = await authenticate(input)
      } catch (err) {
        if (input.action === 'create') {
          void syncPublicConfig(sessionEpochRef.current)
        }
        throw err
      }
      const epoch = sessionEpochRef.current + 1
      sessionEpochRef.current = epoch
      const nextIdentity = sessionIdentityKey(next)
      sessionIdentityRef.current = nextIdentity
      lockTokensRef.current.clear()
      setBusyLocks({})
      syncInFlightRef.current = null
      failCountRef.current = 0
      setToasts([])
      setTonightTargetMealId(null)
      stateRef.current = null
      if (!applySyncedState(next, false, { epoch, identityKey: nextIdentity })) {
        throw new ApiError(0, 'UNKNOWN_ERROR', '登录状态异常，请重试')
      }
      return next
    },
    [applySyncedState, syncPublicConfig],
  )

  const signOut = useCallback(async () => {
    const current = stateRef.current
    if (!current) return
    const identity = storageIdentityOf(current)
    const identityKeyBefore = sessionIdentityKey(current)
    const startedEpoch = sessionEpochRef.current
    scheduledSyncRef.current?.cancel()
    try {
      await apiLogout()
    } catch (err) {
      // 会话已失效按退出成功处理；网络/超时失败必须如实提示，不能假装已退出
      if (!(err instanceof ApiError && err.status === 401)) {
        const msg = err instanceof ApiError ? err.message : '网络连接不畅，请检查网络后重试'
        pushToast({ kind: 'error', text: `退出失败：${msg}` }, 4200)
        return
      }
    }
    void clearThumbnails(identityKeyBefore).catch(() => {})
    if (sessionEpochRef.current === startedEpoch) {
      sessionEpochRef.current += 1
      sessionIdentityRef.current = null
      stateRef.current = null
      resetTransientClientState()
      clearIdentityStorage(identity)
      setState(null)
      setAuthNotice(null)
      setSyncIssue(isOnlineRef.current ? 'none' : 'offline')
      setBootStatus('unauthenticated')
    } else if (sessionIdentityRef.current !== identityKeyBefore) {
      // 等待退出响应期间会话已被并发失效/切换：只清理原身份个人记录，不干扰新会话
      clearIdentityStorage(identity)
      return
    } else {
      return
    }
    const epoch = sessionEpochRef.current
    await syncPublicConfig(epoch)
  }, [pushToast, resetTransientClientState, syncPublicConfig])

  const acquireLock = useCallback((lockKey: string): symbol | null => {
    if (lockTokensRef.current.has(lockKey)) return null
    const token = Symbol(lockKey)
    lockTokensRef.current.set(lockKey, token)
    setBusyLocks(prev => ({ ...prev, [lockKey]: true }))
    return token
  }, [])

  const releaseLock = useCallback((lockKey: string, token: symbol) => {
    if (lockTokensRef.current.get(lockKey) !== token) return
    lockTokensRef.current.delete(lockKey)
    setBusyLocks(prev => {
      if (!prev[lockKey]) return prev
      const next = { ...prev }
      delete next[lockKey]
      return next
    })
  }, [])

  const isCommandBusy = useCallback(
    (lockKey: string) => Boolean(busyLocks[lockKey]),
    [busyLocks],
  )

  const runMutation = useCallback(
    async (
      mutation: Mutation,
      lockKey: string,
      options: CommandOptions,
      session: SessionToken,
    ): Promise<CommandOutcome> => {
      const currentSession = () => ({
        epoch: sessionEpochRef.current,
        identityKey: sessionIdentityRef.current,
      })
      if (!isCurrentSession(session, currentSession())) {
        return {
          ok: false,
          error: new ApiError(401, 'SESSION_CHANGED', '登录状态已变化，请重新登录'),
        }
      }
      const token = acquireLock(lockKey)
      if (!token) {
        return {
          ok: false,
          error: new ApiError(429, 'IN_FLIGHT', '正在处理刚才的操作，请稍等'),
        }
      }
      try {
        const next = await sendCommand(mutation)
        if (!isCurrentSession(session, currentSession())) {
          return {
            ok: false,
            error: new ApiError(401, 'SESSION_CHANGED', '登录状态已变化，请重新登录'),
          }
        }
        const applied = applySyncedState(next, false, session)
        if (isProcurementChange(mutation.command)) {
          scheduledSyncRef.current?.schedule(session)
        }
        if (applied && mutation.command.type === 'order') {
          const cmd = mutation.command
          // 服务端保证同一天同餐期最多只有一张活跃餐单。
          const createdMeal = next.meals.find(
            m => m.by === next.me.id && m.date === cmd.date && m.slot === cmd.slot && isMealActive(m),
          )
          if (createdMeal) {
            setTonightTargetMealId(createdMeal.id)
          }
        }
        if (options.successText) {
          pushToast({ kind: 'success', text: options.successText })
        }
        return { ok: true, state: next }
      } catch (err) {
        const apiErr =
          err instanceof ApiError
            ? err
            : new ApiError(0, 'UNKNOWN_ERROR', '请求未能完成，请稍后重试')

        if (!isCurrentSession(session, currentSession())) {
          return { ok: false, error: apiErr }
        }

        if (apiErr.status === 401) {
          await handleUnauthorized('登录状态已失效，请重新登录后再试')
          return { ok: false, error: apiErr }
        }

        if (apiErr.status === 409) {
          let latestState: State | undefined
          try {
            const fetched = await fetchState()
            if (isCurrentSession(session, currentSession())) {
              latestState = fetched
              applySyncedState(fetched, false, session)
            }
          } catch {
            // keep latest undefined
          }
          if (!isCurrentSession(session, currentSession())) {
            return { ok: false, error: apiErr }
          }
          if (!options.silentError) {
            pushToast({ kind: 'error', text: apiErr.message }, 4200)
          }
          return { ok: false, conflict: true, error: apiErr, latestState }
        }

        if (!options.silentError) {
          const retryable = apiErr.status === 0 || apiErr.status >= 500
          const onAction = retryable
            ? () => {
                if (!shouldRunCommandRetry({ session, mutation }, currentSession())) return
                void runMutation(mutation, lockKey, options, session)
              }
            : undefined
          pushToast(
            {
              kind: 'error',
              text: apiErr.message,
              actionLabel: onAction ? '重试' : undefined,
              onAction,
            },
            onAction ? 6000 : 4000,
          )
        }
        return { ok: false, error: apiErr }
      } finally {
        releaseLock(lockKey, token)
      }
    },
    [acquireLock, releaseLock, applySyncedState, handleUnauthorized, pushToast],
  )

  const executeCommand = useCallback(
    async (command: Command, options: CommandOptions = {}): Promise<CommandOutcome> => {
      const current = stateRef.current
      if (!current) {
        const err = new ApiError(401, 'UNAUTHORIZED', '尚未登录')
        return { ok: false, error: err }
      }
      const identity = sessionIdentityKey(current)
      if (sessionIdentityRef.current !== identity) {
        return {
          ok: false,
          error: new ApiError(401, 'SESSION_CHANGED', '登录状态已变化，请重新登录'),
        }
      }
      const lockKey = options.lockKey ?? command.type
      const requestId = options.requestId ?? createRequestId()
      const mutation = buildCommandMutation(requestId, current.revision, command)
      const session: SessionToken = { epoch: sessionEpochRef.current, identityKey: identity }
      return runMutation(mutation, lockKey, options, session)
    },
    [runMutation],
  )

  const updateTray = useCallback((updater: (prev: OrderTray) => OrderTray) => {
    setTrayState(prev => {
      const currentKey = identityKeyRef.current
      if (!currentKey || prev.ownerKey !== currentKey) return prev
      const nextTray = updater(prev.tray)
      if (nextTray === prev.tray) return prev
      return { ...prev, tray: nextTray }
    })
  }, [])

  const toggleTrayDish = useCallback((dishId: string) => {
    if (tray.dishIds.length >= 30 && !tray.dishIds.includes(dishId)) {
      pushToast({ kind: 'info', text: '一桌最多点 30 道，请先移出一道菜。' })
      return
    }
    updateTray(prev => {
      const exists = prev.dishIds.includes(dishId)
      if (!exists && prev.dishIds.length >= 30) return prev
      return {
        ...prev,
        dishIds: exists
          ? prev.dishIds.filter(id => id !== dishId)
          : [...prev.dishIds, dishId],
      }
    })
  }, [updateTray, tray.dishIds, pushToast])

  const setTrayDishes = useCallback((dishIds: string[]) => {
    updateTray(prev => ({
      ...prev,
      dishIds: [...new Set(dishIds)].slice(0, 30),
    }))
  }, [updateTray])

  const updateTrayMeta = useCallback((patch: Partial<Pick<OrderTray, 'date' | 'slot' | 'note'>>) => {
    updateTray(prev => ({ ...prev, ...patch }))
  }, [updateTray])

  const clearTray = useCallback(() => {
    updateTray(prev => ({ ...prev, dishIds: [], note: '' }))
  }, [updateTray])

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
    registrationClosed,
    tonightTargetMealId,
    clearTonightTargetMealId,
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

  return (
    <AppContext.Provider value={value}>
      <Fragment key={clientResetKey}>{children}</Fragment>
    </AppContext.Provider>
  )
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp 必须在 AppProvider 内使用')
  return ctx
}
