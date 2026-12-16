import { useEffect, useState, type ReactNode } from 'react'
import { isChef, isMealActive } from '../lib/domainView'
import { useApp } from '../state/AppContext'
import {
  JournalTabIcon,
  MenuTabIcon,
  RefreshIcon,
  SettingsIcon,
  TonightTabIcon,
  WishTabIcon,
} from './Icons'
import { MemberAvatar } from './MemberAvatar'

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
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    return () => {
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
    }
  }, [])

  if (!state) return null

  const activeMealsCount = state.meals.filter(isMealActive).length
  const unfulfilledWishes = state.wishes.filter(w => !w.dishId).length
  const chef = isChef(state)
  const hasRestBanner = /休|停|关/.test(state.hours)

  const navItems: {
    key: Exclude<ActiveTab, 'settings'>
    label: string
    to: string
    dot?: boolean
    count?: number
  }[] = [
    { key: 'menu', label: '菜单', to: '/menu' },
    { key: 'tonight', label: '今晚', to: '/tonight', dot: activeMealsCount > 0 },
    { key: 'wishes', label: '许愿', to: '/wishes', count: unfulfilledWishes > 0 ? unfulfilledWishes : undefined },
    { key: 'journal', label: '日记', to: '/journal' },
  ]

  function renderNavIcon(key: Exclude<ActiveTab, 'settings'>) {
    if (key === 'menu') return <MenuTabIcon size={20} />
    if (key === 'tonight') return <TonightTabIcon size={20} />
    if (key === 'wishes') return <WishTabIcon size={20} />
    return <JournalTabIcon size={20} />
  }

  return (
    <div className={`app-shell ${keyboardOpen ? 'keyboard-open' : ''}`}>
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
          <div style={{ marginBottom: 24 }}>
            <button
              type="button"
              onClick={() => onNavigate('/menu')}
              style={{ textAlign: 'left', width: '100%' }}
            >
              <div
                className="serif"
                style={{ fontSize: 22, fontWeight: 600, letterSpacing: '0.06em', lineHeight: 1.25 }}
              >
                {state.name}
              </div>
              <div style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginTop: 4 }}>
                一家只为你营业的餐厅。
              </div>
            </button>
            <div className="topbar-hours" style={{ marginTop: 10 }}>
              <span className={`hours-dot ${hasRestBanner ? 'closed' : ''}`} />
              <span>{state.hours}</span>
            </div>
          </div>

          <nav style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
            {navItems.map(item => {
              const active = activeTab === item.key
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onNavigate(item.to)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    minHeight: 44,
                    padding: '0 12px',
                    borderRadius: 'var(--radius-control)',
                    background: active ? 'var(--accent-tint)' : 'transparent',
                    color: active ? 'var(--accent-ink)' : 'var(--ink-secondary)',
                    fontWeight: active ? 600 : 500,
                    fontSize: 15,
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                    {renderNavIcon(item.key)}
                    <span>{item.label}</span>
                  </span>
                  {item.dot && (
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: 'var(--accent)',
                      }}
                    />
                  )}
                  {!item.dot && item.count !== undefined && (
                    <span className="tab-count">{item.count}</span>
                  )}
                </button>
              )
            })}
          </nav>

          <div
            style={{
              borderTop: '1px solid var(--line-hairline)',
              paddingTop: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <button
              type="button"
              onClick={() => onNavigate('/settings')}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                minHeight: 44,
                padding: '0 10px',
                borderRadius: 'var(--radius-control)',
                background: activeTab === 'settings' ? 'var(--bg-subtle)' : 'transparent',
                color: 'var(--ink-primary)',
              }}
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
              : tray.dishIds.length > 0 && floatingTray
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
      {floatingTray}

      {/* 手机端底部 4 Tab 栏 */}
      {!cookMode && (
        <nav className="bottom-nav" aria-label="底部导航">
          {navItems.map(item => {
            const active = activeTab === item.key
            return (
              <button
                key={item.key}
                type="button"
                className={`bottom-nav-btn ${active ? 'active' : ''}`}
                onClick={() => onNavigate(item.to)}
              >
                {renderNavIcon(item.key)}
                <span>{item.label}</span>
                {item.dot && <span className="nav-badge-dot" aria-hidden="true" />}
              </button>
            )
          })}
        </nav>
      )}
    </div>
  )
}
