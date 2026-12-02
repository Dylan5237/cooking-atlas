import React, { useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, Input, Textarea, Button, Image, Canvas } from '@tarojs/components'
import Taro, { useShareAppMessage, useShareTimeline } from '@tarojs/taro'
import { repository, isDemoMode } from '../../services/repository'
import {
  ensureSession,
  joinSpaceByCode,
  uploadImage,
  resolveImageUrl,
  getActiveSpaceId,
  apiRequest,
  loginWithTrialCode,
  choosePhotoH5,
  uploadImageH5,
} from '../../services/api'
import { runFamilyAgentRequest, demoProfile, spaceProfile } from '../../services/agent'
import type { AgentRunResult } from '../../services/agent'
import { startRecording, stopRecording, transcribeRecording, isRecording } from '../../services/recorder'
import { CARD_W, layoutCard, drawCard, getCardCanvas, loadCoverImage, exportCardImage, saveCardToAlbum, exportCardH5 } from '../../services/card'
import { mapDraftToForm, parseIngredients, resolveServingsInput } from '../../services/draft'
import {
  parsePromptHints,
  matchRecipeFridgeItems,
  computeExcludedRecipes,
  swapSingleDish,
  friendlyAgentError,
} from '../../services/mealUi'
import type { FriendlyAgentErrorInfo, QuickChip } from '../../services/mealUi'
import { dishRole, stapleKind } from '@cooking-atlas/meal-engine'
import type { MealConstraints } from '@cooking-atlas/meal-engine'
import { formatShoppingQuantity } from '@cooking-atlas/shopping-engine'
import HeroStack from '../../components/HeroStack'
import MenuTab from '../../components/MenuTab'
import ConfirmMenuSheet from '../../components/ConfirmMenuSheet'
import ShoppingTab from '../../components/ShoppingTab'
import TopToast from '../../components/TopToast'
import Sheet from '../../components/Sheet'
import Icon from '../../components/Icon'
import { Cover } from '../../components/Cover'
import type { Recipe, ShoppingItem } from '@cooking-atlas/shared'
import './index.scss'

type Tab = 'home' | 'menu' | 'shop' | 'profile'
type SheetKind = null | 'detail' | 'add' | 'browse' | 'review' | 'log' | 'staple'
type Role = 'owner' | 'member'
type CoverAction = 'keep' | 'replace' | 'clear'

const TAB_TITLES: Record<Tab, string> = {
  home: '我的料理图鉴',
  menu: '今晚吃什么',
  shop: '采购清单',
  profile: '家庭与我的',
}
const CATS = ['全部', '荤菜', '素菜', '汤羹', '主食', '家常菜', '甜品']
const DEMO_ROLE_KEY = 'cooking-atlas-demo-role'
const errText = (e: unknown) => String((e as Error)?.message || e)
const amount = (q: number | null | undefined, u: string) =>
  q == null ? (u === '适量' ? '适量' : '待核对') : `${Number(q.toFixed(2))} ${u}`
const isH5 = process.env.TARO_ENV === 'h5'
const isAlipay = process.env.TARO_ENV === 'alipay'
const STAPLE_SIDE_LABEL: Record<string, string> = { side: '配餐主食', meal: '一餐式主食' }
/** 内联样式里的 rpx：H5 浏览器不认 rpx 单位，须经 pxTransform 换算（H5 → rem，小程序 → rpx） */
const rpx = (n: number) => Taro.pxTransform(n)

/** 一餐构成文案：区分主食与菜肴 */
function compositionText(items: { id?: string; title: string; category?: string }[], lookupCategory?: (id?: string) => string | undefined): string {
  const cat = (x: { id?: string; category?: string }) => x.category || (x.id ? lookupCategory?.(x.id) : undefined) || '家常菜'
  const staples = items.filter(x => dishRole({ title: x.title, category: cat(x) }) === 'staple')
  const dishes = items.filter(x => dishRole({ title: x.title, category: cat(x) }) !== 'staple')
  if (staples.some(s => stapleKind({ title: s.title, category: cat(s) }) === 'meal')) {
    const names = staples.map(s => s.title).join('、')
    return dishes.length ? `主食 ${names} + ${dishes.length} 道配菜` : `主食 ${names}`
  }
  return `${dishes.length} 道菜${staples.length ? ` + ${staples.length} 份主食` : ''}`
}

interface Session {
  user: { id: string; displayName?: string }
  space: { id: string; name: string; inviteCode?: string }
  role: Role
}

export default function Index() {
  const [tab, setTab] = useState<Tab>('home')
  const [store, setStore] = useState(repository.getStore())
  const [loading, setLoading] = useState(!isDemoMode())
  const [session, setSession] = useState<Session | null>(null)
  const [demoRole, setDemoRole] = useState<Role>(() =>
    (isDemoMode() ? String(Taro.getStorageSync(DEMO_ROLE_KEY) || 'owner') : 'owner') as Role)

  // 顶部轻提示条
  const [toast, setToast] = useState<{
    message: string
    tone?: 'default' | 'success' | 'warn'
    actionLabel?: string
    onAction?: () => void
  } | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const notify = (
    message: string,
    tone: 'default' | 'success' | 'warn' = 'default',
    actionLabel?: string,
    onAction?: () => void,
  ) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToast({ message, tone, actionLabel, onAction })
    toastTimerRef.current = setTimeout(() => setToast(null), actionLabel ? 3200 : 2400)
  }

  // 图鉴：默认停在第一张有成品照的卡，避免首屏即缺图占位
  const [heroIdx, setHeroIdx] = useState(() => Math.max(0, store.recipes.findIndex(r => !!r.coverUrl)))
  const [covers, setCovers] = useState<Record<string, string>>({})
  // 浏览弹层
  const [browseCat, setBrowseCat] = useState('全部')
  const [browseQuery, setBrowseQuery] = useState('')
  const [browseMode, setBrowseMode] = useState<'detail' | 'pick'>('detail')
  const [returnToReview, setReturnToReview] = useState(false)
  // 弹层
  const [sheet, setSheet] = useState<SheetKind>(null)
  const [detailRecipe, setDetailRecipe] = useState<Recipe | null>(null)
  // 录入表单
  const [importMode, setImportMode] = useState<'ai' | 'manual'>('ai')
  const [aiTitle, setAiTitle] = useState('')
  const [aiText, setAiText] = useState('')
  const [aiImageKey, setAiImageKey] = useState('')
  const [aiPreview, setAiPreview] = useState('')
  const [coverAction, setCoverAction] = useState<CoverAction>('keep')
  const [mTitle, setMTitle] = useState('')
  const [mDesc, setMDesc] = useState('')
  const [mIng, setMIng] = useState('')
  const [mSteps, setMSteps] = useState('')
  const [mServings, setMServings] = useState('2')
  const [mMinutes, setMMinutes] = useState('15')
  const [mCategory, setMCategory] = useState('家常菜')
  const [editId, setEditId] = useState('')

  // 点菜与双模式
  const [menuMode, setMenuMode] = useState<'ai' | 'manual'>('ai')
  const [people, setPeople] = useState(4)
  const [meal, setMeal] = useState<'lunch' | 'dinner'>('dinner')
  const [chosen, setChosen] = useState<string[]>([])
  const [portions, setPortions] = useState<Record<string, number>>({})
  const [orderNote, setOrderNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [manualPicks, setManualPicks] = useState<string[]>([])
  const [stapleId, setStapleId] = useState<string | null>(null)
  const [stapleOff, setStapleOff] = useState(false)
  const [excludedIds, setExcludedIds] = useState<string[]>([])
  const [reasonMap, setReasonMap] = useState<Record<string, string>>({})
  const [localResultActive, setLocalResultActive] = useState(false)

  // 确认弹层 3 秒撤回条（index 记录原位置，撤回后放回原处而不是追加到末尾）
  const [undoDish, setUndoDish] = useState<{ id: string; title: string; portion: number; wasManual: boolean; wasStaple: boolean; index: number } | null>(null)
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 录音 / 卡牌
  const [recording, setRecording] = useState(false)
  const [cardBusy, setCardBusy] = useState(false)
  // 制作记录
  const [logDishIds, setLogDishIds] = useState<string[]>([])
  const [logRating, setLogRating] = useState(0)
  const [logNotes, setLogNotes] = useState('')
  // 试用码
  const [trialRequired, setTrialRequired] = useState(false)
  const [trialCode, setTrialCode] = useState('')
  // 自然语言配餐智能体
  const [agentText, setAgentText] = useState('')
  const [agentBusy, setAgentBusy] = useState(false)
  const [agentStage, setAgentStage] = useState(1)
  const [agentRun, setAgentRun] = useState<AgentRunResult | null>(null)
  const [agentErrorInfo, setAgentErrorInfo] = useState<FriendlyAgentErrorInfo | null>(null)
  const [agentConstraints, setAgentConstraints] = useState<MealConstraints | null>(null)
  const [editingPrompt, setEditingPrompt] = useState(false)
  const agentSeqRef = useRef(0)
  const stageTimersRef = useRef<ReturnType<typeof setTimeout>[]>([])
  // 加入空间
  const [joinCode, setJoinCode] = useState('')

  const refresh = () => setStore(repository.getStore())
  const isOwner = isDemoMode() ? demoRole === 'owner' : session?.role === 'owner'
  const recipes = store.recipes
  const hero = recipes.length ? recipes[heroIdx % recipes.length] : null
  const heroSerial = String(((heroIdx % Math.max(recipes.length, 1)) + 1)).padStart(3, '0')
  const isSampleCover = (id: string) => isDemoMode() && (store.sampleCoverIds || []).includes(id)
  const demoProf = useMemo(() => demoProfile(), [])
  const promptHints = useMemo(
    () => parsePromptHints(agentText, recipes, isDemoMode() ? demoProf.pantry : []),
    [agentText, recipes, demoProf],
  )
  const hardConstraints: MealConstraints = agentConstraints || {
    restrictions: promptHints.restrictions,
    maxMinutes: promptHints.maxMinutes,
    staplePolicy: promptHints.stapleOff ? 'none' : undefined,
  }
  const noStaple = stapleOff || hardConstraints.staplePolicy === 'none'
  const mealConstraints: MealConstraints = { ...hardConstraints, staplePolicy: noStaple ? 'none' : undefined }
  const menuBusy = busy || agentBusy

  const switchTab = (next: Tab) => {
    setTab(next)
    try {
      Taro.setNavigationBarTitle({ title: TAB_TITLES[next] })
    } catch { /* ignore */ }
    try {
      Taro.pageScrollTo({ scrollTop: 0, duration: 0 })
    } catch { /* ignore */ }
  }

  const clearStageTimers = () => {
    for (const t of stageTimersRef.current) clearTimeout(t)
    stageTimersRef.current = []
  }

  const resetMealDraft = () => {
    setChosen([]); setPortions({}); setOrderNote(''); setManualPicks([]); setExcludedIds([])
    setStapleId(null); setStapleOff(false); setReasonMap({}); setLocalResultActive(false)
    setAgentConstraints(null); setAgentRun(null); setAgentErrorInfo(null); setEditingPrompt(false)
  }

  /* ---------------- 会话 ---------------- */
  useEffect(() => {
    if (isDemoMode()) { setLoading(false); return }
    ensureSession()
      .then(async s => {
        setSession(s)
        await repository.refresh(); refresh()
        if (s.role === 'owner') await repository.refreshRequests().catch(() => {})
        refresh()
      })
      .catch(e => {
        if (errText(e) === 'TRIAL_CODE_REQUIRED') { setTrialRequired(true); return }
        notify('登录失败：' + errText(e), 'warn')
      })
      .finally(() => setLoading(false))
  }, [])

  /* 封面签名 URL 缓存 */
  useEffect(() => {
    const missing = recipes.filter(r => r.coverKey && !covers[r.coverKey])
    if (!missing.length) return
    let cancelled = false
    Promise.all(missing.map(async r => {
      try { const url = await resolveImageUrl(r.coverKey!, getActiveSpaceId()); return [r.coverKey!, url] as const } catch { return null }
    })).then(pairs => {
      if (cancelled) return
      const next = { ...covers }
      for (const p of pairs) if (p) next[p[0]] = p[1]
      setCovers(next)
    })
    return () => { cancelled = true }
  }, [recipes])

  const recipeWithCover = (r: Recipe): Recipe =>
    r.coverKey && covers[r.coverKey] ? { ...r, coverUrl: covers[r.coverKey] } : r

  /* ---------------- 图鉴 ---------------- */
  const favorites = useMemo(() => recipes.filter(r => store.favoriteIds.includes(r.id)), [recipes, store.favoriteIds])
  // 首页小卡栏目：有收藏显示收藏，否则优先展示有成品照的两道
  const showcaseRecipes = useMemo(() => {
    if (favorites.length) return favorites.slice(0, 2)
    return [...recipes]
      .sort((a, b) => Number(!!recipeWithCover(b).coverUrl) - Number(!!recipeWithCover(a).coverUrl))
      .slice(0, 2)
  }, [recipes, favorites, covers])
  const pendingRequests = store.requests.filter(q => q.status === 'submitted' && (isDemoMode() || q.spaceId === session?.space.id))
  const wishTitles = pendingRequests.flatMap(q => q.recipeIds)
    .map(id => recipes.find(r => r.id === id)?.title).filter(Boolean) as string[]

  const openDetail = (r: Recipe) => { setDetailRecipe(r); setSheet('detail') }

  const toggleFavorite = async (recipeId: string) => {
    try {
      const fav = await repository.toggleFavorite(recipeId)
      refresh()
      notify(fav ? '已加入收藏' : '已取消收藏', 'success')
    } catch (e) { notify(errText(e), 'warn') }
  }

  const addManualPick = (id: string) => setManualPicks(p => p.includes(id) ? p : [...p, id])

  const canPickRecipe = (recipeId: string, constraints: MealConstraints) => {
    const violation = repository.recipeConstraintViolation(recipeId, constraints)
    if (!violation) return true
    Taro.showModal({ title: '无法加入这道菜', content: violation, showCancel: false })
    return false
  }

  const pickToOrder = (r: Recipe) => {
    if (menuBusy || !canPickRecipe(r.id, mealConstraints)) return
    if (!chosen.includes(r.id)) {
      setChosen(c => [...c, r.id])
      setPortions(p => ({ ...p, [r.id]: people }))
    }
    addManualPick(r.id)
    setExcludedIds(v => v.filter(id => id !== r.id))
    setMenuMode('manual')
    setSheet(null); switchTab('menu')
    notify(`已加入：${r.title}`, 'success')
  }

  const toggleBrowsePick = (r: Recipe) => {
    if (menuBusy) return
    if (chosen.includes(r.id)) {
      removeDish(r.id)
      return
    }
    if (!canPickRecipe(r.id, mealConstraints)) return
    setChosen(c => [...c, r.id])
    setPortions(p => ({ ...p, [r.id]: people }))
    addManualPick(r.id)
    setExcludedIds(v => v.filter(id => id !== r.id))
  }

  /* ---------------- 主食选择 ---------------- */
  const stapleRecipes = recipes.filter(r => dishRole(r) === 'staple')
  const wishIds = [...new Set(pendingRequests.flatMap(q => q.recipeIds))]
  const currentStaple = chosen.map(id => recipes.find(r => r.id === id)).filter(Boolean as any as (x: Recipe | undefined) => x is Recipe)
    .find(r => dishRole(r) === 'staple')
  const stapleLabel = noStaple ? '不安排' : currentStaple?.title || '自动'

  const pickStaple = (mode: 'auto' | 'off' | string) => {
    if (menuBusy) return
    const isStapleId = (id: string) => { const r = recipes.find(x => x.id === id); return !!r && dishRole(r) === 'staple' }
    const dropStaples = (ids: string[]) => ids.filter(id => !isStapleId(id))
    if (mode === 'auto') {
      // 取消显式不安排限制并自动匹配一份可用主食
      const clearedConstraints = agentConstraints ? { ...agentConstraints, staplePolicy: 'auto' as const } : null
      if (clearedConstraints) setAgentConstraints(clearedConstraints)
      setStapleOff(false)
      setStapleId(null)
      const nextBase = chosen.filter(id => !isStapleId(id) || wishIds.includes(id))
      const hasStaple = nextBase.some(isStapleId)
      if (!hasStaple && (chosen.length > 0 || sheet === 'review')) {
        const autoCandidate = stapleRecipes.find(r => !repository.recipeConstraintViolation(r.id, clearedConstraints || { restrictions: promptHints.restrictions }))
        if (autoCandidate) {
          setChosen([...nextBase, autoCandidate.id])
          setPortions(p => ({ ...p, [autoCandidate.id]: p[autoCandidate.id] || people }))
          setExcludedIds(v => v.filter(id => id !== autoCandidate.id))
          setReasonMap(m => ({ ...m, [autoCandidate.id]: '配餐主食 · 自动搭配' }))
        } else {
          setChosen(nextBase)
        }
      } else {
        setChosen(nextBase)
      }
      setManualPicks(p => p.filter(id => !isStapleId(id) || wishIds.includes(id)))
    } else if (mode === 'off') {
      setChosen(dropStaples)
      setManualPicks(dropStaples)
      setStapleId(null); setStapleOff(true)
      const wishStaples = wishIds.filter(isStapleId).map(id => recipes.find(x => x.id === id)?.title).filter(Boolean)
      notify(wishStaples.length ? `已设为不安排主食（未纳入${wishStaples.join('、')}）` : '本餐不安排主食')
    } else {
      const r = recipes.find(x => x.id === mode)
      if (!r || !canPickRecipe(r.id, { ...hardConstraints, staplePolicy: 'auto' })) return
      if (agentConstraints?.staplePolicy === 'none') {
        setAgentConstraints({ ...agentConstraints, staplePolicy: 'auto' })
      }
      setChosen(c => [...new Set([...dropStaples(c), r.id])])
      setManualPicks(p => [...new Set([...dropStaples(p), r.id])])
      setPortions(p => ({ ...p, [r.id]: p[r.id] || people }))
      setStapleId(r.id); setStapleOff(false)
      setExcludedIds(v => v.filter(id => id !== r.id))
      setReasonMap(m => ({ ...m, [r.id]: '已指定主食' }))
    }
    if (sheet === 'staple') {
      setSheet(returnToReview ? 'review' : null)
      setReturnToReview(false)
    }
  }

  /** 统一移除：菜单、手动锁定、主食显选与本餐排除一起更新 */
  const removeDish = (id: string, recordUndo = false) => {
    if (menuBusy) return
    const target = recipes.find(r => r.id === id)
    if (recordUndo && target) {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current)
      setUndoDish({
        id,
        title: target.title,
        portion: portions[id] ?? people,
        wasManual: manualPicks.includes(id),
        wasStaple: stapleId === id,
        index: chosen.findIndex(x => x === id),
      })
      undoTimerRef.current = setTimeout(() => setUndoDish(null), 3200)
    }
    setChosen(c => c.filter(x => x !== id))
    setManualPicks(p => p.filter(x => x !== id))
    setStapleId(s => (s === id ? null : s))
    setExcludedIds(v => [...new Set([...v, id])])
  }

  const undoRemoveDish = () => {
    if (!undoDish) return
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current)
    const item = undoDish
    setUndoDish(null)
    setChosen(c => {
      if (c.includes(item.id)) return c
      const next = [...c]
      next.splice(Math.min(Math.max(item.index, 0), next.length), 0, item.id)
      return next
    })
    setPortions(p => ({ ...p, [item.id]: item.portion }))
    if (item.wasManual) setManualPicks(p => (p.includes(item.id) ? p : [...p, item.id]))
    if (item.wasStaple) setStapleId(item.id)
    setExcludedIds(v => v.filter(id => id !== item.id))
  }

  /* ---------------- 自然语言配餐（状态 A/B/C/D） ---------------- */
  const selectQuickChip = (chip: QuickChip) => {
    setAgentText(chip.prompt)
    setAgentErrorInfo(null)
    if (chip.servings) {
      setPeople(chip.servings)
      setPortions(p => { const n = { ...p }; for (const k of Object.keys(n)) n[k] = chip.servings!; return n })
    }
    if (chip.meal) setMeal(chip.meal)
    if (chip.stapleOff) setStapleOff(true)
    else setStapleOff(false)
  }

  const handleAgentTextChange = (value: string) => {
    setAgentText(value)
    const hints = parsePromptHints(value, recipes, isDemoMode() ? demoProf.pantry : [])
    if (hints.servings) setPeople(hints.servings)
    if (hints.meal) setMeal(hints.meal)
    if (hints.stapleOff !== undefined) setStapleOff(hints.stapleOff)
  }

  const cancelAgent = () => {
    agentSeqRef.current += 1
    clearStageTimers()
    setAgentBusy(false)
    setAgentStage(1)
    notify('已取消本次配餐')
  }

  const runAgent = async (overrideText?: string) => {
    if (menuBusy) return
    const text = (overrideText ?? agentText).trim()
    if (!text) { notify('请先说说人数、口味或忌口', 'warn'); return }
    if (!recipes.length) { notify('图鉴还没有菜谱', 'warn'); return }

    const seq = ++agentSeqRef.current
    clearStageTimers()
    setAgentErrorInfo(null)
    setEditingPrompt(false)
    setAgentBusy(true)
    setAgentStage(1)

    stageTimersRef.current.push(
      setTimeout(() => { if (agentSeqRef.current === seq) setAgentStage(2) }, 2200),
      setTimeout(() => { if (agentSeqRef.current === seq) setAgentStage(3) }, 5200),
    )

    try {
      const run = await runFamilyAgentRequest({
        request: text,
        recipes,
        profile: isDemoMode() ? demoProf : spaceProfile(session?.space.name || '我的家庭', people),
        favoriteRecipeIds: store.favoriteIds,
        recentRecipeIds: store.cookingLogs.slice(0, 5).map(l => l.recipeId),
        pendingRequests: pendingRequests.map(q => ({ memberName: '家人', recipeIds: q.recipeIds, note: q.note })),
      })
      if (agentSeqRef.current !== seq) return
      const proposal = run.proposal
      if (run.status === 'failed' || !proposal) {
        setAgentErrorInfo(friendlyAgentError({ code: 'AGENT_EMPTY_RESPONSE', detail: run.reason || run.reply }))
        return
      }
      const ids = [...new Set(proposal.items.map(i => i.recipeId))]
      const constraints: MealConstraints = proposal.staplePolicy === 'none'
        ? { ...proposal.constraints, staplePolicy: 'none' } : proposal.constraints
      const violation = ids.map(id => repository.recipeConstraintViolation(id, constraints)).find(Boolean)
      if (!ids.length || violation) {
        setAgentErrorInfo(friendlyAgentError({ code: 'AGENT_EMPTY_RESPONSE', detail: violation || '没有符合条件的可用菜谱' }))
        return
      }
      setAgentStage(3)
      setAgentRun(run)
      setLocalResultActive(true)
      setAgentConstraints(proposal.constraints)
      setMeal(proposal.mealType)
      setPeople(proposal.servings)
      setChosen(ids)
      setPortions(Object.fromEntries(ids.map(id => [id, proposal.servings])))
      setManualPicks(proposal.items.filter(i => i.reason === '响应家人点菜').map(i => i.recipeId))
      setExcludedIds([])
      setStapleId(proposal.stapleRecipeId || null)
      setStapleOff(proposal.staplePolicy === 'none')
      setReasonMap(Object.fromEntries(proposal.items.map(i => [i.recipeId, i.reason])))
      notify(`已配好 ${ids.length} 项菜单`, 'success')
    } catch (e) {
      if (agentSeqRef.current !== seq) return
      setAgentErrorInfo(friendlyAgentError(e))
    } finally {
      clearStageTimers()
      if (agentSeqRef.current === seq) setAgentBusy(false)
    }
  }

  /** 本地规则引擎兜底配餐：不锁死流程，异常时一键出结果 */
  const fallbackLocalRecommend = async () => {
    const hints = parsePromptHints(agentText, recipes, isDemoMode() ? demoProf.pantry : [])
    const targetServings = hints.servings ?? people
    const targetMeal = hints.meal ?? meal
    const targetNoStaple = hints.stapleOff ?? noStaple
    const nextConstraints: MealConstraints = {
      restrictions: hints.restrictions,
      maxMinutes: hints.maxMinutes,
      staplePolicy: targetNoStaple ? 'none' : undefined,
    }
    setAgentErrorInfo(null)
    setEditingPrompt(false)
    setAgentConstraints(nextConstraints)
    setPeople(targetServings)
    setMeal(targetMeal)
    setStapleOff(targetNoStaple)
    await runLocalRecommend(targetServings, targetMeal, nextConstraints)
  }

  const applyClarification = (suggestion: string) => {
    const base = agentText.trim()
    const next = base ? `${base}，${suggestion}` : suggestion
    setAgentText(next)
    setAgentErrorInfo(null)
    runAgent(next)
  }

  const swapDish = (targetId: string) => {
    if (menuBusy) return
    const next = swapSingleDish({
      targetId,
      currentIds: chosen,
      recipes,
      constraints: mealConstraints,
      excludedIds,
      favoriteIds: store.favoriteIds,
      recentIds: store.cookingLogs.slice(0, 5).map(l => l.recipeId),
      violationFn: (id, c) => repository.recipeConstraintViolation(id, c),
    })
    if (!next) {
      notify('暂无同类型可替换菜品', 'warn')
      return
    }
    setChosen(c => c.map(id => (id === targetId ? next.id : id)))
    setPortions(p => {
      const copy = { ...p }
      const oldPortion = copy[targetId] ?? people
      delete copy[targetId]
      copy[next.id] = oldPortion
      return copy
    })
    setManualPicks(p => [...p.filter(id => id !== targetId), next.id])
    setExcludedIds(v => [...new Set([...v.filter(id => id !== next.id), targetId])])
    setReasonMap(m => ({ ...m, [next.id]: '同类换菜' }))
    notify(`已换为「${next.title}」`, 'success')
  }

  /* ---------------- 录入 / 编辑 / 删除 ---------------- */
  const openAdd = (r?: Recipe) => {
    if (r) {
      setEditId(r.id); setImportMode('manual')
      setMTitle(r.title); setMDesc(r.description || '')
      setMIng(r.ingredients.map(i => `${i.name}：${i.quantity ?? ''}${i.unit}`).join('\n'))
      setMSteps((r.steps || []).map(s => s.content).join('\n'))
      setMServings(String(r.servings || 2)); setMMinutes(String(r.cookingMinutes || 0)); setMCategory(r.category || '家常菜')
      setAiImageKey(''); setAiPreview(r.coverUrl || ''); setCoverAction('keep')
    } else {
      setEditId(''); setImportMode('ai')
      setAiTitle(''); setAiText(''); setAiImageKey(''); setAiPreview('')
      setMTitle(''); setMDesc(''); setMIng(''); setMSteps(''); setMServings('2'); setMMinutes('15'); setMCategory('家常菜')
      setCoverAction('keep')
    }
    setSheet('add')
  }

  const switchImportMode = (mode: 'ai' | 'manual') => {
    if (mode === 'manual' && importMode === 'ai') {
      if (!mTitle.trim() && aiTitle.trim()) setMTitle(aiTitle.trim())
      if (!mDesc.trim() && aiText.trim()) setMDesc(aiText.trim())
    }
    setImportMode(mode)
  }

  const chooseCover = async () => {
    try {
      if (isH5) {
        const photo = await choosePhotoH5()
        if (isDemoMode()) { setAiPreview(photo.dataUrl); setAiImageKey(''); setCoverAction('replace'); return }
        Taro.showLoading({ title: '上传中' })
        const up = await uploadImageH5(photo.file, getActiveSpaceId())
        setAiPreview(photo.dataUrl); setAiImageKey(up.key); setCoverAction('replace')
        Taro.hideLoading(); notify('照片已上传', 'success')
        return
      }
      let local = ''
      let size = 0
      // 支付宝端使用 chooseImage，微信端优先使用 chooseMedia
      if (isAlipay || typeof Taro.chooseMedia !== 'function') {
        const res = await Taro.chooseImage({ count: 1, sourceType: ['album', 'camera'], sizeType: ['compressed'] }) as any
        local = res.tempFilePaths?.[0] || res.apFilePaths?.[0] || ''
        size = res.tempFiles?.[0]?.size || 0
      } else {
        const res = await Taro.chooseMedia({ count: 1, mediaType: ['image'], sourceType: ['album', 'camera'], sizeType: ['compressed'] })
        local = res.tempFiles[0].tempFilePath
        size = res.tempFiles[0].size || 0
      }
      if (!local) return
      if (size > 5 * 1024 * 1024) { notify('请选择 5 MB 内的图片', 'warn'); return }
      if (isDemoMode()) { setAiPreview(local); setAiImageKey(''); setCoverAction('replace'); return }
      Taro.showLoading({ title: '上传中' })
      const up = await uploadImage(local, getActiveSpaceId())
      setAiPreview(local); setAiImageKey(up.key); setCoverAction('replace')
      Taro.hideLoading(); notify('照片已上传', 'success')
    } catch (e) {
      Taro.hideLoading()
      const msg = errText(e)
      if (msg === 'PHOTO_INVALID') notify('请选 5MB 内 JPG/PNG/WebP', 'warn')
      else if (msg !== 'NO_FILE' && !/cancel/i.test(msg)) notify('照片上传失败：' + msg, 'warn')
    }
  }

  const clearCover = () => { setAiPreview(''); setAiImageKey(''); setCoverAction('clear') }

  const parseAI = async () => {
    if (isDemoMode()) {
      switchImportMode('manual')
      notify('演示模式已转手动核对')
      return
    }
    if (!aiTitle.trim() && !aiImageKey) { notify('请先写菜名或上传照片', 'warn'); return }
    try {
      Taro.showLoading({ title: 'AI 整理中' })
      const res = await apiRequest<{ draft: any }>('/api/ai/recipe-draft', 'POST', {
        spaceId: getActiveSpaceId(),
        text: (aiTitle ? `菜名：${aiTitle}\n` : '') + aiText,
        imageKey: aiImageKey || undefined,
      })
      const form = mapDraftToForm(res.draft || {}, aiTitle)
      setMTitle(form.title)
      setMCategory(form.category)
      setMServings(form.servings)
      setMMinutes(form.minutes)
      setMIng(form.ingredientsText)
      setMSteps(form.stepsText)
      setMDesc(form.note)
      setImportMode('manual')
      Taro.hideLoading(); notify('草稿已生成，请核对', 'success')
    } catch (e) {
      Taro.hideLoading()
      Taro.showModal({ title: 'AI 暂不可用', content: errText(e) + '（输入已保留，可切手动）', showCancel: false })
    }
  }

  const saveRecipe = async () => {
    if (!isOwner) { notify('仅掌勺者可录入', 'warn'); return }
    if (!mTitle.trim()) { notify('请填写菜名', 'warn'); return }
    const ingredients = parseIngredients(mIng)
    if (!ingredients.length) { notify('请至少填写一项食材', 'warn'); return }
    const servings = resolveServingsInput(mServings)
    if (!servings) { notify('请补充原配方份数', 'warn'); return }
    const steps = mSteps.split('\n').map(s => s.trim()).filter(Boolean).map(content => ({ content }))
    const payload = {
      title: mTitle.trim(),
      category: mCategory,
      coverKey: isDemoMode() || coverAction !== 'replace' ? undefined : (aiImageKey || undefined),
      coverUrl: isDemoMode() ? (coverAction === 'replace' ? aiPreview : coverAction === 'clear' ? '' : undefined) : undefined,
      servings,
      cookingMinutes: Number(mMinutes) || 0,
      difficulty: '待补充',
      description: mDesc,
      ingredients,
      steps,
    }
    const apiPayload = editId && coverAction === 'clear' ? { ...payload, coverKey: null } : payload
    try {
      setBusy(true)
      if (editId) await repository.updateRecipe(editId, apiPayload as any)
      else await repository.createRecipe(payload as any)
      await repository.refresh(); refresh()
      setHeroIdx(0); setSheet(null); switchTab('home')
      notify(editId ? '已更新这张卡' : '新卡已收进图鉴', 'success')
    } catch (e) { notify('保存失败：' + errText(e), 'warn') } finally { setBusy(false) }
  }

  const deleteCurrentRecipe = async () => {
    if (!editId || !isOwner) return
    const title = mTitle.trim() || '这道菜谱'
    const modal = await Taro.showModal({
      title: '确认删除菜谱',
      content: `删除「${title}」后将从图鉴和收藏中移除，已确认的历史采购快照不受影响。`,
      confirmText: '确认删除',
    })
    if (!modal.confirm) return
    try {
      setBusy(true)
      await repository.deleteRecipe(editId)
      setChosen(c => c.filter(id => id !== editId))
      setHeroIdx(0)
      setSheet(null)
      refresh()
      notify(`已删除「${title}」`)
    } catch (e) { notify('删除失败：' + errText(e), 'warn') } finally { setBusy(false) }
  }

  /* ---------------- 点菜 ---------------- */
  const bumpPeople = (d: number) => {
    if (menuBusy) return
    const next = Math.min(12, Math.max(1, people + d))
    setPeople(next)
    setPortions(p => { const n = { ...p }; for (const k of Object.keys(n)) n[k] = next; return n })
  }

  const stapleIntent = () => ({ staplePolicy: noStaple ? 'none' as const : 'auto' as const, stapleRecipeId: stapleId })
  const computeProtect = () => {
    const ids = [...new Set([...wishIds, ...manualPicks])].filter(id => !excludedIds.includes(id))
    if (!noStaple) return ids
    return ids.filter(id => {
      const r = recipes.find(x => x.id === id)
      return !r || dishRole(r) !== 'staple'
    })
  }

  const runLocalRecommend = async (overridePeople?: number, overrideMeal?: 'lunch' | 'dinner', overrideConstraints?: MealConstraints) => {
    if (menuBusy) return
    try {
      setBusy(true)
      const protect = computeProtect()
      const useServings = overridePeople ?? people
      const useMeal = overrideMeal ?? meal
      const useConstraints = overrideConstraints ?? mealConstraints
      const rec = await repository.recommend({
        servings: useServings,
        mealType: useMeal,
        requestedRecipeIds: protect.filter(id => recipes.some(r => r.id === id)),
        excludedRecipeIds: excludedIds,
        constraints: useConstraints,
        ...stapleIntent(),
      })
      const ids = rec.items.map(x => x.recipeId)
      setChosen(ids)
      setPortions(Object.fromEntries(ids.map(id => [id, useServings])))
      setAgentRun(null)
      setLocalResultActive(true)
      setReasonMap(Object.fromEntries(rec.items.map(x => [x.recipeId, x.reason])))
      refresh()
      notify(`已搭好 ${rec.items.length} 项菜单`, 'success')
    } catch (e) {
      notify('推荐失败：' + errText(e), 'warn')
    } finally { setBusy(false) }
  }

  const reroll = async () => {
    if (menuBusy) return
    try {
      setBusy(true)
      const protect = computeProtect()
      const rec = repository.reroll({
        servings: people,
        mealType: meal,
        protect,
        current: chosen,
        excludedIds,
        constraints: mealConstraints,
        ...stapleIntent(),
      })
      const ids = rec.items.map(x => x.recipeId)
      setChosen(ids)
      setPortions(Object.fromEntries(ids.map(id => [id, people])))
      setAgentRun(null)
      setLocalResultActive(true)
      setReasonMap(Object.fromEntries(rec.items.map(x => [x.recipeId, x.reason])))
      if (!ids.length) notify('暂无符合本餐要求的菜', 'warn')
      else if (rec.changed > 0) notify(`已换 ${rec.changed} 道，保留指定菜品`, 'success')
      else notify('暂无更多同类可换菜品')
    } catch (e) {
      notify('换桌失败：' + errText(e), 'warn')
    } finally { setBusy(false) }
  }

  const submitOrder = async () => {
    if (menuBusy) return
    if (!isDemoMode() && !session) { notify('尚未登录', 'warn'); return }
    if (!chosen.length) { notify('请先选择想吃的菜', 'warn'); return }
    try {
      setBusy(true)
      await repository.submitMealRequest({ mealType: meal, servings: people, recipeIds: chosen, note: orderNote })
      resetMealDraft(); refresh()
      notify('已提交点菜，等掌勺者确认', 'success')
    } catch (e) { notify('提交失败：' + errText(e), 'warn') } finally { setBusy(false) }
  }

  const confirmPlan = async () => {
    if (menuBusy) return
    if (!isOwner) { notify('仅掌勺者可确认菜单', 'warn'); return }
    if (!chosen.length) { notify('请先选菜', 'warn'); return }
    const prestock = (menuMode === 'ai' || agentText.trim().length > 0)
      ? { fridgeItems: promptHints.fridgeItems, pantryItems: promptHints.pantryItems }
      : undefined
    try {
      setBusy(true)
      const plan = await repository.confirmPlan({
        title: meal === 'dinner' ? '家庭晚餐' : '家庭午餐',
        mealType: meal,
        servings: people,
        recipeIds: chosen,
        portions,
        constraints: { ...mealConstraints, excludedRecipeIds: [...(mealConstraints.excludedRecipeIds || []), ...excludedIds] },
      })
      setSheet(null)
      switchTab('shop')
      resetMealDraft()
      const list = await repository.generateShopping(plan.id, prestock)
      refresh()
      const neededCount = list.items.filter(i => i.status === 'needed').length
      notify(`清单已生成（待购 ${neededCount} 项）`, 'success')
    } catch (e) {
      Taro.showModal({ title: '确认失败', content: String((e as { detail?: unknown })?.detail || errText(e)), showCancel: false })
    } finally { setBusy(false) }
  }

  /* ---------------- 采购 ---------------- */
  const plan = store.plan
  const shopping = store.shopping?.mealPlanId === plan?.id ? store.shopping : null

  const generateShopping = async (planId: string) => {
    try {
      setBusy(true)
      const list = await repository.generateShopping(planId)
      refresh()
      notify(`清单已生成（待购 ${list.items.filter(i => i.status === 'needed').length} 项）`, 'success')
    } catch (e) {
      notify('生成失败：' + errText(e), 'warn')
    } finally { setBusy(false) }
  }

  const togglePurchased = async (item: ShoppingItem) => {
    if (!isOwner) { notify('清单由掌勺者维护', 'warn'); return }
    const next = item.status === 'purchased' ? 'needed' : 'purchased'
    try {
      await repository.updateShoppingItem(item.id, { status: next, note: undefined })
      refresh()
    } catch (e) { notify(errText(e), 'warn') }
  }

  const markHave = async (item: ShoppingItem) => {
    if (!isOwner) { notify('清单由掌勺者维护', 'warn'); return }
    try {
      await repository.updateShoppingItem(item.id, { status: 'have', note: '家中已有' })
      refresh()
      notify(`「${item.name}」已标为家中已有`)
    } catch (e) { notify(errText(e), 'warn') }
  }

  const undoReady = async (item: ShoppingItem) => {
    if (!isOwner) { notify('清单由掌勺者维护', 'warn'); return }
    try {
      await repository.updateShoppingItem(item.id, { status: 'needed', note: undefined })
      refresh()
      notify(`已撤回「${item.name}」`)
    } catch (e) { notify(errText(e), 'warn') }
  }

  const copyShopping = () => {
    if (!shopping) return
    const needed = shopping.items.filter(i => i.status === 'needed')
    if (!needed.length) {
      notify('所有食材已备齐，无需复制')
      return
    }
    const lines = needed.map(i => `${i.name} ${formatShoppingQuantity(i.quantity, i.unit)}`)
    Taro.setClipboardData({
      data: (plan ? plan.title + '\n' : '') + lines.join('\n'),
      success: () => notify(`已复制 ${needed.length} 项待购清单`, 'success'),
    })
  }

  /* ---------------- 语音 / 卡牌 / 记录 ---------------- */
  const toggleRecord = async () => {
    if (isH5 || typeof Taro.getRecorderManager !== 'function') {
      notify('当前端暂不支持录音，请用文字描述')
      return
    }
    if (isDemoMode()) { notify('演示模式暂不支持语音'); return }
    if (!session) { notify('尚未登录', 'warn'); return }
    if (recording || isRecording()) {
      try {
        Taro.showLoading({ title: '转写中' })
        const { tempFilePath } = await stopRecording()
        setRecording(false)
        const text = await transcribeRecording(tempFilePath)
        setAiText(v => (v ? v + '\n' : '') + text)
        Taro.hideLoading(); notify('已转写', 'success')
      } catch (e) {
        Taro.hideLoading(); setRecording(false)
        const msg = errText(e)
        if (msg.includes('STT_PROVIDER_NOT_CONFIGURED')) Taro.showModal({ title: '语音转写未配置', content: '请改用文字描述。', showCancel: false })
        else notify('语音失败：' + msg, 'warn')
      }
      return
    }
    try {
      const setting = await Taro.getSetting()
      if (setting.authSetting['scope.record'] === false) {
        const modal = await Taro.showModal({ title: '需要麦克风权限', content: '语音描述需要录音权限，请在设置中开启。', confirmText: '去设置' })
        if (modal.confirm) {
          const opened = await Taro.openSetting()
          if (!opened.authSetting?.['scope.record']) { notify('未获得录音权限，请改用文字', 'warn'); return }
        } else return
      }
      startRecording(); setRecording(true); notify('录音中，再点一次结束')
    } catch (e) { setRecording(false); notify('无法启动录音：' + errText(e), 'warn') }
  }

  const exportCard = async (r: Recipe) => {
    if (cardBusy) return
    setCardBusy(true)
    try {
      Taro.showLoading({ title: '生成菜谱卡' })
      if (isH5) {
        const coverUrl = r.coverKey ? (covers[r.coverKey] || await resolveImageUrl(r.coverKey).catch(() => '')) : (r.coverUrl || '')
        await exportCardH5(r, coverUrl || undefined)
        Taro.hideLoading(); notify('PNG 已生成，请在浏览器下载查看', 'success')
        return
      }
      const winInfo = Taro.getWindowInfo ? Taro.getWindowInfo() : Taro.getSystemInfoSync()
      const dpr = Math.min(winInfo.pixelRatio || 2, 3)
      const { canvas, ctx } = await getCardCanvas()
      const realMeasure = (text: string, font: string) => { ctx.font = font; return ctx.measureText(text).width }
      const coverUrl = r.coverKey ? (covers[r.coverKey] || await resolveImageUrl(r.coverKey).catch(() => '')) : (r.coverUrl || '')
      const layout = layoutCard(r, !!coverUrl, realMeasure, { ingredients: 200, steps: 500, desc: 60 })
      canvas.width = Math.round(CARD_W * dpr); canvas.height = Math.round(layout.height * dpr)
      const cover = coverUrl ? await loadCoverImage(canvas, coverUrl).catch(() => undefined) : undefined
      drawCard(ctx, r, layout, dpr, cover)
      const filePath = await exportCardImage(canvas, CARD_W, layout.height, dpr)
      await saveCardToAlbum(filePath)
      Taro.hideLoading(); notify('菜谱卡已保存到相册', 'success')
    } catch (e) {
      Taro.hideLoading()
      const msg = errText(e)
      if (msg === 'ALBUM_PERMISSION_DENIED') notify('未获得相册权限', 'warn')
      else notify('生成失败：' + msg, 'warn')
    } finally { setCardBusy(false) }
  }

  const openLog = () => {
    if (!plan) return
    setLogDishIds(plan.items.map(i => i.recipeId).filter(Boolean) as string[])
    setLogRating(0); setLogNotes('')
    setSheet('log')
  }

  const saveLog = async () => {
    if (!plan) return
    if (!logDishIds.length) { notify('请勾选本次做过的菜', 'warn'); return }
    try {
      setBusy(true)
      for (const recipeId of logDishIds) {
        await repository.addCookingLog({
          recipeId, mealPlanId: plan.id, notes: logNotes,
          rating: logRating > 0 ? logRating : undefined, photos: [],
        })
      }
      setLogNotes(''); setSheet(null); refresh()
      notify(`已记录 ${logDishIds.length} 道菜的制作`, 'success')
    } catch (e) { notify('保存失败：' + errText(e), 'warn') } finally { setBusy(false) }
  }

  /* ---------------- 空间 / 试用 ---------------- */
  const submitTrialCode = async () => {
    if (!trialCode.trim()) { notify('请输入试用码', 'warn'); return }
    try {
      setBusy(true); setLoading(true)
      await loginWithTrialCode(trialCode)
      const s = await ensureSession()
      setSession(s); setTrialRequired(false); setTrialCode('')
      await repository.refresh(); refresh()
      if (s.role === 'owner') await repository.refreshRequests().catch(() => {})
      refresh(); notify('已进入「' + s.space.name + '」', 'success')
    } catch (e) {
      const msg = errText(e)
      if (msg === 'TRIAL_LOGIN_DISABLED') Taro.showModal({ title: '试用入口未开启', content: '请配置应用密钥或联系管理员。', showCancel: false })
      else if (msg === 'TRIAL_CODE_INVALID') notify('试用码不正确', 'warn')
      else notify('登录失败：' + msg, 'warn')
    } finally { setBusy(false); setLoading(false) }
  }

  const joinSpace = async () => {
    if (menuBusy) return
    if (!joinCode.trim()) { notify('请输入邀请码', 'warn'); return }
    try {
      setBusy(true)
      await joinSpaceByCode(joinCode)
      const s = await ensureSession()
      setSession(s); await repository.refresh(); refresh(); resetMealDraft()
      setJoinCode(''); notify('已加入新空间', 'success')
    } catch (e) { notify('加入失败：' + errText(e), 'warn') } finally { setBusy(false) }
  }

  const switchDemoRole = (role: Role) => {
    setDemoRole(role)
    Taro.setStorageSync(DEMO_ROLE_KEY, role)
  }

  useShareAppMessage(() => ({
    title: detailRecipe ? `「${detailRecipe.title}」· 我的料理图鉴` : '我的料理图鉴',
    path: '/pages/index/index',
    imageUrl: detailRecipe?.coverKey ? (covers[detailRecipe.coverKey] || undefined) : (detailRecipe?.coverUrl || undefined),
  }))
  useShareTimeline(() => ({
    title: detailRecipe ? `「${detailRecipe.title}」· 我的料理图鉴` : '我的料理图鉴',
    query: '',
  }))

  /* ================= 派生渲染数据 ================= */
  const chosenRecipes = chosen.map(id => recipes.find(r => r.id === id)).filter(Boolean) as Recipe[]
  const browseList = recipes.filter(r =>
    (browseCat === '全部' || r.category === browseCat) && r.title.includes(browseQuery))

  const shopNeededCount = shopping ? shopping.items.filter(i => i.status === 'needed').length : 0
  const heroCooked = hero ? store.cookingLogs.filter(l => l.recipeId === hero.id).length : 0
  const chosenComposition = compositionText(chosenRecipes.map(r => ({ id: r.id, title: r.title, category: r.category })))
  const planComposition = plan ? compositionText(
    plan.items.map(i => ({ id: i.recipeId, title: i.recipeTitle })),
    id => recipes.find(r => r.id === id)?.category) : ''

  const effectiveRestrictions = useMemo(() => {
    const family = isDemoMode() ? demoProf.restrictions.map(r => r.ingredient) : []
    return [...new Set([...family, ...(mealConstraints.restrictions || [])])]
  }, [demoProf, mealConstraints])

  const constraintSummary = [
    effectiveRestrictions.length ? `避开${effectiveRestrictions.join('、')}` : '',
    mealConstraints.maxMinutes !== undefined ? `单菜≤${mealConstraints.maxMinutes}分` : '',
    mealConstraints.vegan ? '纯素' : mealConstraints.vegetarian ? '素食' : '',
    noStaple ? '不安排主食' : '',
  ].filter(Boolean).join(' · ')

  const restrictionText = isDemoMode()
    ? demoProf.restrictions.map(r => `${r.memberName}忌${r.ingredient}`).join('、')
    : (effectiveRestrictions.length ? `忌${effectiveRestrictions.join('、')}` : '')

  const excludedRecipes = useMemo(
    () => computeExcludedRecipes(recipes, chosen, mealConstraints, excludedIds, (id, c) => repository.recipeConstraintViolation(id, c)),
    [recipes, chosen, mealConstraints, excludedIds],
  )

  const matchedFridgeInChosen = useMemo(() => {
    const hits = new Set<string>()
    for (const r of chosenRecipes) {
      for (const h of matchRecipeFridgeItems(r, promptHints.fridgeItems)) hits.add(h)
    }
    return [...hits]
  }, [chosenRecipes, promptHints.fridgeItems])

  const parsedIngPreviewCount = useMemo(() => parseIngredients(mIng).length, [mIng])

  return <View className={`page ${tab === 'menu' && !agentBusy ? 'has-actionbar' : ''}`}>
    <TopToast
      message={toast?.message || ''}
      tone={toast?.tone}
      actionLabel={toast?.actionLabel}
      onAction={toast?.onAction}
    />

    {/* ===== 顶部品牌 ===== */}
    <View className='appbar'>
      <View className='brand'><Icon name='atlas' size={20} /><Text>料理图鉴</Text></View>
      <View className='appbar-right'>
        {isDemoMode() && <Text className='demo-badge'>演示数据</Text>}
        <View className='iconbtn' onClick={() => { setBrowseMode('detail'); setReturnToReview(false); setSheet('browse') }}>
          <Icon name='search' size={18} />
        </View>
      </View>
    </View>

    {trialRequired && !loading && <View className='panel' style={{ marginTop: rpx(20) }}>
      <Text className='h3' style={{ margin: 0 }}>输入试用码进入</Text>
      <Input className='field' placeholder='试用码' value={trialCode} onInput={e => setTrialCode(e.detail.value)} />
      <Button className='cta' loading={busy} onClick={submitTrialCode}>进入试用</Button>
    </View>}

    {/* ===== 图鉴 ===== */}
    {tab === 'home' && (!recipes.length ? <View className='empty'>
      <Text className='h3'>还没有菜谱</Text>
      <Text className='subtitle'>{isOwner ? '录入第一道菜，开始你的料理图鉴。' : '等掌勺者收录菜谱后，就可以点菜了。'}</Text>
      {isOwner && <Button className='cta' onClick={() => openAdd()}>录入菜谱</Button>}
    </View> : <View>
      <View className='head-row' style={{ marginTop: rpx(10) }}>
        <View><Text className='h2'>我的料理图鉴</Text></View>
      </View>
      <Text className='subtitle'>已收录 {recipes.length} 道菜 · 我的收藏 {favorites.length} 道</Text>
      {hero && <HeroStack
        recipe={recipeWithCover(hero)}
        serial={heroSerial}
        index={heroIdx % recipes.length}
        total={recipes.length}
        cooked={heroCooked}
        favorite={store.favoriteIds.includes(hero.id)}
        sample={isSampleCover(hero.id)}
        onDetail={() => openDetail(recipeWithCover(hero))}
        onNext={() => setHeroIdx(i => (i + 1) % recipes.length)}
        onPrev={() => setHeroIdx(i => (i - 1 + recipes.length) % recipes.length)}
        onToggleFavorite={() => toggleFavorite(hero.id)}
      />}
      <View className='paired'>
        {isOwner
          ? <Button className='cta' onClick={() => openAdd()}>录入菜谱</Button>
          : <Button className='cta ghost' onClick={() => openDetail(recipeWithCover(hero!))}>查看菜谱</Button>}
        <Button className='cta ghost' onClick={() => setHeroIdx(i => (i + 1) % recipes.length)}>
          下一张 <Icon name='next' size={15} />
        </Button>
      </View>
      <View className='section-head'>
        <Text className='h3'>{favorites.length ? '我的收藏' : '已收录菜谱'}</Text>
        <Text className='textbtn' onClick={() => { setBrowseMode('detail'); setReturnToReview(false); setSheet('browse') }}>全部菜谱 ›</Text>
      </View>
      <View className='mini-grid'>
        {showcaseRecipes.map(r => (
          <View key={r.id} className='mini-card' onClick={() => openDetail(recipeWithCover(r))}>
            <View className='mini-photo'>
              <Cover url={recipeWithCover(r).coverUrl} sample={isSampleCover(r.id)} size='md' category={r.category} />
            </View>
            <Text className='mini-title'>{r.title}</Text>
            <Text className='mini-sub'>{r.cookingMinutes || '—'} 分钟 · {r.category}</Text>
          </View>
        ))}
      </View>
      <View className='family-note' onClick={() => switchTab('menu')}>
        <Text>家人点菜：{wishTitles.length ? wishTitles.slice(0, 3).join('、') : '暂无'}</Text>
        <Text className='textbtn'>去点菜 ›</Text>
      </View>
    </View>)}

    {/* ===== 点菜（双模式 + 4 状态 + 吸底待确认栏） ===== */}
    {tab === 'menu' && (
      <MenuTab
        isOwner={isOwner}
        menuMode={menuMode}
        onChangeMode={setMenuMode}
        meal={meal}
        onChangeMeal={setMeal}
        people={people}
        onBumpPeople={bumpPeople}
        stapleLabel={stapleLabel}
        onOpenStaple={() => { setReturnToReview(false); setSheet('staple') }}
        recipes={recipes}
        chosenRecipes={chosenRecipes.map(recipeWithCover)}
        chosenComposition={chosenComposition}
        wishIds={wishIds}
        manualPicks={manualPicks}
        pendingRequests={pendingRequests}
        fridgeItems={promptHints.fridgeItems}
        sampleCoverIds={store.sampleCoverIds || []}
        agentText={agentText}
        onChangeAgentText={handleAgentTextChange}
        onSelectQuickChip={selectQuickChip}
        agentBusy={agentBusy}
        agentStage={agentStage}
        onCancelAgent={cancelAgent}
        onRunAgent={runAgent}
        agentRun={agentRun}
        agentErrorInfo={agentErrorInfo}
        editingPrompt={editingPrompt}
        onSetEditingPrompt={setEditingPrompt}
        onFallbackLocal={fallbackLocalRecommend}
        onApplyClarification={applyClarification}
        localResultActive={localResultActive}
        constraintSummary={constraintSummary}
        excludedRecipes={excludedRecipes}
        reasonMap={reasonMap}
        onSwapDish={swapDish}
        onReroll={reroll}
        onRecommend={() => runLocalRecommend()}
        onToggleManualDish={toggleBrowsePick}
        onOpenDetail={r => openDetail(recipeWithCover(r))}
        onOpenBrowsePick={() => { setBrowseMode('pick'); setReturnToReview(false); setSheet('browse') }}
        onOpenBrowseWish={() => { setMenuMode('manual') }}
        orderNote={orderNote}
        onChangeOrderNote={setOrderNote}
        onConfirmOpen={() => setSheet('review')}
        onSubmitOrder={submitOrder}
        busy={busy}
        restrictionText={restrictionText}
        onShowToast={msg => notify(msg)}
      />
    )}

    {/* ===== 采购 ===== */}
    {tab === 'shop' && (
      <ShoppingTab
        plan={plan}
        shopping={shopping}
        recipes={recipes}
        planComposition={planComposition}
        isOwner={isOwner}
        busy={busy}
        onGoMenu={() => switchTab('menu')}
        onGenerateShopping={generateShopping}
        onTogglePurchased={togglePurchased}
        onMarkHave={markHave}
        onUndoReady={undoReady}
        onCopyShopping={copyShopping}
        onOpenLog={openLog}
      />
    )}

    {/* ===== 我的 ===== */}
    {tab === 'profile' && <View>
      <View className='profile-hero'>
        <Text className='avatar'>{session?.user?.displayName?.[0] || '我'}</Text>
        <Text className='h2'>{session?.space?.name || (isDemoMode() ? demoProf.spaceName : '我的料理图鉴')}</Text>
        <Text className='subtitle'>{isOwner ? '掌勺者 · 管理菜谱与确认菜单' : '家庭成员 · 浏览菜谱与点菜'}</Text>
        <View className='profile-stat'>
          <View><Text className='stat-num'>{recipes.length}</Text><Text className='stat-sub'>已收录菜谱</Text></View>
          <View><Text className='stat-num'>{store.favoriteIds.length}</Text><Text className='stat-sub'>我的收藏</Text></View>
          <View><Text className='stat-num'>{store.cookingLogs.length}</Text><Text className='stat-sub'>制作记录</Text></View>
        </View>
      </View>

      {/* 家庭档案与忌口（透明展示 AI 所依据的家庭成员与忌口规则） */}
      <View className='panel' style={{ marginTop: rpx(26) }}>
        <View className='panel-top'>
          <Text>家庭档案与忌口</Text>
          <Text className='mini'>{isDemoMode() ? '示例档案' : '空间约束'}</Text>
        </View>
        {isDemoMode() ? <View>
          <View className='chips' style={{ marginTop: rpx(6) }}>
            {demoProf.members.map(m => (
              <Text key={m.id} className='pill'>{m.name} · {m.role}</Text>
            ))}
          </View>
          <View className='chips' style={{ marginTop: rpx(6) }}>
            {demoProf.restrictions.map((r, idx) => (
              <Text key={idx} className='pill warm'>{r.memberName}忌{r.ingredient}</Text>
            ))}
          </View>
          <Text className='mini'>{demoProf.tastes.join('；')}</Text>
          <Text className='mini' style={{ marginTop: rpx(6) }}>家中常备：{demoProf.pantry.join('、')}</Text>
        </View> : (
          <Text className='mini'>当前空间由掌勺者维护菜谱与本餐忌口限制，点菜与配餐将自动校验冲突。</Text>
        )}
      </View>

      {isDemoMode() && <View className='panel' style={{ marginTop: rpx(20) }}>
        <View className='panel-top'><Text>演示角色</Text><Text className='mini'>仅演示模式可切换，非生产权限</Text></View>
        <View className='chips'>
          <Text className={`chip ${demoRole === 'owner' ? 'on' : ''}`} onClick={() => switchDemoRole('owner')}>掌勺者</Text>
          <Text className={`chip ${demoRole === 'member' ? 'on' : ''}`} onClick={() => switchDemoRole('member')}>家人</Text>
        </View>
      </View>}

      {session?.space.inviteCode && <View className='panel' style={{ marginTop: rpx(20) }}>
        <View className='panel-top'><Text>邀请家人</Text></View>
        <View className='recipe-row' onClick={() => Taro.setClipboardData({ data: session.space.inviteCode!, success: () => notify('邀请码已复制', 'success') })}>
          <View className='copy'><Text className='row-title'>{session.space.inviteCode}</Text><Text className='row-sub'>点击复制邀请码</Text></View>
          {!isH5 && <Button className='textbtn' openType='share'>分享</Button>}
        </View>
      </View>}

      <View className='panel' style={{ marginTop: rpx(20) }}>
        <View className='panel-top'><Text>家庭制作记录</Text></View>
        {store.cookingLogs.slice(0, 10).map(l => {
          const r = recipes.find(x => x.id === l.recipeId)
          return <View className='recipe-row' key={l.id}>
            <View className='copy'><Text className='row-title'>{r?.title || '已删除菜谱'}</Text><Text className='row-sub'>{l.notes ? l.notes : '未填写心得'} · {l.cookedAt.slice(0, 10)}</Text></View>
            {!!l.rating && <Text className='stars'>{'★'.repeat(l.rating)}</Text>}
          </View>
        })}
        {!store.cookingLogs.length && <Text className='mini'>做完一顿饭，可以在采购页记录本次制作。</Text>}
      </View>

      {!isDemoMode() && <View className='panel' style={{ marginTop: rpx(20) }}>
        <View className='panel-top'><Text>加入其他家庭空间</Text></View>
        <Input className='field' placeholder='输入邀请码' value={joinCode} onInput={e => setJoinCode(e.detail.value)} />
        <Button className='cta ghost' onClick={joinSpace} loading={busy}>加入家庭空间</Button>
      </View>}
    </View>}

    {/* ===== 底部导航（带采购待购角标） ===== */}
    <View className='tabbar'>
      {([['home', 'atlas', '图鉴'], ['menu', 'plate', '点菜'], ['shop', 'bag', '采购'], ['profile', 'apron', '我的']] as [Tab, string, string][]).map(([key, ic, title]) => (
        <View key={key} className={`nav ${tab === key ? 'on' : ''}`} onClick={() => switchTab(key)}>
          <View className='nav-icon-wrap'>
            <Icon name={ic} size={24} />
            {key === 'shop' && shopNeededCount > 0 && (
              <Text className='tab-badge'>{shopNeededCount > 99 ? '99+' : shopNeededCount}</Text>
            )}
          </View>
          <Text>{title}</Text>
        </View>
      ))}
    </View>

    {/* ===== 卡牌导出画布 ===== */}
    <Canvas type='2d' id='recipe-card' className='cardCanvas' />

    {/* ===== 弹层：详情 ===== */}
    <Sheet open={sheet === 'detail'} label='菜谱详情' onClose={() => setSheet(null)}>
      {detailRecipe && <View>
        <View className='dish-large'>
          <Cover url={detailRecipe.coverUrl} sample={detailRecipe.id ? isSampleCover(detailRecipe.id) : false} size='lg' category={detailRecipe.category} />
        </View>
        <View className='head-row'>
          <Text className='h2' style={{ fontSize: rpx(44) }}>{detailRecipe.title}</Text>
          <View className='iconbtn' onClick={() => toggleFavorite(detailRecipe.id)}>
            <Icon name={store.favoriteIds.includes(detailRecipe.id) ? 'heart-on' : 'heart'} size={20} />
          </View>
        </View>
        <View className='detail-meta'>
          <Text className='pill'>{detailRecipe.category}</Text>
          <Text className='pill'>{detailRecipe.cookingMinutes || '—'} 分钟</Text>
          <Text className='pill'>原配方 {detailRecipe.servings || 2} 人份</Text>
        </View>
        {!!detailRecipe.description && <Text className='mini'>{detailRecipe.description}</Text>}
        <Text className='h3'>食材</Text>
        {detailRecipe.ingredients.map((i, idx) => <View className='ing-line' key={idx}>
          <Text>{i.name}</Text><Text className='q'>{amount(i.quantity, i.unit)}</Text>
        </View>)}
        <Text className='h3'>做法</Text>
        {(detailRecipe.steps || []).map((s, i) => <View className='step-line' key={i}>
          <Text className='n'>{i + 1}</Text><Text style={{ flex: 1 }}>{s.content}</Text>
        </View>)}
        <View className='paired'>
          <Button className='cta' onClick={() => pickToOrder(detailRecipe)}>加入点菜 ＋</Button>
          <Button className='cta ghost' onClick={() => exportCard(detailRecipe)} loading={cardBusy}>导出菜谱卡</Button>
        </View>
        {isOwner && <Button className='linkline' onClick={() => openAdd(detailRecipe)}>编辑或删除菜谱 →</Button>}
      </View>}
    </Sheet>

    {/* ===== 弹层：浏览图鉴 / 连续多选加菜 ===== */}
    <Sheet
      open={sheet === 'browse'}
      label={browseMode === 'pick' ? '加一道想吃的' : '全部菜谱'}
      subtitle={browseMode === 'pick' ? '点击整行可连续多选，不关闭弹层' : `共收录 ${recipes.length} 道`}
      onClose={() => { setSheet(null); setReturnToReview(false) }}
      footer={browseMode === 'pick' ? (
        <Button className='cta' onClick={() => { setSheet(returnToReview ? 'review' : null); setReturnToReview(false) }}>
          完成（已选 {chosen.length} 道）
        </Button>
      ) : undefined}
    >
      <Input className='field' placeholder='搜索菜名' value={browseQuery} onInput={e => setBrowseQuery(e.detail.value)} />
      <View className='chips'>
        {CATS.map(c => <Text key={c} className={`chip ${browseCat === c ? 'on' : ''}`} onClick={() => setBrowseCat(c)}>{c}</Text>)}
      </View>
      {browseList.map(r => {
        const picked = chosen.includes(r.id)
        return <View
          className={`recipe-row ${browseMode === 'pick' && picked ? 'picked' : ''}`}
          key={r.id}
          onClick={() => (browseMode === 'pick' ? toggleBrowsePick(r) : openDetail(recipeWithCover(r)))}
        >
          <View className='thumb'>
            <Cover url={recipeWithCover(r).coverUrl} sample={isSampleCover(r.id)} size='sm' category={r.category} />
          </View>
          <View className='copy'>
            <Text className='row-title'>{r.title}</Text>
            <Text className='row-sub'>{r.cookingMinutes || '—'} 分钟 · {r.category}</Text>
          </View>
          {browseMode === 'pick' ? (
            <View className={`pick-pill ${picked ? 'on' : ''}`}>
              <Text>{picked ? '✓ 已加' : '＋ 加'}</Text>
            </View>
          ) : (
            <View className='row-action'><Text>›</Text></View>
          )}
        </View>
      })}
      {!browseList.length && <Text className='mini'>没有匹配的菜，换个词试试。</Text>}
    </Sheet>

    {/* ===== 弹层：主食选择 ===== */}
    <Sheet open={sheet === 'staple'} label='这一餐的主食' subtitle='米饭、馒头配菜肴；汤面、炒饭是一餐主体' onClose={() => { setSheet(returnToReview ? 'review' : null); setReturnToReview(false) }}>
      <View className='staple-option' onClick={() => pickStaple('auto')}>
        <View className='copy'><Text className='row-title'>自动搭配</Text><Text className='row-sub'>推荐时从图鉴主食中选择</Text></View>
        <Text className={`radio ${!noStaple && !stapleId ? 'on' : ''}`} />
      </View>
      {stapleRecipes.map(r => <View className='staple-option' key={r.id} onClick={() => pickStaple(r.id)}>
        <View className='thumb'><Cover url={recipeWithCover(r).coverUrl} sample={isSampleCover(r.id)} size='sm' category={r.category} /></View>
        <View className='copy'>
          <Text className='row-title'>{r.title}{wishIds.includes(r.id) ? ' · 家人点菜' : ''}</Text>
          <Text className='row-sub'>{STAPLE_SIDE_LABEL[stapleKind(r)]} · 原配方 {r.servings} 人份</Text>
        </View>
        <Text className={`radio ${stapleId === r.id ? 'on' : ''}`} />
      </View>)}
      <View className='staple-option' onClick={() => pickStaple('off')}>
        <View className='copy'><Text className='row-title'>本餐不安排主食</Text><Text className='row-sub'>推荐与采购不再补主食</Text></View>
        <Text className={`radio ${noStaple ? 'on' : ''}`} />
      </View>
      {!stapleRecipes.length && <Text className='mini'>图鉴还没有主食菜谱，可先录入（分类选「主食」）。</Text>}
    </Sheet>

    {/* ===== 弹层：录入 / 编辑 ===== */}
    <Sheet open={sheet === 'add'} label={editId ? '编辑菜谱' : '录入菜谱'} subtitle='填写食材与做法，核对后保存' onClose={() => setSheet(null)}>
      <View className='chips' style={{ marginTop: 0 }}>
        <Text className={`chip ${importMode === 'ai' ? 'on' : ''}`} onClick={() => switchImportMode('ai')}>AI 帮我整理</Text>
        <Text className={`chip ${importMode === 'manual' ? 'on' : ''}`} onClick={() => switchImportMode('manual')}>手动填写</Text>
      </View>
      {importMode === 'ai' ? <View>
        <Text className='field-label'>菜名</Text>
        <Input className='field' placeholder='例如：番茄炒蛋' value={aiTitle} onInput={e => setAiTitle(e.detail.value)} />
        <Text className='field-label'>做法或语音描述</Text>
        <Textarea className='field area' placeholder='说说你怎么做的：用了什么食材、怎么做的、有什么心得…' value={aiText} onInput={e => setAiText(e.detail.value)} />
        <Button className='upload' onClick={chooseCover}><Icon name='camera' size={18} /> {aiPreview ? '已选成品照 · 重选' : '选择一张成品照'}</Button>
        {aiPreview ? <Image className='upload-preview' src={aiPreview} mode='aspectFill' /> : null}
        <Button className='cta ghost' style={recording ? { background: '#c9564a', color: '#fff' } : {}} onClick={toggleRecord}>
          {recording ? '结束录音并转写' : '语音描述这道菜'}
        </Button>
        <Button className='cta' onClick={parseAI}>整理成草稿 →</Button>
        <Text className='helper'>AI 只做整理，不补造用量；生成后请核对再保存。</Text>
      </View> : <View>
        <Text className='field-label'>菜名 *</Text>
        <Input className='field' placeholder='例如：番茄炒蛋' value={mTitle} onInput={e => setMTitle(e.detail.value)} />
        <View className='form-pair'>
          <View>
            <Text className='field-label'>原配方份数（人份）*</Text>
            <Input className='field' type='number' placeholder='2' value={mServings} onInput={e => setMServings(e.detail.value)} />
          </View>
          <View>
            <Text className='field-label'>预计耗时（分钟）</Text>
            <Input className='field' type='number' placeholder='15' value={mMinutes} onInput={e => setMMinutes(e.detail.value)} />
          </View>
        </View>
        <Text className='field-label'>菜品分类</Text>
        <View className='chips'>{CATS.slice(1).map(c => <Text key={c} className={`chip ${mCategory === c ? 'on' : ''}`} onClick={() => setMCategory(c)}>{c}</Text>)}</View>
        <Text className='field-label'>食材与用量 *（每行一项，支持冒号或空格）</Text>
        <Textarea className='field area' placeholder={'番茄：2个\n鸡蛋 3个\n盐：适量'} value={mIng} onInput={e => setMIng(e.detail.value)} />
        <Text className='helper'>已识别 {parsedIngPreviewCount} 项食材；不清楚的用量写「适量」。</Text>
        <Text className='field-label'>制作步骤（每行一步）</Text>
        <Textarea className='field area' placeholder={'番茄切块，鸡蛋打散\n热锅炒匀出锅'} value={mSteps} onInput={e => setMSteps(e.detail.value)} />
        <Text className='field-label'>烹饪心得（可选）</Text>
        <Textarea className='field area' placeholder='火候、口感或家人的喜好…' value={mDesc} onInput={e => setMDesc(e.detail.value)} />
        <Button className='upload' onClick={chooseCover}><Icon name='camera' size={18} /> {aiPreview ? '已选成品照 · 重选' : '选择一张成品照'}</Button>
        {aiPreview ? <Image className='upload-preview' src={aiPreview} mode='aspectFill' /> : null}
        {editId && aiPreview && coverAction === 'keep' && <Button className='linkline' onClick={clearCover}>移除现有成品照 →</Button>}
        {coverAction === 'clear' && <Text className='helper'>保存后将移除原成品照。</Text>}
        <Button className='cta' onClick={saveRecipe} loading={busy}>{editId ? '保存修改' : '保存菜谱'}</Button>
        {editId && <Button className='cta danger' onClick={deleteCurrentRecipe} loading={busy}>删除这道菜谱</Button>}
      </View>}
    </Sheet>

    {/* ===== 弹层：掌勺者确认菜单（半屏 78vh + 步进器 + 主食内联三态 + 3 秒撤回） ===== */}
    <ConfirmMenuSheet
      open={sheet === 'review'}
      meal={meal}
      people={people}
      chosenRecipes={chosenRecipes.map(recipeWithCover)}
      chosenComposition={chosenComposition}
      portions={portions}
      sampleCoverIds={store.sampleCoverIds || []}
      stapleId={stapleId}
      noStaple={noStaple}
      matchedFridge={matchedFridgeInChosen}
      undoDishTitle={undoDish?.title || ''}
      busy={busy}
      onClose={() => { setSheet(null); setUndoDish(null) }}
      onAddMore={() => { setBrowseMode('pick'); setReturnToReview(true); setSheet('browse') }}
      onChangePortion={(id, next) => setPortions(p => ({ ...p, [id]: next }))}
      onRemoveDish={id => removeDish(id, true)}
      onUndoRemove={undoRemoveDish}
      onPickStapleMode={mode => pickStaple(mode)}
      onOpenStaplePicker={() => { setReturnToReview(true); setSheet('staple') }}
      onConfirmPlan={confirmPlan}
    />

    {/* ===== 弹层：记录制作 ===== */}
    <Sheet open={sheet === 'log'} label='记录本次制作' subtitle='勾选这次实际做过的菜；评分可选' onClose={() => setSheet(null)}>
      <View className='panel' style={{ padding: `${rpx(10)} ${rpx(24)}` }}>
        {plan?.items.map(i => {
          const id = i.recipeId!
          return <View className='recipe-row' key={id} onClick={() =>
            setLogDishIds(v => v.includes(id) ? v.filter(x => x !== id) : [...v, id])}>
            <View className={`check ${logDishIds.includes(id) ? 'done' : ''}`}>
              {logDishIds.includes(id) && <Icon name='check' size={15} tone='light' />}
            </View>
            <View className='copy'>
              <Text className='row-title'>{i.recipeTitle}</Text>
              <Text className='row-sub'>计划 {i.plannedServings || plan.servings} 人份</Text>
            </View>
          </View>
        })}
      </View>
      <View className='star-row'>
        <Text className='mini' style={{ marginRight: rpx(16) }}>评分（可选）</Text>
        {[1, 2, 3, 4, 5].map(n => <Text key={n} className={`star ${logRating >= n ? 'on' : ''}`} onClick={() => setLogRating(v => v === n ? 0 : n)}>★</Text>)}
      </View>
      <Textarea className='field area' placeholder='火候、调味、家人的评价……' value={logNotes} onInput={e => setLogNotes(e.detail.value)} />
      <Button className='cta' onClick={saveLog} loading={busy}>保存制作记录</Button>
    </Sheet>

    {loading && <TopToast message='正在登录并加载家庭数据…' />}
  </View>
}
