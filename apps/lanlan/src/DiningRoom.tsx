import { ThumbnailContext } from './components/PhotoFrame'
import { useMemo, lazy, Suspense, useEffect } from 'react'
import { AppShell, type ActiveTab } from './components/AppShell'
import { DesktopOrderAside, MobileOrderTray } from './components/OrderTrayBar'
import type { RouteMatch } from './lib/router'
import { MenuPage } from './pages/MenuPage'
import { sessionIdentityKey, useApp } from './state/AppContext'
import { ThumbnailOwner } from './lib/useThumbnail'
import { FeedbackButton } from './components/FeedbackButton'

const ShoppingPage = lazy(() => import('./pages/ShoppingPage'))
const CookModePage = lazy(() =>
  import('./pages/CookModePage').then(mod => ({ default: mod.CookModePage })),
)
const DishDetailPage = lazy(() =>
  import('./pages/DishDetailPage').then(mod => ({ default: mod.DishDetailPage })),
)
const JournalPage = lazy(() =>
  import('./pages/JournalPage').then(mod => ({ default: mod.JournalPage })),
)
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then(mod => ({ default: mod.SettingsPage })),
)
const TonightPage = lazy(() =>
  import('./pages/TonightPage').then(mod => ({ default: mod.TonightPage })),
)
const WishesPage = lazy(() =>
  import('./pages/WishesPage').then(mod => ({ default: mod.WishesPage })),
)

const AiRecommendDrawer = lazy(() =>
  import('./components/AiRecommendDrawer').then(mod => ({ default: mod.AiRecommendDrawer })),
)
const DishEditorDrawer = lazy(() =>
  import('./components/DishEditorDrawer').then(mod => ({ default: mod.DishEditorDrawer })),
)
const MemoryEditorDrawer = lazy(() =>
  import('./components/MemoryEditorDrawer').then(mod => ({ default: mod.MemoryEditorDrawer })),
)
const OrderSheet = lazy(() =>
  import('./components/OrderSheet').then(mod => ({ default: mod.OrderSheet })),
)
const PantryModal = lazy(() =>
  import('./components/PantryModal').then(mod => ({ default: mod.PantryModal })),
)
const PhotoLightbox = lazy(() =>
  import('./components/PhotoLightbox').then(mod => ({ default: mod.PhotoLightbox })),
)

type Props = {
  route: RouteMatch
  navigate: (to: string, options?: { replace?: boolean }) => void
}

export default function DiningRoom({ route, navigate }: Props) {
  const {
    state,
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
  } = useApp()

  useEffect(() => {
    if (!state || route.name !== 'menu') return
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
    if (connection?.saveData || connection?.effectiveType?.includes('2g')) return
    const timer = window.setTimeout(() => {
      if (document.hidden || !navigator.onLine) return
      void import('./pages/DishDetailPage').catch(() => {})
      void import('./components/OrderSheet').catch(() => {})
    }, 1800)
    return () => window.clearTimeout(timer)
  }, [route.name, state?.me.id])

  const drawerFallback = (
    <div role="status" style={{ position: 'fixed', inset: 0, zIndex: 9999, display: 'grid', placeItems: 'center', background: 'rgba(0,0,0,.15)' }}>
      <span className="paper-block" style={{ padding: '12px 20px' }}>正在打开…</span>
    </div>
  )

  const owner = state ? sessionIdentityKey(state) : null
  const thumbnails = useMemo(() => new Map<string, HTMLCanvasElement>(), [owner])
  const activeTab: ActiveTab =
    route.name === 'tonight' || route.name === 'cook'
      ? 'tonight'
      : route.name === 'shopping'
        ? 'shopping'
        : route.name === 'wishes'
          ? 'wishes'
          : route.name === 'journal'
            ? 'journal'
            : route.name === 'settings'
              ? 'settings'
              : 'menu'

  const showTray = route.name === 'menu' || route.name === 'dish'
  const pageFallback = (
    <div className="paper-block" style={{ margin: 16 }}>
      加载中…
    </div>
  )

  let pageNode = null
  if (route.name === 'dish') {
    pageNode = (
      <Suspense fallback={pageFallback}>
        <DishDetailPage
          dishId={route.id}
          onBack={() => navigate('/menu')}
          onOpenJournalForDish={dishId => navigate(`/journal?dish=${encodeURIComponent(dishId)}`)}
          onOpenTonight={() => setOrderSheetOpen(true)}
        />
      </Suspense>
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
      <Suspense fallback={pageFallback}>
        <CookModePage
          mealId={route.mealId}
          onBack={() => navigate('/tonight')}
          onCompleted={() => navigate('/tonight')}
        />
      </Suspense>
    )
  } else if (route.name === 'shopping') {
    pageNode = (
      <Suspense fallback={<div className="card">正在打开采购清单…</div>}>
        <ShoppingPage
          initialMealId={route.query.get('meal')}
          onGoMenu={() => navigate('/menu')}
          onOpenTonight={mealId =>
            navigate(mealId ? `/tonight?meal=${encodeURIComponent(mealId)}` : '/tonight')
          }
        />
      </Suspense>
    )
  } else if (route.name === 'tonight') {
    pageNode = (
      <Suspense fallback={pageFallback}>
        <TonightPage
          onGoMenu={() => navigate('/menu')}
          onOpenDish={id => navigate(`/menu/${encodeURIComponent(id)}`)}
          onOpenCook={mealId => navigate(`/tonight/cook/${encodeURIComponent(mealId)}`)}
          onOpenShopping={mealId =>
            navigate(mealId ? `/shopping?meal=${encodeURIComponent(mealId)}` : '/shopping')
          }
        />
      </Suspense>
    )
  } else if (route.name === 'wishes') {
    pageNode = (
      <Suspense fallback={pageFallback}>
        <WishesPage onOpenDish={id => navigate(`/menu/${encodeURIComponent(id)}`)} />
      </Suspense>
    )
  } else if (route.name === 'journal') {
    pageNode = (
      <Suspense fallback={pageFallback}>
        <JournalPage
          key={route.query.get('dish') || 'all'}
          initialDishId={route.query.get('dish')}
          onClearDishFilter={() => navigate('/journal', { replace: true })}
          onOpenDish={id => navigate(`/menu/${encodeURIComponent(id)}`)}
          onOpenSettings={() => navigate('/settings')}
          onGoMenu={() => navigate('/menu')}
        />
      </Suspense>
    )
  } else if (route.name === 'settings') {
    pageNode = (
      <Suspense fallback={pageFallback}>
        <SettingsPage
          onBack={() => {
            if (window.history.length > 1) window.history.back()
            else navigate('/journal')
          }}
        />
      </Suspense>
    )
  }

  return (
    <ThumbnailOwner.Provider value={owner}>
    <ThumbnailContext.Provider value={thumbnails}>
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
      {orderSheetOpen && (
        <Suspense fallback={drawerFallback}>
          <OrderSheet
            open={orderSheetOpen}
            onClose={() => setOrderSheetOpen(false)}
            onOrdered={() => navigate('/tonight')}
          />
        </Suspense>
      )}
      {aiRecommendOpen && (
        <Suspense fallback={drawerFallback}>
          <AiRecommendDrawer
            open={aiRecommendOpen}
            onClose={() => setAiRecommendOpen(false)}
            onOrderReady={() => setOrderSheetOpen(true)}
          />
        </Suspense>
      )}
      {state && dishEditor && (
        <Suspense fallback={drawerFallback}>
          <DishEditorDrawer
            target={dishEditor}
            onClose={() => setDishEditor(null)}
            onSaved={(dishId, isCreate) => {
              if (isCreate && dishId) navigate(`/menu/${encodeURIComponent(dishId)}`)
            }}
          />
        </Suspense>
      )}
      {pantryOpen && (
        <Suspense fallback={drawerFallback}>
          <PantryModal open={pantryOpen} onClose={() => setPantryOpen(false)} />
        </Suspense>
      )}
      {memoryDrawer && (
        <Suspense fallback={drawerFallback}>
          <MemoryEditorDrawer target={memoryDrawer} onClose={() => setMemoryDrawer(null)} />
        </Suspense>
      )}
      {lightbox && (
        <Suspense fallback={drawerFallback}>
          <PhotoLightbox
            src={lightbox.src}
            alt={lightbox.alt}
            onClose={closeLightbox}
          />
        </Suspense>
      )}
      <FeedbackButton route={route} />
    </ThumbnailContext.Provider>
    </ThumbnailOwner.Provider>
  )
}
