import { Fragment, useEffect } from 'react'
import { AiRecommendDrawer } from './components/AiRecommendDrawer'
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
import { JournalPage } from './pages/JournalPage'
import { MenuPage } from './pages/MenuPage'
import { SettingsPage } from './pages/SettingsPage'
import { TonightPage } from './pages/TonightPage'
import { WelcomePage } from './pages/WelcomePage'
import { WishesPage } from './pages/WishesPage'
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
    aiRecommendOpen,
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
          onOpenTonight={to => navigate(to)}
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
    } else if (route.name === 'wishes') {
      pageNode = <WishesPage onOpenDish={id => navigate(`/menu/${encodeURIComponent(id)}`)} />
    } else if (route.name === 'journal') {
      pageNode = (
        <JournalPage
          key={route.query.get('dish') || 'all'}
          initialDishId={route.query.get('dish')}
          onClearDishFilter={() => navigate('/journal', { replace: true })}
          onOpenDish={id => navigate(`/menu/${encodeURIComponent(id)}`)}
          onOpenSettings={() => navigate('/settings')}
          onGoMenu={() => navigate('/menu')}
        />
      )
    } else if (route.name === 'settings') {
      pageNode = (
        <SettingsPage
          onBack={() => {
            if (window.history.length > 1) window.history.back()
            else navigate('/journal')
          }}
        />
      )
    }

    content = (
      <AppShell
        activeTab={activeTab}
        detailDishId={route.name === 'dish' ? route.id : undefined}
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
    <Fragment key={state?.me.id ?? 'guest'}>
      {content}
      <OrderSheet
        open={orderSheetOpen}
        onClose={() => setOrderSheetOpen(false)}
        onOrdered={() => navigate('/tonight')}
      />
      <AiRecommendDrawer
        open={aiRecommendOpen}
        onClose={() => setAiRecommendOpen(false)}
        onOrderReady={() => setOrderSheetOpen(true)}
      />
      {state && dishEditor && (
        <DishEditorDrawer
          target={dishEditor}
          onClose={() => setDishEditor(null)}
          onSaved={(dishId, isCreate) => {
            if (isCreate && dishId) navigate(`/menu/${encodeURIComponent(dishId)}`)
          }}
        />
      )}
      <PantryModal open={pantryOpen} onClose={() => setPantryOpen(false)} />
      <MemoryEditorDrawer target={memoryDrawer} onClose={() => setMemoryDrawer(null)} />
      <PhotoLightbox
        src={lightbox?.src ?? null}
        alt={lightbox?.alt ?? ''}
        onClose={closeLightbox}
      />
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
