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
import '../styles/menu-ux.css'
import '../styles/ux-polish.css'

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

let ingredientRowSeq = 0

function makeRowKey(): string {
  ingredientRowSeq += 1
  return `row-${Date.now().toString(36)}-${ingredientRowSeq.toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

const SINGLE_ROW_UNIT_PATTERN =
  'kg|g|mg|ml|l|克|千克|公斤|毫克|市斤|斤|市两|两|毫升|升|大勺|小勺|汤匙|茶匙|个|颗|根|条|片|块|瓣|把|碗|杯|勺|只|棵|头|朵|袋|包|盒|瓶|罐|撮|份|张|段'

const QUALITATIVE_AMOUNT_RE = /^(适量|少许|少量|一点点?|若干|待补充)$/

type ParsedIngredientQuantity =
  | { kind: 'empty'; quantity: null; unit: string; extractedUnit: null }
  | { kind: 'qualitative'; quantity: null; unit: string; extractedUnit: string }
  | { kind: 'number'; quantity: number; normalizedQtyText: string; unit: string; extractedUnit: string | null }
  | { kind: 'invalid'; message: string }

function parseSmallChineseNumber(raw: string): number | null {
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw)
  const digits: Record<string, number> = {
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  }
  if (raw === '十') return 10
  if (raw.length === 1) return digits[raw] ?? null
  if (raw.includes('十')) {
    const [tensRaw, onesRaw] = raw.split('十')
    const tens = tensRaw ? digits[tensRaw] : 1
    const ones = onesRaw ? digits[onesRaw] : 0
    if (tens === undefined || ones === undefined) return null
    return tens * 10 + ones
  }
  return null
}

function formatParsedQtyText(quantity: number): string {
  const rounded = Math.round(quantity * 1000) / 1000
  return String(rounded)
}

/** 解析单行食材用量，支持纯数字、分数、常见「150克」「半根」「1个半」「少许」连单位输入。 */
function parseIngredientQuantityInput(
  rawQuantityText: string,
  currentUnit: string,
): ParsedIngredientQuantity {
  const cleanUnit = currentUnit.normalize('NFKC').trim() || '适量'
  const text = rawQuantityText.normalize('NFKC').trim()
  if (!text) {
    return { kind: 'empty', quantity: null, unit: cleanUnit, extractedUnit: null }
  }
  if (QUALITATIVE_AMOUNT_RE.test(text)) {
    return { kind: 'qualitative', quantity: null, unit: text, extractedUnit: text }
  }

  // 纯数字（拒绝科学计数法等模糊写法）
  if (/^[+-]?\d+(?:\.\d+)?$/.test(text)) {
    const q = Number(text)
    if (!Number.isFinite(q) || q <= 0 || q > 100000) {
      return { kind: 'invalid', message: '用量需大于 0 且不超过 100000，未知可留空' }
    }
    return {
      kind: 'number',
      quantity: q,
      normalizedQtyText: formatParsedQtyText(q),
      unit: cleanUnit,
      extractedUnit: null,
    }
  }

  // 分数或分数 + 单位（如 1/2、1/2根）
  const fractionMatch = text.match(
    new RegExp(`^(\\d+)\\s*/\\s*(\\d+)\\s*(${SINGLE_ROW_UNIT_PATTERN})?$`, 'i'),
  )
  if (fractionMatch) {
    const num = Number(fractionMatch[1])
    const den = Number(fractionMatch[2])
    const unitPart = fractionMatch[3] ?? null
    if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0 || num <= 0) {
      return { kind: 'invalid', message: '分数用量无效，可改写为如「0.5」或「半根」' }
    }
    const q = num / den
    if (!Number.isFinite(q) || q <= 0 || q > 100000) {
      return { kind: 'invalid', message: '用量需大于 0 且不超过 100000' }
    }
    return {
      kind: 'number',
      quantity: q,
      normalizedQtyText: formatParsedQtyText(q),
      unit: unitPart || cleanUnit,
      extractedUnit: unitPart,
    }
  }

  // 纯「半」或「半 + 单位」（如 半根、半勺）
  if (text === '半') {
    return {
      kind: 'number',
      quantity: 0.5,
      normalizedQtyText: '0.5',
      unit: cleanUnit,
      extractedUnit: null,
    }
  }
  const halfMatch = text.match(new RegExp(`^半个?\\s*(${SINGLE_ROW_UNIT_PATTERN})$`, 'i'))
  if (halfMatch) {
    return {
      kind: 'number',
      quantity: 0.5,
      normalizedQtyText: '0.5',
      unit: halfMatch[1],
      extractedUnit: halfMatch[1],
    }
  }

  // 「一/1个半」「两根半」等含半单位
  const andHalfMatch = text.match(
    new RegExp(`^(\\d+|[一二两三四五六七八九十]{1,3})\\s*(${SINGLE_ROW_UNIT_PATTERN})\\s*半$`, 'i'),
  )
  if (andHalfMatch) {
    const base = parseSmallChineseNumber(andHalfMatch[1])
    if (base !== null && base >= 0) {
      const q = base + 0.5
      if (q > 0 && q <= 100000) {
        return {
          kind: 'number',
          quantity: q,
          normalizedQtyText: formatParsedQtyText(q),
          unit: andHalfMatch[2],
          extractedUnit: andHalfMatch[2],
        }
      }
    }
  }

  // 数字或中文数 + 单位（如 150克、150 g、两勺、2.5斤）
  const numWithUnit = text.match(
    new RegExp(`^(\\d+(?:\\.\\d+)?|[一二两三四五六七八九十]{1,3})\\s*(${SINGLE_ROW_UNIT_PATTERN})$`, 'i'),
  )
  if (numWithUnit) {
    const q = parseSmallChineseNumber(numWithUnit[1])
    if (q === null || !Number.isFinite(q) || q <= 0 || q > 100000) {
      return { kind: 'invalid', message: '用量需大于 0 且不超过 100000' }
    }
    return {
      kind: 'number',
      quantity: q,
      normalizedQtyText: formatParsedQtyText(q),
      unit: numWithUnit[2],
      extractedUnit: numWithUnit[2],
    }
  }

  // 仅中文数字（无单位，如「两」「三」）
  const pureCn = parseSmallChineseNumber(text)
  if (pureCn !== null && pureCn > 0 && pureCn <= 100000) {
    return {
      kind: 'number',
      quantity: pureCn,
      normalizedQtyText: formatParsedQtyText(pureCn),
      unit: cleanUnit,
      extractedUnit: null,
    }
  }

  return {
    kind: 'invalid',
    message: '未识别的用量格式，可填数字或如「150克」「半根」「2勺」，未知请留空',
  }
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
  const { state, isOnline, executeCommand, isCommandBusy, pushToast } = useApp()

  const [tab, setTab] = useState<'manual' | 'ai'>('manual')
  const [form, setForm] = useState<DishFormState>(() => emptyForm())
  const [showMore, setShowMore] = useState(false)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [baseVersion, setBaseVersion] = useState<number>(1)
  const [conflictDish, setConflictDish] = useState<Dish | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [validationAttempted, setValidationAttempted] = useState(false)

  // AI 整理草稿状态（与主表单隔离保留，失败不丢失）
  const [aiText, setAiText] = useState('')
  const [aiPhoto, setAiPhoto] = useState<string | null>(null)
  const [aiUploading, setAiUploading] = useState(false)
  const [aiConsent, setAiConsent] = useState(false)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiFeedback, setAiFeedback] = useState<{
    source: 'ai' | 'local'
    requestedExternal: boolean
    original: DishFormState
    applied: DishFormState | null
    message: string
    suggestion?: string
    ingredientCount: number
    stepCount: number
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
      setAiFeedback(null)
      return
    }
    const identity = storageIdentityOf(state)
    const suffix = draftSuffix(target)
    const key = scopedStorageKey(identity, suffix)
    const saved = parseStoredDishDraft(readScopedJson<unknown>(identity, suffix, null))
    setFormError(null)
    setValidationAttempted(false)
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
      initialAiText = savedEdit?.aiText ?? ''
      initialAiPhoto = savedEdit?.aiPhoto ?? null
    } else if (target.mode === 'create') {
      if (saved?.form) {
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

  const canUseAi = aiPhoto ? state.ai.vision : state.ai.text
  const isEdit = target.mode === 'edit'
  const lockKey = isEdit ? `editDish:${target.dishId}` : 'addDish'
  const saving = isCommandBusy(lockKey)

  function buildValidatedDishInput():
    | { ok: true; dish: DishInput }
    | { ok: false; message: string; expandDetails?: boolean } {
    const title = form.title.trim()
    if (!title) return { ok: false, message: '请先填写菜名（至少 1 个字）' }
    if (title.length > 60) return { ok: false, message: '菜名不能超过 60 个字符' }
    if (form.category.trim().length > 30) return { ok: false, message: '菜品分类不能超过 30 个字符' }
    if (form.description.trim().length > 1000) {
      return { ok: false, message: '菜品简介不能超过 1000 个字符', expandDetails: true }
    }

    let minutes: number | null = null
    if (form.minutesText.trim()) {
      const m = Number(form.minutesText.trim())
      if (!Number.isInteger(m) || m < 1 || m > 1440) {
        return { ok: false, message: '制作耗时请填写 1–1440 的整数分钟，或留空', expandDetails: true }
      }
      minutes = m
    }

    let servings = 2
    if (form.servingsText.trim()) {
      const s = Number(form.servingsText.trim())
      if (!Number.isInteger(s) || s < 1 || s > 50) {
        return { ok: false, message: '默认份数请填写 1–50 的整数', expandDetails: true }
      }
      servings = s
    }

    const parsedManualKcal = parseManualKcalText(form.manualKcalText ?? '')
    if (parsedManualKcal.kind === 'invalid') {
      return { ok: false, message: parsedManualKcal.message, expandDetails: true }
    }
    const manualKcal = parsedManualKcal.kind === 'valid' ? parsedManualKcal.value : null

    if (form.ingredients.length > 100) {
      return { ok: false, message: '食材最多添加 100 项', expandDetails: true }
    }
    const ingredients: Ingredient[] = []
    for (let i = 0; i < form.ingredients.length; i++) {
      const row = form.ingredients[i]
      const name = row.name.trim()
      if (!name) {
        // 严禁静默丢弃用户新加但未填名的食材行，避免内容悄悄丢失
        return {
          ok: false,
          message: `第 ${i + 1} 项食材尚未填写名称；不需要这行请先点击删除`,
          expandDetails: true,
        }
      }
      if (name.length > 40) {
        return { ok: false, message: `第 ${i + 1} 项食材名称不能超过 40 字`, expandDetails: true }
      }
      const parsedAmount = parseIngredientQuantityInput(row.quantityText, row.unit)
      if (parsedAmount.kind === 'invalid') {
        return {
          ok: false,
          message: `第 ${i + 1} 项食材「${name}」：${parsedAmount.message}`,
          expandDetails: true,
        }
      }
      const quantity = parsedAmount.quantity
      const unit = parsedAmount.unit.trim() || '适量'
      if (unit.length > 20) {
        return { ok: false, message: `第 ${i + 1} 项食材单位不能超过 20 字`, expandDetails: true }
      }
      const note = row.note.trim()
      if (note.length > 80) {
        return { ok: false, message: `第 ${i + 1} 项食材备注不能超过 80 字`, expandDetails: true }
      }
      ingredients.push({
        name,
        quantity,
        unit,
        ...(note ? { note } : {}),
      })
    }

    const steps = form.steps.map(s => s.trim()).filter(Boolean)
    if (steps.length > 50) return { ok: false, message: '步骤最多 50 步', expandDetails: true }
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].length > 500) {
        return { ok: false, message: `第 ${i + 1} 步不能超过 500 字`, expandDetails: true }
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

  // 首次提交后跟随输入重新校验，避免已改正的食材仍挂着原来的错误。
  const validation = validationAttempted && !formError ? buildValidatedDishInput() : null
  const currentError = formError ?? (validation && !validation.ok ? validation.message : null)

  async function handleSave(overrideVersion?: number) {
    if (saving) return
    setFormError(null)
    setValidationAttempted(true)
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
    if (uploadingPhoto || aiUploading) {
      setFormError('图片还在上传中，请稍等片刻')
      return
    }
    const validated = buildValidatedDishInput()
    if (!validated.ok) {
      if (validated.expandDetails) setShowMore(true)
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
    if (consent && !canUseAi) {
      setAiError('暂时无法用外部 AI 整理这份资料。可以用餐厅内置规则整理文字。')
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
      if (isStale() || controller.signal.aborted || controller !== aiAbortRef.current) return
      const draft = result.draft
      const merged = draft && dishInputToForm(draft)
      // 只覆盖确实整理出的内容。部分文字草稿不能抹掉已有做法、份数和封面。
      const applied: DishFormState | null = merged && draft ? {
        ...form,
        title: merged.title || form.title,
        photo: form.photo ?? merged.photo ?? aiPhoto,
        category: merged.category || form.category,
        description: merged.description || form.description,
        minutesText: merged.minutesText || form.minutesText,
        servingsText: draft.servings === undefined ? form.servingsText : merged.servingsText,
        ingredients: merged.ingredients.length ? merged.ingredients : form.ingredients,
        steps: merged.steps.length ? merged.steps : form.steps,
      } : null
      const draftIngredientsCount = draft?.ingredients?.length ?? 0
      const draftStepsCount = draft?.steps?.length ?? 0
      setAiFeedback({
        source: result.source,
        requestedExternal: consent,
        original: form,
        applied,
        message: result.message,
        suggestion: result.suggestion,
        ingredientCount: draftIngredientsCount,
        stepCount: draftStepsCount,
      })
      if (applied) {
        setForm(applied)
        setValidationAttempted(false)
        setShowMore(true)
        setTab('manual')
        setFormError(null)
        pushToast({
          kind: result.source === 'ai' ? 'success' : 'info',
          text:
            result.source === 'ai'
              ? '已回填在线 AI 整理的菜谱草稿，可随时编辑修改'
              : draftIngredientsCount > 0 || draftStepsCount > 0
                ? '已回填本地整理草稿，核对修改后即可保存'
                : '已填好菜名，食材和步骤可以稍后补充',
        })
      }
    } catch (err) {
      if (isStale() || controller !== aiAbortRef.current) return
      if (err instanceof ApiError && err.code === 'ABORTED') {
        setAiError('已取消本次整理，原有文字和照片都还保留着')
      } else {
        const msg = err instanceof ApiError ? err.message : '整理助手暂时没连上'
        setAiError(`${msg}。已为你保留文字和照片，可直接切回手动保存。`)
      }
    } finally {
      if (!isStale() && controller === aiAbortRef.current) {
        setAiLoading(false)
        setAiConsent(false)
      }
      if (aiAbortRef.current === controller) aiAbortRef.current = null
    }
  }

  function handleAdoptLatest() {
    if (saving || !conflictDish || !target || !state) return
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
      const parsed = parseIngredientQuantityInput(row.quantityText, row.unit)
      if (parsed.kind === 'invalid') return null
      return {
        name,
        quantity: parsed.quantity,
        unit: parsed.unit.trim() || '适量',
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
    livePreviewEnergy.kcal === null
      ? livePreviewEnergy.missing.length > 0
        ? '热量待补'
        : null
      : livePreviewEnergy.missing.length > 0
        ? `仅已知部分 · 缺 ${livePreviewEnergy.missing.length} 项`
        : livePreviewEnergy.kcal === 0
          ? manualKcalState.kind === 'valid'
            ? '手填 0 千卡'
            : '确认 0 千卡'
          : formatApproxKcal(livePreviewEnergy.kcal, manualKcalState.kind === 'valid')

  return (
    <Drawer
      open={Boolean(target)}
      onClose={onClose}
      busy={saving}
      title={drawerTitle}
      subtitle={
        isEdit
          ? '草稿自动暂存本机'
          : '菜名即可上架，照片与做法随做随补'
      }
      footer={
        tab === 'manual' ? (
          <>
            <button type="button" className="btn btn-secondary" disabled={saving} onClick={onClose}>
              收起
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving || uploadingPhoto || aiLoading}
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
            disabled={aiUploading || aiLoading}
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
          disabled={aiUploading || aiLoading}
          onClick={() => setTab('manual')}
        >
          {isEdit ? '编辑菜谱' : '快速录菜（推荐）'}
        </button>
        <button
          type="button"
          className={`tab-underline-item ${tab === 'ai' ? 'active' : ''}`}
          disabled={saving || uploadingPhoto}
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

      {aiFeedback && (() => {
        const canUndo = aiFeedback.applied === form && !saving && !uploadingPhoto
        const isAiSource = aiFeedback.source === 'ai'
        const isFallback = !isAiSource && aiFeedback.requestedExternal
        const noStructure = aiFeedback.ingredientCount === 0 && aiFeedback.stepCount === 0
        const noticeTone = isAiSource
          ? 'notice-olive'
          : isFallback || noStructure
            ? 'notice-amber'
            : ''
        const badgeLabel = !aiFeedback.applied ? '还需补充' : isAiSource
          ? '在线 AI 草稿'
          : isFallback
            ? '本店规则整理'
            : '餐厅整理 · 未调用外部 AI'
        const badgeClass = isAiSource
          ? 'tag tag-olive ux-tag-nowrap'
          : isFallback || noStructure
            ? 'tag tag-amber ux-tag-nowrap'
            : 'tag ux-tag-nowrap'
        return (
          <div className={`notice ${noticeTone}`} style={{ marginBottom: 14 }}>
            <div className="ux-feedback-head">
              <span className={badgeClass}>{badgeLabel}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
                <button
                  type="button"
                  className="btn btn-compact btn-ghost"
                  disabled={saving || uploadingPhoto}
                  onClick={() => setTab('ai')}
                >
                  查看原文
                </button>
                <button
                  type="button"
                  className="btn btn-compact btn-ghost"
                  onClick={() => setAiFeedback(null)}
                >
                  收起提示
                </button>
              </div>
            </div>
            <div>{aiFeedback.message}</div>
            {canUndo && tab === 'manual' && (
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={() => {
                  setForm(aiFeedback.original)
                  setAiFeedback(null)
                  setFormError(null)
                }}
              >
                撤销这次整理
              </button>
            )}
            {!isAiSource && noStructure && (
              <div style={{ fontSize: 13, fontWeight: 500 }}>
                还没拆出食材和步骤，原文和照片仍留在整理页。可以只填菜名，做法以后再补。
              </div>
            )}
            {aiFeedback.suggestion && (
              <div style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                参考小贴士：{aiFeedback.suggestion}
              </div>
            )}
          </div>
        )
      })()}

      {tab === 'ai' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {!isOnline && (
            <div className="notice notice-amber">
              <strong>当前设备处于离线状态</strong>
              <span>
                暂时连不上餐厅。可以先切回「{isEdit ? '编辑菜谱' : '快速录菜'}」填写，联网后再保存。
              </span>
            </div>
          )}

          <div className="field">
            <label className="field-label" htmlFor="dish-ai-text">
              <span>粘贴菜谱文字（做法、配料表或笔记）</span>
              <span className="field-hint tabular">{aiText.length}/4000</span>
            </label>
            <textarea
              id="dish-ai-text"
              className="textarea"
              rows={5}
              maxLength={4000}
              placeholder="把朋友圈、菜谱截图文字或自己的零散笔记贴进来…"
              value={aiText}
              disabled={aiLoading}
              onChange={e => { setAiText(e.target.value); setAiConsent(false) }}
            />
          </div>

          <div className="field">
            <span className="field-label">
              <span>或上传一张菜谱截图 / 成品照片</span>
              <span className="field-hint">可选</span>
            </span>
            {!aiPhoto && form.photo && !aiUploading && !aiLoading && (
              <button
                className="btn btn-secondary btn-compact"
                type="button"
                onClick={() => { setAiPhoto(form.photo); setAiConsent(false) }}
              >
                用这道菜的封面照
              </button>
            )}
            <fieldset disabled={aiLoading} style={{ padding: 0, border: 0, margin: 0, minWidth: 0 }}>
              <PhotoUploader
                key={draftSuffix(target) + ':ai'}
                value={aiPhoto}
                onChange={value => { setAiPhoto(value); setAiConsent(false) }}
                emptyText="选择菜谱截图或成品照"
                compact
                onUploadingChange={setAiUploading}
              />
            </fieldset>
          </div>

          {aiError && (
            <div className="notice notice-amber">
              <span>{aiError}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-compact btn-secondary"
                  onClick={() => {
                    if (aiPhoto && !form.photo) {
                      setForm(prev => ({ ...prev, photo: aiPhoto }))
                    }
                    setTab('manual')
                  }}
                >
                  {aiPhoto && !form.photo ? '带上照片切回手动录入' : '切回手动继续编辑'}
                </button>
              </div>
            </div>
          )}

          {aiLoading ? (
            <button
              type="button"
              className="btn btn-secondary btn-block"
              onClick={() => aiAbortRef.current?.abort()}
            >
              正在整理草稿，点此取消
            </button>
          ) : (
            <div className="ux-ai-mode-grid">
              {/* 方式一：本地草稿整理（无需外发、支持离线提示） */}
              <div className="ux-ai-mode-card">
                <div className="ux-ai-mode-card-head">
                  <span className="ux-ai-mode-card-title">本地规则整理为草稿</span>
                  <span className="tag">不发给外部 AI</span>
                </div>
                <div className="ux-ai-mode-card-desc">
                  只整理文字。照片可以留作封面，手填热量照旧。
                </div>
                <button
                  type="button"
                  className={`btn btn-block ${canUseAi ? 'btn-secondary' : 'btn-primary'}`}
                  disabled={aiUploading || !isOnline || !aiText.trim()}
                  onClick={() => void handleRunAi(false)}
                >
                  不发外部，用本地规则整理草稿
                </button>
                {aiPhoto && !form.photo && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-block"
                    onClick={() => {
                      setForm(prev => ({ ...prev, photo: aiPhoto }))
                      setTab('manual')
                    }}
                  >
                    仅带上这张照片，切回手动录菜
                  </button>
                )}
              </div>

              {/* 方式二：在线 AI 整理（独立授权、失败自动转本地草稿并保留原文） */}
              {canUseAi ? (
                <div className="ux-ai-mode-card">
                  <div className="ux-ai-mode-card-head">
                    <span className="ux-ai-mode-card-title">在线 AI 整理（需授权）</span>
                  </div>
                  <div className="ux-ai-mode-card-desc">
                    只发送上方的文字和所选照片，照片会先去除定位等元数据。请先核对画面里有无隐私。连接失败时，餐厅会尝试整理文字。
                  </div>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      minHeight: 44,
                      cursor: 'pointer',
                      fontSize: 13,
                      fontWeight: 500,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={aiConsent}
                      onChange={e => setAiConsent(e.target.checked)}
                      style={{ width: 18, height: 18, flexShrink: 0, accentColor: 'var(--accent)' }}
                    />
                    <span>我了解外发范围，授权发送给外部模型整理草稿</span>
                  </label>
                  <button
                    type="button"
                    className="btn btn-block btn-primary"
                    disabled={aiUploading || !aiConsent || !isOnline || (!aiPhoto && !aiText.trim())}
                    onClick={() => void handleRunAi(true)}
                  >
                    <SparkleIcon size={16} />
                    <span>授权在线 AI 整理草稿</span>
                  </button>
                </div>
              ) : (
                <div className="ux-mode-guide">
                  {aiPhoto ? '当前暂不支持识别照片。可保留照片，手动填写菜名。' : '外部文字整理暂未启用，可用餐厅内置规则。'}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="dish-editor-body">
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
            <span className="field-label">
              <span>菜品照片（可选）</span>
              <span className="field-hint">可不传，做完再补</span>
            </span>
            <PhotoUploader
              key={draftSuffix(target) + ':cover'}
              value={form.photo}
              onChange={photo => setForm(prev => ({ ...prev, photo }))}
              emptyText="可选：拍一道刚出锅的菜，或从相册挑"
              onUploadingChange={setUploadingPhoto}
            />
          </div>

          <div className="field">
            <span className="field-label">
              <span>分类（可选，点选或手填）</span>
              <span className="field-hint">
                {form.category.trim() ? `当前：${form.category.trim()}` : '留空即未分类'}
              </span>
            </span>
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
              placeholder="自定义分类，例如：下酒菜（可留空）"
              value={form.category}
              onChange={e => setForm(prev => ({ ...prev, category: e.target.value }))}
            />
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              minHeight: 44,
              padding: '6px 0',
              borderTop: '1px solid var(--line-hairline)',
              borderBottom: '1px solid var(--line-hairline)',
              cursor: 'pointer',
              marginBottom: 14,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 500 }}>设为本店招牌菜</div>
              <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
                会在菜单「招牌」栏目与封面角标醒目展示
              </div>
            </div>
            <input
              type="checkbox"
              checked={form.signature}
              onChange={e => setForm(prev => ({ ...prev, signature: e.target.checked }))}
              style={{ width: 20, height: 20, flexShrink: 0, accentColor: 'var(--accent)' }}
            />
          </label>

          {/* 可选详情折叠 */}
          <button
            type="button"
            className="btn btn-subtle dish-editor-more-toggle"
            aria-expanded={showMore}
            style={{ marginBottom: showMore ? 14 : 0 }}
            onClick={() => setShowMore(v => !v)}
          >
            <span className="dish-editor-more-title">
              {showMore ? '收起简介、食材、热量与步骤' : '补充食材、热量与步骤（可选）'}
            </span>
            <span className="dish-editor-more-meta tabular">
              {form.ingredients.length} 料
              {previewCompactHint ? ` · ${previewCompactHint}` : ''}
              {` · ${form.steps.length} 步`}
            </span>
          </button>

          {showMore && (
            <div style={{ paddingTop: 4 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 10 }}>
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
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {form.ingredients.map((row, idx) => {
                      const cleanName = row.name.trim()
                      const parsedAmount = parseIngredientQuantityInput(row.quantityText, row.unit)
                      const rowUnit =
                        parsedAmount.kind === 'number' || parsedAmount.kind === 'qualitative'
                          ? parsedAmount.unit
                          : row.unit.trim() || '适量'
                      const hasNonDefaultMeta =
                        Boolean(row.quantityText.trim()) ||
                        Boolean(row.note.trim()) ||
                        (row.unit.trim() !== '' && row.unit.trim() !== '适量')
                      const missingName = !cleanName && (validationAttempted || hasNonDefaultMeta)
                      const invalidQty = parsedAmount.kind === 'invalid'
                      const needCheck = parsedAmount.kind === 'empty' || parsedAmount.kind === 'qualitative'
                      const rowEnergy =
                        cleanName && !invalidQty && manualKcalState.kind !== 'valid'
                          ? inspectIngredientEnergy(
                              {
                                name: cleanName,
                                quantity:
                                  parsedAmount.kind === 'number' ? parsedAmount.quantity : null,
                                unit: rowUnit,
                              },
                              previewServings,
                              previewServings,
                            )
                          : null

                      const rowClass = invalidQty || missingName
                        ? 'ux-ing-row is-error'
                        : needCheck
                          ? 'ux-ing-row is-incomplete'
                          : 'ux-ing-row'

                      const nameId = `ing-name-${row.key}`
                      const qtyId = `ing-qty-${row.key}`
                      const unitId = `ing-unit-${row.key}`
                      const noteId = `ing-note-${row.key}`

                      return (
                        <fieldset key={row.key} data-row-key={row.key} className={rowClass}>
                          <legend className="sr-only">第 {idx + 1} 项食材</legend>

                          <div className="ux-ing-row-top">
                            <span className="ux-ing-row-index tabular">第 {idx + 1} 项</span>
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label={`删除第 ${idx + 1} 项食材${cleanName ? `「${cleanName}」` : ''}`}
                              onClick={() => removeIngredientRow(row.key)}
                            >
                              <TrashIcon size={16} />
                            </button>
                          </div>

                          <div className="ux-ing-fields">
                            <div className="ux-ing-field">
                              <label className="ux-ing-label" htmlFor={nameId}>
                                食材名 *
                              </label>
                              <input
                                id={nameId}
                                className="input input-inline"
                                type="text"
                                maxLength={40}
                                placeholder="例如：虾仁、青瓜"
                                value={row.name}
                                aria-invalid={missingName}
                                onChange={e => updateIngredientRow(row.key, { name: e.target.value })}
                              />
                            </div>

                            <div className="ux-ing-amount-grid">
                              <div className="ux-ing-field">
                                <label className="ux-ing-label" htmlFor={qtyId}>
                                  用量（支持 150克、半根）
                                </label>
                                <input
                                  id={qtyId}
                                  className="input input-inline tabular"
                                  type="text"
                                  autoComplete="off"
                                  placeholder="如 150克 / 半根"
                                  value={row.quantityText}
                                  aria-invalid={invalidQty}
                                  onChange={e =>
                                    updateIngredientRow(row.key, { quantityText: e.target.value })
                                  }
                                  onBlur={() => {
                                    const parsed = parseIngredientQuantityInput(row.quantityText, row.unit)
                                    if (parsed.kind === 'number' && parsed.extractedUnit) {
                                      updateIngredientRow(row.key, {
                                        quantityText: parsed.normalizedQtyText,
                                        unit: parsed.extractedUnit,
                                      })
                                    } else if (parsed.kind === 'qualitative') {
                                      updateIngredientRow(row.key, {
                                        quantityText: '',
                                        unit: parsed.extractedUnit,
                                      })
                                    }
                                  }}
                                />
                              </div>

                              <div className="ux-ing-field">
                                <label className="ux-ing-label" htmlFor={unitId}>
                                  单位
                                </label>
                                <input
                                  id={unitId}
                                  className="input input-inline"
                                  type="text"
                                  list="dish-ingredient-units"
                                  maxLength={20}
                                  placeholder="克 / 根 / 适量"
                                  value={row.unit}
                                  onChange={e => updateIngredientRow(row.key, { unit: e.target.value })}
                                />
                              </div>
                            </div>

                            <div className="ux-ing-field">
                              <label className="ux-ing-label" htmlFor={noteId}>
                                处理说明（可选）
                              </label>
                              <input
                                id={noteId}
                                className="input input-inline"
                                type="text"
                                maxLength={80}
                                placeholder="例如：去壳净重、拍松切块"
                                value={row.note}
                                onChange={e => updateIngredientRow(row.key, { note: e.target.value })}
                                style={{ fontSize: 14, minHeight: 38 }}
                              />
                            </div>
                          </div>

                          {missingName && (
                            <div className="ux-ing-hint-err" role="alert">
                              请填写食材名（不会静默丢弃；不需要这行可点右上角删除）
                            </div>
                          )}

                          {invalidQty && (
                            <div className="ux-ing-hint-err" role="alert">
                              {parsedAmount.message}
                            </div>
                          )}

                          {parsedAmount.kind === 'number' && parsedAmount.extractedUnit && (
                            <div className="ux-ing-hint-ok tabular">
                              已识别为：{parsedAmount.normalizedQtyText} {parsedAmount.extractedUnit}
                            </div>
                          )}

                          {!invalidQty && (needCheck || rowEnergy) && (
                            <div className="energy-row-meta">
                              {needCheck ? (
                                <span className="ux-ing-hint-warn">
                                  未填精确数字 · 按「{rowUnit}」保存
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
                        </fieldset>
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
                        style={{ minHeight: 44, padding: '0 6px', fontSize: 12 }}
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
                          style={{ minHeight: 62, flex: 1, minWidth: 0 }}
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

          {currentError && (
            <div className="notice notice-danger" style={{ marginTop: 12 }}>
              <span>{currentError}</span>
            </div>
          )}
        </div>
      )}
    </Drawer>
  )
}
