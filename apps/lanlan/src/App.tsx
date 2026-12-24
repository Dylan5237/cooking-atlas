import { Fragment, lazy, Suspense, useEffect, useRef } from 'react'
import { IonApp } from '@ionic/react'
import { LayoutGroup, LazyMotion, MotionConfig } from 'motion/react'
import { LanlanSeal } from './components/BrandMarks'
import { ToastHost } from './components/ToastHost'
import { useRouter } from './lib/router'
import { WelcomePage } from './pages/WelcomePage'
import { AppProvider, useApp } from './state/AppContext'

const loadDiningRoom = () => import('./DiningRoom')
const DiningRoom = lazy(loadDiningRoom)
// Keep animation code off the critical path on bandwidth-limited connections.
const loadMotionFeatures = async () => {
  await new Promise(resolve => window.setTimeout(resolve, 1800))
  return (await import('./lib/motionFeatures')).default
}

function LoadingScreen() {
  return (
    <main className="loading-screen lanlan-picnic">
      <div className="loading-screen-card">
        <LanlanSeal size={56} />
        <div className="loading-screen-copy">兰兰餐厅</div>
        <p className="loading-screen-sub" style={{ margin: 0 }}>
          正在打开今日餐牌…
        </p>
        <div className="loading-dot-bar" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      </div>
    </main>
  )
}

function BootErrorScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <main className="loading-screen lanlan-picnic">
      <div className="loading-screen-card">
        <LanlanSeal size={56} />
        <div className="loading-screen-copy">兰兰餐厅</div>
        <div className="notice notice-danger" style={{ width: '100%', textAlign: 'left' }}>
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

  // 先让登录状态返回，慢网下大文件会挤占这次请求。填写表单期间再预热餐牌。
  useEffect(() => {
    if (bootStatus !== 'unauthenticated' || prewarmedRef.current) return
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
    <IonApp className="lanlan-picnic">
      <MotionConfig reducedMotion="user">
        <LazyMotion features={loadMotionFeatures}>
          <LayoutGroup id="lanlan-picnic">
            <AppProvider>
              <AppContent />
            </AppProvider>
          </LayoutGroup>
        </LazyMotion>
      </MotionConfig>
    </IonApp>
  )
}
