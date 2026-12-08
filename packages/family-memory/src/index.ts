/**
 * 家庭饮食记忆编译器（纯函数，无数据库/网络依赖）。
 *
 * 设计原则见 docs/CHAMPION_PLAN.md §6.1：
 * - 事件（FoodEvent）是只追加的事实来源；
 * - 软偏好可以由事件确定性推导；
 * - 过敏/忌口等硬约束只能来自用户明确确认或家庭档案；
 * - 模型提取的候选只能进入「待确认」，不能直接进入硬约束；
 * - 简报按 token 预算裁剪，但硬约束永不裁剪。
 */

const DAY_MS = 86_400_000

export const MEMORY_BRIEF_TOKEN_BUDGET = 800
export const MEMORY_BRIEF_RECENT_DAYS = 14
export const SOFT_FACT_TTL_DAYS = 90

export type FoodEventType =
  | 'request'
  | 'proposal'
  | 'swap'
  | 'confirm'
  | 'shop'
  | 'cook'
  | 'leftover'
  | 'rating'
  | 'restriction_change'
  | 'note'

export type FoodEventSource = 'app' | 'agent' | 'photo' | 'receipt' | 'voice' | 'manual'

export type FoodEvent = {
  id: string
  spaceId: string
  actorId?: string
  type: FoodEventType
  occurredAt: string
  payload: Record<string, unknown>
  source: FoodEventSource
  confidence?: number
}

export type FactSubject = 'family' | `member:${string}`
export type FactPredicate =
  | 'likes'
  | 'dislikes'
  | 'allergy'
  | 'avoid'
  | 'prefers'
  | 'time_budget'
  | 'cooks_on'
  | 'portion'
  | 'pantry_staple'
export type FactVisibility = 'family' | 'cook_only'
export type FactSource = 'event' | 'user' | 'import' | 'profile'
export type FactStatus = 'active' | 'retracted'

export type FamilyFact = {
  id: string
  spaceId: string
  subject: FactSubject
  predicate: FactPredicate
  object: string
  confidence: number
  evidenceEventIds: string[]
  lastSeenAt: string
  lastConfirmedAt?: string
  expiresAt?: string
  visibility: FactVisibility
  status: FactStatus
  confirmedByUser: boolean
  severity?: 'mild' | 'strict'
  source: FactSource
}

export type FamilyFactInput = {
  id?: string
  spaceId: string
  subject: FactSubject
  predicate: FactPredicate
  object: string
  confidence?: number
  evidenceEventIds?: string[]
  lastSeenAt?: string
  lastConfirmedAt?: string
  expiresAt?: string
  visibility?: FactVisibility
  status?: FactStatus
  confirmedByUser?: boolean
  severity?: 'mild' | 'strict'
  source?: FactSource
}

export type MemoryProfile = {
  defaultServings?: number
  restrictions?: Array<{
    memberName: string
    ingredient: string
    type: 'allergy' | 'avoid'
    severity?: 'mild' | 'strict'
  }>
  pantry?: string[]
}

export type PantryItem = {
  name: string
  quantity?: number | null
  unit?: string
  confidence?: number
  source?: 'manual' | 'receipt' | 'photo' | 'shopping' | 'profile'
  addedAt?: string
  lastSeenAt?: string
  expiresAt?: string
  status?: 'available' | 'consumed' | 'discarded'
}

export type HardConstraint = {
  subject: FactSubject
  memberName?: string
  predicate: 'allergy' | 'avoid'
  ingredient: string
  severity?: 'mild' | 'strict'
  source: 'profile' | 'confirmed_fact'
  confirmedAt?: string
}

export type SoftPreference = {
  subject: FactSubject
  predicate: 'likes' | 'dislikes'
  object: string
  confidence: number
  evidenceCount: number
  lastSeenAt: string
}

export type RecentMemory = {
  windowDays: number
  cooked: Array<{recipeId: string; title?: string; at: string}>
  leftovers: Array<{recipeId: string; title?: string; at: string}>
}

export type BriefPantryItem = {
  name: string
  quantity?: number | null
  unit?: string
  confidence: number
  expiresAt?: string
  expiringSoon: boolean
  source?: string
}

export type PendingConfirmation = {
  kind: 'restriction'
  subject: FactSubject
  memberName?: string
  ingredient: string
  restrictionType: 'allergy' | 'avoid'
  severity?: 'mild' | 'strict'
  evidenceEventIds: string[]
  reason: string
}

export type MemoryBrief = {
  version: 1
  spaceId: string
  generatedAt: string
  hardConstraints: HardConstraint[]
  softPreferences: SoftPreference[]
  recent: RecentMemory
  pantry: BriefPantryItem[]
  rhythm: {defaultServings?: number; notes: string[]}
  pendingConfirmations: PendingConfirmation[]
  truncated: boolean
  overBudget: boolean
  omitted: {
    softPreferences: number
    cooked: number
    leftovers: number
    pantry: number
    notes: number
    pendingConfirmations: number
  }
  tokenEstimate: number
  tokenBudget: number
  trace: string[]
}

export type CompileMemoryInput = {
  spaceId: string
  events: FoodEvent[]
  facts?: FamilyFactInput[]
  profile?: MemoryProfile
  pantry?: PantryItem[]
  now?: string | Date
  recentDays?: number
  tokenBudget?: number
  softFactTtlDays?: number
}

export type CompiledMemory = {
  brief: MemoryBrief
  facts: FamilyFact[]
  derivedFacts: FamilyFact[]
  pendingConfirmations: PendingConfirmation[]
  recentRecipeFrequency: Record<string, number>
}

export type MemoryCompilerOptions = {
  recentDays?: number
  tokenBudget?: number
  softFactTtlDays?: number
}

type ValidEvent = FoodEvent & {time: number}
type RecipeRef = {recipeId?: string; title?: string}
type RestrictionDraft = {
  subject: FactSubject
  ingredient: string
  type: 'allergy' | 'avoid'
  severity?: 'mild' | 'strict'
  confirmed: boolean
  retracted: boolean
}
type SoftAccumulator = {
  subject: FactSubject
  predicate: 'likes' | 'dislikes'
  object: string
  baseConfidence: number
  eventIds: Set<string>
  lastTime: number
}
type RecentHit = {recipeId: string; title?: string; time: number}
type BriefLimits = {soft: number; cooked: number; leftovers: number; pantry: number; notes: number; pending: number}

const KNOWN_EVENT_TYPES = new Set<FoodEventType>([
  'request', 'proposal', 'swap', 'confirm', 'shop', 'cook', 'leftover', 'rating', 'restriction_change', 'note',
])
const HARD_PREDICATES = new Set<FactPredicate>(['allergy', 'avoid'])
const SOFT_PREDICATES = new Set<FactPredicate>(['likes', 'dislikes'])
const RHYTHM_LABELS: Partial<Record<FactPredicate, string>> = {
  time_budget: '做饭时间',
  cooks_on: '常做饭',
  portion: '份量',
}
const DEFAULT_LIMITS: BriefLimits = {soft: 24, cooked: 8, leftovers: 5, pantry: 12, notes: 8, pending: 8}
const COMPACT_LIMITS: BriefLimits = {soft: 12, cooked: 5, leftovers: 3, pantry: 6, notes: 5, pending: 4}
const TIGHT_LIMITS: BriefLimits = {soft: 6, cooked: 3, leftovers: 2, pantry: 3, notes: 3, pending: 2}

function parseTime(value: string | Date | undefined): number | undefined {
  if (value === undefined) return undefined
  const time = value instanceof Date ? value.getTime() : Date.parse(value)
  return Number.isFinite(time) ? time : undefined
}

function toIso(value: string | Date | undefined): string | undefined {
  const time = parseTime(value)
  return time === undefined ? undefined : new Date(time).toISOString()
}

function addDaysIso(value: string, days: number): string | undefined {
  const time = parseTime(value)
  return time === undefined ? undefined : new Date(time + days * DAY_MS).toISOString()
}

function laterIso(a: string | undefined, b: string | undefined): string | undefined {
  if (!a) return b
  if (!b) return a
  return (parseTime(b) ?? -Infinity) > (parseTime(a) ?? -Infinity) ? b : a
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)]
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function normalizeObject(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '')
}

function normalizeSubject(subject: string): FactSubject {
  const value = subject.trim()
  if (!value || value === 'family') return 'family'
  return (value.startsWith('member:') ? value : `member:${value}`) as FactSubject
}

function memberNameOf(subject: FactSubject): string | undefined {
  return subject.startsWith('member:') ? subject.slice('member:'.length) : undefined
}

function isHardPredicate(predicate: FactPredicate): predicate is 'allergy' | 'avoid' {
  return HARD_PREDICATES.has(predicate)
}

function isSoftPredicate(predicate: FactPredicate): predicate is 'likes' | 'dislikes' {
  return SOFT_PREDICATES.has(predicate)
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function num(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : undefined
}

function bool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function obj(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function payloadOf(event: FoodEvent): Record<string, unknown> {
  return obj(event.payload) ?? {}
}

function recipeRef(value: unknown): RecipeRef | undefined {
  const o = obj(value)
  if (!o) return undefined
  const recipeId = str(o.recipeId) ?? str(o.id)
  const title = str(o.title) ?? str(o.recipeTitle) ?? str(o.name)
  return recipeId || title ? {recipeId, title} : undefined
}

function swapRef(payload: Record<string, unknown>, side: 'removed' | 'added'): RecipeRef | undefined {
  return recipeRef(payload[`${side}Recipe`])
    ?? recipeRef(payload[side])
    ?? (() => {
      const recipeId = str(payload[`${side}RecipeId`]) ?? str(payload[`${side}Id`])
      const title = str(payload[`${side}Title`]) ?? str(payload[`${side}Name`])
      return recipeId || title ? {recipeId, title} : undefined
    })()
}

function directRecipeRef(payload: Record<string, unknown>): RecipeRef | undefined {
  return recipeRef(payload.recipe)
    ?? (() => {
      const recipeId = str(payload.recipeId) ?? str(payload.id)
      const title = str(payload.recipeTitle) ?? str(payload.title) ?? str(payload.name)
      return recipeId || title ? {recipeId, title} : undefined
    })()
}

function recentId(ref: RecipeRef): string | undefined {
  return ref.recipeId ?? ref.title
}

function factKey(fact: Pick<FamilyFact, 'spaceId' | 'subject' | 'predicate' | 'object'>): string {
  return `${fact.spaceId}\u0000${fact.subject}\u0000${fact.predicate}\u0000${normalizeObject(fact.object)}`
}

export function memoryFactKey(fact: Pick<FamilyFact, 'spaceId' | 'subject' | 'predicate' | 'object'>): string {
  return factKey(fact)
}

export function stableFactId(spaceId: string, subject: FactSubject, predicate: FactPredicate, object: string): string {
  return `fact:${encodeURIComponent(spaceId)}:${encodeURIComponent(subject)}:${predicate}:${encodeURIComponent(normalizeObject(object))}`
}

function restrictionKey(draft: Pick<RestrictionDraft, 'subject' | 'type' | 'ingredient'>): string {
  return `${draft.subject}\u0000${draft.type}\u0000${normalizeObject(draft.ingredient)}`
}

function hardConstraintKey(subject: FactSubject, ingredient: string): string {
  return `${subject}\u0000${normalizeObject(ingredient)}`
}

function restrictionDraft(value: unknown): RestrictionDraft | undefined {
  const o = obj(value)
  if (!o) return undefined
  const ingredient = str(o.ingredient) ?? str(o.food) ?? str(o.name)
  const type = str(o.type) ?? str(o.restrictionType)
  if (!ingredient || (type !== 'allergy' && type !== 'avoid')) return undefined
  const memberId = str(o.memberId)
  const memberName = str(o.memberName) ?? str(o.member)
  const subject = normalizeSubject(memberId ? `member:${memberId}` : memberName ? `member:${memberName}` : 'family')
  const severityRaw = str(o.severity)
  const severity = severityRaw === 'strict' || severityRaw === 'mild' ? severityRaw : undefined
  return {
    subject,
    ingredient,
    type,
    severity,
    confirmed: bool(o.confirmedByUser) ?? bool(o.confirmed) ?? false,
    retracted: bool(o.retracted) ?? bool(o.deleted) ?? false,
  }
}

function normalizeEvents(events: FoodEvent[], spaceId: string, trace: string[]): ValidEvent[] {
  const valid: ValidEvent[] = []
  for (const event of events) {
    if (!event || event.spaceId !== spaceId) continue
    if (!KNOWN_EVENT_TYPES.has(event.type)) continue
    const time = parseTime(event.occurredAt)
    if (time === undefined) continue
    valid.push({...event, occurredAt: new Date(time).toISOString(), time})
  }
  valid.sort((a, b) => a.time - b.time || compareText(a.id, b.id))
  trace.push(`events:${events.length} valid:${valid.length} ignored:${events.length - valid.length}`)
  return valid
}

function normalizeFact(input: FamilyFactInput, fallbackSpaceId: string): FamilyFact {
  const subject = normalizeSubject(input.subject)
  const object = input.object.trim()
  return {
    id: input.id || stableFactId(input.spaceId || fallbackSpaceId, subject, input.predicate, object),
    spaceId: input.spaceId || fallbackSpaceId,
    subject,
    predicate: input.predicate,
    object,
    confidence: clamp01(input.confidence ?? 0.5),
    evidenceEventIds: unique(input.evidenceEventIds ?? []),
    lastSeenAt: toIso(input.lastSeenAt) ?? toIso(input.lastConfirmedAt) ?? '',
    lastConfirmedAt: toIso(input.lastConfirmedAt),
    expiresAt: toIso(input.expiresAt),
    visibility: input.visibility ?? 'family',
    status: input.status ?? 'active',
    confirmedByUser: input.confirmedByUser ?? false,
    severity: input.severity,
    source: input.source ?? 'user',
  }
}

function mergeFacts(a: FamilyFact, b: FamilyFact): FamilyFact {
  const aTime = parseTime(a.lastSeenAt) ?? -Infinity
  const bTime = parseTime(b.lastSeenAt) ?? -Infinity
  let base = aTime >= bTime ? a : b
  // 取消确认（retracted）在时间不早于另一条记录时优先，避免旧过敏被重新启用。
  if (a.status === 'retracted' || b.status === 'retracted') {
    const retracted = a.status === 'retracted' ? a : b
    const retractedTime = parseTime(retracted.lastSeenAt) ?? -Infinity
    if (retractedTime >= Math.min(aTime, bTime)) base = retracted
  }
  return {
    ...base,
    confidence: Math.max(a.confidence, b.confidence),
    evidenceEventIds: unique([...a.evidenceEventIds, ...b.evidenceEventIds]),
    lastSeenAt: aTime >= bTime ? a.lastSeenAt : b.lastSeenAt,
    lastConfirmedAt: laterIso(a.lastConfirmedAt, b.lastConfirmedAt),
    expiresAt: laterIso(a.expiresAt, b.expiresAt),
    confirmedByUser: a.confirmedByUser || b.confirmedByUser,
    severity: a.severity === 'strict' || b.severity === 'strict' ? 'strict' : (a.severity ?? b.severity),
  }
}

function compareFacts(a: FamilyFact, b: FamilyFact): number {
  const byConfidence = b.confidence - a.confidence
  if (byConfidence) return byConfidence
  const byTime = (parseTime(b.lastSeenAt) ?? -Infinity) - (parseTime(a.lastSeenAt) ?? -Infinity)
  if (byTime) return byTime
  const byEvidence = b.evidenceEventIds.length - a.evidenceEventIds.length
  if (byEvidence) return byEvidence
  return compareText(a.id, b.id)
}

function isExpired(fact: FamilyFact, nowTime: number): boolean {
  const expiresAt = parseTime(fact.expiresAt)
  return expiresAt !== undefined && expiresAt < nowTime
}

function softFactConfidence(baseConfidence: number, eventCount: number): number {
  return clamp01(baseConfidence + 0.08 * Math.max(0, Math.min(4, eventCount - 1)))
}

function softToFact(acc: SoftAccumulator, spaceId: string, ttlDays: number): FamilyFact {
  const lastSeenAt = new Date(acc.lastTime).toISOString()
  return {
    id: stableFactId(spaceId, acc.subject, acc.predicate, acc.object),
    spaceId,
    subject: acc.subject,
    predicate: acc.predicate,
    object: acc.object,
    confidence: softFactConfidence(acc.baseConfidence, acc.eventIds.size),
    evidenceEventIds: [...acc.eventIds].sort(compareText),
    lastSeenAt,
    expiresAt: addDaysIso(lastSeenAt, ttlDays),
    visibility: 'family',
    status: 'active',
    confirmedByUser: false,
    source: 'event',
  }
}

function resolveSoftConflicts(facts: FamilyFact[], trace: string[]): FamilyFact[] {
  const groups = new Map<string, FamilyFact[]>()
  for (const fact of facts) {
    const key = `${fact.subject}\u0000${normalizeObject(fact.object)}`
    const group = groups.get(key)
    if (group) group.push(fact)
    else groups.set(key, [fact])
  }
  const suppressed = new Set<string>()
  for (const group of groups.values()) {
    const like = group.find(fact => fact.predicate === 'likes')
    const dislike = group.find(fact => fact.predicate === 'dislikes')
    if (!like || !dislike) continue
    const likeTime = parseTime(like.lastSeenAt) ?? -Infinity
    const dislikeTime = parseTime(dislike.lastSeenAt) ?? -Infinity
    // 时间相同且喜好冲突时保守选择「不喜欢」，避免把可能反感的菜推给用户。
    const winner = likeTime > dislikeTime ? like : dislike
    const loser = winner === like ? dislike : like
    suppressed.add(loser.id)
    trace.push(`conflict:${like.object}->${winner.predicate}`)
  }
  return facts.filter(fact => !suppressed.has(fact.id))
}

function sortSoftPreferences(a: SoftPreference, b: SoftPreference): number {
  const byConfidence = b.confidence - a.confidence
  if (byConfidence) return byConfidence
  const byTime = (parseTime(b.lastSeenAt) ?? -Infinity) - (parseTime(a.lastSeenAt) ?? -Infinity)
  if (byTime) return byTime
  const byEvidence = b.evidenceCount - a.evidenceCount
  if (byEvidence) return byEvidence
  return compareText(a.object, b.object)
}

function sortHardConstraints(a: HardConstraint, b: HardConstraint): number {
  return compareText(a.ingredient, b.ingredient) || compareText(a.subject, b.subject)
}

function sortPending(a: PendingConfirmation, b: PendingConfirmation): number {
  return compareText(a.ingredient, b.ingredient) || compareText(a.subject, b.subject)
}

function pantrySort(a: BriefPantryItem, b: BriefPantryItem): number {
  if (a.expiringSoon !== b.expiringSoon) return a.expiringSoon ? -1 : 1
  const byConfidence = b.confidence - a.confidence
  if (byConfidence) return byConfidence
  return compareText(a.name, b.name)
}

function memberLabel(subject: FactSubject, memberName?: string): string {
  return memberName ?? memberNameOf(subject) ?? '全家'
}

function hardLabel(constraint: HardConstraint): string {
  const severity = constraint.severity === 'strict' ? '(严格)' : constraint.severity === 'mild' ? '(轻微)' : ''
  return `${memberLabel(constraint.subject, constraint.memberName)} ${constraint.ingredient} ${constraint.predicate === 'allergy' ? '过敏' : '忌口'}${severity}`
}

function softLabel(preference: SoftPreference): string {
  return `${preference.predicate === 'likes' ? '喜欢' : '不喜欢'} ${preference.object}(${preference.confidence.toFixed(2)},${preference.evidenceCount}次)`
}

function pantryLabel(item: BriefPantryItem): string {
  const quantity = item.quantity !== null && item.quantity !== undefined ? ` ${item.quantity}${item.unit ?? ''}` : ''
  const expiry = item.expiresAt ? `，${item.expiresAt.slice(0, 10)}到期` : ''
  return `${item.name}${quantity}(${item.confidence.toFixed(1)}${expiry})`
}

/**
 * 把简报渲染成给模型的紧凑文本。token 估算和实际提示词必须用同一份文本。
 */
export function renderMemoryBrief(brief: MemoryBrief): string {
  const lines = [`[家庭记忆 ${brief.generatedAt.slice(0, 10)}]`]
  lines.push(`硬约束(${brief.hardConstraints.length})：${brief.hardConstraints.map(hardLabel).join('；') || '无'}`)
  lines.push(`软偏好(${brief.softPreferences.length})：${brief.softPreferences.map(softLabel).join('；') || '无'}`)
  const recent: string[] = []
  if (brief.recent.cooked.length) recent.push(`做过 ${brief.recent.cooked.map(item => item.title ?? item.recipeId).join('、')}`)
  if (brief.recent.leftovers.length) recent.push(`剩菜 ${brief.recent.leftovers.map(item => item.title ?? item.recipeId).join('、')}`)
  lines.push(`近期(${brief.recent.windowDays}天)：${recent.join('；') || '无'}`)
  lines.push(`库存(${brief.pantry.length})：${brief.pantry.map(pantryLabel).join('；') || '无'}`)
  const rhythm = [`默认${brief.rhythm.defaultServings ?? '?'}人`, ...brief.rhythm.notes]
  lines.push(`节奏：${rhythm.join('；')}`)
  if (brief.pendingConfirmations.length) {
    lines.push(`待确认(${brief.pendingConfirmations.length})：${brief.pendingConfirmations.map(item =>
      `${memberLabel(item.subject, item.memberName)} ${item.ingredient} ${item.restrictionType === 'allergy' ? '过敏' : '忌口'}`,
    ).join('；')}`)
  }
  const omitted = Object.values(brief.omitted).reduce((sum, count) => sum + count, 0)
  if (omitted) lines.push(`（另有 ${omitted} 条记忆未展示）`)
  return lines.join('\n')
}

/**
 * 保守的 token 估算：CJK 字符按 1 token，其他字符按 3 字符 1 token。
 * 宁可高估，避免提示词超出预算。
 */
export function estimateTokens(text: string): number {
  let cjk = 0
  let other = 0
  for (const char of text) {
    if (/[㐀-鿿豈-﫿]/.test(char)) cjk += 1
    else other += 1
  }
  return cjk + Math.ceil(other / 3)
}

export function compileFamilyMemory(input: CompileMemoryInput): CompiledMemory {
  const spaceId = input.spaceId.trim()
  if (!spaceId) throw new Error('spaceId 不能为空')
  const nowTime = parseTime(input.now ?? new Date())
  if (nowTime === undefined) throw new Error('now 不是有效时间')
  const nowIso = new Date(nowTime).toISOString()
  const recentDays = Math.max(1, Math.min(365, Math.floor(input.recentDays ?? MEMORY_BRIEF_RECENT_DAYS)))
  const cutoff = nowTime - recentDays * DAY_MS
  const ttlDays = Math.max(1, Math.min(3650, Math.floor(input.softFactTtlDays ?? SOFT_FACT_TTL_DAYS)))
  const tokenBudget = Math.max(50, Math.min(4000, Math.floor(input.tokenBudget ?? MEMORY_BRIEF_TOKEN_BUDGET)))
  const trace: string[] = []

  const events = normalizeEvents(input.events, spaceId, trace)
  const soft = new Map<string, SoftAccumulator>()
  const cooked = new Map<string, RecentHit>()
  const cookedFrequency = new Map<string, number>()
  const leftovers = new Map<string, RecentHit>()
  const restrictions = new Map<string, {draft: RestrictionDraft; event: ValidEvent}>()

  const addSoft = (subject: FactSubject, predicate: 'likes' | 'dislikes', object: string, baseConfidence: number, event: ValidEvent) => {
    const value = object.trim()
    if (!value) return
    const key = `${subject}\u0000${predicate}\u0000${normalizeObject(value)}`
    const prev = soft.get(key)
    if (prev) {
      prev.baseConfidence = Math.max(prev.baseConfidence, baseConfidence)
      prev.eventIds.add(event.id)
      prev.lastTime = Math.max(prev.lastTime, event.time)
    } else {
      soft.set(key, {subject, predicate, object: value, baseConfidence, eventIds: new Set([event.id]), lastTime: event.time})
    }
  }

  const addRecent = (map: Map<string, RecentHit>, ref: RecipeRef | undefined, event: ValidEvent) => {
    if (!ref) return
    const recipeId = recentId(ref)
    if (!recipeId) return
    const prev = map.get(recipeId)
    if (!prev || event.time > prev.time) map.set(recipeId, {recipeId, title: ref.title, time: event.time})
  }

  const addRestriction = (draft: RestrictionDraft, event: ValidEvent) => {
    const key = restrictionKey(draft)
    const prev = restrictions.get(key)
    // 已确认的硬约束不能被后来一条模型推测降级；只有新的确认（包括取消）可以覆盖。
    if (prev?.draft.confirmed && !draft.confirmed) return
    if (!prev || draft.confirmed || event.time >= prev.event.time) restrictions.set(key, {draft, event})
  }

  for (const event of events) {
    const payload = payloadOf(event)
    if (event.type === 'swap') {
      const removed = swapRef(payload, 'removed')
      const added = swapRef(payload, 'added')
      if (removed) addSoft('family', 'dislikes', removed.title ?? `菜谱:${removed.recipeId}`, 0.55, event)
      if (added) addSoft('family', 'likes', added.title ?? `菜谱:${added.recipeId}`, 0.55, event)
    } else if (event.type === 'rating') {
      const ref = directRecipeRef(payload)
      const score = num(payload.score) ?? num(payload.rating)
      if (ref && score !== undefined && (score >= 4 || score <= 2)) {
        addSoft('family', score >= 4 ? 'likes' : 'dislikes', ref.title ?? `菜谱:${ref.recipeId}`, 0.7, event)
      }
    } else if (event.type === 'cook') {
      const confirmed = bool(payload.confirmedByUser) ?? bool(payload.confirmed)
      if (confirmed !== false && event.time >= cutoff && event.time <= nowTime) {
        const recipe = directRecipeRef(payload)
        addRecent(cooked, recipe, event)
        const recipeId = recipe?.recipeId
        if (recipeId) cookedFrequency.set(recipeId, (cookedFrequency.get(recipeId) ?? 0) + 1)
      }
    } else if (event.type === 'leftover') {
      addRecent(leftovers, directRecipeRef(payload), event)
    } else if (event.type === 'restriction_change') {
      const draft = restrictionDraft(payload)
      if (draft) addRestriction(draft, event)
    }
    const suggested = obj(payload.suggestedRestriction)
    if (suggested) {
      const draft = restrictionDraft(suggested)
      if (draft) addRestriction({...draft, confirmed: false}, event)
    }
  }

  trace.push(`softSignals:${soft.size} restrictions:${restrictions.size}`)

  const derivedFacts: FamilyFact[] = []
  for (const acc of soft.values()) derivedFacts.push(softToFact(acc, spaceId, ttlDays))
  for (const {draft, event} of restrictions.values()) {
    if (!draft.confirmed) continue
    derivedFacts.push({
      id: stableFactId(spaceId, draft.subject, draft.type, draft.ingredient),
      spaceId,
      subject: draft.subject,
      predicate: draft.type,
      object: draft.ingredient,
      confidence: 1,
      evidenceEventIds: [event.id],
      lastSeenAt: event.occurredAt,
      lastConfirmedAt: event.occurredAt,
      visibility: 'family',
      status: draft.retracted ? 'retracted' : 'active',
      confirmedByUser: true,
      severity: draft.severity,
      source: 'event',
    })
  }
  derivedFacts.sort(compareFacts)

  const retractionTimes = new Map<string, number>()
  for (const {draft, event} of restrictions.values()) {
    if (draft.confirmed && draft.retracted) retractionTimes.set(restrictionKey(draft), event.time)
  }
  const inputFacts = (input.facts ?? [])
    .map(fact => normalizeFact(fact, spaceId))
    .filter(fact => fact.spaceId === spaceId)
    .filter(fact => {
      if (!isHardPredicate(fact.predicate) || fact.status === 'retracted') return true
      const retractedAt = retractionTimes.get(`${fact.subject}\u0000${normalizeObject(fact.object)}`)
      if (retractedAt === undefined) return true
      const factTime = parseTime(fact.lastConfirmedAt ?? fact.lastSeenAt)
      return factTime !== undefined && factTime > retractedAt
    })
  trace.push(`inputFacts:${(input.facts ?? []).length} kept:${inputFacts.length}`)

  const factMap = new Map<string, FamilyFact>()
  for (const fact of [...inputFacts, ...derivedFacts]) {
    const key = factKey(fact)
    const prev = factMap.get(key)
    factMap.set(key, prev ? mergeFacts(prev, fact) : fact)
  }
  const facts = [...factMap.values()].sort(compareFacts)

  const hardMap = new Map<string, HardConstraint>()
  const upsertHard = (constraint: HardConstraint) => {
    const key = hardConstraintKey(constraint.subject, constraint.ingredient)
    const prev = hardMap.get(key)
    if (!prev) {
      hardMap.set(key, constraint)
      return
    }
    hardMap.set(key, {
      ...prev,
      predicate: prev.predicate === 'allergy' || constraint.predicate === 'allergy' ? 'allergy' : 'avoid',
      severity: prev.severity === 'strict' || constraint.severity === 'strict' ? 'strict' : (prev.severity ?? constraint.severity),
      source: prev.source === 'profile' ? 'profile' : constraint.source,
      confirmedAt: laterIso(prev.confirmedAt, constraint.confirmedAt),
      memberName: prev.memberName ?? constraint.memberName,
    })
  }
  for (const restriction of input.profile?.restrictions ?? []) {
    const ingredient = restriction.ingredient.trim()
    if (!ingredient) continue
    const memberName = restriction.memberName.trim()
    upsertHard({
      subject: normalizeSubject(memberName ? `member:${memberName}` : 'family'),
      memberName: memberName || undefined,
      predicate: restriction.type,
      ingredient,
      severity: restriction.severity,
      source: 'profile',
    })
  }
  for (const fact of facts) {
    if (fact.status !== 'active' || !fact.confirmedByUser || !isHardPredicate(fact.predicate)) continue
    upsertHard({
      subject: fact.subject,
      memberName: memberNameOf(fact.subject),
      predicate: fact.predicate,
      ingredient: fact.object,
      severity: fact.severity,
      source: 'confirmed_fact',
      confirmedAt: fact.lastConfirmedAt,
    })
  }
  const hardConstraints = [...hardMap.values()].sort(sortHardConstraints)

  const pendingConfirmations: PendingConfirmation[] = []
  for (const {draft, event} of restrictions.values()) {
    if (draft.confirmed || draft.retracted) continue
    pendingConfirmations.push({
      kind: 'restriction',
      subject: draft.subject,
      memberName: memberNameOf(draft.subject),
      ingredient: draft.ingredient,
      restrictionType: draft.type,
      severity: draft.severity,
      evidenceEventIds: [event.id],
      reason: '用户尚未确认，暂不作为硬约束',
    })
  }
  pendingConfirmations.sort(sortPending)
  trace.push(`hardConstraints:${hardConstraints.length} pendingConfirmations:${pendingConfirmations.length}`)

  const softCandidates = facts
    .filter(fact => fact.status === 'active' && isSoftPredicate(fact.predicate) && !isExpired(fact, nowTime) && fact.confidence >= 0.3)
  const resolvedSoftFacts = resolveSoftConflicts(softCandidates, trace)
  const softPreferences: SoftPreference[] = resolvedSoftFacts.map(fact => ({
    subject: fact.subject,
    predicate: fact.predicate as 'likes' | 'dislikes',
    object: fact.object,
    confidence: fact.confidence,
    evidenceCount: fact.evidenceEventIds.length,
    lastSeenAt: fact.lastSeenAt,
  })).sort(sortSoftPreferences)

  const recentHits = (map: Map<string, RecentHit>) => [...map.values()]
    .filter(hit => hit.time >= cutoff)
    .sort((a, b) => b.time - a.time || compareText(a.recipeId, b.recipeId))
    .map(hit => ({recipeId: hit.recipeId, title: hit.title, at: new Date(hit.time).toISOString()}))
  const recent: RecentMemory = {windowDays: recentDays, cooked: recentHits(cooked), leftovers: recentHits(leftovers)}

  const pantryMap = new Map<string, BriefPantryItem>()
  const upsertPantry = (item: BriefPantryItem) => {
    const key = normalizeObject(item.name)
    const prev = pantryMap.get(key)
    if (!prev) {
      pantryMap.set(key, item)
      return
    }
    pantryMap.set(key, {
      ...prev,
      ...item,
      quantity: item.quantity !== undefined ? item.quantity : prev.quantity,
      unit: item.unit || prev.unit,
      confidence: Math.max(prev.confidence, item.confidence),
      expiresAt: laterIso(prev.expiresAt, item.expiresAt),
      source: item.source ?? prev.source,
    })
  }
  for (const name of input.profile?.pantry ?? []) {
    const value = name.trim()
    if (value) upsertPantry({name: value, quantity: null, unit: '', confidence: 0.7, expiringSoon: false, source: 'profile'})
  }
  for (const item of input.pantry ?? []) {
    const name = item.name.trim()
    if (!name || item.status === 'consumed' || item.status === 'discarded') continue
    const expiresAt = toIso(item.expiresAt)
    upsertPantry({
      name,
      quantity: item.quantity,
      unit: item.unit?.trim() ?? '',
      confidence: clamp01(item.confidence ?? 0.6),
      expiresAt,
      expiringSoon: false,
      source: item.source ?? 'manual',
    })
  }
  const expiringCutoff = nowTime + 3 * DAY_MS
  const pantry = [...pantryMap.values()].map(item => {
    const expiresAt = parseTime(item.expiresAt)
    return {...item, expiringSoon: expiresAt !== undefined && expiresAt <= expiringCutoff}
  }).sort(pantrySort)

  const rhythmNotes = facts
    .filter(fact => fact.status === 'active' && !isExpired(fact, nowTime) && RHYTHM_LABELS[fact.predicate])
    .map(fact => `${RHYTHM_LABELS[fact.predicate]}：${fact.object}`)
  const rhythm = {
    defaultServings: num(input.profile?.defaultServings) && num(input.profile?.defaultServings)! > 0
      ? Math.floor(num(input.profile?.defaultServings)!)
      : undefined,
    notes: unique(rhythmNotes).sort(compareText),
  }

  const buildBrief = (limits: BriefLimits): MemoryBrief => {
    const omitted = {
      softPreferences: Math.max(0, softPreferences.length - limits.soft),
      cooked: Math.max(0, recent.cooked.length - limits.cooked),
      leftovers: Math.max(0, recent.leftovers.length - limits.leftovers),
      pantry: Math.max(0, pantry.length - limits.pantry),
      notes: Math.max(0, rhythm.notes.length - limits.notes),
      pendingConfirmations: Math.max(0, pendingConfirmations.length - limits.pending),
    }
    return {
      version: 1,
      spaceId,
      generatedAt: nowIso,
      hardConstraints: [...hardConstraints],
      softPreferences: softPreferences.slice(0, limits.soft),
      recent: {
        windowDays: recent.windowDays,
        cooked: recent.cooked.slice(0, limits.cooked),
        leftovers: recent.leftovers.slice(0, limits.leftovers),
      },
      pantry: pantry.slice(0, limits.pantry),
      rhythm: {defaultServings: rhythm.defaultServings, notes: rhythm.notes.slice(0, limits.notes)},
      pendingConfirmations: pendingConfirmations.slice(0, limits.pending),
      truncated: Object.values(omitted).some(count => count > 0),
      overBudget: false,
      omitted,
      tokenEstimate: 0,
      tokenBudget,
      trace: [...trace],
    }
  }

  let brief: MemoryBrief | undefined
  for (const limits of [DEFAULT_LIMITS, COMPACT_LIMITS, TIGHT_LIMITS]) {
    const candidate = buildBrief(limits)
    const tokens = estimateTokens(renderMemoryBrief(candidate))
    const overBudget = tokens > tokenBudget
    brief = {...candidate, tokenEstimate: tokens, overBudget, truncated: candidate.truncated || overBudget}
    if (!overBudget) break
  }
  if (!brief) throw new Error('无法生成记忆简报')
  brief.trace.push(`tokenEstimate:${brief.tokenEstimate}/${tokenBudget} truncated:${brief.truncated} overBudget:${brief.overBudget}`)

  return {brief, facts, derivedFacts, pendingConfirmations, recentRecipeFrequency: Object.fromEntries(cookedFrequency)}
}

/**
 * 有状态入口，方便服务端注入默认预算/窗口。编译本身仍是纯函数。
 */
export class MemoryCompiler {
  constructor(private readonly defaults: MemoryCompilerOptions = {}) {}

  compile(input: CompileMemoryInput): CompiledMemory {
    return compileFamilyMemory({
      ...input,
      recentDays: input.recentDays ?? this.defaults.recentDays,
      tokenBudget: input.tokenBudget ?? this.defaults.tokenBudget,
      softFactTtlDays: input.softFactTtlDays ?? this.defaults.softFactTtlDays,
    })
  }
}
