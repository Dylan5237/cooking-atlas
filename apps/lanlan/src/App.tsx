import { useEffect } from 'react'
import { AppShell, type ActiveTab } from './components/AppShell'
import { DishEditorDrawer } from './components/DishEditorDrawer'
import { MemoryEditorDrawer } from './components/MemoryEditorDrawer'
import { OrderSheet } from './components/OrderSheet'
import { DesktopOrderAside, MobileOrderTray } from './components/OrderTrayBar'
import { PantryModal } from './components/PantryModal'
import { PhotoLightbox } from './components/PhotoLightbox'
import { ToastHost } from './components/ToastHost'
import { useRouter } from './lib/router'
import { CookModePage } from './pages/CookModePage'
import { DishDetailPage } from './pages/DishDetailPage'
import { MenuPage } from './pages/MenuPage'
import { TonightPage } from './pages/TonightPage'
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
    orderSheetOpen,
    setOrderSheetOpen,
    setAiRecommendOpen,
    pantryOpen,
    setPantryOpen,
    dishEditor,
    setDishEditor,
    memoryDrawer,
    setMemoryDrawer,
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

    const showTray = route.name === 'menu' || route.name === 'dish'

    let pageNode = null
    if (route.name === 'dish') {
      pageNode = (
        <DishDetailPage
          dishId={route.id}
          onBack={() => navigate('/menu')}
          onOpenJournalForDish={dishId => navigate(`/journal?dish=${encodeURIComponent(dishId)}`)}
          onOpenTonight={() => setOrderSheetOpen(true)}
        />
      )
    } else if (route.name === 'menu') {
      pageNode = (
        <MenuPage
          initialSegment={route.query.get('tab')}
          initialQuery={route.query.get('q')}
          onOpenDish={id => navigate(`/menu/${encodeURIComponent(id)}`)}
          onOpenSettings={() => navigate('/settings')}
          onOpenWishes={() => navigate('/wishes')}
        />
      )
    } else if (route.name === 'cook') {
      pageNode = (
        <CookModePage
          mealId={route.mealId}
          onBack={() => navigate('/tonight')}
          onCompleted={() => navigate('/tonight')}
        />
      )
    } else if (route.name === 'tonight') {
      pageNode = (
        <TonightPage
          onGoMenu={() => navigate('/menu')}
          onOpenDish={id => navigate(`/menu/${encodeURIComponent(id)}`)}
          onOpenCook={mealId => navigate(`/tonight/cook/${encodeURIComponent(mealId)}`)}
        />
      )
    } else {
      pageNode = (
        <section className="page-section">
          <div className="paper-block">
            <h1 className="serif" style={{ margin: '0 0 8px', fontSize: 20 }}>
              {route.name === 'wishes'
                ? '许愿池'
                : route.name === 'journal'
                  ? '餐厅日记'
                  : '小馆设置'}
            </h1>
            <p style={{ margin: '0 0 12px', color: 'var(--ink-secondary)' }}>
              正在建设本模块，先回菜单或今晚查看。
            </p>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => navigate('/menu')}>
              回到菜单
            </button>
          </div>
        </section>
      )
    }

    content = (
      <AppShell
        activeTab={activeTab}
        onNavigate={to => navigate(to)}
        cookMode={route.name === 'cook'}
        hideAside={route.name === 'cook'}
        asideContent={
          <DesktopOrderAside
            onOpenOrderSheet={() => setOrderSheetOpen(true)}
            onOpenAiRecommend={() => setAiRecommendOpen(true)}
            onNavigateDish={id => navigate(`/menu/${encodeURIComponent(id)}`)}
            onNavigateTonight={() => navigate('/tonight')}
          />
        }
        floatingTray={
          showTray ? (
            <MobileOrderTray onOpenOrderSheet={() => setOrderSheetOpen(true)} />
          ) : undefined
        }
      >
        {pageNode}
      </AppShell>
    )
  }

  return (
    <>
      {content}
      <OrderSheet
        open={orderSheetOpen}
        onClose={() => setOrderSheetOpen(false)}
        onOrdered={() => navigate('/tonight')}
      />
      <DishEditorDrawer
        target={dishEditor}
        onClose={() => setDishEditor(null)}
        onSaved={(dishId, isCreate) => {
          if (isCreate && dishId) navigate(`/menu/${encodeURIComponent(dishId)}`)
        }}
      />
      <PantryModal open={pantryOpen} onClose={() => setPantryOpen(false)} />
      <MemoryEditorDrawer target={memoryDrawer} onClose={() => setMemoryDrawer(null)} />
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
