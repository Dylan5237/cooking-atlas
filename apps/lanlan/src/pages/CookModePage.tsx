import { useEffect, useMemo, useState } from 'react'
import {
  formatIngredientAmount,
  isChef,
  parseStepMinutes,
  pickDefaultTonightMealId,
} from '../lib/domainView'
import { readSessionJson, writeSessionJson } from '../lib/storage'
import { useApp } from '../state/AppContext'
import { ConfirmDialog } from '../components/ConfirmDialog'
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
  doneDishes: string[]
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
    return ids.map(id => {
      const live = state.dishes.find(d => d.id === id)
      const snap = meal.snapshots.find(s => s.id === id)
      return {
        id,
        title: live?.title ?? snap?.title ?? '菜品',
        dish: live ?? null,
      }
    })
  }, [state, meal])

  const progressKey = `lanlan:cook:${meal?.id ?? 'none'}`
  const [progress, setProgress] = useState<CookProgress>(() =>
    readSessionJson<CookProgress>(progressKey, { doneSteps: {}, doneDishes: [] }),
  )
  const [activeIndex, setActiveIndex] = useState(0)
  const [wakeStatus, setWakeStatus] = useState<'active' | 'unsupported' | 'idle'>('idle')
  const [timerLeftSec, setTimerLeftSec] = useState<number | null>(null)
  const [timerRunning, setTimerRunning] = useState(false)
  const [completeConfirmOpen, setCompleteConfirmOpen] = useState(false)

  useEffect(() => {
    setProgress(readSessionJson<CookProgress>(progressKey, { doneSteps: {}, doneDishes: [] }))
  }, [progressKey])

  useEffect(() => {
    writeSessionJson(progressKey, progress)
  }, [progressKey, progress])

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
        <button type="button" className="btn btn-ghost" onClick={onBack}>
          <ChevronLeftIcon size={18} />
          <span>返回今晚</span>
        </button>
        <div className="paper-block" style={{ marginTop: 12, textAlign: 'center', padding: 28 }}>
          <p style={{ margin: '0 0 14px', color: 'var(--ink-secondary)' }}>当前没有已确认待做饭的餐单</p>
          <button type="button" className="btn btn-primary" onClick={onBack}>
            回到今晚餐桌
          </button>
        </div>
      </section>
    )
  }

  const chef = isChef(state)
  const current = mealDishes[Math.min(activeIndex, mealDishes.length - 1)]
  const dish = current.dish
  const stats = dishStats.get(current.id)
  const doneSet = new Set(progress.doneSteps[current.id] ?? [])
  const isDishDone = progress.doneDishes.includes(current.id)
  const isLastDish = activeIndex >= mealDishes.length - 1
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
    setTimerLeftSec(mins * 60)
    setTimerRunning(true)
  }

  async function handleCompleteMeal() {
    if (!meal) return
    const res = await executeCommand(
      { type: 'complete', id: meal.id, version: meal.version },
      { lockKey: `complete:${meal.id}`, successText: '开饭啦！本餐已记入餐厅日记' },
    )
    if (res.ok) {
      setCompleteConfirmOpen(false)
      onCompleted()
    }
  }

  const timerDisplay =
    timerLeftSec !== null
      ? `${String(Math.floor(timerLeftSec / 60)).padStart(2, '0')}:${String(timerLeftSec % 60).padStart(2, '0')}`
      : null

  return (
    <div>
      <header className="page-topbar">
        <div className="topbar-row">
          <button type="button" className="btn btn-ghost" style={{ paddingLeft: 2 }} onClick={onBack}>
            <ChevronLeftIcon size={18} />
            <span>今晚</span>
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="tabular" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
              {wakeStatus === 'active'
                ? '屏幕保持常亮中'
                : wakeStatus === 'unsupported'
                  ? '如息屏请点亮屏幕'
                  : '厨房模式'}
            </span>
            {chef && meal.status === 'confirmed' && (
              <button
                type="button"
                className="btn btn-compact btn-olive"
                disabled={completeBusy}
                onClick={() => setCompleteConfirmOpen(true)}
              >
                <FlameIcon size={15} />
                <span>上菜开饭</span>
              </button>
            )}
          </div>
        </div>

        {/* 多菜横切标签 */}
        <div className="cat-strip" style={{ paddingLeft: 0, paddingBottom: 2, marginTop: 6 }}>
          {mealDishes.map((item, idx) => {
            const active = idx === activeIndex
            const finished = progress.doneDishes.includes(item.id)
            return (
              <button
                key={item.id}
                type="button"
                className={`cat-chip ${active ? 'active' : ''}`}
                style={{
                  border: '1px solid var(--line-hairline)',
                  opacity: finished && !active ? 0.6 : 1,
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

      <section className="page-section">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <h1 className="serif" style={{ margin: 0, fontSize: 24 }}>
            {current.title}
          </h1>
          {dish?.minutes && (
            <span className="tag tabular">约 {dish.minutes} 分钟</span>
          )}
        </div>

        {/* 轻计时器条 */}
        <div
          className="paper-block"
          style={{
            marginTop: 12,
            padding: '10px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ClockIcon size={16} />
            <span className="mono" style={{ fontSize: 16, fontWeight: 600 }}>
              {timerDisplay ?? '00:00'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {[3, 5, 10, 15].map(m => (
              <button
                key={m}
                type="button"
                className="btn btn-compact btn-subtle tabular"
                onClick={() => startTimerMinutes(m)}
              >
                {m}分
              </button>
            ))}
            {timerLeftSec !== null && timerLeftSec > 0 && (
              <button
                type="button"
                className="btn btn-compact btn-secondary"
                onClick={() => setTimerRunning(r => !r)}
              >
                {timerRunning ? '暂停' : '继续'}
              </button>
            )}
            {timerLeftSec !== null && (
              <button
                type="button"
                className="btn btn-compact btn-ghost"
                onClick={() => {
                  setTimerRunning(false)
                  setTimerLeftSec(null)
                }}
              >
                复位
              </button>
            )}
          </div>
        </div>

        {/* 置顶历史主厨经验与品鉴官反馈 */}
        {stats?.latestChefNote && (
          <div className="notice notice-accent-bar" style={{ marginTop: 12 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent-ink)' }}>
              上次做这道菜记下的经验
            </div>
            <div style={{ fontSize: 14 }}>{stats.latestChefNote}</div>
          </div>
        )}

        {/* 2人份食材清单 */}
        <div className="paper-block" style={{ marginTop: 14, padding: 14 }}>
          <div className="section-heading" style={{ marginBottom: 8 }}>
            本餐备料（按 2 人份）
          </div>
          {!dish || dish.ingredients.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--ink-tertiary)' }}>
              这道菜暂未录入具体用料
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(145px, 1fr))',
                gap: '6px 14px',
              }}
            >
              {dish.ingredients.map((item, idx) => (
                <div
                  key={`${item.name}-${idx}`}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 14,
                    padding: '4px 0',
                    borderBottom: '1px solid var(--line-hairline)',
                  }}
                >
                  <span>{item.name}</span>
                  <span className="tabular" style={{ color: 'var(--ink-secondary)' }}>
                    {formatIngredientAmount(item, dish.servings, 2)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 17px/1.75 大字步骤 */}
        <div style={{ marginTop: 16 }}>
          <div className="section-heading">制作步骤（点击每一步划掉）</div>
          {!dish || dish.steps.length === 0 ? (
            <div className="notice">
              <span>暂未录入分步做法，按经验稳稳下锅吧。</span>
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
                        <button
                          type="button"
                          className="btn btn-compact btn-secondary"
                          style={{ marginTop: 6 }}
                          onClick={e => {
                            e.stopPropagation()
                            startTimerMinutes(mins)
                          }}
                        >
                          <ClockIcon size={14} />
                          <span>定时 {mins} 分钟</span>
                        </button>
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
      <div
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 'var(--z-nav)',
          background: 'rgba(252, 251, 248, 0.96)',
          backdropFilter: 'blur(8px)',
          borderTop: '1px solid var(--line-hairline)',
          padding: '10px 16px calc(10px + var(--safe-bottom))',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={activeIndex <= 0}
            onClick={() => setActiveIndex(i => Math.max(0, i - 1))}
          >
            <ChevronLeftIcon size={16} />
            <span>上一道</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={isLastDish}
            onClick={() => setActiveIndex(i => Math.min(mealDishes.length - 1, i + 1))}
          >
            <span>下一道</span>
            <ChevronRightIcon size={16} />
          </button>
        </div>

        <button
          type="button"
          className={`btn btn-sm ${isDishDone ? 'btn-secondary' : 'btn-primary'}`}
          onClick={toggleDishDone}
        >
          <CheckIcon size={16} />
          <span>{isDishDone ? '取消出锅' : '这道出锅'}</span>
        </button>
      </div>

      <ConfirmDialog
        open={completeConfirmOpen}
        title="全部上菜开饭？"
        message="标记完成后，这顿饭将正式记入餐厅日记，两人都可以开始按菜打分、写心得和传成品照片。"
        confirmLabel="开饭啦"
        busy={completeBusy}
        onCancel={() => setCompleteConfirmOpen(false)}
        onConfirm={() => void handleCompleteMeal()}
      />
    </div>
  )
}
