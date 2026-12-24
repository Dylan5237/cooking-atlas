import { useEffect, useMemo, useRef, useState } from 'react'
import stickerPotUrl from '../assets/picnic/sticker-pot.webp'
import { useEdgeSwipeBack } from '../lib/ionicGestures'
import { CompleteMealDialog } from '../components/CompleteMealDialog'
import { PicnicButton } from '../components/PicnicUI'
import type { Ingredient } from '../../contract'
import { chinaDateOffset, chinaToday, formatShortYmd, formatMealDaySlot, formatMealFullLabel } from '../lib/date'
import {
  formatIngredientAmount,
  isChef,
  parseStepMinutes,
  pickDefaultTonightMealId,
} from '../lib/domainView'
import {
  decideScopedDraftWrite,
  emptyDraftWriteGuard,
  readScopedJson,
  removeScopedKey,
  scopedStorageKey,
  storageIdentityOf,
  writeScopedJson,
  type DraftWriteGuard,
} from '../lib/storage'
import { useApp } from '../state/AppContext'
import '../styles/dinner-flow.css'
import { DishFallbackCard } from '../components/DishFallbackCard'
import { PhotoFrame } from '../components/PhotoFrame'
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  FlameIcon,
} from '../components/Icons'

type Props = {
  mealId?: string
  onBack: () => void
  onCompleted: () => void
}

type CookProgress = {
  doneSteps: Record<string, number[]>
  doneIngredients: Record<string, number[]>
  doneDishes: string[]
}

function emptyCookProgress(): CookProgress {
  return { doneSteps: {}, doneIngredients: {}, doneDishes: [] }
}

function normalizeIndexRecord(raw: unknown): Record<string, number[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, number[]> = {}
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(val)) continue
    const indices = [
      ...new Set(
        val.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0),
      ),
    ]
    if (indices.length > 0) out[key] = indices
  }
  return out
}

function normalizeCookProgress(raw: unknown): CookProgress {
  if (!raw || typeof raw !== 'object') return emptyCookProgress()
  const obj = raw as Record<string, unknown>
  const doneSteps = normalizeIndexRecord(obj.doneSteps)
  const doneIngredients = normalizeIndexRecord(obj.doneIngredients)
  const doneDishes = Array.isArray(obj.doneDishes)
    ? [...new Set(obj.doneDishes.filter((v): v is string => typeof v === 'string'))]
    : []
  return { doneSteps, doneIngredients, doneDishes }
}

const UNSPECIFIED_UNITS = new Set(['', '待补充', '待定', '未知'])

export function formatCookPrepDisplay(
  item: Ingredient,
  baseServings: number,
): { amountText: string; noteText: string | null } {
  const note = (item.note ?? '').trim()
  const unit = (item.unit ?? '').trim()

  if (item.quantity !== null) {
    return {
      amountText: formatIngredientAmount(item, baseServings, 2),
      noteText: note || null,
    }
  }

  if (UNSPECIFIED_UNITS.has(unit) && note) {
    return {
      amountText: note,
      noteText: null,
    }
  }

  const amountText = formatIngredientAmount(item, baseServings, 2)
  return {
    amountText,
    noteText: note && note !== amountText ? note : null,
  }
}

export function CookModePage({ mealId, onBack, onCompleted }: Props) {
  const { state, dishStats, executeCommand, isCommandBusy, pushToast } = useApp()

  const meal = useMemo(() => {
    if (!state) return null
    if (mealId) {
      return state.meals.find(m => m.id === mealId) ?? null
    }
    const fallbackId = pickDefaultTonightMealId(state.meals)
    return fallbackId ? state.meals.find(m => m.id === fallbackId) ?? null : null
  }, [state, mealId])

  const mealDishes = useMemo(() => {
    if (!state || !meal) return []
    const ids = meal.dishIds.length > 0 ? meal.dishIds : meal.snapshots.map(s => s.id)
    const preferSnapshot = meal.status === 'confirmed' || meal.status === 'completed'
    return ids.map(id => {
      const live = state.dishes.find(d => d.id === id)
      const snap = meal.snapshots.find(s => s.id === id)
      if (preferSnapshot && snap) {
        const cook = snap.cook
        return {
          id,
          title: snap.title.trim() ? snap.title : (live?.title ?? '菜品'),
          photo: snap.photo !== undefined ? snap.photo : (live?.photo ?? null),
          dish: cook
            ? {
                ...live,
                category: live?.category ?? '',
                servings: cook.servings,
                minutes: cook.minutes,
                ingredients: cook.ingredients,
                steps: cook.steps,
              }
            : (live ?? null),
        }
      }
      return {
        id,
        title: live?.title ?? snap?.title ?? '菜品',
        photo: live?.photo ?? snap?.photo ?? null,
        dish: live ?? null,
      }
    })
  }, [state, meal])

  const identityRestaurantId = state?.id ?? null
  const identityMemberId = state?.me.id ?? null
  const activeMealId = meal?.id ?? null

  const progressGuardRef = useRef<DraftWriteGuard>(emptyDraftWriteGuard())
  const [progress, setProgress] = useState<CookProgress>(emptyCookProgress)
  const [activeIndex, setActiveIndex] = useState(0)
  const [wakeStatus, setWakeStatus] = useState<'active' | 'unsupported' | 'idle'>('idle')
  const [timerLeftSec, setTimerLeftSec] = useState<number | null>(null)
  const [timerRunning, setTimerRunning] = useState(false)
  const [timerFinished, setTimerFinished] = useState(false)
  const [completeConfirmOpen, setCompleteConfirmOpen] = useState(false)
  const pageRef = useRef<HTMLDivElement>(null)

  // 按当前餐厅 + 成员 + 餐单读取进度，并在水合/切换期间阻止旧渲染帧脏写
  useEffect(() => {
    if (!identityRestaurantId || !identityMemberId || !activeMealId) {
      progressGuardRef.current = emptyDraftWriteGuard()
      setProgress(emptyCookProgress())
      setActiveIndex(0)
      return
    }
    const identity = { restaurantId: identityRestaurantId, memberId: identityMemberId }
    const suffix = `cook:${encodeURIComponent(activeMealId)}`
    const key = scopedStorageKey(identity, suffix)
    const loaded = normalizeCookProgress(readScopedJson<unknown>(identity, suffix, null))
    const serialized = JSON.stringify(loaded)
    progressGuardRef.current = {
      loadedKey: key,
      loadedSerialized: serialized,
      pendingKey: key,
      pendingSerialized: serialized,
    }
    setProgress(loaded)
    setActiveIndex(0)
  }, [identityRestaurantId, identityMemberId, activeMealId])

  useEffect(() => {
    if (!identityRestaurantId || !identityMemberId || !activeMealId) return
    const identity = { restaurantId: identityRestaurantId, memberId: identityMemberId }
    const suffix = `cook:${encodeURIComponent(activeMealId)}`
    const key = scopedStorageKey(identity, suffix)
    const serialized = JSON.stringify(progress)
    const decision = decideScopedDraftWrite(progressGuardRef.current, key, serialized)
    progressGuardRef.current = decision.guard
    if (decision.write) {
      writeScopedJson(identity, suffix, progress)
    }
  }, [identityRestaurantId, identityMemberId, activeMealId, progress])

  // 请求屏幕常亮（不支持时给出温和提示）
  useEffect(() => {
    let released = false
    let sentinel: { release: () => Promise<void> } | null = null

    async function requestWake() {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> }
      }
      if (!nav.wakeLock) {
        setWakeStatus('unsupported')
        return
      }
      try {
        sentinel = await nav.wakeLock.request('screen')
        if (!released) setWakeStatus('active')
      } catch {
        setWakeStatus('unsupported')
      }
    }

    void requestWake()
    const onVis = () => {
      if (document.visibilityState === 'visible') void requestWake()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      released = true
      document.removeEventListener('visibilitychange', onVis)
      if (sentinel) void sentinel.release().catch(() => {})
    }
  }, [])

  // 轻计时器
  useEffect(() => {
    if (!timerRunning || timerLeftSec === null) return
    const timer = window.setInterval(() => {
      setTimerLeftSec(prev => {
        if (prev === null || prev <= 1) {
          setTimerRunning(false)
          setTimerFinished(true)
          pushToast({ kind: 'success', text: '厨房倒计时到点啦，注意看火' }, 5000)
          return 0
        }
        return prev - 1
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [timerRunning, timerLeftSec !== null, pushToast])

  if (!state) return null

  if (!meal || mealDishes.length === 0) {
    return (
      <section className="page-section">
        <PicnicButton variant="ghost" onClick={onBack}>
          <ChevronLeftIcon size={18} />
          <span>返回餐桌</span>
        </PicnicButton>
        <div className="paper-block" style={{ marginTop: 12, textAlign: 'center', padding: 28 }}>
          <p style={{ margin: '0 0 14px', color: 'var(--ink-secondary)' }}>当前没有已确认待做饭的餐单</p>
          <PicnicButton variant="primary" onClick={onBack}>
            回到共享餐桌
          </PicnicButton>
        </div>
      </section>
    )
  }

  const chef = isChef(state)
  const today = chinaToday()
  const tomorrow = chinaDateOffset(1)
  const yesterday = chinaDateOffset(-1)
  const mealDaySlot = formatMealDaySlot(meal, today, tomorrow, yesterday)
  const mealFullLabel = formatMealFullLabel(meal)
  const isFutureMeal = meal.date > today
  const clampedIndex = Math.min(activeIndex, mealDishes.length - 1)
  const current = mealDishes[clampedIndex]
  const dish = current.dish
  const stats = dishStats.get(current.id)
  const doneSet = new Set(progress.doneSteps[current.id] ?? [])
  const doneIngSet = new Set(progress.doneIngredients[current.id] ?? [])
  const isDishDone = progress.doneDishes.includes(current.id)
  const isLastDish = clampedIndex >= mealDishes.length - 1
  const allDishesDone = mealDishes.every(d => progress.doneDishes.includes(d.id))
  const completeBusy = isCommandBusy(`complete:${meal.id}`)

  function toggleStep(idx: number) {
    setProgress(prev => {
      const list = prev.doneSteps[current.id] ?? []
      const exists = list.includes(idx)
      return {
        ...prev,
        doneSteps: {
          ...prev.doneSteps,
          [current.id]: exists ? list.filter(i => i !== idx) : [...list, idx],
        },
      }
    })
  }

  function toggleIngredient(idx: number) {
    setProgress(prev => {
      const list = prev.doneIngredients[current.id] ?? []
      const exists = list.includes(idx)
      return {
        ...prev,
        doneIngredients: {
          ...prev.doneIngredients,
          [current.id]: exists ? list.filter(i => i !== idx) : [...list, idx],
        },
      }
    })
  }

  function toggleDishDone() {
    setProgress(prev => {
      const exists = prev.doneDishes.includes(current.id)
      const nextDone = exists
        ? prev.doneDishes.filter(id => id !== current.id)
        : [...prev.doneDishes, current.id]
      return { ...prev, doneDishes: nextDone }
    })
    if (!isDishDone && !isLastDish) {
      setActiveIndex(idx => Math.min(mealDishes.length - 1, idx + 1))
    }
  }

  function startTimerMinutes(mins: number) {
    setTimerFinished(false)
    setTimerLeftSec(mins * 60)
    setTimerRunning(true)
  }

  async function handleCompleteMeal() {
    if (!meal || !state) return
    const actionToday = chinaToday()
    const label = formatMealDaySlot(meal, actionToday, chinaDateOffset(1), chinaDateOffset(-1))
    const early = meal.date > actionToday
    const identity = storageIdentityOf(state)
    const suffix = `cook:${encodeURIComponent(meal.id)}`
    const res = await executeCommand(
      { type: 'complete', id: meal.id, version: meal.version },
      {
        lockKey: `complete:${meal.id}`,
        successText: early
          ? `已将原计划${label}提前到今天开饭，按今天记入餐厅日记并保留原计划日期`
          : `开饭啦！${label}已记入餐厅日记`,
      },
    )
    if (res.ok) {
      progressGuardRef.current = emptyDraftWriteGuard()
      removeScopedKey(identity, suffix)
      setCompleteConfirmOpen(false)
      onCompleted()
    }
  }

  const timerDisplay =
    timerLeftSec !== null
      ? `${String(Math.floor(timerLeftSec / 60)).padStart(2, '0')}:${String(timerLeftSec % 60).padStart(2, '0')}`
      : null

  useEdgeSwipeBack(pageRef, true, onBack)

  return (
    <div ref={pageRef}>
      <header className="page-topbar">
        <div className="topbar-row">
          <PicnicButton variant="ghost" style={{ paddingLeft: 2 }} onClick={onBack}>
            <ChevronLeftIcon size={18} />
            <span>餐桌</span>
          </PicnicButton>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="tabular" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
              {wakeStatus === 'active'
                ? '屏幕常亮中'
                : wakeStatus === 'unsupported'
                  ? '如息屏请点亮'
                  : '做饭模式'}
            </span>
            {chef && meal.status === 'confirmed' && (
              <PicnicButton
                variant="olive"
                size="sm"
                disabled={completeBusy}
                onClick={() => setCompleteConfirmOpen(true)}
              >
                <FlameIcon size={15} />
                <span>上菜开饭</span>
              </PicnicButton>
            )}
          </div>
        </div>

        {/* 多菜横切标签 */}
        <div className="cat-strip" style={{ paddingLeft: 0, paddingBottom: 2, marginTop: 6 }}>
          {mealDishes.map((item, idx) => {
            const active = idx === clampedIndex
            const finished = progress.doneDishes.includes(item.id)
            return (
              <button
                key={item.id}
                type="button"
                className={`cat-chip ${active ? 'active' : ''}`}
                style={{
                  border: '1px solid var(--line-hairline)',
                  opacity: finished && !active ? 0.62 : 1,
                }}
                onClick={() => setActiveIndex(idx)}
              >
                {finished && <CheckIcon size={13} style={{ marginRight: 4, color: 'var(--olive)' }} />}
                <span>{item.title}</span>
              </button>
            )
          })}
        </div>
      </header>

      <section className="page-section" style={{ paddingBottom: 24 }}>
        <div className="df-cook-meal-meta tabular">
          {mealFullLabel}
          {isFutureMeal ? ' · 提前计划' : ''}
        </div>
        <div className="df-cook-head">
          <div className="df-cook-head-dish">
            <div className="df-dish-thumb-sm" style={{ width: 52, height: 52 }}>
              {current.photo ? (
                <PhotoFrame photoId={current.photo} alt={current.title} size="thumb" ratio="1x1" />
              ) : (
                <DishFallbackCard
                  dish={{
                    title: current.title,
                    category: dish?.category ?? '菜品',
                    ingredients: dish?.ingredients ?? [],
                    signature: false,
                  }}
                  ratio="1x1"
                />
              )}
            </div>
            <div style={{ minWidth: 0 }}>
              <h1 className="df-cook-title">{current.title}</h1>
              <div className="df-cook-sub tabular">
                {dish?.minutes ? `约 ${dish.minutes} 分钟` : '家常做法'}
                {stats && stats.cookedCount > 0 ? ` · 此前做过 ${stats.cookedCount} 次` : ' · 第一次上灶'}
              </div>
            </div>
          </div>
          <img
            src={stickerPotUrl}
            alt=""
            aria-hidden="true"
            className="ll-corner-prop"
            style={{ width: 34, height: 34 }}
          />
        </div>

        {/* 轻计时器条 */}
        <div className="paper-block df-cook-timer">
          <div className="df-cook-timer-clock">
            <ClockIcon size={18} />
            <span>{timerDisplay ?? '00:00'}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {[3, 5, 10, 15].map(m => (
              <PicnicButton
                key={m}
                variant="subtle"
                size="sm"
                className="tabular"
                onClick={() => startTimerMinutes(m)}
              >
                {m}分
              </PicnicButton>
            ))}
            {timerLeftSec !== null && timerLeftSec > 0 && (
              <PicnicButton
                size="sm"
                onClick={() => setTimerRunning(r => !r)}
              >
                {timerRunning ? '暂停' : '继续'}
              </PicnicButton>
            )}
            {timerLeftSec !== null && (
              <PicnicButton
                variant="ghost"
                size="sm"
                onClick={() => {
                  setTimerRunning(false)
                  setTimerFinished(false)
                  setTimerLeftSec(null)
                }}
              >
                复位
              </PicnicButton>
            )}
          </div>

          {timerFinished && (
            <div className="df-cook-timer-done" role="status">
              <span>倒计时到了，注意看火！</span>
              <PicnicButton
                size="sm"
                onClick={() => {
                  setTimerFinished(false)
                  setTimerLeftSec(null)
                }}
              >
                知道了
              </PicnicButton>
            </div>
          )}
        </div>

        {/* 点餐备注与上次随记（细竖线纸面引用，不套娃） */}
        {(meal.note || stats?.latestChefNote) && (
          <div className="df-stack-sm" style={{ marginTop: 14 }}>
            {meal.note && (
              <div className="df-quote df-quote-olive">
                <div className="df-quote-label">这顿点餐备注</div>
                <div className="df-quote-text">{meal.note}</div>
              </div>
            )}
            {stats?.latestChefNote && (
              <div className="df-quote df-quote-accent">
                <div className="df-quote-label">上次做完随手记</div>
                <div className="df-quote-text">{stats.latestChefNote}</div>
              </div>
            )}
          </div>
        )}

        {/* 2人份备料清单（轻点划掉已备好食材） */}
        <div className="paper-block" style={{ marginTop: 14, padding: 14 }}>
          <div className="section-heading" style={{ marginBottom: 8 }}>
            本餐备料（按 2 人份 · 点一下划掉备好的）
          </div>
          {!dish || dish.ingredients.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--ink-tertiary)' }}>
              这道菜暂未录入具体用料
            </div>
          ) : (
            <div className="df-cook-prep-grid">
              {dish.ingredients.map((item, idx) => {
                const prepped = doneIngSet.has(idx)
                const { amountText, noteText } = formatCookPrepDisplay(item, dish.servings)
                return (
                  <button
                    key={`${item.name}-${idx}`}
                    type="button"
                    aria-pressed={prepped}
                    className={`df-cook-prep-item ${prepped ? 'done' : ''}`}
                    onClick={() => toggleIngredient(idx)}
                  >
                    <span className="df-cook-prep-main">
                      <span>{item.name}</span>
                      {noteText && <span className="df-cook-prep-note">{noteText}</span>}
                    </span>
                    <span className="df-cook-prep-amount tabular">{amountText}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* 17px/1.75 大字步骤 */}
        <div style={{ marginTop: 16 }}>
          <div className="section-heading">制作步骤（点击每一步划掉）</div>
          {!dish || dish.steps.length === 0 ? (
            <div className="df-inline-banner">
              <span>暂未录入分步做法，按平时手感稳稳下锅就好。</span>
            </div>
          ) : (
            <div className="paper-block" style={{ padding: 0 }}>
              {dish.steps.map((step, idx) => {
                const done = doneSet.has(idx)
                const mins = parseStepMinutes(step)
                return (
                  <div
                    key={idx}
                    className={`cook-step-item ${done ? 'done' : ''}`}
                    onClick={() => toggleStep(idx)}
                  >
                    <span className="cook-step-num">{String(idx + 1).padStart(2, '0')}</span>
                    <div style={{ flex: 1 }}>
                      <div className="cook-step-text">{step}</div>
                      {mins && (
                        <PicnicButton
                          size="sm"
                          style={{ marginTop: 6 }}
                          onClick={e => {
                            e.stopPropagation()
                            startTimerMinutes(mins)
                          }}
                        >
                          <ClockIcon size={14} />
                          <span>定时 {mins} 分钟</span>
                        </PicnicButton>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </section>

      {/* 吸底单手切菜与出锅栏 */}
      <div className="df-cook-bar">
        <div className="df-cook-bar-nav">
          <PicnicButton
            size="sm"
            disabled={clampedIndex <= 0}
            onClick={() => setActiveIndex(i => Math.max(0, i - 1))}
          >
            <ChevronLeftIcon size={16} />
            <span>上一道</span>
          </PicnicButton>
          <span className="df-cook-progress tabular">
            {clampedIndex + 1}/{mealDishes.length}
          </span>
          <PicnicButton
            size="sm"
            disabled={isLastDish}
            onClick={() => setActiveIndex(i => Math.min(mealDishes.length - 1, i + 1))}
          >
            <span>下一道</span>
            <ChevronRightIcon size={16} />
          </PicnicButton>
        </div>

        {allDishesDone && isDishDone && chef && meal.status === 'confirmed' ? (
          <PicnicButton
            variant="olive"
            size="sm"
            disabled={completeBusy}
            onClick={() => setCompleteConfirmOpen(true)}
          >
            <FlameIcon size={16} />
            <span>全部出锅 · 开饭</span>
          </PicnicButton>
        ) : (
          <PicnicButton
            variant={isDishDone ? 'default' : 'primary'}
            size="sm"
            onClick={toggleDishDone}
          >
            <CheckIcon size={16} />
            <span>{isDishDone ? '取消出锅' : '这道出锅'}</span>
          </PicnicButton>
        )}
      </div>

      <CompleteMealDialog
        open={completeConfirmOpen}
        title={isFutureMeal ? '提前到今天开饭？' : `确认${mealDaySlot}全部上菜开饭？`}
        message={
          isFutureMeal
            ? `原计划在 ${mealFullLabel}。现在开饭将按今天（${formatShortYmd(today)}）实际日期记入餐厅日记，同时保留原计划日期便于回看，两人都可以分别按菜评分、写随记和传成品照片。`
            : `标记完成后，${mealFullLabel}将正式记入餐厅日记，两人都可以分别按菜评分、写随记和传成品照片。`
        }
        confirmLabel={isFutureMeal ? '提前到今天开饭' : '上菜开饭'}
        dishNames={mealDishes.map(d => d.title)}
        isEarlyCompletion={!allDishesDone || meal.shopping.some(i => i.status === 'needed')}
        earlyWarningText={
          meal.shopping.some(i => i.status === 'needed') && !allDishesDone
            ? '采购清单还有未勾选食材，且有菜尚未标「出锅」；如已做好可直接上菜开饭。'
            : meal.shopping.some(i => i.status === 'needed')
              ? '采购清单还有未勾选食材；如已买齐或家里已有，可直接上菜开饭。'
              : '还有菜尚未标「出锅」；如已全部做好，可直接上菜开饭。'
        }
        busy={completeBusy}
        onClose={() => setCompleteConfirmOpen(false)}
        onConfirm={() => void handleCompleteMeal()}
      />
    </div>
  )
}
