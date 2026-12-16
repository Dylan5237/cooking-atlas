import { useEffect, useMemo, useRef, useState } from 'react'
import type { Dish, DishInput, Ingredient } from '../../contract'
import { dishEnergy } from '../../shared/energy'
import { ApiError, callAi } from '../lib/api'
import {
  DEFAULT_CATEGORIES,
  dishToInput,
  formatApproxKcal,
  formatKcal,
  inspectIngredientEnergy,
  parseManualKcalText,
  toDishInput,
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
import { useApp, type DishEditorTarget } from '../state/AppContext'
import { Drawer } from './Drawer'
import { EnergySummary } from './EnergySummary'
import { PhotoUploader } from './PhotoUploader'
import { PlusIcon, SparkleIcon, TrashIcon } from './Icons'
import '../styles/energy.css'

type Props = {
  target: DishEditorTarget
  onClose: () => void
  onSaved: (dishId: string, isCreate: boolean) => void
}

type IngredientFormRow = {
  key: string
  name: string
  quantityText: string
  unit: string
  note: string
}

export type DishFormState = {
  title: string
  category: string
  photo: string | null
  description: string
  minutesText: string
  servingsText: string
  manualKcalText?: string
  signature: boolean
  ingredients: IngredientFormRow[]
  steps: string[]
}

export type StoredDishDraft = {
  form: DishFormState
  aiText: string
  aiPhoto: string | null
  baseVersion: number | null
}

function isIngredientFormRow(value: unknown): value is IngredientFormRow {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return (
    typeof row.key === 'string' &&
    typeof row.name === 'string' &&
    typeof row.quantityText === 'string' &&
    typeof row.unit === 'string' &&
    typeof row.note === 'string'
  )
}

function isDishFormState(value: unknown): value is DishFormState {
  if (!value || typeof value !== 'object') return false
  const form = value as Record<string, unknown>
  return (
    typeof form.title === 'string' &&
    typeof form.category === 'string' &&
    (form.photo === null || typeof form.photo === 'string') &&
    typeof form.description === 'string' &&
    typeof form.minutesText === 'string' &&
    typeof form.servingsText === 'string' &&
    (form.manualKcalText === undefined || typeof form.manualKcalText === 'string') &&
    typeof form.signature === 'boolean' &&
    Array.isArray(form.ingredients) &&
    form.ingredients.every(isIngredientFormRow) &&
    Array.isArray(form.steps) &&
    form.steps.every((step): step is string => typeof step === 'string')
  )
}

/** 校验本机草稿结构；不完整/损坏的草稿直接忽略，不覆盖服务端最新菜谱。 */
export function parseStoredDishDraft(raw: unknown): StoredDishDraft | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (!isDishFormState(value.form)) return null
  if (typeof value.aiText !== 'string') return null
  if (value.aiPhoto !== null && typeof value.aiPhoto !== 'string') return null
  const baseVersion = value.baseVersion
  if (
    baseVersion !== null &&
    (typeof baseVersion !== 'number' || !Number.isInteger(baseVersion) || baseVersion < 1)
  ) {
    return null
  }
  return {
    form: value.form,
    aiText: value.aiText,
    aiPhoto: value.aiPhoto as string | null,
    baseVersion: baseVersion as number | null,
  }
}

/** 编辑草稿保留开始编辑时的版本号；草稿基线版本过旧时保存会走 409 冲突而不是静默覆盖。 */
export function resolveEditDraftBaseVersion(
  savedBaseVersion: number | null | undefined,
  currentVersion: number,
): number {
  if (
    typeof savedBaseVersion === 'number' &&
    Number.isInteger(savedBaseVersion) &&
    savedBaseVersion >= 1
  ) {
    return savedBaseVersion
  }
  return currentVersion
}

export function serializeStoredDishDraft(draft: StoredDishDraft): string {
  return JSON.stringify(draft)
}

function formHasDetails(form: DishFormState): boolean {
  return Boolean(
    form.description ||
      form.minutesText ||
      form.manualKcalText?.trim() ||
      form.ingredients.length > 0 ||
      form.steps.length > 0,
  )
}

function makeRowKey(): string {
  return `row-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function emptyForm(title = '', description = ''): DishFormState {
  return {
    title,
    category: '',
    photo: null,
    description,
    minutesText: '',
    servingsText: '2',
    manualKcalText: '',
    signature: false,
    ingredients: [],
    steps: [],
  }
}

function dishInputToForm(input: DishInput): DishFormState {
  return {
    title: input.title ?? '',
    category: input.category ?? '',
    photo: input.photo ?? null,
    description: input.description ?? '',
    minutesText: typeof input.minutes === 'number' ? String(input.minutes) : '',
    servingsText: typeof input.servings === 'number' ? String(input.servings) : '2',
    manualKcalText:
      typeof input.manualKcal === 'number' && Number.isFinite(input.manualKcal)
        ? String(input.manualKcal)
        : '',
    signature: Boolean(input.signature),
    ingredients: (input.ingredients ?? []).map(item => ({
      key: makeRowKey(),
      name: item.name,
      quantityText: item.quantity === null ? '' : String(item.quantity),
      unit: item.unit || '适量',
      note: item.note ?? '',
    })),
    steps: input.steps ? [...input.steps] : [],
  }
}

function draftSuffix(target: NonNullable<DishEditorTarget>): string {
  if (target.mode === 'edit') return `draft:dish:edit:${encodeURIComponent(target.dishId)}`
  if (target.wishId) return `draft:dish:wish:${encodeURIComponent(target.wishId)}`
  return 'draft:dish:create'
}

function draftKeyForState(
  state: { id: string; me: { id: string } },
  target: NonNullable<DishEditorTarget>,
): string {
  return scopedStorageKey(storageIdentityOf(state), draftSuffix(target))
}

export function DishEditorDrawer({ target, onClose, onSaved }: Props) {
  const { state, executeCommand, isCommandBusy, pushToast } = useApp()

  const [tab, setTab] = useState<'manual' | 'ai'>('manual')
  const [form, setForm] = useState<DishFormState>(() => emptyForm())
  const [showMore, setShowMore] = useState(false)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [baseVersion, setBaseVersion] = useState<number>(1)
  const [conflictDish, setConflictDish] = useState<Dish | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  // AI 整理草稿状态（与主表单隔离保留，失败不丢失）
  const [aiText, setAiText] = useState('')
  const [aiPhoto, setAiPhoto] = useState<string | null>(null)
  const [aiUploading, setAiUploading] = useState(false)
  const [aiConsent, setAiConsent] = useState(false)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiFeedback, setAiFeedback] = useState<{
    source: 'ai' | 'local'
    message: string
    suggestion?: string
  } | null>(null)
  const [aiError, setAiError] = useState<string | null>(null)
  const aiAbortRef = useRef<AbortController | null>(null)

  const existingDish = useMemo(() => {
    if (!state || !target || target.mode !== 'edit') return null
    return state.dishes.find(d => d.id === target.dishId) ?? null
  }, [state, target])

  const categories = useMemo(() => {
    if (!state) return [...DEFAULT_CATEGORIES]
    const existing = state.dishes
      .map(d => d.category.trim())
      .filter(Boolean)
    return Array.from(new Set([...DEFAULT_CATEGORIES, ...existing]))
  }, [state])

  const draftGuardRef = useRef<DraftWriteGuard>(emptyDraftWriteGuard())
  const contextRef = useRef<{
    stateId: string | null
    memberId: string | null
    target: DishEditorTarget
  }>({ stateId: null, memberId: null, target: null })
  contextRef.current = {
    stateId: state?.id ?? null,
    memberId: state?.me?.id ?? null,
    target,
  }

  useEffect(() => {
    if (!target || !state) {
      draftGuardRef.current = emptyDraftWriteGuard()
      return
    }
    const identity = storageIdentityOf(state)
    const suffix = draftSuffix(target)
    const key = scopedStorageKey(identity, suffix)
    const saved = parseStoredDishDraft(readScopedJson<unknown>(identity, suffix, null))
    setFormError(null)
    setConflictDish(null)
    setAiFeedback(null)
    setAiError(null)
    setAiConsent(false)
    setAiLoading(false)
    setTab(target.initialTab ?? 'manual')

    let initialForm: DishFormState
    let initialAiText: string
    let initialAiPhoto: string | null
    let initialBaseVersion = 1
    let initialShowMore = false

    if (target.mode === 'edit' && existingDish) {
      const savedEdit = saved && typeof saved.baseVersion === 'number' ? saved : null
      if (savedEdit) {
        initialForm = {
          ...savedEdit.form,
          manualKcalText: savedEdit.form.manualKcalText ?? '',
        }
        initialBaseVersion = resolveEditDraftBaseVersion(savedEdit.baseVersion, existingDish.version)
        initialShowMore = formHasDetails(initialForm)
      } else {
        initialForm = dishInputToForm(dishToInput(existingDish))
        initialBaseVersion = existingDish.version
        initialShowMore = formHasDetails(initialForm)
      }
      initialAiText = saved?.aiText ?? ''
      initialAiPhoto = saved?.aiPhoto ?? existingDish.photo
    } else if (target.mode === 'create') {
      if (
        saved?.form &&
        (saved.form.title ||
          saved.form.photo ||
          saved.form.ingredients.length > 0 ||
          saved.form.manualKcalText?.trim())
      ) {
        initialForm = {
          ...saved.form,
          manualKcalText: saved.form.manualKcalText ?? '',
        }
        initialShowMore = formHasDetails(initialForm)
      } else {
        initialForm = emptyForm(target.prefillTitle ?? '', target.prefillNote ?? '')
        initialShowMore = Boolean(target.prefillNote)
      }
      const presetAi = [target.prefillTitle, target.prefillNote].filter(Boolean).join('\n')
      initialAiText = saved?.aiText ?? presetAi
      initialAiPhoto = saved?.aiPhoto ?? null
      initialBaseVersion = 1
    } else {
      initialForm = emptyForm()
      initialAiText = ''
      initialAiPhoto = null
      initialBaseVersion = 1
    }

    setForm(initialForm)
    setShowMore(initialShowMore)
    setAiText(initialAiText)
    setAiPhoto(initialAiPhoto)
    setBaseVersion(initialBaseVersion)

    const serialized = serializeStoredDishDraft({
      form: initialForm,
      aiText: initialAiText,
      aiPhoto: initialAiPhoto,
      baseVersion: target.mode === 'edit' ? initialBaseVersion : null,
    })
    draftGuardRef.current = {
      loadedKey: key,
      loadedSerialized: serialized,
      pendingKey: key,
      pendingSerialized: serialized,
    }
  }, [target, existingDish?.id, state?.id, state?.me?.id])

  useEffect(() => {
    if (!target || !state) return
    const identity = storageIdentityOf(state)
    const suffix = draftSuffix(target)
    const key = scopedStorageKey(identity, suffix)
    const draft: StoredDishDraft = {
      form,
      aiText,
      aiPhoto,
      baseVersion: target.mode === 'edit' ? baseVersion : null,
    }
    const serialized = serializeStoredDishDraft(draft)
    const decision = decideScopedDraftWrite(draftGuardRef.current, key, serialized)
    draftGuardRef.current = decision.guard
    if (decision.write) writeScopedJson(identity, suffix, draft)
  }, [target, state, form, aiText, aiPhoto, baseVersion])

  useEffect(() => {
    return () => {
      aiAbortRef.current?.abort()
      aiAbortRef.current = null
    }
  }, [target])

  if (!target || !state) return null

  const isEdit = target.mode === 'edit'
  const lockKey = isEdit ? `editDish:${target.dishId}` : 'addDish'
  const saving = isCommandBusy(lockKey)

  function buildValidatedDishInput(): { ok: true; dish: DishInput } | { ok: false; message: string } {
    const title = form.title.trim()
    if (!title) return { ok: false, message: '请先填写菜名（至少 1 个字）' }
    if (title.length > 60) return { ok: false, message: '菜名不能超过 60 个字符' }
    if (form.category.trim().length > 30) return { ok: false, message: '菜品分类不能超过 30 个字符' }
    if (form.description.trim().length > 1000) return { ok: false, message: '菜品简介不能超过 1000 个字符' }

    let minutes: number | null = null
    if (form.minutesText.trim()) {
      const m = Number(form.minutesText.trim())
      if (!Number.isInteger(m) || m < 1 || m > 1440) {
        return { ok: false, message: '制作耗时请填写 1–1440 的整数分钟，或留空' }
      }
      minutes = m
    }

    let servings = 2
    if (form.servingsText.trim()) {
      const s = Number(form.servingsText.trim())
      if (!Number.isInteger(s) || s < 1 || s > 50) {
        return { ok: false, message: '默认份数请填写 1–50 的整数' }
      }
      servings = s
    }

    const parsedManualKcal = parseManualKcalText(form.manualKcalText ?? '')
    if (parsedManualKcal.kind === 'invalid') {
      return { ok: false, message: parsedManualKcal.message }
    }
    const manualKcal = parsedManualKcal.kind === 'valid' ? parsedManualKcal.value : null

    if (form.ingredients.length > 100) {
      return { ok: false, message: '食材最多添加 100 项' }
    }
    const ingredients: Ingredient[] = []
    for (let i = 0; i < form.ingredients.length; i++) {
      const row = form.ingredients[i]
      const name = row.name.trim()
      if (!name) {
        if (row.quantityText.trim() || row.note.trim()) {
          return { ok: false, message: `第 ${i + 1} 项食材名称不能为空` }
        }
        continue
      }
      if (name.length > 40) return { ok: false, message: `第 ${i + 1} 项食材名称不能超过 40 字` }
      let quantity: number | null = null
      if (row.quantityText.trim()) {
        const q = Number(row.quantityText.trim())
        if (!Number.isFinite(q) || q <= 0 || q > 100000) {
          return { ok: false, message: `第 ${i + 1} 项食材「${name}」用量需大于 0，未知请留空` }
        }
        quantity = q
      }
      const unit = row.unit.trim() || '适量'
      if (unit.length > 20) return { ok: false, message: `第 ${i + 1} 项食材单位不能超过 20 字` }
      const note = row.note.trim()
      if (note.length > 80) return { ok: false, message: `第 ${i + 1} 项食材备注不能超过 80 字` }
      ingredients.push({
        name,
        quantity,
        unit,
        ...(note ? { note } : {}),
      })
    }

    const steps = form.steps.map(s => s.trim()).filter(Boolean)
    if (steps.length > 50) return { ok: false, message: '步骤最多 50 步' }
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].length > 500) {
        return { ok: false, message: `第 ${i + 1} 步不能超过 500 字` }
      }
    }

    const dish = toDishInput({
      title,
      category: form.category.trim(),
      photo: form.photo,
      description: form.description.trim(),
      minutes,
      servings,
      manualKcal,
      ingredients,
      steps,
      signature: form.signature,
    })

    return { ok: true, dish }
  }

  async function handleSave(overrideVersion?: number) {
    setFormError(null)
    if (!target || !state) return
    const saveTarget = target
    const saveIdentity = storageIdentityOf(state)
    const saveSuffix = draftSuffix(saveTarget)
    const saveDraftKey = scopedStorageKey(saveIdentity, saveSuffix)
    const dropSavedDraft = () => {
      removeScopedKey(saveIdentity, saveSuffix)
      if (draftGuardRef.current.loadedKey === saveDraftKey) {
        draftGuardRef.current = emptyDraftWriteGuard()
      }
    }
    if (uploadingPhoto) {
      setFormError('图片还在上传中，请稍等片刻')
      return
    }
    const validated = buildValidatedDishInput()
    if (!validated.ok) {
      setFormError(validated.message)
      return
    }

    if (isEdit && existingDish) {
      const versionToSend = overrideVersion ?? baseVersion
      const res = await executeCommand(
        {
          type: 'editDish',
          id: existingDish.id,
          version: versionToSend,
          dish: validated.dish,
        },
        {
          lockKey,
          silentError: true,
          successText: `已更新「${validated.dish.title}」`,
        },
      )
      if (res.ok) {
        dropSavedDraft()
        onSaved(existingDish.id, false)
        onClose()
        return
      }
      if (res.conflict && res.latestState) {
        const latest = res.latestState.dishes.find(d => d.id === existingDish.id) ?? null
        setConflictDish(latest)
        setFormError('这份菜谱刚刚在另一端更新过，已为你保留当前编辑草稿')
      } else {
        setFormError(res.error.message)
      }
      return
    }

    const res = await executeCommand(
      {
        type: 'addDish',
        dish: validated.dish,
        ...(saveTarget.mode === 'create' && saveTarget.wishId ? { wishId: saveTarget.wishId } : {}),
      },
      {
        lockKey,
        silentError: true,
        successText:
          saveTarget.mode === 'create' && saveTarget.wishId
            ? `已学会并上架「${validated.dish.title}」`
            : `已将「${validated.dish.title}」写入菜单`,
      },
    )
    if (res.ok) {
      dropSavedDraft()
      const created = res.state.dishes[res.state.dishes.length - 1]
      onSaved(created?.id ?? '', true)
      onClose()
      return
    }
    setFormError(res.error.message)
  }

  async function handleRunAi(consent: boolean) {
    const requestContext = contextRef.current
    const requestStateId = requestContext.stateId
    const requestMemberId = requestContext.memberId
    const requestTarget = requestContext.target
    const isStale = () => {
      const current = contextRef.current
      return (
        !current.stateId ||
        current.stateId !== requestStateId ||
        current.memberId !== requestMemberId ||
        current.target !== requestTarget
      )
    }
    setAiError(null)
    setAiFeedback(null)
    if (aiUploading) {
      setAiError('图片还在上传中，请稍候')
      return
    }
    const cleanText = aiText.trim()
    if (!cleanText && !aiPhoto) {
      setAiError('请先粘贴菜谱文字，或上传一张菜谱截图 / 成品照')
      return
    }
    if (consent && !aiConsent) {
      setAiError('请先勾选下方的外发授权说明，或直接使用「不发外部，用本地规则整理」')
      return
    }

    aiAbortRef.current?.abort()
    const controller = new AbortController()
    aiAbortRef.current = controller
    setAiLoading(true)

    try {
      const result = await callAi(
        {
          task: 'draft',
          ...(cleanText ? { text: cleanText } : {}),
          ...(aiPhoto ? { photo: aiPhoto } : {}),
          consent,
        },
        controller.signal,
      )
      if (isStale()) return
      setAiFeedback({
        source: result.source,
        message: result.message,
        suggestion: result.suggestion,
      })
      if (result.draft) {
        const merged = dishInputToForm(result.draft)
        // AI 不参与热量估算也不覆盖用户已填写的整份手填热量
        setForm(prev => ({
          ...merged,
          photo: merged.photo ?? aiPhoto ?? prev.photo,
          manualKcalText: prev.manualKcalText ?? '',
        }))
        setShowMore(true)
        setTab('manual')
        pushToast({
          kind: result.source === 'ai' ? 'success' : 'info',
          text: '已回填菜谱草稿，核对无误后保存即可',
        })
      }
    } catch (err) {
      if (isStale()) return
      if (err instanceof ApiError && err.code === 'ABORTED') {
        setAiError('已取消本次整理，原有文字和照片都还保留着')
      } else {
        const msg = err instanceof ApiError ? err.message : '整理助手暂时没连上'
        setAiError(`${msg}。已为你保留文字和照片，可直接切回手动保存。`)
      }
    } finally {
      if (!isStale()) setAiLoading(false)
      if (aiAbortRef.current === controller) aiAbortRef.current = null
    }
  }

  function handleAdoptLatest() {
    if (!conflictDish || !target || !state) return
    const identity = storageIdentityOf(state)
    const suffix = draftSuffix(target)
    const key = scopedStorageKey(identity, suffix)
    removeScopedKey(identity, suffix)
    const nextForm = dishInputToForm(dishToInput(conflictDish))
    setBaseVersion(conflictDish.version)
    setForm(nextForm)
    setConflictDish(null)
    setFormError(null)
    const serialized = serializeStoredDishDraft({
      form: nextForm,
      aiText,
      aiPhoto,
      baseVersion: conflictDish.version,
    })
    draftGuardRef.current = {
      loadedKey: key,
      loadedSerialized: serialized,
      pendingKey: key,
      pendingSerialized: serialized,
    }
  }

  function addIngredientRow() {
    setForm(prev => ({
      ...prev,
      ingredients: [
        ...prev.ingredients,
        { key: makeRowKey(), name: '', quantityText: '', unit: '适量', note: '' },
      ],
    }))
  }

  function updateIngredientRow(key: string, patch: Partial<IngredientFormRow>) {
    setForm(prev => ({
      ...prev,
      ingredients: prev.ingredients.map(row => (row.key === key ? { ...row, ...patch } : row)),
    }))
  }

  function removeIngredientRow(key: string) {
    setForm(prev => ({
      ...prev,
      ingredients: prev.ingredients.filter(row => row.key !== key),
    }))
  }

  function addStepRow() {
    setForm(prev => ({ ...prev, steps: [...prev.steps, ''] }))
  }

  function updateStep(index: number, value: string) {
    setForm(prev => ({
      ...prev,
      steps: prev.steps.map((s, idx) => (idx === index ? value : s)),
    }))
  }

  function removeStep(index: number) {
    setForm(prev => ({
      ...prev,
      steps: prev.steps.filter((_, idx) => idx !== index),
    }))
  }

  const drawerTitle = isEdit
    ? `编辑 · ${existingDish?.title ?? '菜谱'}`
    : target.wishId
      ? '学会了 · 正式上架'
      : '添一道新菜'

  const previewServingsRaw = Number(form.servingsText.trim())
  const previewServings =
    form.servingsText.trim() &&
    Number.isInteger(previewServingsRaw) &&
    previewServingsRaw >= 1 &&
    previewServingsRaw <= 50
      ? previewServingsRaw
      : 2
  const manualKcalState = parseManualKcalText(form.manualKcalText ?? '')
  const previewIngredients: Ingredient[] = form.ingredients
    .map(row => {
      const name = row.name.trim()
      if (!name) return null
      const qRaw = row.quantityText.trim()
      const qNum = qRaw ? Number(qRaw) : Number.NaN
      const quantity = Number.isFinite(qNum) && qNum > 0 && qNum <= 100000 ? qNum : null
      return {
        name,
        quantity,
        unit: row.unit.trim() || '适量',
      }
    })
    .filter((entry): entry is Ingredient => entry !== null)
  const livePreviewEnergy =
    manualKcalState.kind === 'valid'
      ? dishEnergy(
          {
            title: form.title.trim() || '新菜品',
            servings: previewServings,
            manualKcal: manualKcalState.value,
            ingredients: previewIngredients,
          },
          previewServings,
        )
      : previewIngredients.length === 0
        ? { kcal: null, missing: [], source: 'unknown' as const }
        : dishEnergy(
            {
              title: form.title.trim() || '新菜品',
              servings: previewServings,
              manualKcal: null,
              ingredients: previewIngredients,
            },
            previewServings,
          )
  const previewCompactHint =
    livePreviewEnergy.kcal !== null
      ? formatApproxKcal(livePreviewEnergy.kcal, manualKcalState.kind === 'valid')
      : null

  return (
    <Drawer
      open={Boolean(target)}
      onClose={onClose}
      title={drawerTitle}
      subtitle={
        isEdit
          ? '草稿自动暂存本机'
          : '菜名即可上架，照片与做法随做随补'
      }
      footer={
        tab === 'manual' ? (
          <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              收起
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving || uploadingPhoto}
              onClick={() => void handleSave()}
            >
              {saving
                ? '正在保存…'
                : isEdit
                  ? '保存修改'
                  : target.wishId
                    ? '保存并解锁愿望'
                    : '直接上架'}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setTab('manual')}
          >
            切回手动保存
          </button>
        )
      }
    >
      {/* 双轨切换 */}
      <div className="tab-underline-bar" style={{ paddingLeft: 0, marginBottom: 16 }}>
        <button
          type="button"
          className={`tab-underline-item ${tab === 'manual' ? 'active' : ''}`}
          onClick={() => setTab('manual')}
        >
          {isEdit ? '编辑菜谱' : '拍照轻录（推荐）'}
        </button>
        <button
          type="button"
          className={`tab-underline-item ${tab === 'ai' ? 'active' : ''}`}
          onClick={() => setTab('ai')}
        >
          <SparkleIcon size={15} />
          <span>AI 拍照 / 文字整理</span>
        </button>
      </div>

      {/* 409 冲突对比保稿提示 */}
      {conflictDish && (
        <div className="notice notice-amber" style={{ marginBottom: 14 }}>
          <div style={{ fontWeight: 600 }}>另一端刚更新过「{conflictDish.title}」</div>
          <div style={{ fontSize: 12 }}>
            当前服务端最新版本：v{conflictDish.version}（分类：{conflictDish.category || '未填'}，
            {conflictDish.ingredients.length} 项食材，{conflictDish.steps.length} 步做法
            {typeof conflictDish.manualKcal === 'number'
              ? `，手填热量 ${formatKcal(conflictDish.manualKcal)}`
              : ''}
            ）
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
            <button
              type="button"
              className="btn btn-compact btn-primary"
              disabled={saving}
              onClick={() => void handleSave(conflictDish.version)}
            >
              用我的草稿覆盖保存 (v{conflictDish.version})
            </button>
            <button
              type="button"
              className="btn btn-compact btn-secondary"
              onClick={handleAdoptLatest}
            >
              放弃草稿，采用最新版
            </button>
          </div>
        </div>
      )}

      {aiFeedback && (
        <div className="notice notice-olive" style={{ marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="tag tag-olive">
              {aiFeedback.source === 'ai' ? 'AI 整理' : '本地降级整理'}
            </span>
            <span>{aiFeedback.message}</span>
          </div>
          {aiFeedback.suggestion && (
            <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
              参考小贴士：{aiFeedback.suggestion}
            </div>
          )}
        </div>
      )}

      {tab === 'ai' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="field">
            <span className="field-label">
              <span>粘贴菜谱文字（做法、配料表或笔记）</span>
              <span className="field-hint">{aiText.length}/4000</span>
            </span>
            <textarea
              className="textarea"
              rows={5}
              maxLength={4000}
              placeholder="把朋友圈、菜谱截图文字或自己的零散笔记贴进来…"
              value={aiText}
              onChange={e => setAiText(e.target.value)}
            />
          </div>

          <div className="field">
            <span className="field-label">
              <span>或上传一张菜谱截图 / 成品照片</span>
              <span className="field-hint">可选</span>
            </span>
            <PhotoUploader
              value={aiPhoto}
              onChange={setAiPhoto}
              emptyText="选择菜谱截图或成品照"
              compact
              onUploadingChange={setAiUploading}
            />
          </div>

          <div className="notice" style={{ background: 'var(--bg-paper)' }}>
            <div style={{ fontWeight: 600, fontSize: 13 }}>外发数据范围说明</div>
            <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
              授权外部整理时，仅发送你上方填写的这段文字与去元数据后的图片；绝不外发你的口令、昵称、邀请码、餐厅 ID 或原始餐后评价。不授权或无外部模型时，仍可使用本地规则梳理草稿。整理结果不会自动填写或改动手填热量。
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
                checked={aiConsent}
                onChange={e => setAiConsent(e.target.checked)}
                style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
              />
              <span>我了解外发范围，授权发送给外部模型整理草稿</span>
            </label>
          </div>

          {aiError && (
            <div className="notice notice-amber">
              <span>{aiError}</span>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {aiLoading ? (
              <button
                type="button"
                className="btn btn-secondary btn-block"
                onClick={() => aiAbortRef.current?.abort()}
              >
                正在整理草稿，点此取消
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  disabled={aiUploading || !aiConsent}
                  onClick={() => void handleRunAi(true)}
                >
                  <SparkleIcon size={16} />
                  <span>
                    {state.ai.text || state.ai.vision
                      ? '授权 AI 整理为菜谱草稿'
                      : '尝试外部整理（未配模型将自动本地降级）'}
                  </span>
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-block"
                  disabled={aiUploading}
                  onClick={() => void handleRunAi(false)}
                >
                  不发外部，用本地规则快速整理
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div>
          <div className="field">
            <span className="field-label">
              <span>菜品照片（建议配一张实拍）</span>
              <span className="field-hint">可先空着，做完再补</span>
            </span>
            <PhotoUploader
              value={form.photo}
              onChange={photo => setForm(prev => ({ ...prev, photo }))}
              emptyText="拍一道刚出锅的菜，或从相册挑"
              onUploadingChange={setUploadingPhoto}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="dish-title-input">
              <span>菜名 *</span>
              <span className="field-hint tabular">{form.title.length}/60</span>
            </label>
            <input
              id="dish-title-input"
              className="input"
              type="text"
              maxLength={60}
              placeholder="例如：糖醋小排、番茄滑蛋"
              value={form.title}
              onChange={e => setForm(prev => ({ ...prev, title: e.target.value }))}
            />
          </div>

          <div className="field">
            <span className="field-label">分类（点选或手填）</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
              {categories.map(cat => (
                <button
                  key={cat}
                  type="button"
                  className={`cat-chip ${form.category === cat ? 'active' : ''}`}
                  style={{ border: '1px solid var(--line-hairline)' }}
                  onClick={() =>
                    setForm(prev => ({ ...prev, category: prev.category === cat ? '' : cat }))
                  }
                >
                  {cat}
                </button>
              ))}
            </div>
            <input
              className="input input-inline"
              type="text"
              maxLength={30}
              placeholder="自定义分类，例如：下酒菜（可选）"
              value={form.category}
              onChange={e => setForm(prev => ({ ...prev, category: e.target.value }))}
            />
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
              marginBottom: 14,
            }}
          >
            <div>
              <div style={{ fontSize: 14, fontWeight: 500 }}>设为本店招牌菜</div>
              <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                会在菜单「招牌」栏目与封面角标醒目展示
              </div>
            </div>
            <input
              type="checkbox"
              checked={form.signature}
              onChange={e => setForm(prev => ({ ...prev, signature: e.target.checked }))}
              style={{ width: 20, height: 20, accentColor: 'var(--accent)' }}
            />
          </label>

          {/* 可选详情折叠 */}
          <button
            type="button"
            className="btn btn-subtle btn-block"
            style={{ justifyContent: 'space-between', marginBottom: showMore ? 14 : 0 }}
            onClick={() => setShowMore(v => !v)}
          >
            <span>
              {showMore ? '收起简介、食材、热量与步骤' : '补充食材、热量与步骤（可选）'}
            </span>
            <span className="tabular" style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
              {form.ingredients.length} 料
              {previewCompactHint ? ` · ${previewCompactHint}` : ''}
              {` · ${form.steps.length} 步`}
            </span>
          </button>

          {showMore && (
            <div style={{ paddingTop: 4 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div className="field">
                  <label className="field-label" htmlFor="dish-minutes">
                    <span>耗时（分钟）</span>
                  </label>
                  <input
                    id="dish-minutes"
                    className="input input-inline tabular"
                    type="number"
                    min={1}
                    max={1440}
                    placeholder="如 25"
                    value={form.minutesText}
                    onChange={e => setForm(prev => ({ ...prev, minutesText: e.target.value }))}
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="dish-servings">
                    <span>默认份数</span>
                  </label>
                  <input
                    id="dish-servings"
                    className="input input-inline tabular"
                    type="number"
                    min={1}
                    max={50}
                    value={form.servingsText}
                    onChange={e => setForm(prev => ({ ...prev, servingsText: e.target.value }))}
                  />
                </div>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="dish-desc">
                  <span>风味描述 / 主厨说明</span>
                  <span className="field-hint">{form.description.length}/1000</span>
                </label>
                <textarea
                  id="dish-desc"
                  className="textarea"
                  rows={2}
                  maxLength={1000}
                  placeholder="口味特点、适合搭配的菜、来源回忆…"
                  value={form.description}
                  onChange={e => setForm(prev => ({ ...prev, description: e.target.value }))}
                />
              </div>

              {/* 食材列表 */}
              <div className="field">
                <div className="field-label">
                  <span>食材清单（用量留空则按「适量」保存）</span>
                  <button
                    type="button"
                    className="btn btn-compact btn-secondary"
                    onClick={addIngredientRow}
                  >
                    <PlusIcon size={14} />
                    <span>加食材</span>
                  </button>
                </div>

                {form.ingredients.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {form.ingredients.map(row => {
                      const needCheck = !row.quantityText.trim()
                      const cleanName = row.name.trim()
                      const qNum = needCheck ? Number.NaN : Number(row.quantityText.trim())
                      const rowEnergy =
                        cleanName && manualKcalState.kind !== 'valid'
                          ? inspectIngredientEnergy(
                              {
                                name: cleanName,
                                quantity:
                                  Number.isFinite(qNum) && qNum > 0 && qNum <= 100000 ? qNum : null,
                                unit: row.unit.trim() || '适量',
                              },
                              previewServings,
                              previewServings,
                            )
                          : null
                      return (
                        <div
                          key={row.key}
                          style={{
                            padding: 10,
                            borderRadius: 'var(--radius-media)',
                            border: '1px solid var(--line-hairline)',
                            background: needCheck ? 'var(--amber-tint)' : 'var(--bg-paper)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                          }}
                        >
                          <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 0.8fr 0.8fr auto', gap: 6, alignItems: 'center' }}>
                            <input
                              className="input input-inline"
                              type="text"
                              maxLength={40}
                              placeholder="食材名"
                              value={row.name}
                              onChange={e => updateIngredientRow(row.key, { name: e.target.value })}
                            />
                            <input
                              className="input input-inline tabular"
                              type="number"
                              step="any"
                              min={0}
                              placeholder="数量"
                              value={row.quantityText}
                              onChange={e => updateIngredientRow(row.key, { quantityText: e.target.value })}
                            />
                            <input
                              className="input input-inline"
                              type="text"
                              list="dish-ingredient-units"
                              maxLength={20}
                              placeholder="单位/适量"
                              value={row.unit}
                              onChange={e => updateIngredientRow(row.key, { unit: e.target.value })}
                            />
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label="删除此食材"
                              onClick={() => removeIngredientRow(row.key)}
                              style={{ minWidth: 36, minHeight: 36 }}
                            >
                              <TrashIcon size={15} />
                            </button>
                          </div>
                          <input
                            className="input input-inline"
                            type="text"
                            maxLength={80}
                            placeholder="处理说明（如 去壳净重、切块、拍蒜，可选）"
                            value={row.note}
                            onChange={e => updateIngredientRow(row.key, { note: e.target.value })}
                            style={{ fontSize: 13, minHeight: 34, padding: '4px 8px' }}
                          />
                          {(needCheck || rowEnergy) && (
                            <div className="energy-row-meta">
                              {needCheck ? (
                                <span style={{ color: 'var(--amber-ink)' }}>
                                  未填量 · 按{row.unit.trim() || '适量'}
                                </span>
                              ) : (
                                <span />
                              )}
                              {rowEnergy && (
                                <span
                                  className="tabular"
                                  style={{
                                    color:
                                      rowEnergy.status === 'missing'
                                        ? 'var(--amber-ink)'
                                        : rowEnergy.status === 'counted'
                                          ? 'var(--olive-ink)'
                                          : 'var(--ink-tertiary)',
                                  }}
                                >
                                  {rowEnergy.status === 'counted'
                                    ? `已计入 · ${formatApproxKcal(rowEnergy.kcal)}`
                                    : rowEnergy.status === 'zero'
                                      ? '已计入 · 0 千卡'
                                      : `未计热量 · ${rowEnergy.reason}`}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                    <datalist id="dish-ingredient-units">
                      <option value="克" />
                      <option value="g" />
                      <option value="千克" />
                      <option value="kg" />
                      <option value="斤" />
                      <option value="两" />
                      <option value="个" />
                      <option value="瓣" />
                      <option value="根" />
                      <option value="ml" />
                      <option value="勺" />
                      <option value="适量" />
                    </datalist>
                  </div>
                )}
              </div>

              {/* 热量预估与整份手填覆盖 */}
              <div className="energy-editor-box">
                <EnergySummary energy={livePreviewEnergy} servings={previewServings} />

                <div className="field" style={{ marginBottom: 0 }}>
                  <label className="field-label" htmlFor="dish-manual-kcal">
                    <span>整份菜谱总热量（千卡，可选）</span>
                    {Boolean((form.manualKcalText ?? '').trim()) && (
                      <button
                        type="button"
                        className="btn btn-compact btn-ghost"
                        style={{ minHeight: 28, padding: '0 6px', fontSize: 12 }}
                        onClick={() => setForm(prev => ({ ...prev, manualKcalText: '' }))}
                      >
                        清空，恢复食材估算
                      </button>
                    )}
                  </label>
                  <div className="energy-manual-row">
                    <input
                      id="dish-manual-kcal"
                      className="input input-inline tabular"
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder={`按整份 ${previewServings} 人份填写（0–100000，留空按食材算）`}
                      value={form.manualKcalText ?? ''}
                      onChange={e =>
                        setForm(prev => ({ ...prev, manualKcalText: e.target.value }))
                      }
                    />
                    <span className="energy-manual-unit">千卡</span>
                  </div>
                  {manualKcalState.kind === 'invalid' && (
                    <div className="energy-field-error">{manualKcalState.message}</div>
                  )}
                  <p className="energy-guidance">
                    {manualKcalState.kind === 'valid'
                      ? `当前以手填的整份（${previewServings} 人份）总热量为准，清空后即恢复按食材估算；改动配料或份数时请记得核对。`
                      : '手头有可信整菜热量时可直接填入（填 0 也有效）；按食材算需填写可食部克重（如去壳去骨净重，大米生重、米饭熟重；支持 克/g/千克/kg/斤/两；个/勺/ml/适量不折算，清水与食盐计为 0 千卡）。'}
                  </p>
                </div>
              </div>

              {/* 做法步骤 */}
              <div className="field">
                <div className="field-label">
                  <span>做法步骤</span>
                  <button
                    type="button"
                    className="btn btn-compact btn-secondary"
                    onClick={addStepRow}
                  >
                    <PlusIcon size={14} />
                    <span>加一步</span>
                  </button>
                </div>

                {form.steps.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {form.steps.map((step, idx) => (
                      <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                        <span
                          className="serif tabular"
                          style={{
                            minWidth: 24,
                            paddingTop: 10,
                            fontSize: 14,
                            color: 'var(--ink-tertiary)',
                          }}
                        >
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <textarea
                          className="textarea"
                          rows={2}
                          maxLength={500}
                          placeholder={`第 ${idx + 1} 步做法`}
                          value={step}
                          onChange={e => updateStep(idx, e.target.value)}
                          style={{ minHeight: 62 }}
                        />
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`删除第 ${idx + 1} 步`}
                          onClick={() => removeStep(idx)}
                        >
                          <TrashIcon size={15} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {formError && (
            <div className="notice notice-danger" style={{ marginTop: 12 }}>
              <span>{formError}</span>
            </div>
          )}
        </div>
      )}
    </Drawer>
  )
}
