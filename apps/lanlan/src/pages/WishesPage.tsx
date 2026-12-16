import { useMemo, useState } from 'react'
import { formatShortChinaDate } from '../lib/date'
import { getMemberName, isChef } from '../lib/domainView'
import { useApp } from '../state/AppContext'
import '../styles/dinner-flow.css'
import { Drawer } from '../components/Drawer'
import { DishFallbackCard } from '../components/DishFallbackCard'
import { PhotoFrame } from '../components/PhotoFrame'
import { ChevronRightIcon, PlusIcon, SparkleIcon } from '../components/Icons'

type Props = {
  onOpenDish: (dishId: string) => void
}

function normalizeDishName(raw: string): string {
  return raw.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '')
}

export function WishesPage({ onOpenDish }: Props) {
  const {
    state,
    executeCommand,
    isCommandBusy,
    setDishEditor,
    setPantryOpen,
    tray,
    toggleTrayDish,
    setOrderSheetOpen,
    pushToast,
  } = useApp()

  const [tab, setTab] = useState<'pending' | 'unlocked'>('pending')
  const [wishOpen, setWishOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)

  const pendingWishes = useMemo(() => {
    if (!state) return []
    return state.wishes
      .filter(w => !w.dishId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }, [state])

  const unlockedWishes = useMemo(() => {
    if (!state) return []
    return state.wishes
      .filter(w => Boolean(w.dishId))
      .sort((a, b) => (b.unlockedAt ?? b.createdAt).localeCompare(a.unlockedAt ?? a.createdAt))
  }, [state])

  const matchedMenuDishes = useMemo(() => {
    if (!state) return []
    const key = normalizeDishName(title)
    if (!key) return []
    return state.dishes.filter(d => !d.archived && normalizeDishName(d.title) === key)
  }, [state, title])

  if (!state) return null

  const chef = isChef(state)
  const wishBusy = isCommandBusy('wish:create')

  async function handleAddWish(e: React.FormEvent) {
    e.preventDefault()
    if (wishBusy) return
    setError(null)
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      setError('写下想吃的菜名就可以许愿啦')
      return
    }
    if (cleanTitle.length > 60) {
      setError('愿望菜名不能超过 60 个字')
      return
    }
    if (note.trim().length > 500) {
      setError('备注说明不能超过 500 个字')
      return
    }
    const res = await executeCommand(
      {
        type: 'wish',
        title: cleanTitle,
        ...(note.trim() ? { note: note.trim() } : {}),
      },
      {
        lockKey: 'wish:create',
        silentError: true,
        successText: `已把「${cleanTitle}」放进许愿池`,
      },
    )
    if (res.ok) {
      setTitle('')
      setNote('')
      setWishOpen(false)
      setTab('pending')
    } else {
      setError(res.error.message)
    }
  }

  return (
    <div>
      <header className="page-topbar">
        <div className="topbar-row">
          <h1 className="topbar-title">许愿与学会</h1>
          <div className="topbar-actions">
            <button
              type="button"
              className="btn btn-compact btn-secondary"
              onClick={() => setPantryOpen(true)}
            >
              家里食材({state.pantry.length})
            </button>
            <button
              type="button"
              className="btn btn-compact btn-primary"
              onClick={() => {
                setError(null)
                setWishOpen(true)
              }}
            >
              <PlusIcon size={15} />
              <span>许个愿</span>
            </button>
          </div>
        </div>
      </header>

      <div className="tab-underline-bar" role="tablist" aria-label="许愿状态">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'pending'}
          className={`tab-underline-item ${tab === 'pending' ? 'active' : ''}`}
          onClick={() => setTab('pending')}
        >
          <span>想吃清单</span>
          <span className="tab-count">{pendingWishes.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'unlocked'}
          className={`tab-underline-item ${tab === 'unlocked' ? 'active' : ''}`}
          onClick={() => setTab('unlocked')}
        >
          <span>已学会解锁</span>
          <span className="tab-count">{unlockedWishes.length}</span>
        </button>
      </div>

      <section className="page-section">
        {tab === 'pending' ? (
          pendingWishes.length === 0 ? (
            <div className="paper-block" style={{ padding: '30px 18px', textAlign: 'center' }}>
              <h2 className="serif" style={{ margin: '0 0 8px', fontSize: 19 }}>
                {unlockedWishes.length ? '之前许的愿都学会了' : '想吃清单还是空的'}
              </h2>
              <p style={{ margin: '0 0 16px', fontSize: 14, color: 'var(--ink-secondary)' }}>
                在外吃到惊艳的菜、或者忽然馋某个味道时，随时记在这里让主厨去学。
              </p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setWishOpen(true)}
              >
                <PlusIcon size={16} />
                <span>{unlockedWishes.length ? '再许一个愿' : '许第一个愿'}</span>
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {pendingWishes.map(wish => (
                <article key={wish.id} className="paper-block">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <h2 className="serif" style={{ margin: 0, fontSize: 19 }}>
                      {wish.title}
                    </h2>
                    <span className="tag tag-amber">待解锁</span>
                  </div>
                  <div className="tabular" style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginTop: 4 }}>
                    {getMemberName(state, wish.by)} 许愿于 {formatShortChinaDate(wish.createdAt)}
                  </div>
                  {wish.note && (
                    <p style={{ margin: '8px 0 0', fontSize: 14, color: 'var(--ink-primary)' }}>
                      {wish.note}
                    </p>
                  )}

                  {chef ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() =>
                          setDishEditor({
                            mode: 'create',
                            initialTab: 'ai',
                            wishId: wish.id,
                            prefillTitle: wish.title,
                            prefillNote: wish.note,
                          })
                        }
                      >
                        <SparkleIcon size={15} />
                        <span>AI 学习整理</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() =>
                          setDishEditor({
                            mode: 'create',
                            initialTab: 'manual',
                            wishId: wish.id,
                            prefillTitle: wish.title,
                            prefillNote: wish.note,
                          })
                        }
                      >
                        <span>学会了 · 上架解锁</span>
                      </button>
                    </div>
                  ) : (
                    <div style={{ marginTop: 10, fontSize: 12, color: 'var(--ink-tertiary)' }}>
                      等待主厨研究并写入自家菜单
                    </div>
                  )}
                </article>
              ))}
            </div>
          )
        ) : unlockedWishes.length === 0 ? (
          <div className="paper-block" style={{ padding: '26px 18px', textAlign: 'center' }}>
            <p style={{ margin: 0, color: 'var(--ink-secondary)' }}>
              还没有解锁过愿望，等主厨把想吃的菜学会上架后会留档在这里。
            </p>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {unlockedWishes.map(wish => {
              const dish = wish.dishId ? state.dishes.find(d => d.id === wish.dishId) : null
              return (
                <button
                  key={wish.id}
                  type="button"
                  onClick={() => wish.dishId && onOpenDish(wish.dishId)}
                  className="paper-block"
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <div style={{ width: 52, height: 52, flexShrink: 0 }}>
                    {dish?.photo ? (
                      <PhotoFrame photoId={dish.photo} alt={dish.title} size="thumb" ratio="1x1" />
                    ) : (
                      <DishFallbackCard
                        dish={
                          dish ?? {
                            title: wish.title,
                            category: '已解锁',
                            ingredients: [],
                            signature: false,
                          }
                        }
                        ratio="1x1"
                      />
                    )}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 16, fontWeight: 600 }}>
                        {dish?.title ?? wish.title}
                      </span>
                      <span className="tag tag-olive">已学会</span>
                    </div>
                    <div className="tabular" style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginTop: 3 }}>
                      {getMemberName(state, wish.by)}许愿 ·{' '}
                      {wish.unlockedAt ? `${formatShortChinaDate(wish.unlockedAt)} 解锁` : '已上架'}
                    </div>
                  </div>
                  <ChevronRightIcon size={17} style={{ color: 'var(--ink-tertiary)' }} />
                </button>
              )
            })}
          </div>
        )}
      </section>

      <Drawer
        open={wishOpen}
        onClose={() => setWishOpen(false)}
        busy={wishBusy}
        title="许个想吃的愿"
        subtitle="写下菜名就行，也可以附上做法来源或馋的理由"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={wishBusy}
              onClick={() => setWishOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={wishBusy}
              onClick={e => void handleAddWish(e)}
            >
              {wishBusy ? '提交中…' : '记进许愿池'}
            </button>
          </>
        }
      >
        <form onSubmit={handleAddWish}>
          <div className="field">
            <label className="field-label" htmlFor="wish-title-input">
              <span>想吃什么菜 *</span>
              <span className="field-hint tabular">{title.length}/60</span>
            </label>
            <input
              id="wish-title-input"
              className="input"
              type="text"
              maxLength={60}
              placeholder="例如：油焖春笋、泰式罗勒肉末"
              value={title}
              onChange={e => setTitle(e.target.value)}
            />
          </div>
          {matchedMenuDishes.length > 0 && (
            <div className="df-wish-match" role="status">
              <div className="df-wish-match-head">
                {matchedMenuDishes.length === 1 ? '菜单里已有这道菜' : '菜单里已有同名菜'}
              </div>
              <div className="df-wish-match-list">
                {matchedMenuDishes.map(dish => {
                  const inTray = tray.dishIds.includes(dish.id)
                  return (
                    <div key={dish.id} className="df-wish-match-item">
                      <div className="df-wish-match-dish">
                        <div className="df-wish-match-thumb">
                          {dish.photo ? (
                            <PhotoFrame photoId={dish.photo} alt={dish.title} size="thumb" ratio="1x1" />
                          ) : (
                            <DishFallbackCard dish={dish} ratio="1x1" />
                          )}
                        </div>
                        <div className="df-wish-match-info">
                          <div className="df-wish-match-title">{dish.title}</div>
                          <div className="df-wish-match-meta tabular">
                            {dish.category || '家常菜'}
                            {dish.minutes ? ` · 约 ${dish.minutes} 分钟` : ''}
                          </div>
                        </div>
                      </div>
                      <div className="df-wish-match-actions">
                        <button
                          type="button"
                          className="btn btn-compact btn-secondary"
                          onClick={() => {
                            setWishOpen(false)
                            onOpenDish(dish.id)
                          }}
                        >
                          去看菜
                        </button>
                        {inTray ? (
                          <button
                            type="button"
                            className="btn btn-compact btn-primary"
                            onClick={() => {
                              setWishOpen(false)
                              setOrderSheetOpen(true)
                            }}
                          >
                            已加点单 · 去递单
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-compact btn-secondary df-wish-order-btn"
                            onClick={() => {
                              if (tray.dishIds.length >= 30) {
                                pushToast({ kind: 'info', text: '本桌已选满 30 道菜，先去托盘删几道吧' })
                                return
                              }
                              toggleTrayDish(dish.id)
                              pushToast({ kind: 'success', text: `已将「${dish.title}」加入点单` })
                            }}
                          >
                            加入点单
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
              <div className="df-wish-match-foot">
                想吃新做法也可以继续填馋点，照常记进许愿池。
              </div>
            </div>
          )}
          <div className="field">
            <label className="field-label" htmlFor="wish-note-input">
              <span>馋点在哪里 / 参考线索</span>
              <span className="field-hint tabular">{note.length}/500</span>
            </label>
            <textarea
              id="wish-note-input"
              className="textarea"
              rows={3}
              maxLength={500}
              placeholder="例如：上周在巷口小馆吃到的，甜咸带一点点焦香…"
              value={note}
              onChange={e => setNote(e.target.value)}
            />
          </div>
          {error && (
            <div className="notice notice-danger">
              <span>{error}</span>
            </div>
          )}
        </form>
      </Drawer>
    </div>
  )
}
