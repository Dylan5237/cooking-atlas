import { useEffect, useMemo, useRef, useState } from 'react'
import type { Meal } from '../../contract'
import { formatShortChinaDate } from '../lib/date'
import {
  dishToInput,
  formatRatingText,
  getMemberName,
  isChef,
} from '../lib/domainView'
import {
  captureMemoryBaseline,
  decideMemoryConflictResubmit,
  isExplicitMemoryVersionConflict,
  MAX_MEMORY_CONFLICT_RETRIES,
  parseMemoryBaseline,
  resolveAdvancedBaseVersionAfterSave,
  type MemoryBaseline,
  type MemoryIdentity,
} from '../lib/memorySync'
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
import '../styles/ux-polish.css'
import { DishFallbackCard } from './DishFallbackCard'
import { Drawer } from './Drawer'
import { PhotoFrame } from './PhotoFrame'
import { PhotoUploader } from './PhotoUploader'
import { HeartIcon, StarIcon } from './Icons'

type Props = {
  target: { mealId: string; dishId?: string } | null
  onClose: () => void
}

type DishMemoryDraft = {
  rating: number | null
  again: boolean
  note: string
  photo: string | null
  baseVersion: number
  baseline: MemoryBaseline
}

function readServerMemory(
  meal: Meal,
  memberId: string,
  dishId: string,
): Omit<DishMemoryDraft, 'baseVersion' | 'baseline'> {
  const mine = meal.memories.find(m => m.by === memberId && m.dishId === dishId)
  return {
    rating: mine?.rating ?? null,
    again: mine?.again ?? false,
    note: mine?.note ?? '',
    photo: mine?.photo ?? null,
  }
}

function isDraftDirtyForMeal(
  draft: DishMemoryDraft,
  meal: Meal,
  memberId: string,
  dishId: string,
): boolean {
  const server = readServerMemory(meal, memberId, dishId)
  return (
    draft.rating !== server.rating ||
    draft.again !== server.again ||
    draft.note.trim() !== server.note.trim() ||
    draft.photo !== server.photo
  )
}

function serializeMemoryDrafts(map: Record<string, DishMemoryDraft>): string {
  const keys = Object.keys(map).sort()
  if (keys.length === 0) return ''
  const ordered: Record<string, DishMemoryDraft> = {}
  for (const key of keys) {
    ordered[key] = map[key]
  }
  return JSON.stringify(ordered)
}

function parseStoredMemoryDrafts(raw: unknown): Record<string, DishMemoryDraft> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, DishMemoryDraft> = {}
  for (const [dishId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue
    const obj = val as Record<string, unknown>
    const ratingValid =
      obj.rating === null ||
      (typeof obj.rating === 'number' && Number.isInteger(obj.rating) && obj.rating >= 1 && obj.rating <= 5)
    const againValid = typeof obj.again === 'boolean'
    const noteValid = typeof obj.note === 'string'
    const photoValid = obj.photo === null || typeof obj.photo === 'string'
    const baseValid =
      typeof obj.baseVersion === 'number' && Number.isInteger(obj.baseVersion) && obj.baseVersion >= 1
    if (!ratingValid || !againValid || !noteValid || !photoValid || !baseValid) continue
    out[dishId] = {
      rating: obj.rating as number | null,
      again: obj.again as boolean,
      note: obj.note as string,
      photo: obj.photo as string | null,
      baseVersion: obj.baseVersion as number,
      baseline: parseMemoryBaseline(obj.baseline),
    }
  }
  return out
}

export function MemoryEditorDrawer({ target, onClose }: Props) {
  const { state, executeCommand, isCommandBusy, openLightbox } = useApp()

  const meal = useMemo(() => {
    if (!state || !target) return null
    return state.meals.find(m => m.id === target.mealId) ?? null
  }, [state, target])

  const mealDishes = useMemo(() => {
    if (!state || !meal) return []
    const ids: string[] = []
    const seen = new Set<string>()
    for (const id of meal.dishIds) {
      if (!seen.has(id)) {
        seen.add(id)
        ids.push(id)
      }
    }
    for (const snap of meal.snapshots) {
      if (!seen.has(snap.id)) {
        seen.add(snap.id)
        ids.push(snap.id)
      }
    }
    return ids.map(id => {
      const live = state.dishes.find(d => d.id === id)
      const snap = meal.snapshots.find(s => s.id === id)
      return {
        id,
        // 餐后记忆抽屉的菜名与配图优先使用点餐当时的快照，防止菜谱修改后记录错位
        title: snap?.title?.trim() || live?.title?.trim() || '已记录菜品',
        photo: snap ? snap.photo : live?.photo ?? null,
        liveDish: live ?? null,
      }
    })
  }, [state, meal])

  const [activeDishId, setActiveDishId] = useState<string>('')
  const [draftsByDish, setDraftsByDish] = useState<Record<string, DishMemoryDraft>>({})
  const [uploading, setUploading] = useState(false)
  const [savingAll, setSavingAll] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [conflictNotice, setConflictNotice] = useState<string | null>(null)
  const [savedBanner, setSavedBanner] = useState<{ dishId: string; title: string } | null>(null)
  const [restoredNotice, setRestoredNotice] = useState(false)
  const [closeGuardOpen, setCloseGuardOpen] = useState(false)
  const [coverCandidate, setCoverCandidate] = useState<{ dishId: string; photoId: string } | null>(null)

  const draftGuardRef = useRef<DraftWriteGuard>(emptyDraftWriteGuard())
  const loadedSessionRef = useRef<string | null>(null)
  const latestStateRef = useRef(state)
  latestStateRef.current = state

  const identity = useMemo(
    () => (state ? storageIdentityOf(state) : null),
    [state?.id, state?.me.id],
  )
  const draftSuffix = meal ? `draft:memory:${encodeURIComponent(meal.id)}` : null
  const draftStorageKey =
    identity && draftSuffix ? scopedStorageKey(identity, draftSuffix) : null
  const currentSessionKey =
    target && meal && identity && draftSuffix
      ? `${identity.restaurantId}:${identity.memberId}:${meal.id}`
      : null

  // 打开某餐时：按餐水合本地草稿，并用写入守卫保护打开首帧与同餐切换不覆盖已存草稿
  useEffect(() => {
    if (!target || !meal || !state || !identity || !draftSuffix || !draftStorageKey || !currentSessionKey) {
      draftGuardRef.current = emptyDraftWriteGuard()
      loadedSessionRef.current = null
      setDraftsByDish(prev => (Object.keys(prev).length === 0 ? prev : {}))
      setCloseGuardOpen(false)
      setRestoredNotice(false)
      setSavedBanner(null)
      setConflictNotice(null)
      setFormError(null)
      setCoverCandidate(null)
      return
    }

    if (loadedSessionRef.current === currentSessionKey) return

    const validIds = new Set(mealDishes.map(d => d.id))
    const firstId =
      target.dishId && validIds.has(target.dishId)
        ? target.dishId
        : mealDishes[0]?.id ?? ''
    setActiveDishId(firstId)
    setCloseGuardOpen(false)
    setSavedBanner(null)
    setConflictNotice(null)
    setFormError(null)
    setCoverCandidate(null)

    const storedRaw = readScopedJson<unknown>(identity, draftSuffix, null)
    const parsed = parseStoredMemoryDrafts(storedRaw)
    const restored: Record<string, DishMemoryDraft> = {}
    for (const [dishId, draft] of Object.entries(parsed)) {
      if (validIds.has(dishId) && isDraftDirtyForMeal(draft, meal, state.me.id, dishId)) {
        restored[dishId] = draft
      }
    }
    const restoredSerialized = serializeMemoryDrafts(restored)
    draftGuardRef.current = {
      loadedKey: draftStorageKey,
      loadedSerialized: restoredSerialized,
      pendingKey: draftStorageKey,
      pendingSerialized: restoredSerialized,
    }
    loadedSessionRef.current = currentSessionKey
    setDraftsByDish(restored)
    setRestoredNotice(Object.keys(restored).length > 0)
  }, [currentSessionKey])

  // 同餐内外部指定切换菜品时只切标签页，不清空或重覆盖尚未保存的草稿
  useEffect(() => {
    if (!target?.dishId || !currentSessionKey || loadedSessionRef.current !== currentSessionKey) return
    if (mealDishes.some(d => d.id === target.dishId)) {
      setActiveDishId(target.dishId)
    }
  }, [target?.dishId, currentSessionKey])

  // 仅当完成水合且用户产生真实改动时写回存储，首帧或未改状态绝不覆盖/误删已有草稿
  useEffect(() => {
    if (!currentSessionKey || loadedSessionRef.current !== currentSessionKey) return
    if (!identity || !draftSuffix || !draftStorageKey || !meal || !state) return

    const dirtyOnly: Record<string, DishMemoryDraft> = {}
    for (const [dishId, draft] of Object.entries(draftsByDish)) {
      if (isDraftDirtyForMeal(draft, meal, state.me.id, dishId)) {
        dirtyOnly[dishId] = draft
      }
    }
    const serialized = serializeMemoryDrafts(dirtyOnly)
    const decision = decideScopedDraftWrite(draftGuardRef.current, draftStorageKey, serialized)
    draftGuardRef.current = decision.guard
    if (!decision.write) return
    if (serialized) {
      writeScopedJson(identity, draftSuffix, dirtyOnly)
    } else {
      removeScopedKey(identity, draftSuffix)
    }
  }, [draftsByDish, currentSessionKey, draftStorageKey, meal, state])

  if (!target || !state || !meal) return null

  const chef = isChef(state)
  const currentDishEntry = mealDishes.find(d => d.id === activeDishId) ?? mealDishes[0]
  const currentId = currentDishEntry?.id ?? ''

  const dirtyDishIds = mealDishes
    .filter(item => {
      const draft = draftsByDish[item.id]
      return Boolean(draft && isDraftDirtyForMeal(draft, meal, state.me.id, item.id))
    })
    .map(item => item.id)

  const currentServer = currentId
    ? readServerMemory(meal, state.me.id, currentId)
    : { rating: null, again: false, note: '', photo: null }

  const activeDraft: DishMemoryDraft =
    currentId && draftsByDish[currentId]
      ? draftsByDish[currentId]
      : {
          ...currentServer,
          baseVersion: meal.version,
          baseline: currentId
            ? captureMemoryBaseline(meal, state.me.id, currentId)
            : { kind: 'unknown' },
        }

  const { rating, again, note, photo } = activeDraft
  const currentIsDirty = currentId ? dirtyDishIds.includes(currentId) : false

  const partnerMemories = meal.memories.filter(
    m => m.dishId === currentId && m.by !== state.me.id,
  )
  const busy = isCommandBusy(`memory:${meal.id}`) || savingAll

  function patchCurrentDraft(patch: Partial<Omit<DishMemoryDraft, 'baseVersion' | 'baseline'>>) {
    if (!currentId || !meal || !state || busy) return
    setSavedBanner(null)
    setFormError(null)
    setDraftsByDish(prev => {
      const existing = prev[currentId] ?? {
        ...readServerMemory(meal, state.me.id, currentId),
        baseVersion: meal.version,
        baseline: captureMemoryBaseline(meal, state.me.id, currentId),
      }
      const nextDraft: DishMemoryDraft = { ...existing, ...patch }
      if (!isDraftDirtyForMeal(nextDraft, meal, state.me.id, currentId)) {
        if (!prev[currentId]) return prev
        const nextMap = { ...prev }
        delete nextMap[currentId]
        return nextMap
      }
      return { ...prev, [currentId]: nextDraft }
    })
  }

  function handleSwitchDish(nextDishId: string) {
    if (busy || nextDishId === currentId) return
    if (uploading) {
      setFormError('图片还在上传中，等传完再切换菜品')
      return
    }
    setActiveDishId(nextDishId)
    setFormError(null)
    setConflictNotice(null)
    setSavedBanner(null)
    setCoverCandidate(null)
    setCloseGuardOpen(false)
  }

  async function saveSingleDishDraft(
    dishId: string,
    draftToSave: DishMemoryDraft,
    options: { showSuccessBanner?: boolean } = {},
  ): Promise<{ ok: boolean; conflict?: boolean; sentVersion?: number; nextVersion?: number }> {
    const liveState = latestStateRef.current
    const liveMeal = liveState?.meals.find(m => m.id === meal!.id) ?? meal!
    const editorIdentity: MemoryIdentity = liveState
      ? { restaurantId: liveState.id, memberId: liveState.me.id }
      : { restaurantId: state!.id, memberId: state!.me.id }
    const dishTitle = mealDishes.find(d => d.id === dishId)?.title ?? '这道菜'

    if (draftToSave.note.trim().length > 1000) {
      setActiveDishId(dishId)
      setFormError(`「${dishTitle}」的文字不能超过 1000 个字符`)
      return { ok: false }
    }

    let draft = draftToSave
    let retriesUsed = 0
    for (;;) {
      const sentVersion = draft.baseVersion
      const res = await executeCommand(
        {
          type: 'memory',
          id: liveMeal.id,
          version: sentVersion,
          dishId,
          note: draft.note.trim(),
          rating: draft.rating,
          again: draft.again,
          photo: draft.photo,
        },
        {
          lockKey: `memory:${liveMeal.id}`,
          silentError: true,
          successText: options.showSuccessBanner
            ? `已记下「${dishTitle}」的餐后记忆`
            : undefined,
        },
      )

      if (res.ok) {
        latestStateRef.current = res.state
        const updatedMeal = res.state.meals.find(m => m.id === liveMeal.id)
        const nextVersion = updatedMeal?.version ?? sentVersion + 1

        // 只有本人该菜原记录仍与基线一致时，才把自己推进的版本号同步给其余草稿
        setDraftsByDish(prev => {
          const nextMap: Record<string, DishMemoryDraft> = {}
          for (const [id, d] of Object.entries(prev)) {
            if (id === dishId) continue
            const baseVersion = resolveAdvancedBaseVersionAfterSave({
              draftBaseVersion: d.baseVersion,
              draftBaseline: d.baseline,
              mealId: liveMeal.id,
              dishId: id,
              sentVersion,
              nextVersion,
              latestState: res.state,
              identity: editorIdentity,
            })
            nextMap[id] = baseVersion === d.baseVersion ? d : { ...d, baseVersion }
          }
          return nextMap
        })

        const liveDish = res.state.dishes.find(d => d.id === dishId)
        if (chef && draft.photo && liveDish && !liveDish.photo) {
          setCoverCandidate({ dishId: liveDish.id, photoId: draft.photo })
        }
        if (options.showSuccessBanner) {
          setSavedBanner({ dishId, title: dishTitle })
        }
        return { ok: true, sentVersion, nextVersion }
      }

      if (res.conflict) {
        const liveBeforeResponse = latestStateRef.current
        const stillBound = Boolean(
          liveBeforeResponse &&
            liveBeforeResponse.id === editorIdentity.restaurantId &&
            liveBeforeResponse.me.id === editorIdentity.memberId,
        )
        const trustedReadback = Boolean(
          res.latestState &&
            res.latestState.id === editorIdentity.restaurantId &&
            res.latestState.me.id === editorIdentity.memberId,
        )
        if (res.latestState && trustedReadback) latestStateRef.current = res.latestState

        if (isExplicitMemoryVersionConflict(res.error) && stillBound) {
          const decision = decideMemoryConflictResubmit({
            base: {
              ...editorIdentity,
              mealId: liveMeal.id,
              dishId,
              baseline: draftToSave.baseline,
            },
            latestState: res.latestState,
            retriesUsed,
            maxRetries: MAX_MEMORY_CONFLICT_RETRIES,
          })
          if (decision.kind === 'resubmit') {
            retriesUsed += 1
            draft = { ...draftToSave, baseVersion: decision.version }
            continue
          }
        }

        const refreshedMeal = trustedReadback
          ? res.latestState?.meals.find(m => m.id === liveMeal.id)
          : undefined
        const latestVersion = refreshedMeal?.version ?? sentVersion
        setActiveDishId(dishId)
        setDraftsByDish(prev => ({
          ...prev,
          [dishId]: { ...draftToSave, baseVersion: latestVersion },
        }))
        setConflictNotice(
          '餐后记录刚刚在另一端更新过，已保留你所有尚未保存的文字和照片；核对后可再点一次保存写入。',
        )
        return { ok: false, conflict: true }
      }

      setActiveDishId(dishId)
      setFormError(res.error.message)
      return { ok: false }
    }
  }

  async function handleSaveCurrent() {
    if (busy || !currentId || !meal) return
    setFormError(null)
    setConflictNotice(null)
    if (uploading) {
      setFormError('图片还在上传中，请稍候')
      return
    }
    await saveSingleDishDraft(currentId, activeDraft, { showSuccessBanner: true })
  }

  async function handleSaveAllAndMaybeClose(closeAfter: boolean) {
    if (busy || !meal || !state) return
    setFormError(null)
    setConflictNotice(null)
    if (uploading) {
      setFormError('图片还在上传中，请稍候')
      return
    }

    const targets = mealDishes
      .map(d => d.id)
      .filter(id => {
        const d = draftsByDish[id]
        return Boolean(d && isDraftDirtyForMeal(d, meal, state.me.id, id))
      })

    if (targets.length === 0) {
      if (closeAfter) {
        setCloseGuardOpen(false)
        onClose()
      }
      return
    }

    setSavingAll(true)
    const versionRemap = new Map<number, number>()
    try {
      for (const dishId of targets) {
        const liveState = latestStateRef.current
        const liveMeal = liveState?.meals.find(m => m.id === meal.id) ?? meal
        const liveMeId = liveState?.me.id ?? state.me.id
        const draft = draftsByDish[dishId]
        if (!draft || !isDraftDirtyForMeal(draft, liveMeal, liveMeId, dishId)) continue

        const remapped = versionRemap.get(draft.baseVersion)
        const effectiveBase =
          remapped === undefined
            ? draft.baseVersion
            : resolveAdvancedBaseVersionAfterSave({
                draftBaseVersion: draft.baseVersion,
                draftBaseline: draft.baseline,
                mealId: meal.id,
                dishId,
                sentVersion: draft.baseVersion,
                nextVersion: remapped,
                latestState: liveState,
                identity: {
                  restaurantId: liveState?.id ?? state.id,
                  memberId: liveMeId,
                },
              })
        const res = await saveSingleDishDraft(dishId, { ...draft, baseVersion: effectiveBase })
        if (!res.ok) {
          setCloseGuardOpen(false)
          return
        }
        if (res.sentVersion !== undefined && res.nextVersion !== undefined) {
          versionRemap.set(draft.baseVersion, res.nextVersion)
          versionRemap.set(res.sentVersion, res.nextVersion)
        }
      }
      if (identity && draftSuffix) removeScopedKey(identity, draftSuffix)
      if (draftStorageKey) {
        draftGuardRef.current = {
          loadedKey: draftStorageKey,
          loadedSerialized: '',
          pendingKey: null,
          pendingSerialized: null,
        }
      }
      setCloseGuardOpen(false)
      if (closeAfter) onClose()
    } finally {
      setSavingAll(false)
    }
  }

  function requestCloseDrawer() {
    if (busy) return
    if (uploading) {
      setFormError('图片还在上传中，等传完再收起')
      return
    }
    if (dirtyDishIds.length > 0) {
      setCloseGuardOpen(true)
      return
    }
    setCloseGuardOpen(false)
    onClose()
  }

  function handleStashAndClose() {
    if (busy) return
    setCloseGuardOpen(false)
    onClose()
  }

  function handleDiscardAndClose() {
    if (busy) return
    draftGuardRef.current = emptyDraftWriteGuard()
    loadedSessionRef.current = null
    setDraftsByDish({})
    if (identity && draftSuffix) removeScopedKey(identity, draftSuffix)
    setCloseGuardOpen(false)
    onClose()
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

  const nextDishCandidate = savedBanner
    ? mealDishes.find(
        item =>
          item.id !== savedBanner.dishId &&
          (dirtyDishIds.includes(item.id) ||
            !meal.memories.some(m => m.by === state.me.id && m.dishId === item.id)),
      )
    : null

  const slotLabel = meal.slot === 'lunch' ? '午餐' : '晚餐'
  const dirtyDishTitles = dirtyDishIds
    .map(id => mealDishes.find(d => d.id === id)?.title)
    .filter((t): t is string => Boolean(t))

  return (
    <Drawer
      open={Boolean(target)}
      onClose={requestCloseDrawer}
      busy={busy}
      title={`${meal.date} ${slotLabel} · 餐后记事`}
      subtitle="每人每道菜各自保留一条记忆，切换菜品会暂存未保存输入"
      footer={
        <div className="df-footer-stack">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={requestCloseDrawer}
          >
            {dirtyDishIds.length > 0 ? '收起' : '完成收起'}
          </button>
          {dirtyDishIds.length > 1 && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy || uploading}
              onClick={() => void handleSaveAllAndMaybeClose(false)}
            >
              全部保存({dirtyDishIds.length})
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || uploading || !currentId}
            onClick={() => void handleSaveCurrent()}
          >
            {busy ? '正在保存…' : currentIsDirty ? '保存这道记忆' : '保存这道'}
          </button>
        </div>
      }
    >
      {/* 恢复本地未保存草稿提示 */}
      {restoredNotice && dirtyDishIds.length > 0 && (
        <div className="df-inline-banner df-inline-banner-olive" style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span>已为你恢复上次未保存的草稿，可继续修改后保存。</span>
            <button
              type="button"
              className="btn btn-compact btn-ghost"
              onClick={() => setRestoredNotice(false)}
            >
              知道了
            </button>
          </div>
        </div>
      )}

      {/* 关闭前未保存保护护栏 */}
      {closeGuardOpen && dirtyDishIds.length > 0 && (
        <div className="df-mem-guard" role="alert" style={{ marginBottom: 14, marginTop: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>
            {dirtyDishTitles.map(t => `「${t}」`).join('、')} 还有未保存的记录
          </div>
          <div style={{ fontSize: 13 }}>
            可以直接全部保存后收起，或先暂存草稿下次接着写。
          </div>
          <div className="df-banner-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy || uploading}
              onClick={() => void handleSaveAllAndMaybeClose(true)}
            >
              {savingAll ? '正在保存…' : '保存全部并收起'}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={busy || uploading}
              onClick={handleStashAndClose}
            >
              暂存草稿先收起
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger-outline"
              disabled={busy}
              onClick={handleDiscardAndClose}
            >
              不保存，放弃改动
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={busy}
              onClick={() => setCloseGuardOpen(false)}
            >
              继续写
            </button>
          </div>
        </div>
      )}

      {/* 本餐菜品切换条（红点标示未保存，✓标示已保存） */}
      <div className="df-mem-tabs">
        {mealDishes.map(item => {
          const active = item.id === currentId
          const dirty = dirtyDishIds.includes(item.id)
          const written = meal.memories.some(m => m.by === state.me.id && m.dishId === item.id)
          return (
            <button
              key={item.id}
              type="button"
              className={`df-mem-tab ux-mem-tab ${active ? 'active' : ''}`}
              aria-pressed={active}
              onClick={() => handleSwitchDish(item.id)}
            >
              <span>{item.title}</span>
              {dirty ? (
                <span className="df-mem-dot" title="有未保存输入" aria-label="未保存" />
              ) : written ? (
                <span className="df-mem-saved" title="已保存" aria-label="已保存">✓</span>
              ) : null}
            </button>
          )
        })}
      </div>

      {/* 当前菜品摄影缩略头 */}
      {currentDishEntry && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
          <div className="df-dish-thumb-sm" style={{ width: 44, height: 44 }}>
            {currentDishEntry.photo ? (
              <PhotoFrame photoId={currentDishEntry.photo} alt={currentDishEntry.title} size="thumb" ratio="1x1" />
            ) : (
              <DishFallbackCard
                dish={{
                  title: currentDishEntry.title,
                  category: currentDishEntry.liveDish?.category ?? '菜品',
                  ingredients: currentDishEntry.liveDish?.ingredients ?? [],
                  signature: false,
                }}
                ratio="1x1"
              />
            )}
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="serif" style={{ fontSize: 17, fontWeight: 600 }}>
              {currentDishEntry.title}
            </div>
            <div style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
              {currentIsDirty
                ? '有未保存的改动（切换菜品也不会丢）'
                : meal.memories.some(m => m.by === state.me.id && m.dishId === currentId)
                  ? '这道记忆已保存'
                  : '还没有记录，想写几句就写几句'}
            </div>
          </div>
        </div>
      )}

      {/* 另一半的记录（用细竖线纸面引用对照展示，避免卡片套娃） */}
      {partnerMemories.length > 0 && (
        <div className="df-mem-partner">
          {partnerMemories.map(pm => (
            <div key={pm.by} className="df-quote df-quote-accent">
              <div className="df-quote-label">
                {getMemberName(state, pm.by)} 写于 {formatShortChinaDate(pm.updatedAt)}
                {pm.rating !== null ? ` · ${pm.rating}分` : ''}
                {pm.again ? ' · 下次还想吃' : ''}
              </div>
              {pm.note && <div className="df-quote-text">{pm.note}</div>}
              {pm.photo && (
                <div style={{ width: 128, marginTop: 6 }}>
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
          <span>这道菜打几分（再点一次可取消）</span>
          <span className="field-hint">{formatRatingText(rating)}</span>
        </span>
        <div className="df-rating-grid">
          {[1, 2, 3, 4, 5].map(score => {
            const active = rating !== null && score <= rating
            return (
              <button
                key={score}
                type="button"
                aria-label={`${score} 分`}
                className={`btn btn-sm ${rating === score ? 'btn-primary' : 'btn-secondary'}`}
                style={{ padding: 0, color: active && rating !== score ? 'var(--accent)' : undefined }}
                onClick={() =>
                  patchCurrentDraft({ rating: rating === score ? null : score })
                }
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
        className={`df-again-toggle ${again ? 'active' : ''}`}
        onClick={() => patchCurrentDraft({ again: !again })}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <HeartIcon size={17} filled={again} />
          <span>下次还想吃这道菜</span>
        </span>
        <span style={{ fontSize: 13 }}>{again ? '已标记' : '点亮'}</span>
      </button>

      {/* 随记输入（轻松自然，不默认说成“改进”） */}
      <div className="field">
        <label className="field-label" htmlFor="memory-note-input">
          <span>{chef ? '厨房随记（火候、调味或这次手感）' : '今晚味道 / 想对主厨说'}</span>
          <span className="field-hint tabular">{note.length}/1000</span>
        </label>
        <textarea
          id="memory-note-input"
          className="textarea"
          rows={3}
          maxLength={1000}
          placeholder={
            chef
              ? '例如：最后大火收汁刚好，今天盐放得正合适'
              : '例如：今天入味特别好，配米饭太香了！'
          }
          value={note}
          onFocus={e => {
            const el = e.currentTarget
            window.setTimeout(() => {
              el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
            }, 180)
          }}
          onChange={e => patchCurrentDraft({ note: e.target.value })}
        />
      </div>

      {/* 实拍照片（按 mealId + dishId 绑定 key，切菜绝不串预览图） */}
      <div className="field" style={{ marginBottom: 4 }}>
        <span className="field-label">
          <span>餐桌实拍</span>
          <span className="field-hint">可选</span>
        </span>
        <PhotoUploader
          key={`${meal.id}:${currentId}`}
          value={photo}
          onChange={nextPhoto => patchCurrentDraft({ photo: nextPhoto })}
          emptyText="拍一张这顿刚出锅的样子"
          compact
          onUploadingChange={setUploading}
        />
      </div>

      {savedBanner && savedBanner.dishId === currentId && nextDishCandidate && (
        <div className="df-mem-next">
          <span>已保存「{savedBanner.title}」</span>
          <button
            type="button"
            className="btn btn-compact btn-secondary"
            onClick={() => handleSwitchDish(nextDishCandidate.id)}
          >
            继续记「{nextDishCandidate.title}」 →
          </button>
        </div>
      )}

      {coverCandidate && (
        <div className="df-inline-banner df-inline-banner-olive" style={{ marginTop: 12 }}>
          <span>「{currentDishEntry?.title}」在菜单里还没有封面图，要顺手把这张设为菜品封面吗？</span>
          <div className="df-banner-actions">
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
        <div className="df-inline-banner df-inline-banner-amber" style={{ marginTop: 12 }}>
          <span>{conflictNotice}</span>
        </div>
      )}

      {formError && (
        <div className="df-inline-banner df-inline-banner-danger" style={{ marginTop: 12 }}>
          <span>{formError}</span>
        </div>
      )}
    </Drawer>
  )
}
