import { useEffect, useMemo, useState } from 'react'
import { formatShortChinaDate } from '../lib/date'
import {
  dishToInput,
  formatRatingText,
  getMemberName,
  isChef,
} from '../lib/domainView'
import { useApp } from '../state/AppContext'
import { Drawer } from './Drawer'
import { PhotoFrame } from './PhotoFrame'
import { PhotoUploader } from './PhotoUploader'
import { HeartIcon, StarIcon } from './Icons'

type Props = {
  target: { mealId: string; dishId?: string } | null
  onClose: () => void
}

export function MemoryEditorDrawer({ target, onClose }: Props) {
  const { state, executeCommand, isCommandBusy, openLightbox } = useApp()

  const meal = useMemo(() => {
    if (!state || !target) return null
    return state.meals.find(m => m.id === target.mealId) ?? null
  }, [state, target])

  const mealDishes = useMemo(() => {
    if (!state || !meal) return []
    const ids = meal.dishIds.length > 0 ? meal.dishIds : meal.snapshots.map(s => s.id)
    return ids.map(id => {
      const live = state.dishes.find(d => d.id === id)
      const snap = meal.snapshots.find(s => s.id === id)
      return {
        id,
        title: live?.title ?? snap?.title ?? '已记录菜品',
        liveDish: live ?? null,
      }
    })
  }, [state, meal])

  const [activeDishId, setActiveDishId] = useState<string>('')
  const [rating, setRating] = useState<number | null>(null)
  const [again, setAgain] = useState(false)
  const [note, setNote] = useState('')
  const [photo, setPhoto] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [conflictNotice, setConflictNotice] = useState<string | null>(null)
  const [coverCandidate, setCoverCandidate] = useState<{ dishId: string; photoId: string } | null>(null)

  useEffect(() => {
    if (!target || !meal) return
    const firstId =
      target.dishId && mealDishes.some(d => d.id === target.dishId)
        ? target.dishId
        : mealDishes[0]?.id ?? ''
    setActiveDishId(firstId)
    setCoverCandidate(null)
  }, [target, meal?.id])

  // 切换菜品时读取我对该菜已存的记忆（若无冲突保留草稿）
  useEffect(() => {
    if (!state || !meal || !activeDishId) return
    const mine = meal.memories.find(m => m.by === state.me.id && m.dishId === activeDishId)
    setRating(mine?.rating ?? null)
    setAgain(mine?.again ?? false)
    setNote(mine?.note ?? '')
    setPhoto(mine?.photo ?? null)
    setFormError(null)
    setConflictNotice(null)
    setCoverCandidate(null)
  }, [activeDishId, meal?.id, state?.me.id])

  if (!target || !state || !meal) return null

  const chef = isChef(state)
  const currentDishEntry = mealDishes.find(d => d.id === activeDishId) ?? mealDishes[0]
  const partnerMemories = meal.memories.filter(
    m => m.dishId === activeDishId && m.by !== state.me.id,
  )
  const busy = isCommandBusy(`memory:${meal.id}`)

  async function handleSave() {
    if (!meal || !activeDishId) return
    setFormError(null)
    setConflictNotice(null)
    if (uploading) {
      setFormError('图片还在上传中，请稍候')
      return
    }
    if (note.trim().length > 1000) {
      setFormError('评价与经验不能超过 1000 个字符')
      return
    }
    const res = await executeCommand(
      {
        type: 'memory',
        id: meal.id,
        version: meal.version,
        dishId: activeDishId,
        note: note.trim(),
        rating,
        again,
        photo,
      },
      {
        lockKey: `memory:${meal.id}`,
        silentError: true,
        successText: `已记下「${currentDishEntry?.title ?? ''}」的餐后记忆`,
      },
    )
    if (res.ok) {
      const liveDish = res.state.dishes.find(d => d.id === activeDishId)
      if (chef && photo && liveDish && !liveDish.photo) {
        setCoverCandidate({ dishId: liveDish.id, photoId: photo })
      }
      return
    }
    if (res.conflict) {
      setConflictNotice('餐后记录刚刚在另一端更新过，已为你保留当前输入，可再点一次保存同步写入')
    } else {
      setFormError(res.error.message)
    }
  }

  async function handleSetAsDishCover() {
    if (!coverCandidate || !state) return
    const dish = state.dishes.find(d => d.id === coverCandidate.dishId)
    if (!dish) return
    const res = await executeCommand(
      {
        type: 'editDish',
        id: dish.id,
        version: dish.version,
        dish: {
          ...dishToInput(dish),
          photo: coverCandidate.photoId,
        },
      },
      {
        lockKey: `editDish:${dish.id}`,
        successText: `已将「${dish.title}」封面更新为这次实拍`,
      },
    )
    if (res.ok) setCoverCandidate(null)
  }

  const slotLabel = meal.slot === 'lunch' ? '午餐' : '晚餐'

  return (
    <Drawer
      open={Boolean(target)}
      onClose={onClose}
      title={`${meal.date} ${slotLabel} · 餐后记事`}
      subtitle="每人每道菜各自保留一条记忆，互不覆盖"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            完成收起
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || uploading || !activeDishId}
            onClick={() => void handleSave()}
          >
            {busy ? '正在保存…' : '保存这道记忆'}
          </button>
        </>
      }
    >
      {/* 本餐菜品切换条 */}
      <div className="cat-strip" style={{ paddingLeft: 0, paddingTop: 0, marginBottom: 12 }}>
        {mealDishes.map(item => {
          const active = item.id === activeDishId
          const written = meal.memories.some(m => m.by === state.me.id && m.dishId === item.id)
          return (
            <button
              key={item.id}
              type="button"
              className={`cat-chip ${active ? 'active' : ''}`}
              style={{ border: '1px solid var(--line-hairline)' }}
              onClick={() => setActiveDishId(item.id)}
            >
              <span>{item.title}</span>
              {written && (
                <span style={{ marginLeft: 4, fontSize: 11, color: 'var(--olive-ink)' }}>✓</span>
              )}
            </button>
          )
        })}
      </div>

      {/* 另一半的记录（互不覆盖对照展示） */}
      {partnerMemories.length > 0 && (
        <div className="notice" style={{ marginBottom: 14, background: 'var(--bg-paper)' }}>
          {partnerMemories.map(pm => (
            <div key={pm.by}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <strong>{getMemberName(state, pm.by)} 写于 {formatShortChinaDate(pm.updatedAt)}</strong>
                {pm.rating !== null && <span className="tag">{formatRatingText(pm.rating)}</span>}
                {pm.again && <span className="tag tag-accent">下次还想吃</span>}
              </div>
              {pm.note && (
                <div style={{ marginTop: 4, fontSize: 14, color: 'var(--ink-primary)' }}>{pm.note}</div>
              )}
              {pm.photo && (
                <div style={{ width: 120, marginTop: 6 }}>
                  <PhotoFrame
                    photoId={pm.photo}
                    alt={`${currentDishEntry?.title ?? ''} 餐后照片`}
                    ratio="4x3"
                    onZoom={(src, alt) => openLightbox(src, alt)}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* 我的评分 */}
      <div className="field">
        <span className="field-label">
          <span>这道菜打几分（再点一次可取消评分）</span>
          <span className="field-hint">{formatRatingText(rating)}</span>
        </span>
        <div style={{ display: 'flex', gap: 8 }}>
          {[1, 2, 3, 4, 5].map(score => {
            const active = rating !== null && score <= rating
            return (
              <button
                key={score}
                type="button"
                aria-label={`${score} 分`}
                className={`btn btn-sm ${rating === score ? 'btn-primary' : 'btn-secondary'}`}
                style={{ flex: 1, padding: 0, color: active && rating !== score ? 'var(--accent)' : undefined }}
                onClick={() => setRating(prev => (prev === score ? null : score))}
              >
                <StarIcon size={17} filled={active} />
                <span className="tabular">{score}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* 下次还想吃 */}
      <button
        type="button"
        onClick={() => setAgain(v => !v)}
        style={{
          width: '100%',
          minHeight: 46,
          padding: '8px 12px',
          marginBottom: 14,
          borderRadius: 'var(--radius-control)',
          border: `1px solid ${again ? 'var(--accent)' : 'var(--line-strong)'}`,
          background: again ? 'var(--accent-tint)' : 'var(--bg-paper)',
          color: again ? 'var(--accent-ink)' : 'var(--ink-primary)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontWeight: 500,
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <HeartIcon size={17} filled={again} />
          <span>下次还想吃这道菜</span>
        </span>
        <span style={{ fontSize: 12 }}>{again ? '已点亮' : '点亮标记'}</span>
      </button>

      {/* 评价与改进经验 */}
      <div className="field">
        <label className="field-label" htmlFor="memory-note-input">
          <span>{chef ? '主厨火候经验 / 下次怎么改进' : '味觉评价 / 想对主厨说'}</span>
          <span className="field-hint tabular">{note.length}/1000</span>
        </label>
        <textarea
          id="memory-note-input"
          className="textarea"
          rows={3}
          maxLength={1000}
          placeholder={
            chef
              ? '例如：最后大火收汁 1 分钟更亮，下次糖可以少半勺'
              : '例如：今天入味特别好，配米饭太香了！'
          }
          value={note}
          onChange={e => setNote(e.target.value)}
        />
      </div>

      {/* 实拍照片 */}
      <div className="field">
        <span className="field-label">
          <span>餐桌实拍</span>
          <span className="field-hint">可选</span>
        </span>
        <PhotoUploader
          value={photo}
          onChange={setPhoto}
          emptyText="拍一张这顿刚出锅的样子"
          compact
          onUploadingChange={setUploading}
        />
      </div>

      {coverCandidate && (
        <div className="notice notice-olive" style={{ marginTop: 12 }}>
          <span>「{currentDishEntry?.title}」在菜单里还没有封面图，要顺手把这张设为封面吗？</span>
          <div>
            <button
              type="button"
              className="btn btn-compact btn-primary"
              disabled={isCommandBusy(`editDish:${coverCandidate.dishId}`)}
              onClick={() => void handleSetAsDishCover()}
            >
              设为菜品封面
            </button>
          </div>
        </div>
      )}

      {conflictNotice && (
        <div className="notice notice-amber" style={{ marginTop: 12 }}>
          <span>{conflictNotice}</span>
        </div>
      )}

      {formError && (
        <div className="notice notice-danger" style={{ marginTop: 12 }}>
          <span>{formError}</span>
        </div>
      )}
    </Drawer>
  )
}
