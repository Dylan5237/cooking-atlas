export type IngredientFormRow = {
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
