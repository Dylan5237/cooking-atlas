import { useEffect } from 'react'
import { AppShell, type ActiveTab } from './components/AppShell'
import { PhotoLightbox } from './components/PhotoLightbox'
import { ToastHost } from './components/ToastHost'
import { useRouter } from './lib/router'
import { WelcomePage } from './pages/WelcomePage'
import { AppProvider, useApp } from './state/AppContext'

function LoadingScreen() {
  return (
    <main className="welcome-shell">
      <div className="welcome-card" style={{ textAlign: 'center' }}>
        <h1 className="serif" style={{ margin: '0 0 8px', fontSize: 24, letterSpacing: '0.1em' }}>
          兰兰餐厅
        </h1>
        <p style={{ margin: '0 0 20px', fontSize: 13, color: 'var(--ink-tertiary)' }}>
          正在打开今日餐牌…
        </p>
        <div className="skeleton" style={{ height: 44, marginBottom: 10 }} />
        <div className="skeleton" style={{ height: 44 }} />
      </div>
    </main>
  )
}

function BootErrorScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <main className="welcome-shell">
      <div className="welcome-card" style={{ textAlign: 'center' }}>
        <h1 className="serif" style={{ margin: '0 0 8px', fontSize: 24 }}>
          兰兰餐厅
        </h1>
        <div className="notice notice-danger" style={{ margin: '14px 0 18px', textAlign: 'left' }}>
          <span>{message}</span>
        </div>
        <button type="button" className="btn btn-primary btn-block" onClick={onRetry}>
          重新连接
        </button>
      </div>
    </main>
  )
}

function AppContent() {
  const {
    bootStatus,
    bootError,
    state,
    reloadAll,
    toasts,
    dismissToast,
    lightbox,
    closeLightbox,
    setNavigator,
  } = useApp()
  const { route, navigate } = useRouter()

  useEffect(() => {
    setNavigator(to => navigate(to))
  }, [navigate, setNavigator])

  useEffect(() => {
    if (bootStatus === 'ready' && route.name === 'welcome') {
      navigate('/menu', { replace: true })
    }
  }, [bootStatus, route.name, navigate])

  let content = null
  if (bootStatus === 'loading') {
    content = <LoadingScreen />
  } else if (bootStatus === 'error') {
    content = <BootErrorScreen message={bootError ?? '连接失败'} onRetry={() => void reloadAll()} />
  } else if (bootStatus === 'unauthenticated' || !state) {
    content = <WelcomePage onSuccess={() => navigate('/menu', { replace: true })} />
  } else {
    const activeTab: ActiveTab =
      route.name === 'tonight' || route.name === 'cook'
        ? 'tonight'
        : route.name === 'wishes'
          ? 'wishes'
          : route.name === 'journal'
            ? 'journal'
            : route.name === 'settings'
              ? 'settings'
              : 'menu'

    content = (
      <AppShell activeTab={activeTab} onNavigate={to => navigate(to)} cookMode={route.name === 'cook'}>
        <section className="page-section">
          <div className="paper-block">
            <h1 className="serif" style={{ margin: '0 0 6px', fontSize: 22 }}>
              {state.name}
            </h1>
            <p style={{ margin: 0, color: 'var(--ink-secondary)' }}>
              已连接至 {state.name}（当前身份：{state.me.name} · {state.me.role === 'chef' ? '主厨' : '品鉴官'}）
            </p>
          </div>
        </section>
      </AppShell>
    )
  }

  return (
    <>
      {content}
      <PhotoLightbox
        src={lightbox?.src ?? null}
        alt={lightbox?.alt ?? ''}
        onClose={closeLightbox}
      />
      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </>
  )
}

export function App() {
  return (
    <AppProvider>
      <AppContent />
    </AppProvider>
  )
}
