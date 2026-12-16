import { useEffect, useRef, useState } from 'react'
import { ApiError, callAi } from '../lib/api'
import { useApp } from '../state/AppContext'
import { Drawer } from './Drawer'
import { DishFallbackCard } from './DishFallbackCard'
import { PhotoFrame } from './PhotoFrame'
import { RefreshIcon, SparkleIcon, SwapIcon } from './Icons'

const QUICK_PROMPTS = [
  '清淡好消化，30 分钟内开饭',
  '两菜一汤，带个下饭荤菜',
  '冰箱剩菜不多，快手解决',
  '周末慢慢炖一道硬菜',
]

type Props = {
  open: boolean
  onClose: () => void
  onOrderReady: () => void
}

export function AiRecommendDrawer({ open, onClose, onOrderReady }: Props) {
  const { state, setTrayDishes, executeCommand, isCommandBusy, pushToast } = useApp()

  const [text, setText] = useState('')
  const [maxMinutes, setMaxMinutes] = useState<number | undefined>(undefined)
  const [useHistory, setUseHistory] = useState(true)
  const [consent, setConsent] = useState(false)

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{
    source: 'ai' | 'local'
    message: string
    dishIds: string[]
    suggestion?: string
  } | null>(null)

  const [lastUsedConsent, setLastUsedConsent] = useState(false)
  const [wishSentForSuggestion, setWishSentForSuggestion] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort()
      setLoading(false)
    }
  }, [open])

  if (!state) return null

  const activeDishMap = new Map(
    state.dishes.filter(d => !d.archived).map(d => [d.id, d]),
  )

  async function runRecommend(params: {
    useConsent: boolean
    excludeIds?: string[]
    keepIds?: string[]
  }) {
    setError(null)
    if (params.useConsent && !consent) {
      setError('请先勾选下方的外发授权确认，或直接点「用本地规则配一桌」')
      return
    }
    const cleanText = text.trim() || '今晚帮我们搭一桌合口味的家常菜'

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setLastUsedConsent(params.useConsent)

    try {
      const res = await callAi(
        {
          task: 'recommend',
          text: cleanText,
          ...(maxMinutes ? { maxMinutes } : {}),
          ...(params.excludeIds?.length ? { excludeIds: params.excludeIds } : {}),
          ...(params.keepIds?.length ? { keepIds: params.keepIds } : {}),
          consent: params.useConsent,
          useHistory,
        },
        controller.signal,
      )
      // 仅渲染当前本店有效且未归档的菜 ID
      const validIds = (res.dishIds ?? []).filter(id => activeDishMap.has(id))
      setResult({
        source: res.source,
        message: res.message,
        dishIds: validIds,
        suggestion: res.suggestion,
      })
      setWishSentForSuggestion(false)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ABORTED') {
        setError('已取消本次配餐请求')
      } else {
        const msg = err instanceof ApiError ? err.message : '智能配餐暂时没连上'
        setError(`${msg}。可以直接用本地图鉴规则配一桌，或关闭后手动挑菜。`)
      }
    } finally {
      setLoading(false)
      abortRef.current = null
    }
  }

  function handleSwapOne(targetId: string) {
    if (!result) return
    const keepIds = result.dishIds.filter(id => id !== targetId)
    void runRecommend({
      useConsent: lastUsedConsent,
      excludeIds: [targetId],
      keepIds,
    })
  }

  function handleRefreshTable() {
    if (!result) return
    void runRecommend({
      useConsent: lastUsedConsent,
      excludeIds: result.dishIds,
    })
  }

  function handleAdoptTable() {
    if (!result || result.dishIds.length === 0) return
    setTrayDishes(result.dishIds)
    onClose()
    onOrderReady()
  }

  async function handleSaveSuggestionToWish(suggestion: string) {
    const title = suggestion.trim().slice(0, 60)
    if (!title) return
    const res = await executeCommand(
      {
        type: 'wish',
        title,
        note: '来自配餐时的外部灵感，想学了再上架',
      },
      {
        lockKey: 'wish:ai-suggestion',
        successText: '已把这份外部灵感记进许愿池',
      },
    )
    if (res.ok) setWishSentForSuggestion(true)
  }

  const recommendedDishes = (result?.dishIds ?? [])
    .map(id => activeDishMap.get(id))
    .filter((d): d is NonNullable<typeof d> => Boolean(d))

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="帮我配一桌"
      subtitle="严格优先从自家菜单挑选，绝不把外部想法混进正餐单"
      footer={
        result ? (
          <>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={loading}
              onClick={() => {
                setResult(null)
                setError(null)
              }}
            >
              重选条件
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={loading}
              onClick={handleRefreshTable}
            >
              <RefreshIcon size={15} />
              <span>换一桌</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={loading || recommendedDishes.length === 0}
              onClick={handleAdoptTable}
            >
              就按这桌点单
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            自己去挑菜
          </button>
        )
      }
    >
      {activeDishMap.size === 0 ? (
        <div className="notice notice-amber">
          <span>菜单里还没有在架菜品，请主厨先录入几道菜后再用图鉴配餐。</span>
        </div>
      ) : !result ? (
        /* 条件输入态 */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="field" style={{ marginBottom: 0 }}>
            <label className="field-label" htmlFor="ai-rec-text">
              <span>今晚想吃什么风格</span>
              <span className="field-hint">可留空按默认口味搭</span>
            </label>
            <textarea
              id="ai-rec-text"
              className="textarea"
              rows={2}
              maxLength={300}
              placeholder="例如：清淡点、想喝汤、30分钟搞定…"
              value={text}
              onChange={e => setText(e.target.value)}
            />
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {QUICK_PROMPTS.map(snippet => (
              <button
                key={snippet}
                type="button"
                className={`cat-chip ${text === snippet ? 'active' : ''}`}
                style={{ border: '1px solid var(--line-hairline)' }}
                onClick={() => setText(snippet)}
              >
                {snippet}
              </button>
            ))}
          </div>

          <div className="field" style={{ marginBottom: 0 }}>
            <span className="field-label">单菜最大耗时</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {[
                { label: '不限时长', val: undefined },
                { label: '20分钟内', val: 20 },
                { label: '30分钟内', val: 30 },
                { label: '45分钟内', val: 45 },
                { label: '60分钟内', val: 60 },
              ].map(opt => (
                <button
                  key={opt.label}
                  type="button"
                  className={`btn btn-compact ${maxMinutes === opt.val ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setMaxMinutes(opt.val)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              minHeight: 44,
              padding: '6px 0',
              borderTop: '1px solid var(--line-hairline)',
              borderBottom: '1px solid var(--line-hairline)',
              cursor: 'pointer',
            }}
          >
            <div>
              <div style={{ fontSize: 14, fontWeight: 500 }}>参考收藏与做菜频率</div>
              <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                优先推荐好久没做或近期标过想吃的菜（仅传概括偏好，不传原始评价原文）
              </div>
            </div>
            <input
              type="checkbox"
              checked={useHistory}
              onChange={e => setUseHistory(e.target.checked)}
              style={{ width: 20, height: 20, accentColor: 'var(--accent)' }}
            />
          </label>

          <div className="notice" style={{ background: 'var(--bg-paper)' }}>
            <div style={{ fontWeight: 600, fontSize: 13 }}>外发范围与授权</div>
            <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
              授权外部 AI 配餐时，仅发送你本页填写的需求条件与本店脱敏菜名/分类/耗时清单；口令、昵称、邀请码、家庭 ID、原始餐后评价及作者身份绝不外发。
            </div>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                minHeight: 40,
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 500,
              }}
            >
              <input
                type="checkbox"
                checked={consent}
                onChange={e => setConsent(e.target.checked)}
                style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
              />
              <span>我已知晓外发范围，授权发送需求与菜单摘要</span>
            </label>
          </div>

          {error && (
            <div className="notice notice-amber">
              <span>{error}</span>
            </div>
          )}

          {loading ? (
            <button
              type="button"
              className="btn btn-secondary btn-block"
              onClick={() => abortRef.current?.abort()}
            >
              正在挑选搭配中，点此取消
            </button>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-block"
                disabled={!consent}
                onClick={() => void runRecommend({ useConsent: true })}
              >
                <SparkleIcon size={16} />
                <span>
                  {state.ai.text
                    ? '授权 AI 从图鉴配一桌'
                    : '尝试外部 AI 配餐（未配置时自动本地降级）'}
                </span>
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-block"
                onClick={() => void runRecommend({ useConsent: false })}
              >
                不发外部，直接用本店规则配一桌
              </button>
            </div>
          )}
        </div>
      ) : (
        /* 配餐结果态 */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className={`notice ${result.source === 'ai' ? 'notice-olive' : ''}`}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className={`tag ${result.source === 'ai' ? 'tag-olive' : 'tag-amber'}`}>
                {result.source === 'ai' ? 'AI 配餐' : '本地图鉴降级规则'}
              </span>
              <span style={{ fontSize: 13 }}>{result.message}</span>
            </div>
          </div>

          {error && (
            <div className="notice notice-amber">
              <span>{error}</span>
              <div>
                <button
                  type="button"
                  className="btn btn-compact btn-secondary"
                  onClick={() => void runRecommend({ useConsent: false })}
                >
                  改用本地规则重试
                </button>
              </div>
            </div>
          )}

          {recommendedDishes.length === 0 ? (
            <div className="notice">
              <span>没有找到符合当前条件的在架菜品，试试放宽时间上限或换个描述。</span>
            </div>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, borderTop: '1px solid var(--line-hairline)' }}>
              {recommendedDishes.map(dish => (
                <li
                  key={dish.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 0',
                    borderBottom: '1px solid var(--line-hairline)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                    <div style={{ width: 48, height: 48, flexShrink: 0 }}>
                      {dish.photo ? (
                        <PhotoFrame photoId={dish.photo} alt={dish.title} size="thumb" ratio="1x1" />
                      ) : (
                        <DishFallbackCard dish={dish} ratio="1x1" />
                      )}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 15, fontWeight: 600 }}>{dish.title}</div>
                      <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                        {dish.category || '家常菜'}
                        {dish.minutes ? ` · 约 ${dish.minutes} 分钟` : ''}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="btn btn-compact btn-secondary"
                    disabled={loading}
                    onClick={() => handleSwapOne(dish.id)}
                  >
                    <SwapIcon size={14} />
                    <span>换一道</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {/* 外部灵感独立区（永远不会自动混进点单） */}
          {result.suggestion && (
            <div
              className="paper-block"
              style={{
                background: 'var(--bg-paper)',
                borderStyle: 'dashed',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className="tag">图鉴外灵感 · 仅供学习</span>
              </div>
              <p style={{ margin: '8px 0 10px', fontSize: 14, color: 'var(--ink-primary)' }}>
                {result.suggestion}
              </p>
              <button
                type="button"
                className="btn btn-compact btn-secondary"
                disabled={wishSentForSuggestion || isCommandBusy('wish:ai-suggestion')}
                onClick={() => void handleSaveSuggestionToWish(result.suggestion!)}
              >
                {wishSentForSuggestion ? '已记进许愿池' : '先记进许愿池'}
              </button>
            </div>
          )}
        </div>
      )}
    </Drawer>
  )
}
