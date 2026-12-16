import { AiRecommendDrawer } from './components/AiRecommendDrawer'
import { AppShell, type ActiveTab } from './components/AppShell'
import { DishEditorDrawer } from './components/DishEditorDrawer'
import { MemoryEditorDrawer } from './components/MemoryEditorDrawer'
import { OrderSheet } from './components/OrderSheet'
import { DesktopOrderAside, MobileOrderTray } from './components/OrderTrayBar'
import { PantryModal } from './components/PantryModal'
import { PhotoLightbox } from './components/PhotoLightbox'
import { ToastHost } from './components/ToastHost'
import type { RouteMatch } from './lib/router'
import { CookModePage } from './pages/CookModePage'
import { DishDetailPage } from './pages/DishDetailPage'
import { JournalPage } from './pages/JournalPage'
import { MenuPage } from './pages/MenuPage'
import { SettingsPage } from './pages/SettingsPage'
import { TonightPage } from './pages/TonightPage'
import { WishesPage } from './pages/WishesPage'
import { useApp } from './state/AppContext'

type Props = {
  route: RouteMatch
  navigate: (to: string, options?: { replace?: boolean }) => void
}

export default function DiningRoom({ route, navigate }: Props) {
  const {
    state,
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
  } = useApp()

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

  return (
    <>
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
    </>
  )
}
