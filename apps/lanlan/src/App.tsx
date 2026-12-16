import { Fragment, lazy, Suspense, useEffect, useRef } from 'react'
import { ToastHost } from './components/ToastHost'
import { useRouter } from './lib/router'
import { WelcomePage } from './pages/WelcomePage'
import { AppProvider, useApp } from './state/AppContext'

const loadDiningRoom = () => import('./DiningRoom')
const DiningRoom = lazy(loadDiningRoom)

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
  const { bootStatus, bootError, state, reloadAll, setNavigator, toasts, dismissToast } = useApp()
  const { route, navigate } = useRouter()
  const prewarmedRef = useRef(false)

  useEffect(() => {
    setNavigator(to => navigate(to))
  }, [navigate, setNavigator])

  // 首轮读取 state 期间并行预热登录后模块；失败静默，真正进入时由 RenderBoundary 兜底
  useEffect(() => {
    if (bootStatus !== 'loading' || prewarmedRef.current) return
    prewarmedRef.current = true
    void loadDiningRoom().catch(() => {})
  }, [bootStatus])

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
    content = (
      <Suspense fallback={<LoadingScreen />}>
        <DiningRoom route={route} navigate={navigate} />
      </Suspense>
    )
  }

  return (
    <Fragment key={state?.me.id ?? 'guest'}>
      {content}
      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </Fragment>
  )
}

export function App() {
  return (
    <AppProvider>
      <AppContent />
    </AppProvider>
  )
}
