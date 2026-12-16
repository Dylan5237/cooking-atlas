import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { isChef, isMealActive } from '../lib/domainView'
import { formatHoursLabel } from '../lib/menuViewState'
import { useApp } from '../state/AppContext'
import '../styles/editorial.css'
import '../styles/menu-ux.css'
import { LanlanSeal } from './BrandMarks'
import {
  JournalTabIcon,
  MenuTabIcon,
  RefreshIcon,
  SettingsIcon,
  TonightTabIcon,
  WishTabIcon,
} from './Icons'
import { MemberAvatar } from './MemberAvatar'

type AppShellDockContextValue = {
  register: () => void
  unregister: () => void
}

const AppShellDockContext = createContext<AppShellDockContextValue | null>(null)

export function useAppShellDetailDock(active: boolean) {
  const ctx = useContext(AppShellDockContext)
  useLayoutEffect(() => {
    if (!ctx || !active) return
    ctx.register()
    return () => ctx.unregister()
  }, [ctx, active])
}

export type ActiveTab = 'menu' | 'tonight' | 'wishes' | 'journal' | 'settings'

type Props = {
  activeTab: ActiveTab
  onNavigate: (to: string) => void
  hideAside?: boolean
  cookMode?: boolean
  asideContent?: ReactNode
  floatingTray?: ReactNode
  children: ReactNode
}

export function AppShell({
  activeTab,
  onNavigate,
  hideAside = false,
  cookMode = false,
  asideContent,
  floatingTray,
  children,
}: Props) {
  const { state, syncIssue, syncNow, tray } = useApp()
  const [keyboardOpen, setKeyboardOpen] = useState(false)
  const [trayAnnouncement, setTrayAnnouncement] = useState('')
  const [detailDockCount, setDetailDockCount] = useState(0)
  const prevTrayRef = useRef<{ identity: string; count: number; tab: ActiveTab } | null>(null)

  const dockContextValue = useMemo<AppShellDockContextValue>(
    () => ({
      register: () => setDetailDockCount(c => c + 1),
      unregister: () => setDetailDockCount(c => Math.max(0, c - 1)),
    }),
    [],
  )

  const activeDishSet = useMemo(
    () => new Set((state?.dishes ?? []).filter(d => !d.archived).map(d => d.id)),
    [state?.dishes],
  )
  const trayCount = state ? tray.dishIds.filter(id => activeDishSet.has(id)).length : 0
  const shellIdentity = state ? `${state.id}:${state.me.id}` : null

  useEffect(() => {
    if (!shellIdentity) {
      prevTrayRef.current = null
      setTrayAnnouncement('')
      return
    }
    const prev = prevTrayRef.current
    if (!prev || prev.identity !== shellIdentity) {
      prevTrayRef.current = { identity: shellIdentity, count: trayCount, tab: activeTab }
      setTrayAnnouncement('')
      return
    }
    if (prev.count !== trayCount) {
      prevTrayRef.current = { identity: shellIdentity, count: trayCount, tab: activeTab }
      setTrayAnnouncement(trayCount > 0 ? `待点单已选 ${trayCount} 道菜` : '待点单已清空')
      return
    }
    if (prev.tab !== activeTab) {
      prevTrayRef.current = { identity: shellIdentity, count: trayCount, tab: activeTab }
      setTrayAnnouncement('')
    }
  }, [shellIdentity, trayCount, activeTab])

  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      const tag = target.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        if (window.innerWidth < 960) setKeyboardOpen(true)
      }
    }
    const onFocusOut = () => {
      window.setTimeout(() => {
        const active = document.activeElement?.tagName
        if (active !== 'INPUT' && active !== 'TEXTAREA' && active !== 'SELECT') {
          setKeyboardOpen(false)
        }
      }, 120)
    }
    const onResize = () => {
      if (window.innerWidth >= 960) setKeyboardOpen(false)
    }
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  if (!state) return null

  const hasDetailDock = detailDockCount > 0
  const showFloatingTray = Boolean(floatingTray) && !hasDetailDock
  const activeMealsCount = state.meals.filter(isMealActive).length
  const unfulfilledWishes = state.wishes.filter(w => !w.dishId).length
  const chef = isChef(state)
  const hoursInfo = formatHoursLabel(state.hours)

  const navItems: {
    key: Exclude<ActiveTab, 'settings'>
    label: string
    to: string
    dot?: boolean
    count?: number
    badgeCount?: number
  }[] = [
    { key: 'menu', label: '菜单', to: '/menu' },
    {
      key: 'tonight',
      label: '今晚',
      to: '/tonight',
      dot: trayCount === 0 && activeMealsCount > 0,
      badgeCount: trayCount > 0 ? trayCount : undefined,
    },
    { key: 'wishes', label: '许愿', to: '/wishes', count: unfulfilledWishes > 0 ? unfulfilledWishes : undefined },
    { key: 'journal', label: '日记', to: '/journal' },
  ]

  function renderNavIcon(key: Exclude<ActiveTab, 'settings'>, active: boolean) {
    if (key === 'menu') return <MenuTabIcon size={20} active={active} />
    if (key === 'tonight') return <TonightTabIcon size={20} active={active} />
    if (key === 'wishes') return <WishTabIcon size={20} active={active} />
    return <JournalTabIcon size={20} active={active} />
  }

  return (
    <AppShellDockContext.Provider value={dockContextValue}>
      <div className={`app-shell ${keyboardOpen ? 'keyboard-open' : ''} ${hasDetailDock ? 'has-detail-dock' : ''}`}>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {trayAnnouncement}
      </span>
      {syncIssue !== 'none' && (
        <div className={`sync-banner ${syncIssue === 'offline' ? 'offline' : ''}`}>
          <span>
            {syncIssue === 'offline'
              ? '当前离线，恢复网络后将自动同步两端的最新菜单'
              : '网络有点慢，正在重新同步餐厅状态…'}
          </span>
          <button
            type="button"
            className="btn btn-compact btn-secondary"
            onClick={() => void syncNow()}
          >
            <RefreshIcon size={13} />
            <span>重试</span>
          </button>
        </div>
      )}

      <div className={`shell-body ${hideAside || !asideContent ? 'no-aside' : ''}`}>
        {/* 桌面端固定侧栏 */}
        <aside className="desktop-sidebar" aria-label="主导航">
          <div className="sidebar-brand">
            <button
              type="button"
              className="sidebar-brand-btn"
              onClick={() => onNavigate('/menu')}
            >
              <div className="sidebar-brand-head">
                <LanlanSeal name={state.name} size={30} />
                <div className="sidebar-brand-title">{state.name}</div>
              </div>
              <div className="sidebar-brand-tagline">
                一家只为你营业的餐厅。
              </div>
            </button>
            <div className="topbar-hours" style={{ marginTop: 10 }}>
              <span className={`hours-dot ${hoursInfo.closed ? 'closed' : ''}`} />
              <span>{hoursInfo.text}</span>
            </div>
          </div>

          <nav className="sidebar-nav" aria-label="主导航菜单">
            {navItems.map(item => {
              const active = activeTab === item.key
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  className={`sidebar-nav-btn ${active ? 'active' : ''}`}
                  onClick={() => onNavigate(item.to)}
                >
                  <span className="sidebar-nav-label">
                    {renderNavIcon(item.key, active)}
                    <span>{item.label}</span>
                  </span>
                  {item.badgeCount !== undefined && (
                    <span className="sidebar-nav-badge" aria-label={`待点 ${item.badgeCount} 道`}>
                      {item.badgeCount}
                    </span>
                  )}
                  {item.badgeCount === undefined && item.dot && (
                    <span className="sidebar-nav-dot" aria-hidden="true" />
                  )}
                  {item.badgeCount === undefined && !item.dot && item.count !== undefined && (
                    <span className="tab-count">{item.count}</span>
                  )}
                </button>
              )
            })}
          </nav>

          <div className="sidebar-footer">
            <button
              type="button"
              aria-current={activeTab === 'settings' ? 'page' : undefined}
              className={`sidebar-profile-btn ${activeTab === 'settings' ? 'active' : ''}`}
              onClick={() => onNavigate('/settings')}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <MemberAvatar person={state.me} size={28} />
                <span style={{ fontSize: 14, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {state.me.name}
                </span>
                <span className="tag">{chef ? '主厨' : '品鉴官'}</span>
              </span>
              <SettingsIcon size={17} />
            </button>
          </div>
        </aside>

        {/* 主内容区 */}
        <div
          className={`main-canvas ${
            cookMode
              ? 'cook-mode'
              : hasDetailDock
                ? 'with-detail-dock'
                : trayCount > 0 && showFloatingTray
                  ? 'with-tray'
                  : ''
          }`}
        >
          {children}
        </div>

        {/* 桌面端右侧托盘副栏 */}
        {!hideAside && asideContent && (
          <aside className="desktop-aside" aria-label="今晚餐牌">
            {asideContent}
          </aside>
        )}
      </div>

      {/* 手机端悬浮点单托盘 */}
      {showFloatingTray ? floatingTray : null}

      {/* 手机端底部 4 Tab 栏 */}
      {!cookMode && (
        <nav className="bottom-nav" aria-label="底部导航">
          {navItems.map(item => {
            const active = activeTab === item.key
            return (
              <button
                key={item.key}
                type="button"
                aria-current={active ? 'page' : undefined}
                className={`bottom-nav-btn ${active ? 'active' : ''}`}
                onClick={() => onNavigate(item.to)}
              >
                {renderNavIcon(item.key, active)}
                <span>{item.label}</span>
                {item.badgeCount !== undefined && (
                  <span className="nav-badge-count" aria-label={`待点 ${item.badgeCount} 道`}>
                    {item.badgeCount}
                  </span>
                )}
                {item.badgeCount === undefined && item.dot && (
                  <span className="nav-badge-dot" aria-hidden="true" />
                )}
              </button>
            )
          })}
        </nav>
      )}
      </div>
    </AppShellDockContext.Provider>
  )
}
