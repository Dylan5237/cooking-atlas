import React, { useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, Input, Textarea, Button, Image, Canvas } from '@tarojs/components'
import Taro, { useShareAppMessage, useShareTimeline } from '@tarojs/taro'
import { repository, isDemoMode } from '../../services/repository'
import {
  appendCookingMemory, changeWeekDay, confirmWeekDay, cookingMemoryEvents, createWeek,
  removeMemoryFact, resolveSuggestion, saveMemorySetup,
} from '../../services/weekly'
import type { DayChange, MemorySetup } from '../../services/weekly'
import { displayShoppingHint } from '../../services/weeklyUi'
import { useWeeklyTable } from '../../state/useWeeklyTable'
import { demoFamilyProfile } from '../../state/demo'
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
  composeEffectiveAgentRequest,
  formatEffectiveSummary,
  applyClarificationToPrompt,
  matchRecipeFridgeItems,
  computeExcludedRecipes,
  swapSingleDish,
  friendlyAgentError,
  friendlyErrorMessage,
} from '../../services/mealUi'
import type { FriendlyAgentErrorInfo, QuickChip } from '../../services/mealUi'
import { dishRole, stapleKind } from '@cooking-atlas/meal-engine'
import type { MealConstraints } from '@cooking-atlas/meal-engine'
import { formatShoppingQuantity, isPossibleStockNote } from '@cooking-atlas/shopping-engine'
import HeroStack from '../../components/HeroStack'
import MenuTab from '../../components/MenuTab'
import ConfirmMenuSheet from '../../components/ConfirmMenuSheet'
import ShoppingTab from '../../components/ShoppingTab'
import TopToast from '../../components/TopToast'
import Sheet from '../../components/Sheet'
import Icon from '../../components/Icon'
import { Cover } from '../../components/Cover'
import WeekStrip from '../../components/WeekStrip'
import WeeklyPlanSheet from '../../components/WeeklyPlanSheet'
import MemoryCard, { MemorySetupForm, needsMemorySetup } from '../../components/MemoryCard'
import type { Recipe, ShoppingItem } from '@cooking-atlas/shared'
import './index.scss'
import '../../styles/weekly.scss'

type Tab = 'home' | 'menu' | 'shop' | 'profile'
type SheetKind = null | 'detail' | 'add' | 'browse' | 'review' | 'log' | 'staple' | 'weekly'
type Role = 'owner' | 'member'
type CoverAction = 'keep' | 'replace' | 'clear'
type MenuSource = 'none' | 'agent' | 'local' | 'manual'

type AppliedSnapshot = {
  text: string
  summaryText: string
  people: number
  meal: 'lunch' | 'dinner'
  stapleOff: boolean
  stapleId: string | null
  constraints: MealConstraints
}

const TAB_TITLES: Record<Tab, string> = {
  home: '菜谱图鉴',
  menu: '今日点菜',
  shop: '买菜清单',
  profile: '我的家庭',
}
const CATS = ['全部', '荤菜', '素菜', '汤羹', '主食', '家常菜', '甜品']
const DEMO_ROLE_KEY = 'cooking-atlas-demo-role'
const errText = (e: unknown) => String((e as Error)?.message || e)
const amount = (q: number | null | undefined, u: string) =>
  q == null ? (u === '适量' ? '适量' : '待核对') : `${Number(q.toFixed(2))} ${u}`
const isH5 = process.env.TARO_ENV === 'h5'
const isAlipay = process.env.TARO_ENV === 'alipay'
const STAPLE_SIDE_LABEL: Record<string, string> = { side: '搭配菜肴的主食', meal: '可单独作为一餐' }
/** 内联样式里的 rpx：H5 浏览器不认 rpx 单位，须经 pxTransform 换算（H5 → rem，小程序 → rpx） */
const rpx = (n: number) => Taro.pxTransform(n)

/** 一餐构成文案：区分菜品道数与主食品种，避免把主食种类和人份混在一起 */
function compositionText(items: { id?: string; title: string; category?: string }[], lookupCategory?: (id?: string) => string | undefined): string {
  const cat = (x: { id?: string; category?: string }) => x.category || (x.id ? lookupCategory?.(x.id) : undefined) || '家常菜'
  const staples = items.filter(x => dishRole({ title: x.title, category: cat(x) }) === 'staple')
  const dishes = items.filter(x => dishRole({ title: x.title, category: cat(x) }) !== 'staple')
  const stapleNames = staples.map(s => s.title).join('、')
  if (!staples.length) return `${dishes.length} 道菜`
  if (!dishes.length) return `主食${stapleNames}`
  if (staples.some(s => stapleKind({ title: s.title, category: cat(s) }) === 'meal')) {
    return `主食${stapleNames} · ${dishes.length} 道配菜`
  }
  return `${dishes.length} 道菜 · 主食${stapleNames}`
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

  const isMountedRef = useRef(true)
  const activeRequestTaskRef = useRef<{ abort?: () => void } | null>(null)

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
    if (!isMountedRef.current) return
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToast({ message, tone, actionLabel, onAction })
    toastTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setToast(null)
    }, actionLabel ? 3400 : 2600)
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
  // 添加与编辑表单
  const [importMode, setImportMode] = useState<'ai' | 'manual'>(() => (isDemoMode() ? 'manual' : 'ai'))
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
  const [menuMode, setMenuMode] = useState<'ai' | 'manual'>(() =>
    (isDemoMode() && String(Taro.getStorageSync(DEMO_ROLE_KEY) || 'owner') === 'member') ? 'manual' : 'ai')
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
  const [menuSource, setMenuSource] = useState<MenuSource>('none')

  // 确认弹层撤回条（index 记录原位置，撤回后放回原处）
  const [undoDish, setUndoDish] = useState<{ id: string; title: string; portion: number; wasManual: boolean; wasStaple: boolean; index: number } | null>(null)
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 换一道高亮反馈
  const [justSwappedId, setJustSwappedId] = useState('')
  const swapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 录音 / 卡牌
  const [recording, setRecording] = useState(false)
  const [cardBusy, setCardBusy] = useState(false)
  // 做菜记录
  const [logDishIds, setLogDishIds] = useState<string[]>([])
  const [logRating, setLogRating] = useState(0)
  const [logNotes, setLogNotes] = useState('')
  const [logLeftovers, setLogLeftovers] = useState<string[]>([])
  // 试用码
  const [trialRequired, setTrialRequired] = useState(false)
  const [trialCode, setTrialCode] = useState('')
  // 搭配请求状态
  const [agentText, setAgentText] = useState('')
  const [agentBusy, setAgentBusy] = useState(false)
  const [agentRun, setAgentRun] = useState<AgentRunResult | null>(null)
  const [agentErrorInfo, setAgentErrorInfo] = useState<FriendlyAgentErrorInfo | null>(null)
  const [appliedSnapshot, setAppliedSnapshot] = useState<AppliedSnapshot | null>(null)
  const [waitingSummaryText, setWaitingSummaryText] = useState('')
  const [pendingClarificationText, setPendingClarificationText] = useState<string | null>(null)
  const [editingPrompt, setEditingPrompt] = useState(false)
  const agentSeqRef = useRef(0)
  // 加入家庭
  const [joinCode, setJoinCode] = useState('')

  const refresh = () => setStore(repository.getStore())
  const isOwner = isDemoMode() ? demoRole === 'owner' : session?.role === 'owner'
  const recipes = store.recipes
  const normHeroIdx = recipes.length ? ((heroIdx % recipes.length) + recipes.length) % recipes.length : 0
  const hero = recipes.length ? recipes[normHeroIdx] : null
  const isSampleCover = (id: string) => isDemoMode() && (store.sampleCoverIds || []).includes(id)
  const demoProf = useMemo(() => demoProfile(), [])
  const familySpaceId = isDemoMode() ? demoFamilyProfile.spaceId : session?.space.id ?? ''
  const familyActorId = isDemoMode() ? 'demo' : session?.user.id ?? ''
  const { weekStart, week, memory } = useWeeklyTable(familySpaceId, familyActorId, tab)
  const [weeklyBusy, setWeeklyBusy] = useState(false)
  const weeklyActionRef = useRef(false)
  const runWeeklyAction = async (action: () => Promise<void>) => {
    if (!familySpaceId || weeklyActionRef.current) return false
    weeklyActionRef.current = true
    setWeeklyBusy(true)
    try {
      await action()
      return true
    } catch (e) {
      notify(errText(e), 'warn')
      return false
    } finally {
      weeklyActionRef.current = false
      if (isMountedRef.current) setWeeklyBusy(false)
    }
  }

  const promptHints = useMemo(
    () => parsePromptHints(agentText, recipes, isDemoMode() ? demoProf.pantry : []),
    [agentText, recipes, demoProf],
  )

  const draftConstraints: MealConstraints = useMemo(() => {
    const c: MealConstraints = { restrictions: promptHints.restrictions }
    if (promptHints.maxMinutes !== undefined) c.maxMinutes = promptHints.maxMinutes
    if (promptHints.vegetarian) c.vegetarian = true
    if (promptHints.vegan) c.vegan = true
    if (stapleOff) c.staplePolicy = 'none'
    return c
  }, [promptHints, stapleOff])

  const viewingGeneratedMenu =
    menuMode === 'ai' &&
    !editingPrompt &&
    !agentErrorInfo &&
    (menuSource === 'agent' || menuSource === 'local') &&
    chosen.length > 0 &&
    !!appliedSnapshot

  const activeConstraints: MealConstraints = useMemo(() => {
    if (viewingGeneratedMenu && appliedSnapshot) {
      const policy = stapleOff || appliedSnapshot.constraints.staplePolicy === 'none' ? 'none' : undefined
      return policy
        ? { ...appliedSnapshot.constraints, staplePolicy: policy }
        : { ...appliedSnapshot.constraints, staplePolicy: undefined }
    }
    return draftConstraints
  }, [viewingGeneratedMenu, appliedSnapshot, stapleOff, draftConstraints])

  const noStaple = stapleOff || activeConstraints.staplePolicy === 'none'
  const menuBusy = busy || agentBusy
  const hasUnresolvedClarification =
    !!promptHints.unresolvedAllergen ||
    (pendingClarificationText !== null && pendingClarificationText === agentText.trim())

  const buildSummaryText = (opts: {
    people: number
    meal: 'lunch' | 'dinner'
    stapleMode: 'auto' | 'off' | 'custom'
    stapleTitle?: string
    constraints: MealConstraints
    effectiveRequest?: string
  }) => {
    const family = isDemoMode() ? demoProf.restrictions.map(r => r.ingredient) : []
    const restrictions = [...new Set([...family, ...(opts.constraints.restrictions || [])])]
    const normalizedRequest = opts.effectiveRequest?.trim()
      ? composeEffectiveAgentRequest(
          opts.effectiveRequest,
          { people: opts.people, meal: opts.meal, stapleMode: opts.stapleMode, stapleTitle: opts.stapleTitle },
          recipes,
        )
      : undefined
    return formatEffectiveSummary({
      people: opts.people,
      meal: opts.meal,
      stapleMode: opts.stapleMode,
      stapleTitle: opts.stapleTitle,
      restrictions,
      maxMinutes: opts.constraints.maxMinutes,
      vegetarian: opts.constraints.vegetarian,
      vegan: opts.constraints.vegan,
      effectiveRequest: normalizedRequest,
    })
  }

  const showResultInAi =
    menuMode === 'ai' &&
    !agentBusy &&
    !agentErrorInfo &&
    (menuSource === 'agent' || menuSource === 'local') &&
    chosen.length > 0 &&
    !editingPrompt
  const showMenuActionBar = !agentBusy && (menuMode === 'manual' || showResultInAi)

  const syncNavigationBar = (next: Tab) => {
    try {
      if (isAlipay) {
        Taro.setNavigationBarTitle({
          title: TAB_TITLES[next],
          frontColor: '#000000',
          backgroundColor: '#FBF8EE',
        } as any)
      } else {
        Taro.setNavigationBarTitle({ title: TAB_TITLES[next] })
      }
    } catch { /* ignore */ }
  }

  const switchTab = (next: Tab) => {
    if (next === tab) {
      try {
        Taro.pageScrollTo({ scrollTop: 0, duration: 180 })
      } catch { /* ignore */ }
      return
    }
    setTab(next)
    syncNavigationBar(next)
    try {
      Taro.pageScrollTo({ scrollTop: 0, duration: 0 })
    } catch { /* ignore */ }
  }

  const openWeek = () => {
    if (!familySpaceId) { notify('请先进入家庭图鉴', 'warn'); return }
    setSheet('weekly')
  }

  const generateWeek = () => runWeeklyAction(async () => {
    week.setData(await createWeek(familySpaceId, weekStart, memory.data?.brief))
  })

  const editWeekDay = (date: string, change?: DayChange) => runWeeklyAction(async () => {
    if (week.data) week.setData(await changeWeekDay(week.data, date, change))
  })

  const setupMemory = (setup: MemorySetup) => runWeeklyAction(async () => {
    if (!memory.data) return
    try { await saveMemorySetup(memory.data, setup) } finally { await memory.reload() }
  })

  const shopForWeekDay = (date: string) => runWeeklyAction(async () => {
    if (!week.data) return
    const { weekly, shopping } = await confirmWeekDay(week.data, date)
    week.setData(weekly)
    refresh()
    setSheet(null)
    switchTab('shop')
    notify(`这天的清单有 ${shopping.items.filter(item => item.status === 'needed').length} 项待准备食材`, 'success')
  })

  const stopActiveAgentRequest = () => {
    agentSeqRef.current += 1
    activeRequestTaskRef.current?.abort?.()
    activeRequestTaskRef.current = null
    setAgentBusy(false)
  }

  const resetMealDraft = () => {
    setChosen([]); setPortions({}); setOrderNote(''); setManualPicks([]); setExcludedIds([])
    setStapleId(null); setStapleOff(false); setReasonMap({}); setMenuSource('none')
    setAppliedSnapshot(null); setWaitingSummaryText(''); setPendingClarificationText(null)
    setAgentRun(null); setAgentErrorInfo(null); setEditingPrompt(false)
  }

  useEffect(() => {
    syncNavigationBar('home')
  }, [])

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      agentSeqRef.current += 1
      activeRequestTaskRef.current?.abort?.()
      activeRequestTaskRef.current = null
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current)
      if (swapTimerRef.current) clearTimeout(swapTimerRef.current)
    }
  }, [])

  /* ---------------- 会话 ---------------- */
  useEffect(() => {
    if (isDemoMode()) { setLoading(false); return }
    ensureSession()
      .then(async s => {
        if (!isMountedRef.current) return
        setSession(s)
        if (s.role === 'member') setMenuMode('manual')
        await repository.refresh(); refresh()
        if (s.role === 'owner') await repository.refreshRequests().catch(() => {})
        refresh()
      })
      .catch(e => {
        if (!isMountedRef.current) return
        if (errText(e) === 'TRIAL_CODE_REQUIRED') { setTrialRequired(true); return }
        notify(friendlyErrorMessage(e, '暂时没连上家庭空间，请稍后再试'), 'warn')
      })
      .finally(() => {
        if (isMountedRef.current) setLoading(false)
      })
  }, [])

  /* 封面签名 URL 缓存 */
  useEffect(() => {
    const missing = recipes.filter(r => r.coverKey && !covers[r.coverKey])
    if (!missing.length) return
    let cancelled = false
    Promise.all(missing.map(async r => {
      try { const url = await resolveImageUrl(r.coverKey!, getActiveSpaceId()); return [r.coverKey!, url] as const } catch { return null }
    })).then(pairs => {
      if (cancelled || !isMountedRef.current) return
      const next = { ...covers }
      for (const p of pairs) if (p) next[p[0]] = p[1]
      setCovers(next)
    })
    return () => { cancelled = true }
  }, [recipes])

  const recipeWithCover = (r: Recipe): Recipe =>
    r.coverKey && covers[r.coverKey] ? { ...r, coverUrl: covers[r.coverKey] } : r

  const recipesWithCovers = useMemo(() => recipes.map(recipeWithCover), [recipes, covers])
  const cookedCountMap = useMemo(() => {
    const map: Record<string, number> = {}
    for (const l of store.cookingLogs) {
      map[l.recipeId] = (map[l.recipeId] || 0) + 1
    }
    return map
  }, [store.cookingLogs])

  /* ---------------- 图鉴 ---------------- */
  const favorites = useMemo(() => recipes.filter(r => store.favoriteIds.includes(r.id)), [recipes, store.favoriteIds])
  const showcaseRecipes = useMemo(() => {
    if (favorites.length) return favorites.slice(0, 2)
    return [...recipes]
      .sort((a, b) => Number(!!recipeWithCover(b).coverUrl) - Number(!!recipeWithCover(a).coverUrl))
      .slice(0, 2)
  }, [recipes, favorites, covers])
  const pendingRequests = store.requests.filter(q => q.status === 'submitted' && (isDemoMode() || q.spaceId === session?.space.id))
  const wishIds = [...new Set(pendingRequests.flatMap(q => q.recipeIds))]
  const wishTitles = wishIds
    .map(id => recipes.find(r => r.id === id)?.title)
    .filter(Boolean) as string[]

  const openDetail = (r: Recipe) => { setDetailRecipe(r); setSheet('detail') }

  const toggleFavorite = async (recipeId: string) => {
    try {
      const fav = await repository.toggleFavorite(recipeId)
      refresh()
      notify(fav ? '已加入收藏' : '已移出收藏', 'success')
    } catch (e) { notify(friendlyErrorMessage(e, '暂时没能保存收藏'), 'warn') }
  }

  const addManualPick = (id: string) => setManualPicks(p => p.includes(id) ? p : [...p, id])

  const guardUnresolvedClarification = (): boolean => {
    if (!hasUnresolvedClarification) return false
    setAgentErrorInfo(
      friendlyAgentError(
        { code: 'AGENT_NEEDS_CLARIFICATION', detail: promptHints.unresolvedAllergen || '' },
        agentText,
      ),
    )
    setMenuMode('ai')
    setEditingPrompt(false)
    setSheet(null)
    switchTab('menu')
    notify('请先写明需要避开的具体食材', 'warn')
    return true
  }

  const canPickRecipe = (recipeId: string, constraints: MealConstraints) => {
    const violation = repository.recipeConstraintViolation(recipeId, constraints)
    if (!violation) return true
    Taro.showModal({ title: '这道菜不太合适', content: violation, showCancel: false })
    return false
  }

  const pickToOrder = (r: Recipe) => {
    if (menuBusy || guardUnresolvedClarification() || !canPickRecipe(r.id, activeConstraints)) return
    if (!chosen.includes(r.id)) {
      setChosen(c => [...c, r.id])
      setPortions(p => ({ ...p, [r.id]: people }))
    }
    addManualPick(r.id)
    setExcludedIds(v => v.filter(id => id !== r.id))
    if (menuSource === 'none') setMenuSource('manual')
    setMenuMode('manual')
    setSheet(null); switchTab('menu')
    notify(`已加入：${r.title}`, 'success')
  }

  const toggleBrowsePick = (r: Recipe) => {
    if (menuBusy || guardUnresolvedClarification()) return
    if (chosen.includes(r.id)) {
      removeDish(r.id)
      return
    }
    if (!canPickRecipe(r.id, activeConstraints)) return
    setChosen(c => [...c, r.id])
    setPortions(p => ({ ...p, [r.id]: people }))
    addManualPick(r.id)
    setExcludedIds(v => v.filter(id => id !== r.id))
    if (menuSource === 'none') setMenuSource('manual')
  }

  /* ---------------- 主食选择 ---------------- */
  const stapleRecipes = recipes.filter(r => dishRole(r) === 'staple')
  const currentStaple = chosen
    .map(id => recipes.find(r => r.id === id))
    .filter((x): x is Recipe => !!x)
    .find(r => dishRole(r) === 'staple')
  const stapleLabel = noStaple ? '不吃主食' : currentStaple?.title || '帮我选'

  const updateAppliedStaplePolicy = (mode: 'auto' | 'off' | 'custom', nextStapleId: string | null) => {
    setAppliedSnapshot(prev => {
      if (!prev) return null
      const nextConstraints: MealConstraints = { ...prev.constraints, staplePolicy: mode === 'off' ? 'none' : undefined }
      const title = mode === 'custom' && nextStapleId ? recipes.find(r => r.id === nextStapleId)?.title : undefined
      return {
        ...prev,
        stapleOff: mode === 'off',
        stapleId: nextStapleId,
        constraints: nextConstraints,
        summaryText: buildSummaryText({
          people: prev.people,
          meal: prev.meal,
          stapleMode: mode,
          stapleTitle: title,
          constraints: nextConstraints,
          effectiveRequest: prev.text,
        }),
      }
    })
  }

  const pickStaple = (mode: 'auto' | 'off' | string) => {
    if (menuBusy) return
    const isStapleId = (id: string) => { const r = recipes.find(x => x.id === id); return !!r && dishRole(r) === 'staple' }
    const dropStaples = (ids: string[]) => ids.filter(id => !isStapleId(id))
    if (mode === 'auto') {
      updateAppliedStaplePolicy('auto', null)
      setStapleOff(false)
      setStapleId(null)
      const nextBase = chosen.filter(id => !isStapleId(id) || wishIds.includes(id))
      const hasStaple = nextBase.some(isStapleId)
      if (!hasStaple && (chosen.length > 0 || sheet === 'review')) {
        const autoConstraints: MealConstraints = { ...activeConstraints, staplePolicy: 'auto' }
        const autoCandidate = stapleRecipes.find(r => !repository.recipeConstraintViolation(r.id, autoConstraints))
        if (autoCandidate) {
          setChosen([...nextBase, autoCandidate.id])
          setPortions(p => ({ ...p, [autoCandidate.id]: p[autoCandidate.id] || people }))
          setExcludedIds(v => v.filter(id => id !== autoCandidate.id))
          setReasonMap(m => ({ ...m, [autoCandidate.id]: '' }))
        } else {
          setChosen(nextBase)
        }
      } else {
        setChosen(nextBase)
      }
      setManualPicks(p => p.filter(id => !isStapleId(id) || wishIds.includes(id)))
    } else if (mode === 'off') {
      updateAppliedStaplePolicy('off', null)
      setChosen(dropStaples)
      setManualPicks(dropStaples)
      setStapleId(null); setStapleOff(true)
      const wishStaples = wishIds.filter(isStapleId).map(id => recipes.find(x => x.id === id)?.title).filter(Boolean)
      notify(wishStaples.length ? `这顿不吃主食（没加入${wishStaples.join('、')}）` : '这顿不吃主食')
    } else {
      const r = recipes.find(x => x.id === mode)
      if (!r || !canPickRecipe(r.id, { ...activeConstraints, staplePolicy: 'auto' })) return
      updateAppliedStaplePolicy('custom', r.id)
      setChosen(c => [...new Set([...dropStaples(c), r.id])])
      setManualPicks(p => [...new Set([...dropStaples(p), r.id])])
      setPortions(p => ({ ...p, [r.id]: p[r.id] || people }))
      setStapleId(r.id); setStapleOff(false)
      setExcludedIds(v => v.filter(id => id !== r.id))
      setReasonMap(m => ({ ...m, [r.id]: '自己选的主食' }))
      if (menuSource === 'none') setMenuSource('manual')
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
      undoTimerRef.current = setTimeout(() => {
        if (isMountedRef.current) setUndoDish(null)
      }, 3200)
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

  /* ---------------- 搭配菜单（状态 A/B/C/D） ---------------- */
  const selectQuickChip = (chip: QuickChip) => {
    setAgentText(chip.prompt)
    setAgentErrorInfo(null)
    setPendingClarificationText(null)
    if (chip.servings) {
      setPeople(chip.servings)
      setPortions(p => { const n = { ...p }; for (const k of Object.keys(n)) n[k] = chip.servings!; return n })
    }
    if (chip.meal) setMeal(chip.meal)
    setStapleOff(!!chip.stapleOff)
    if (chip.stapleOff) setStapleId(null)
  }

  const handleAgentTextChange = (value: string) => {
    const prevHints = parsePromptHints(agentText, recipes, isDemoMode() ? demoProf.pantry : [])
    const nextHints = parsePromptHints(value, recipes, isDemoMode() ? demoProf.pantry : [])
    setAgentText(value)
    if (pendingClarificationText !== null && value.trim() !== pendingClarificationText) {
      setPendingClarificationText(null)
    }
    if (nextHints.servings !== undefined && nextHints.servings !== prevHints.servings) {
      setPeople(nextHints.servings)
      setPortions(p => { const n = { ...p }; for (const k of Object.keys(n)) n[k] = nextHints.servings!; return n })
    }
    if (nextHints.meal !== undefined && nextHints.meal !== prevHints.meal) {
      setMeal(nextHints.meal)
    }
    if (nextHints.stapleOff !== prevHints.stapleOff) {
      setStapleOff(!!nextHints.stapleOff)
      if (nextHints.stapleOff) setStapleId(null)
    }
  }

  const stopWaitingAgent = () => {
    stopActiveAgentRequest()
    notify('已停止等待，你可以改改想法或先自己选菜')
  }

  const discardDraftAndReturn = () => {
    if (!appliedSnapshot) {
      setEditingPrompt(false)
      return
    }
    setAgentText(appliedSnapshot.text)
    setPeople(appliedSnapshot.people)
    setMeal(appliedSnapshot.meal)
    setStapleOff(appliedSnapshot.stapleOff)
    setStapleId(appliedSnapshot.stapleId)
    setPortions(p => {
      const next: Record<string, number> = {}
      for (const id of chosen) next[id] = p[id] ?? appliedSnapshot.people
      return next
    })
    setPendingClarificationText(null)
    setAgentErrorInfo(null)
    setEditingPrompt(false)
  }

  const handleEditPromptFromError = () => {
    setAgentErrorInfo(null)
    setEditingPrompt(true)
  }

  const handleReturnToLastMenu = () => {
    if (agentErrorInfo?.isClarification) return
    setAgentErrorInfo(null)
    discardDraftAndReturn()
  }

  const runAgent = async (overrideText?: string) => {
    if (menuBusy) return
    const text = (overrideText ?? agentText).trim()
    if (!text) { notify('先写点这顿想吃什么、几个人吃或忌口吧', 'warn'); return }
    if (!recipes.length) { notify('图鉴里还没有菜谱，先加几道菜再来搭配', 'warn'); return }

    const hintsForText = parsePromptHints(text, recipes, isDemoMode() ? demoProf.pantry : [])
    if (hintsForText.unresolvedAllergen) {
      setPendingClarificationText(text)
      setAgentErrorInfo(
        friendlyAgentError(
          { code: 'AGENT_NEEDS_CLARIFICATION', detail: hintsForText.unresolvedAllergen },
          text,
        ),
      )
      setEditingPrompt(false)
      return
    }

    const customStaple = stapleId ? recipes.find(r => r.id === stapleId) : undefined
    const stapleMode: 'auto' | 'off' | 'custom' = stapleOff ? 'off' : customStaple ? 'custom' : 'auto'
    const effectiveRequest = composeEffectiveAgentRequest(
      text,
      { people, meal, stapleMode, stapleTitle: customStaple?.title },
      recipes,
    )

    const seq = ++agentSeqRef.current
    setWaitingSummaryText(
      buildSummaryText({
        people,
        meal,
        stapleMode,
        stapleTitle: customStaple?.title,
        constraints: draftConstraints,
        effectiveRequest,
      }),
    )
    setAgentErrorInfo(null)
    setPendingClarificationText(null)
    setEditingPrompt(false)
    setAgentBusy(true)

    try {
      const run = await runFamilyAgentRequest({
        request: effectiveRequest,
        recipes,
        profile: isDemoMode() ? demoProf : spaceProfile(session?.space.name || '我的家庭', people),
        favoriteRecipeIds: store.favoriteIds,
        recentRecipeIds: store.cookingLogs.slice(0, 5).map(l => l.recipeId),
        pendingRequests: pendingRequests.map(q => ({ memberName: '家人', recipeIds: q.recipeIds, note: q.note })),
        onTask: task => { activeRequestTaskRef.current = task },
      })
      if (!isMountedRef.current || agentSeqRef.current !== seq) return
      activeRequestTaskRef.current = null
      const proposal = run.proposal
      if (run.status === 'failed' || !proposal) {
        setAgentErrorInfo(friendlyAgentError({ code: 'AGENT_EMPTY_RESPONSE', detail: run.reason || run.reply }, text))
        return
      }
      let ids = [...new Set(proposal.items.map(i => i.recipeId))]
      const constraints: MealConstraints = proposal.staplePolicy === 'none'
        ? { ...proposal.constraints, staplePolicy: 'none' }
        : proposal.constraints

      if (stapleMode === 'custom' && customStaple && !repository.recipeConstraintViolation(customStaple.id, { ...constraints, staplePolicy: 'auto' })) {
        if (!ids.includes(customStaple.id)) {
          ids = [...ids.filter(id => {
            const r = recipes.find(x => x.id === id)
            return !r || dishRole(r) !== 'staple' || wishIds.includes(id)
          }), customStaple.id]
        }
      }

      const violation = ids.map(id => repository.recipeConstraintViolation(id, constraints)).find(Boolean)
      if (!ids.length || violation) {
        setAgentErrorInfo(friendlyAgentError({ code: 'AGENT_EMPTY_RESPONSE', detail: violation || '图鉴里暂时没有符合条件的菜谱' }, text))
        return
      }

      const resolvedStapleId = ids.find(id => {
        const r = recipes.find(x => x.id === id)
        return !!r && dishRole(r) === 'staple'
      }) || null
      const effectiveStapleMode: 'auto' | 'off' | 'custom' =
        proposal.staplePolicy === 'none'
          ? 'off'
          : stapleMode === 'custom' && customStaple && ids.includes(customStaple.id)
            ? 'custom'
            : 'auto'
      const effectiveStapleTitle =
        effectiveStapleMode === 'custom' && customStaple ? customStaple.title : undefined
      const isFallbackRun = !!run.usedFallback || run.model.calls === 0
      const reasonEntries = Object.fromEntries(proposal.items.map(i => [i.recipeId, i.reason]))
      if (effectiveStapleMode === 'custom' && customStaple) {
        reasonEntries[customStaple.id] = '自己选的主食'
      }
      const comp = compositionText(
        ids.map(id => {
          const r = recipes.find(x => x.id === id)
          return { id, title: r?.title || id, category: r?.category }
        }),
      )
      const summaryText = buildSummaryText({
        people: proposal.servings,
        meal: proposal.mealType,
        stapleMode: effectiveStapleMode,
        stapleTitle: effectiveStapleTitle,
        constraints,
        effectiveRequest,
      })

      setAgentRun(run)
      setMenuSource(isFallbackRun ? 'local' : 'agent')
      setMeal(proposal.mealType)
      setPeople(proposal.servings)
      setChosen(ids)
      setPortions(Object.fromEntries(ids.map(id => [id, proposal.servings])))
      setManualPicks(ids.filter(id => wishIds.includes(id) || (effectiveStapleMode === 'custom' && customStaple?.id === id)))
      setExcludedIds([])
      setStapleId(stapleMode === 'custom' && customStaple && ids.includes(customStaple.id) ? customStaple.id : (proposal.stapleRecipeId || null))
      setStapleOff(proposal.staplePolicy === 'none')
      setReasonMap(reasonEntries)
      setAppliedSnapshot({
        text,
        summaryText,
        people: proposal.servings,
        meal: proposal.mealType,
        stapleOff: proposal.staplePolicy === 'none',
        stapleId: stapleMode === 'custom' && customStaple && ids.includes(customStaple.id) ? customStaple.id : resolvedStapleId,
        constraints,
      })
      notify(isFallbackRun ? `已按现有菜谱搭好 ${comp}` : `已经搭好 ${comp}`, 'success')
    } catch (e) {
      if (!isMountedRef.current || agentSeqRef.current !== seq) return
      activeRequestTaskRef.current = null
      const info = friendlyAgentError(e, text)
      if ((e as any)?.code === 'AGENT_NEEDS_CLARIFICATION') {
        setPendingClarificationText(text)
      }
      setAgentErrorInfo(info)
    } finally {
      if (isMountedRef.current && agentSeqRef.current === seq) {
        activeRequestTaskRef.current = null
        setAgentBusy(false)
      }
    }
  }

  /** 按现有菜谱基础搭配（仅非澄清异常时提供，严格使用用户最后明确选择） */
  const fallbackLocalRecommend = async () => {
    if (guardUnresolvedClarification()) return
    const nextConstraints: MealConstraints = {
      ...draftConstraints,
      staplePolicy: stapleOff ? 'none' : undefined,
    }
    setAgentErrorInfo(null)
    setEditingPrompt(false)
    await runLocalRecommend(people, meal, nextConstraints)
  }

  const applyClarification = (choice: string) => {
    const next = applyClarificationToPrompt(agentText, choice)
    setAgentText(next)
    setPendingClarificationText(null)
    setAgentErrorInfo(null)
    runAgent(next)
  }

  const swapDish = (targetId: string) => {
    if (menuBusy || guardUnresolvedClarification()) return
    const next = swapSingleDish({
      targetId,
      currentIds: chosen,
      recipes,
      constraints: activeConstraints,
      excludedIds,
      favoriteIds: store.favoriteIds,
      recentIds: store.cookingLogs.slice(0, 5).map(l => l.recipeId),
      violationFn: (id, c) => repository.recipeConstraintViolation(id, c),
    })
    if (!next) {
      notify('同类型的菜已经都看过了，暂时没有其他可换的', 'warn')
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
    setReasonMap(m => ({ ...m, [next.id]: '刚换的这道' }))
    if (swapTimerRef.current) clearTimeout(swapTimerRef.current)
    setJustSwappedId(next.id)
    swapTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setJustSwappedId('')
    }, 700)
    notify(`已经换成「${next.title}」`, 'success')
  }

  /* ---------------- 添加 / 编辑 / 删除菜谱 ---------------- */
  const openAdd = (r?: Recipe) => {
    if (r) {
      setEditId(r.id); setImportMode('manual')
      setMTitle(r.title); setMDesc(r.description || '')
      setMIng(r.ingredients.map(i => `${i.name}：${i.quantity ?? ''}${i.unit}`).join('\n'))
      setMSteps((r.steps || []).map(s => s.content).join('\n'))
      setMServings(String(r.servings || 2)); setMMinutes(String(r.cookingMinutes || 0)); setMCategory(r.category || '家常菜')
      setAiImageKey(''); setAiPreview(r.coverUrl || ''); setCoverAction('keep')
    } else {
      setEditId(''); setImportMode(isDemoMode() ? 'manual' : 'ai')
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
        Taro.showLoading({ title: '正在上传照片' })
        const up = await uploadImageH5(photo.file, getActiveSpaceId())
        setAiPreview(photo.dataUrl); setAiImageKey(up.key); setCoverAction('replace')
        Taro.hideLoading(); notify('照片传好了', 'success')
        return
      }
      let local = ''
      let size = 0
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
      if (size > 5 * 1024 * 1024) { notify('请选 5 MB 以内的照片', 'warn'); return }
      if (isDemoMode()) { setAiPreview(local); setAiImageKey(''); setCoverAction('replace'); return }
      Taro.showLoading({ title: '正在上传照片' })
      const up = await uploadImage(local, getActiveSpaceId())
      setAiPreview(local); setAiImageKey(up.key); setCoverAction('replace')
      Taro.hideLoading(); notify('照片传好了', 'success')
    } catch (e) {
      Taro.hideLoading()
      const msg = errText(e)
      if (msg !== 'NO_FILE' && !/cancel/i.test(msg)) {
        notify(friendlyErrorMessage(e, '照片没上传成功，可以换一张再试'), 'warn')
      }
    }
  }

  const clearCover = () => { setAiPreview(''); setAiImageKey(''); setCoverAction('clear') }

  const parseAI = async () => {
    if (isDemoMode()) {
      switchImportMode('manual')
      notify('可以直接在这里手写菜谱')
      return
    }
    if (!aiTitle.trim() && !aiImageKey) { notify('先写一下菜名，或者上传一张照片', 'warn'); return }
    try {
      Taro.showLoading({ title: '正在整理菜谱' })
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
      Taro.hideLoading(); notify('草稿整理好了，核对一下就能保存', 'success')
    } catch (e) {
      Taro.hideLoading()
      Taro.showModal({
        title: '暂时没法自动整理',
        content: '你写的内容都留着，可以先切到「直接手写」自己填好保存。',
        showCancel: false,
      })
    }
  }

  const saveRecipe = async () => {
    if (!isOwner) { notify('只有掌勺者可以添加或修改菜谱', 'warn'); return }
    if (!mTitle.trim()) { notify('请先写一下菜名', 'warn'); return }
    const ingredients = parseIngredients(mIng)
    if (!ingredients.length) { notify('请至少填一项食材', 'warn'); return }
    const servings = resolveServingsInput(mServings)
    if (!servings) { notify('请填一下这份菜谱可做几人份', 'warn'); return }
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
      notify(editId ? '菜谱已经更新好了' : '新菜谱已收进图鉴', 'success')
    } catch (e) {
      notify(friendlyErrorMessage(e, '暂时没保存成功，请再试一次'), 'warn')
    } finally { setBusy(false) }
  }

  const deleteCurrentRecipe = async () => {
    if (!editId || !isOwner) return
    const title = mTitle.trim() || '这道菜谱'
    const modal = await Taro.showModal({
      title: '确认删掉这道菜谱？',
      content: `删掉「${title}」后，图鉴和收藏里都会移出；之前已经确认的买菜清单不受影响。`,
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
      notify(`已经删掉「${title}」`)
    } catch (e) {
      notify(friendlyErrorMessage(e, '暂时没删掉，请再试一次'), 'warn')
    } finally { setBusy(false) }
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
    if (menuBusy || guardUnresolvedClarification()) return
    try {
      setBusy(true)
      const protect = computeProtect()
      const useServings = overridePeople ?? people
      const useMeal = overrideMeal ?? meal
      const useConstraints = overrideConstraints ?? activeConstraints
      const rec = await repository.recommend({
        servings: useServings,
        mealType: useMeal,
        requestedRecipeIds: protect.filter(id => recipes.some(r => r.id === id)),
        excludedRecipeIds: excludedIds,
        constraints: useConstraints,
        ...stapleIntent(),
      })
      const ids = rec.items.map(x => x.recipeId)
      const customStaple = stapleId ? recipes.find(r => r.id === stapleId) : undefined
      const localStapleMode: 'auto' | 'off' | 'custom' = useConstraints.staplePolicy === 'none'
        ? 'off'
        : customStaple && ids.includes(customStaple.id)
          ? 'custom'
          : 'auto'
      const comp = compositionText(
        ids.map(id => {
          const r = recipes.find(x => x.id === id)
          return { id, title: r?.title || id, category: r?.category }
        }),
      )
      const summaryText = buildSummaryText({
        people: useServings,
        meal: useMeal,
        stapleMode: localStapleMode,
        stapleTitle: localStapleMode === 'custom' ? customStaple?.title : undefined,
        constraints: useConstraints,
        effectiveRequest: agentText,
      })
      setChosen(ids)
      setPortions(Object.fromEntries(ids.map(id => [id, useServings])))
      setAgentRun(null)
      setMenuSource('local')
      setReasonMap(Object.fromEntries(rec.items.map(x => [x.recipeId, x.reason])))
      setAppliedSnapshot({
        text: agentText,
        summaryText,
        people: useServings,
        meal: useMeal,
        stapleOff: useConstraints.staplePolicy === 'none',
        stapleId,
        constraints: useConstraints,
      })
      refresh()
      notify(`已经搭好 ${comp}`, 'success')
    } catch (e) {
      notify(friendlyErrorMessage(e, '暂时没能搭配出来，换个条件试试'), 'warn')
    } finally { setBusy(false) }
  }

  const reroll = async () => {
    if (menuBusy || guardUnresolvedClarification()) return
    try {
      setBusy(true)
      const protect = computeProtect()
      const rec = repository.reroll({
        servings: people,
        mealType: meal,
        protect,
        current: chosen,
        excludedIds,
        constraints: activeConstraints,
        ...stapleIntent(),
      })
      const ids = rec.items.map(x => x.recipeId)
      setChosen(ids)
      setPortions(Object.fromEntries(ids.map(id => [id, people])))
      setAgentRun(null)
      setMenuSource(menuMode === 'ai' ? 'local' : 'manual')
      setReasonMap(Object.fromEntries(rec.items.map(x => [x.recipeId, x.reason])))
      if (menuMode === 'ai') {
        const customStaple = stapleId ? recipes.find(r => r.id === stapleId) : undefined
        const rerollStapleMode: 'auto' | 'off' | 'custom' = noStaple
          ? 'off'
          : customStaple && ids.includes(customStaple.id)
            ? 'custom'
            : 'auto'
        setAppliedSnapshot(prev => {
          const baseText = prev?.text ?? agentText
          return {
            text: baseText,
            summaryText: buildSummaryText({
              people,
              meal,
              stapleMode: rerollStapleMode,
              stapleTitle: rerollStapleMode === 'custom' ? customStaple?.title : undefined,
              constraints: activeConstraints,
              effectiveRequest: baseText,
            }),
            people,
            meal,
            stapleOff: noStaple,
            stapleId,
            constraints: activeConstraints,
          }
        })
      }
      if (!ids.length) notify('图鉴里暂时没有符合条件的菜', 'warn')
      else if (rec.changed > 0) notify(`换了 ${rec.changed} 道菜，保留了家人想吃和指定的菜`, 'success')
      else notify('同类型的菜都在这里了，暂时没有更多可换的')
    } catch (e) {
      notify(friendlyErrorMessage(e, '没能换一桌，请稍后再试'), 'warn')
    } finally { setBusy(false) }
  }

  const submitOrder = async () => {
    if (menuBusy) return
    if (!isDemoMode() && !session) { notify('请先进入家庭图鉴', 'warn'); return }
    if (!chosen.length) { notify('先挑几道想吃的菜吧', 'warn'); return }
    try {
      setBusy(true)
      await repository.submitMealRequest({ mealType: meal, servings: people, recipeIds: chosen, note: orderNote })
      resetMealDraft(); refresh()
      notify('已经告诉掌勺者了，等确认后就会安排', 'success')
    } catch (e) {
      notify(friendlyErrorMessage(e, '没能发出去，请再试一次'), 'warn')
    } finally { setBusy(false) }
  }

  const confirmPlan = async () => {
    if (menuBusy || guardUnresolvedClarification()) return
    if (!isOwner) { notify('只有掌勺者可以确认最终菜单', 'warn'); return }
    if (!chosen.length) { notify('请至少保留一道菜再确认', 'warn'); return }
    const prestock = (menuMode === 'ai' || agentText.trim().length > 0)
      ? { fridgeItems: promptHints.fridgeItems, pantryItems: promptHints.pantryItems }
      : (isDemoMode() ? { pantryItems: demoProf.pantry } : undefined)
    try {
      setBusy(true)
      const plan = await repository.confirmPlan({
        title: meal === 'dinner' ? '家庭晚餐' : '家庭午餐',
        mealType: meal,
        servings: people,
        recipeIds: chosen,
        portions,
        constraints: { ...activeConstraints, excludedRecipeIds: [...(activeConstraints.excludedRecipeIds || []), ...excludedIds] },
      })
      setSheet(null)
      switchTab('shop')
      resetMealDraft()
      const list = await repository.generateShopping(plan.id, prestock)
      refresh()
      const neededCount = list.items.filter(i => i.status === 'needed').length
      notify(`菜单已确认，列好 ${neededCount} 项待准备食材`, 'success')
    } catch (e) {
      Taro.showModal({
        title: '还不能确认这桌菜单',
        content: friendlyErrorMessage(e, '有些菜和家人的忌口或要求冲突，请检查后再确认'),
        showCancel: false,
      })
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
      notify(`买菜清单准备好了（还需准备 ${list.items.filter(i => i.status === 'needed').length} 项）`, 'success')
    } catch (e) {
      notify(friendlyErrorMessage(e, '没能生成买菜清单，请再试一次'), 'warn')
    } finally { setBusy(false) }
  }

  const togglePurchased = async (item: ShoppingItem) => {
    if (!isOwner) { notify('可以查看和复制清单；买齐勾选由掌勺者来操作', 'warn'); return }
    const next = item.status === 'purchased' ? 'needed' : 'purchased'
    try {
      await repository.updateShoppingItem(item.id, { status: next, note: next === 'needed' ? undefined : item.note })
      refresh()
    } catch (e) { notify(friendlyErrorMessage(e, '状态没更新成功'), 'warn') }
  }

  const markHave = async (item: ShoppingItem) => {
    if (!isOwner) { notify('可以查看和复制清单；库存核对由掌勺者来操作', 'warn'); return }
    try {
      await repository.updateShoppingItem(item.id, { status: 'have', note: '家里有' })
      refresh()
      notify(`已把「${item.name}」标为家里有`)
    } catch (e) { notify(friendlyErrorMessage(e, '没标成功，请再试一次'), 'warn') }
  }

  const undoReady = async (item: ShoppingItem) => {
    if (!isOwner) { notify('只有掌勺者可以调整清单状态', 'warn'); return }
    try {
      await repository.updateShoppingItem(item.id, { status: 'needed', note: undefined })
      refresh()
      notify(`已撤回「${item.name}」，重新放回待准备`)
    } catch (e) { notify(friendlyErrorMessage(e, '没撤回成功，请再试一次'), 'warn') }
  }

  const copyShopping = () => {
    if (!shopping) return
    const needed = shopping.items.filter(i => i.status === 'needed')
    if (!needed.length) {
      notify('家里和采购的食材都齐了，不用复制')
      return
    }
    const lines = needed.map(i => {
      const qty = formatShoppingQuantity(i.quantity, i.unit)
      const hint = isPossibleStockNote(i.note) ? `（${displayShoppingHint(i.note)}）` : ''
      return `${i.name} ${qty}${hint}`
    })
    Taro.setClipboardData({
      data: (plan ? plan.title + '\n' : '') + lines.join('\n'),
      success: () => notify(`已复制 ${needed.length} 项买菜清单`, 'success'),
    })
  }

  /* ---------------- 语音 / 菜谱图片 / 做菜记录 ---------------- */
  const toggleRecord = async () => {
    if (isH5 || typeof Taro.getRecorderManager !== 'function') {
      notify('暂时不能录音，可以直接打字输入')
      return
    }
    if (isDemoMode()) { notify('演示版暂时不能录音，请直接打字输入'); return }
    if (!session) { notify('请先进入家庭图鉴', 'warn'); return }
    if (recording || isRecording()) {
      try {
        Taro.showLoading({ title: '正在识别语音' })
        const { tempFilePath } = await stopRecording()
        setRecording(false)
        const text = await transcribeRecording(tempFilePath)
        setAiText(v => (v ? v + '\n' : '') + text)
        Taro.hideLoading(); notify('语音转成文字了', 'success')
      } catch (e) {
        Taro.hideLoading(); setRecording(false)
        const msg = errText(e)
        if (msg.includes('STT_PROVIDER_NOT_CONFIGURED')) {
          Taro.showModal({ title: '暂时不能识别语音', content: '请改用文字输入做法。', showCancel: false })
        } else {
          notify(friendlyErrorMessage(e, '这次没听清，请改用文字输入'), 'warn')
        }
      }
      return
    }
    try {
      const setting = await Taro.getSetting()
      if (setting.authSetting['scope.record'] === false) {
        const modal = await Taro.showModal({ title: '需要打开麦克风', content: '用语音描述菜谱需要麦克风权限，去设置里打开吗？', confirmText: '去设置' })
        if (modal.confirm) {
          const opened = await Taro.openSetting()
          if (!opened.authSetting?.['scope.record']) { notify('没有打开麦克风权限，请改用文字输入', 'warn'); return }
        } else return
      }
      startRecording(); setRecording(true); notify('正在听你说话，再点一次结束')
    } catch (e) { setRecording(false); notify('暂时无法录音，请直接打字输入', 'warn') }
  }

  const exportCard = async (r: Recipe) => {
    if (cardBusy) return
    setCardBusy(true)
    try {
      Taro.showLoading({ title: '正在生成菜谱图片' })
      if (isH5) {
        const coverUrl = r.coverKey ? (covers[r.coverKey] || await resolveImageUrl(r.coverKey).catch(() => '')) : (r.coverUrl || '')
        await exportCardH5(r, coverUrl || undefined)
        Taro.hideLoading(); notify('菜谱图片已生成，已开始下载', 'success')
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
      Taro.hideLoading(); notify('菜谱图片已保存到相册', 'success')
    } catch (e) {
      Taro.hideLoading()
      notify(friendlyErrorMessage(e, '图片没生成成功，请再试一次'), 'warn')
    } finally { setCardBusy(false) }
  }

  const openLog = () => {
    if (!plan) return
    setLogDishIds(plan.items.map(i => i.recipeId).filter(Boolean) as string[])
    setLogRating(0); setLogNotes(''); setLogLeftovers([])
    setSheet('log')
  }

  const saveLog = async () => {
    if (!plan || busy) return
    if (!logDishIds.length) { notify('先勾出这次实际做了哪几道菜', 'warn'); return }
    const savedIds: string[] = []
    const events: ReturnType<typeof cookingMemoryEvents> = []
    let logError: unknown
    try {
      setBusy(true)
      for (const recipeId of logDishIds) {
        const log = await repository.addCookingLog({
          recipeId, mealPlanId: plan.id, notes: logNotes,
          rating: logRating > 0 ? logRating : undefined, photos: [],
        })
        savedIds.push(recipeId)
        events.push(...cookingMemoryEvents(log, plan.items.find(item => item.recipeId === recipeId)?.recipeTitle,
          logLeftovers.includes(recipeId)))
      }
    } catch (e) {
      logError = e
    }
    if (savedIds.length) {
      refresh()
      setLogDishIds(ids => ids.filter(id => !savedIds.includes(id)))
    }
    if (!logError) { setLogNotes(''); setSheet(null) }
    const writeFeedback = async (retry: boolean) => {
      try {
        await appendCookingMemory(events, retry)
        if (events.length) void memory.reload()
        if (logError) notify(savedIds.length ? `已保存 ${savedIds.length} 道，剩下的请再试一次` :
          friendlyErrorMessage(logError, '记录没保存成功，请再试一次'), 'warn')
        else notify(`记好啦，保存了 ${savedIds.length} 道菜的做菜记录`, 'success')
      } catch {
        notify(`已保存 ${savedIds.length} 道做菜记录，家庭记忆还未同步`, 'warn', '重试同步', () => { void writeFeedback(true) })
      }
    }
    try { await writeFeedback(false) } finally { setBusy(false) }
  }

  /* ---------------- 家庭空间 / 试用 ---------------- */
  const submitTrialCode = async () => {
    if (!trialCode.trim()) { notify('请先输入试用码', 'warn'); return }
    try {
      setBusy(true); setLoading(true)
      await loginWithTrialCode(trialCode)
      const s = await ensureSession()
      setSession(s); setTrialRequired(false); setTrialCode('')
      if (s.role === 'member') setMenuMode('manual')
      await repository.refresh(); refresh()
      if (s.role === 'owner') await repository.refreshRequests().catch(() => {})
      refresh(); notify('欢迎来到「' + s.space.name + '」', 'success')
    } catch (e) {
      const msg = errText(e)
      if (msg === 'TRIAL_LOGIN_DISABLED') Taro.showModal({ title: '暂未开放试用码进入', content: '请联系家庭图鉴的创建人。', showCancel: false })
      else notify(friendlyErrorMessage(e, '没能进入，请核对试用码再试'), 'warn')
    } finally { setBusy(false); setLoading(false) }
  }

  const joinSpace = async () => {
    if (menuBusy) return
    if (!joinCode.trim()) { notify('先输入家人发来的邀请码', 'warn'); return }
    try {
      setBusy(true)
      await joinSpaceByCode(joinCode)
      const s = await ensureSession()
      setSession(s); await repository.refresh(); refresh(); resetMealDraft()
      if (s.role === 'member') setMenuMode('manual')
      setJoinCode(''); notify('已经加入家人的图鉴', 'success')
    } catch (e) {
      notify(friendlyErrorMessage(e, '没能加入，请核对邀请码再试'), 'warn')
    } finally { setBusy(false) }
  }

  const switchDemoRole = (role: Role) => {
    if (role === demoRole) return
    stopActiveAgentRequest()
    setDemoRole(role)
    Taro.setStorageSync(DEMO_ROLE_KEY, role)
    resetMealDraft()
    setMenuMode(role === 'owner' ? 'ai' : 'manual')
    notify(
      role === 'owner'
        ? '已切换为「掌勺者」：可以搭配推荐、确认菜单和管理菜谱'
        : '已切换为「家人」：可以挑想吃的菜并告诉掌勺者',
    )
  }

  useShareAppMessage(() => ({
    title: detailRecipe ? `「${detailRecipe.title}」· 吃什么呢` : '吃什么呢',
    path: '/pages/index/index',
    imageUrl: detailRecipe?.coverKey ? (covers[detailRecipe.coverKey] || undefined) : (detailRecipe?.coverUrl || undefined),
  }))
  useShareTimeline(() => ({
    title: detailRecipe ? `「${detailRecipe.title}」· 吃什么呢` : '吃什么呢',
    query: '',
  }))

  /* ================= 派生渲染数据 ================= */
  const chosenRecipes = chosen.map(id => recipes.find(r => r.id === id)).filter(Boolean) as Recipe[]
  const browseList = recipes.filter(r =>
    (browseCat === '全部' || r.category === browseCat) && r.title.includes(browseQuery))

  const shopNeededCount = shopping ? shopping.items.filter(i => i.status === 'needed').length : 0
  const chosenComposition = compositionText(chosenRecipes.map(r => ({ id: r.id, title: r.title, category: r.category })))
  const planComposition = plan ? compositionText(
    plan.items.map(i => ({ id: i.recipeId, title: i.recipeTitle })),
    id => recipes.find(r => r.id === id)?.category) : ''

  const effectiveRestrictions = useMemo(() => {
    const family = isDemoMode() ? demoProf.restrictions.map(r => r.ingredient) : []
    return [...new Set([...family, ...(activeConstraints.restrictions || [])])]
  }, [demoProf, activeConstraints])

  const constraintSummary = [
    effectiveRestrictions.length ? `已避开${effectiveRestrictions.join('、')}` : '',
    activeConstraints.maxMinutes !== undefined ? `每道菜预计不超过${activeConstraints.maxMinutes}分钟` : '',
    activeConstraints.vegan ? '纯素' : activeConstraints.vegetarian ? '素食' : '',
  ].filter(Boolean).join(' · ')

  const restrictionText = isDemoMode()
    ? demoProf.restrictions.map(r => `${r.memberName}忌${r.ingredient}`).join('、')
    : (effectiveRestrictions.length ? `需避开${effectiveRestrictions.join('、')}` : '')

  const excludedRecipes = useMemo(
    () => computeExcludedRecipes(recipes, chosen, activeConstraints, excludedIds, (id, c) => repository.recipeConstraintViolation(id, c)),
    [recipes, chosen, activeConstraints, excludedIds],
  )

  const matchedFridgeInChosen = useMemo(() => {
    const hits = new Set<string>()
    for (const r of chosenRecipes) {
      for (const h of matchRecipeFridgeItems(r, promptHints.fridgeItems)) hits.add(h)
    }
    return [...hits]
  }, [chosenRecipes, promptHints.fridgeItems])

  const parsedIngPreviewCount = useMemo(() => parseIngredients(mIng).length, [mIng])

  return <View className={`page ${tab === 'menu' && showMenuActionBar ? 'has-actionbar' : ''}`}>
    <TopToast
      message={toast?.message || ''}
      tone={toast?.tone}
      actionLabel={toast?.actionLabel}
      onAction={toast?.onAction}
    />

    {/* ===== 顶部品牌与演示身份标识 ===== */}
    <View className='appbar'>
      <View className='brand'><Icon name='atlas' size={20} /><Text>吃什么呢</Text></View>
      <View className='appbar-right'>
        {isDemoMode() && (
          <View
            className={`demo-badge ${isOwner ? 'owner' : 'member'}`}
            onClick={() => switchTab('profile')}
          >
            <Text>{isOwner ? '演示 · 掌勺者' : '演示 · 家人'}</Text>
          </View>
        )}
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
    {tab === 'home' && <View key='home' className='tab-pane'>{!recipes.length ? <View className='empty'>
      <Text className='h3'>还没有菜谱</Text>
      <Text className='subtitle'>{isOwner ? '先加一道拿手菜，建起家里的菜谱。' : '等掌勺者添加菜谱后，就能在这里点菜了。'}</Text>
      {isOwner && <Button className='cta' onClick={() => openAdd()}>添加菜谱</Button>}
    </View> : <View>
      <View className='head-row' style={{ marginTop: rpx(10) }}>
        <View><Text className='h2'>吃什么呢</Text></View>
      </View>
      <Text className='subtitle'>共 {recipes.length} 道菜 · 已收藏 {favorites.length} 道</Text>
      {hero && <HeroStack
        recipes={recipesWithCovers}
        wheelIndex={heroIdx}
        favoriteIds={store.favoriteIds}
        sampleCoverIds={isDemoMode() ? (store.sampleCoverIds || []) : []}
        cookedCountMap={cookedCountMap}
        onDetail={r => openDetail(r)}
        onNext={() => setHeroIdx(i => i + 1)}
        onPrev={() => setHeroIdx(i => i - 1)}
        onToggleFavorite={id => toggleFavorite(id)}
      />}
      <View className='paired'>
        {isOwner
          ? <Button className='cta' onClick={() => openAdd()}>添加菜谱</Button>
          : <Button className='cta ghost' onClick={() => openDetail(recipeWithCover(hero!))}>看看做法</Button>}
        <Button
          className='cta ghost'
          onClick={() => {
            if (recipes.length > 1) setHeroIdx(i => i + 1)
          }}
        >
          下一张 <Icon name='next' size={15} />
        </Button>
      </View>
      <View className='section-head'>
        <Text className='h3'>{favorites.length ? '我的收藏' : '家里的菜谱'}</Text>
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
        <Text>
          {wishTitles.length
            ? `家人想吃：${wishTitles.slice(0, 3).join('、')}`
            : isOwner ? '还没定今晚吃什么？去搭一桌' : '还没选今天想吃的菜？去挑几道'}
        </Text>
        <Text className='textbtn'>{wishTitles.length || !isOwner ? '去看看 ›' : '去搭配 ›'}</Text>
      </View>
    </View>}</View>}

    {/* ===== 点菜 ===== */}
    {tab === 'menu' && <View key='menu' className='tab-pane'>
      <WeekStrip weekStart={weekStart} plan={week.data} loading={week.loading} onOpen={openWeek} />
      <MenuTab
        isOwner={isOwner}
        menuMode={menuMode}
        onChangeMode={m => { setAgentErrorInfo(null); setMenuMode(m) }}
        meal={meal}
        onChangeMeal={setMeal}
        people={people}
        onBumpPeople={bumpPeople}
        stapleLabel={stapleLabel}
        selectedStapleId={stapleId}
        noStaple={noStaple}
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
        appliedSummaryText={appliedSnapshot?.summaryText || ''}
        waitingSummaryText={waitingSummaryText}
        onChangeAgentText={handleAgentTextChange}
        onSelectQuickChip={selectQuickChip}
        agentBusy={agentBusy}
        onCancelAgent={stopWaitingAgent}
        onRunAgent={runAgent}
        agentRun={agentRun}
        agentErrorInfo={agentErrorInfo}
        menuSource={menuSource}
        editingPrompt={editingPrompt}
        onStartEditPrompt={() => setEditingPrompt(true)}
        onEditPromptFromError={handleEditPromptFromError}
        onDiscardEdit={discardDraftAndReturn}
        onReturnToLastMenu={handleReturnToLastMenu}
        onFallbackLocal={fallbackLocalRecommend}
        onApplyClarification={applyClarification}
        constraintSummary={constraintSummary}
        excludedRecipes={excludedRecipes}
        reasonMap={reasonMap}
        getRecipeViolation={id => repository.recipeConstraintViolation(id, activeConstraints)}
        onSwapDish={swapDish}
        onReroll={reroll}
        onRecommend={() => runLocalRecommend()}
        onToggleManualDish={toggleBrowsePick}
        onOpenDetail={r => openDetail(recipeWithCover(r))}
        onOpenBrowsePick={() => { setBrowseMode('pick'); setReturnToReview(false); setSheet('browse') }}
        onOpenBrowseWish={() => { setMenuMode('manual') }}
        orderNote={orderNote}
        onChangeOrderNote={setOrderNote}
        onConfirmOpen={() => {
          if (guardUnresolvedClarification()) return
          setSheet('review')
        }}
        onSubmitOrder={submitOrder}
        busy={busy}
        restrictionText={restrictionText}
        justSwappedId={justSwappedId}
        onShowToast={msg => notify(msg)}
      />
    </View>}

    {/* ===== 采购 ===== */}
    {tab === 'shop' && <View key='shop' className='tab-pane'>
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
    </View>}

    {/* ===== 我的家庭 ===== */}
    {tab === 'profile' && <View key='profile' className='tab-pane'>
      <View className='profile-hero'>
        <Text className='avatar'>{session?.user?.displayName?.[0] || '我'}</Text>
        <Text className='h2'>{session?.space?.name || (isDemoMode() ? demoProf.spaceName : '吃什么呢')}</Text>
        <Text className='subtitle'>
          {isOwner ? '掌勺者 · 负责管菜谱、定菜单和记买菜' : '家人 · 可以浏览菜谱、点想吃的菜和看清单'}
        </Text>
        <View className='profile-stat'>
          <View><Text className='stat-num'>{recipes.length}</Text><Text className='stat-sub'>已收菜谱</Text></View>
          <View><Text className='stat-num'>{store.favoriteIds.length}</Text><Text className='stat-sub'>我的收藏</Text></View>
          <View><Text className='stat-num'>{store.cookingLogs.length}</Text><Text className='stat-sub'>做菜记录</Text></View>
        </View>
      </View>

      {/* 家庭成员与忌口 */}
      <View className='panel' style={{ marginTop: rpx(26) }}>
        <View className='panel-top'>
          <Text>家庭成员</Text>
          <Text className='mini'>{isDemoMode() ? '示例家庭' : '家庭规则'}</Text>
        </View>
        {isDemoMode() ? <View>
          <View className='chips' style={{ marginTop: rpx(6) }}>
            {demoProf.members.map(m => (
              <Text key={m.id} className='pill'>{m.name} · {m.role}</Text>
            ))}
          </View>
          <Text className='mini'>{demoProf.tastes.join('；')}</Text>
          <Text className='mini' style={{ marginTop: rpx(6) }}>家里可能有 · 请核对：{demoProf.pantry.join('、')}</Text>
        </View> : (
          <Text className='mini'>当前图鉴由掌勺者维护菜谱和忌口限制，选菜和搭配时会自动检查。</Text>
        )}
      </View>

      <MemoryCard memory={memory.data} loading={memory.loading} error={memory.error} busy={weeklyBusy}
        isOwner={isOwner} recipes={recipes} onReload={memory.reload}
        onSuggest={(item, confirm) => runWeeklyAction(async () => {
          if (!memory.data) return
          await resolveSuggestion(memory.data, familyActorId, item, confirm)
          await memory.reload()
        })}
        onRemove={fact => runWeeklyAction(async () => {
          const decision = await Taro.showModal({title: '移除这条家庭记忆？', content: fact.object})
          if (!decision.confirm) return
          await removeMemoryFact(fact)
          await memory.reload()
        })}
        onSetup={setupMemory}
      />

      {isDemoMode() && <View className='panel' style={{ marginTop: rpx(20) }}>
        <View className='panel-top'><Text>切换身份，体验不同功能</Text><Text className='mini'>演示功能</Text></View>
        <Text className='mini'>切换后会清空还没提交的选菜草稿，避免混在一起。</Text>
        <View className='chips'>
          <Text className={`chip ${demoRole === 'owner' ? 'on' : ''}`} onClick={() => switchDemoRole('owner')}>掌勺者（定菜单）</Text>
          <Text className={`chip ${demoRole === 'member' ? 'on' : ''}`} onClick={() => switchDemoRole('member')}>家人（点菜）</Text>
        </View>
      </View>}

      {session?.space.inviteCode && <View className='panel' style={{ marginTop: rpx(20) }}>
        <View className='panel-top'><Text>邀请家人一起看</Text></View>
        <View className='recipe-row' onClick={() => Taro.setClipboardData({ data: session.space.inviteCode!, success: () => notify('邀请码已复制，发给家人就能加入', 'success') })}>
          <View className='copy'><Text className='row-title'>{session.space.inviteCode}</Text><Text className='row-sub'>点一下复制邀请码</Text></View>
          {!isH5 && <Button className='textbtn' openType='share'>发给家人</Button>}
        </View>
      </View>}

      <View className='panel' style={{ marginTop: rpx(20) }}>
        <View className='panel-top'><Text>做菜记录</Text></View>
        {store.cookingLogs.slice(0, 10).map(l => {
          const r = recipes.find(x => x.id === l.recipeId)
          return <View className='recipe-row' key={l.id} onClick={() => r && openDetail(recipeWithCover(r))}>
            <View className='copy'><Text className='row-title'>{r?.title || '已删掉的菜谱'}</Text><Text className='row-sub'>{l.notes ? l.notes : '还没写心得'} · {l.cookedAt.slice(0, 10)}</Text></View>
            {!!l.rating && <Text className='stars'>{'★'.repeat(l.rating)}</Text>}
          </View>
        })}
        {!store.cookingLogs.length && <Text className='mini'>做完一顿饭后，可以在「采购」页记下本次心得。</Text>}
      </View>

      {!isDemoMode() && <View className='panel' style={{ marginTop: rpx(20) }}>
        <View className='panel-top'><Text>加入家人的图鉴</Text></View>
        <Input className='field' placeholder='输入家人发来的邀请码' value={joinCode} onInput={e => setJoinCode(e.detail.value)} />
        <Button className='cta ghost' onClick={joinSpace} loading={busy}>加入家人图鉴</Button>
      </View>}
    </View>}

    {/* ===== 底部导航（带买菜待购角标） ===== */}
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

    {/* ===== 菜谱图片导出画布 ===== */}
    <Canvas type='2d' id='recipe-card' className='cardCanvas' />

    {/* ===== 弹层：菜谱详情 ===== */}
    <Sheet open={sheet === 'detail'} label='菜谱详情' expandable resetKey={detailRecipe?.id} onClose={() => setSheet(null)}>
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
          <Text className='pill'>约 {detailRecipe.cookingMinutes || '—'} 分钟</Text>
          <Text className='pill'>这份菜谱可做 {detailRecipe.servings || 2} 人份</Text>
        </View>
        {!!detailRecipe.description && <Text className='mini'>{detailRecipe.description}</Text>}
        <Text className='h3'>食材</Text>
        {detailRecipe.ingredients.map((i, idx) => <View className='ing-line' key={idx}>
          <Text>{i.name}</Text><Text className='q'>{amount(i.quantity, i.unit)}</Text>
        </View>)}
        <Text className='h3'>做法</Text>
        {detailRecipe.steps?.length ? (
          detailRecipe.steps.map((s, i) => <View className='step-line' key={i}>
            <Text className='n'>{i + 1}</Text><Text style={{ flex: 1 }}>{s.content}</Text>
          </View>)
        ) : (
          <Text className='mini'>还没写具体步骤，点下面可以随时补充。</Text>
        )}
        <View className='paired'>
          <Button className='cta' onClick={() => pickToOrder(detailRecipe)}>
            {isOwner ? '加入今晚菜单 ＋' : '我想吃这道 ＋'}
          </Button>
          <Button className='cta ghost' onClick={() => exportCard(detailRecipe)} loading={cardBusy}>保存菜谱图片</Button>
        </View>
        {isOwner && <Button className='linkline' onClick={() => openAdd(detailRecipe)}>编辑或删除菜谱 →</Button>}
      </View>}
    </Sheet>

    {/* ===== 弹层：浏览全部菜谱 / 加菜 ===== */}
    <Sheet
      open={sheet === 'browse'}
      label={browseMode === 'pick' ? '再挑一道菜' : '全部菜谱'}
      subtitle={browseMode === 'pick' ? '点一下就能加入，选好后点下面完成' : `家里共收了 ${recipes.length} 道菜`}
      onClose={() => { setSheet(null); setReturnToReview(false) }}
      footer={browseMode === 'pick' ? (
        <Button className='cta' onClick={() => { setSheet(returnToReview ? 'review' : null); setReturnToReview(false) }}>
          完成（已选 {chosen.length} 道）
        </Button>
      ) : undefined}
    >
      <Input className='field' placeholder='搜一下菜名' value={browseQuery} onInput={e => setBrowseQuery(e.detail.value)} />
      <View className='chips'>
        {CATS.map(c => <Text key={c} className={`chip ${browseCat === c ? 'on' : ''}`} onClick={() => setBrowseCat(c)}>{c}</Text>)}
      </View>
      {browseList.map(r => {
        const picked = chosen.includes(r.id)
        const violation = browseMode === 'pick' ? repository.recipeConstraintViolation(r.id, activeConstraints) : undefined
        return <View
          className={`recipe-row ${browseMode === 'pick' && picked ? 'picked' : ''} ${violation ? 'muted-row' : ''}`}
          key={r.id}
          onClick={() => (browseMode === 'pick' ? toggleBrowsePick(r) : openDetail(recipeWithCover(r)))}
        >
          <View className='thumb'>
            <Cover url={recipeWithCover(r).coverUrl} sample={isSampleCover(r.id)} size='sm' category={r.category} />
          </View>
          <View className='copy'>
            <View className='row-title-left'>
              <Text className='row-title'>{r.title}</Text>
              {violation && <Text className='conflict-tag'>不可选</Text>}
            </View>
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
      {!browseList.length && <Text className='mini'>没有找到匹配的菜，换个词试试看。</Text>}
    </Sheet>

    {/* ===== 弹层：主食选择 ===== */}
    <Sheet open={sheet === 'staple'} label='这顿的主食' subtitle='米饭、馒头用来配菜；汤面、炒饭可单独作为一餐' onClose={() => { setSheet(returnToReview ? 'review' : null); setReturnToReview(false) }}>
      <View className='staple-option' onClick={() => pickStaple('auto')}>
        <View className='copy'><Text className='row-title'>帮我选主食</Text><Text className='row-sub'>搭配时从图鉴主食里自动挑一种</Text></View>
        <Text className={`radio ${!noStaple && !stapleId ? 'on' : ''}`} />
      </View>
      {stapleRecipes.map(r => <View className='staple-option' key={r.id} onClick={() => pickStaple(r.id)}>
        <View className='thumb'><Cover url={recipeWithCover(r).coverUrl} sample={isSampleCover(r.id)} size='sm' category={r.category} /></View>
        <View className='copy'>
          <Text className='row-title'>{r.title}{wishIds.includes(r.id) ? ' · 家人想吃' : ''}</Text>
          <Text className='row-sub'>{STAPLE_SIDE_LABEL[stapleKind(r)]} · 这份菜谱可做 {r.servings} 人份</Text>
        </View>
        <Text className={`radio ${stapleId === r.id ? 'on' : ''}`} />
      </View>)}
      <View className='staple-option' onClick={() => pickStaple('off')}>
        <View className='copy'><Text className='row-title'>这顿不吃主食</Text><Text className='row-sub'>搭配菜单和买菜清单都不再加主食</Text></View>
        <Text className={`radio ${noStaple ? 'on' : ''}`} />
      </View>
      {!stapleRecipes.length && <Text className='mini'>图鉴里还没有主食菜谱，可以在「添加菜谱」里把分类选为「主食」。</Text>}
    </Sheet>

    {/* ===== 弹层：添加 / 编辑菜谱 ===== */}
    <Sheet
      open={sheet === 'add'}
      label={editId ? '编辑菜谱' : '添加菜谱'}
      subtitle='写好食材与做法，核对一下就能保存'
      onClose={() => setSheet(null)}
      footer={importMode === 'manual' ? (
        <Button className='cta' onClick={saveRecipe} loading={busy}>{editId ? '保存修改' : '收进图鉴'}</Button>
      ) : (!isDemoMode() ? (
        <Button className='cta' onClick={parseAI} loading={busy}>帮我整理成菜谱 →</Button>
      ) : undefined)}
    >
      {!editId && (
        <View className='chips' style={{ marginTop: 0 }}>
          <Text className={`chip ${importMode === 'manual' ? 'on' : ''}`} onClick={() => switchImportMode('manual')}>直接手写</Text>
          <Text className={`chip ${importMode === 'ai' ? 'on' : ''}`} onClick={() => switchImportMode('ai')}>AI 帮我整理</Text>
        </View>
      )}
      {importMode === 'ai' ? (
        isDemoMode() ? <View className='tip'>
          <Text className='state-card-title' style={{ marginBottom: rpx(8) }}>演示版可直接手写添加菜谱</Text>
          <Text className='mini'>当前演示环境暂不支持拍照或语音自动整理菜谱，切回「直接手写」就能把新菜收进图鉴。</Text>
          <Button className='cta' onClick={() => switchImportMode('manual')}>去手写菜谱 →</Button>
        </View> : <View>
          <Text className='field-label'>菜名</Text>
          <Input className='field' placeholder='例如：番茄炒蛋' value={aiTitle} onInput={e => setAiTitle(e.detail.value)} />
          <Text className='field-label'>说说怎么做的</Text>
          <Textarea className='field area' placeholder='用了什么食材、怎么做、有什么火候小窍门…' value={aiText} onInput={e => setAiText(e.detail.value)} />
          <Button className='upload' onClick={chooseCover}><Icon name='camera' size={18} /> {aiPreview ? '已选成品照 · 换一张' : '上传一张成品照（选填）'}</Button>
          {aiPreview ? <Image className='upload-preview' src={aiPreview} mode='aspectFill' /> : null}
          <Button className='cta ghost' style={recording ? { background: '#c9564a', color: '#fff' } : {}} onClick={toggleRecord}>
            {recording ? '说完点这里结束' : '语音说说做法'}
          </Button>
          <Text className='helper'>只按你的描述来整理，不确定用量的地方会留给你核对。</Text>
        </View>
      ) : <View>
        <Text className='field-label'>菜名 *</Text>
        <Input className='field' placeholder='例如：番茄炒蛋' value={mTitle} onInput={e => setMTitle(e.detail.value)} />
        <View className='form-pair'>
          <View>
            <Text className='field-label'>这份菜谱做几人份 *</Text>
            <Input className='field' type='number' placeholder='2' value={mServings} onInput={e => setMServings(e.detail.value)} />
          </View>
          <View>
            <Text className='field-label'>大约做几分钟</Text>
            <Input className='field' type='number' placeholder='15' value={mMinutes} onInput={e => setMMinutes(e.detail.value)} />
          </View>
        </View>
        <Text className='field-label'>菜品分类</Text>
        <View className='chips'>{CATS.slice(1).map(c => <Text key={c} className={`chip ${mCategory === c ? 'on' : ''}`} onClick={() => setMCategory(c)}>{c}</Text>)}</View>
        <Text className='field-label'>需要哪些食材 *（每行一种，冒号或空格隔开）</Text>
        <Textarea className='field area' placeholder={'番茄：2个\n鸡蛋 3个\n盐：适量'} value={mIng} onInput={e => setMIng(e.detail.value)} />
        <Text className='helper'>已填 {parsedIngPreviewCount} 样食材；不清楚用量的写「适量」。</Text>
        <Text className='field-label'>做法步骤（每行一步）</Text>
        <Textarea className='field area' placeholder={'番茄切块，鸡蛋打散\n热锅炒匀出锅'} value={mSteps} onInput={e => setMSteps(e.detail.value)} />
        <Text className='field-label'>小贴士或心得（选填）</Text>
        <Textarea className='field area' placeholder='火候、口感或者家人喜欢怎么吃…' value={mDesc} onInput={e => setMDesc(e.detail.value)} />
        <Button className='upload' onClick={chooseCover}><Icon name='camera' size={18} /> {aiPreview ? '已选成品照 · 换一张' : '上传一张成品照（选填）'}</Button>
        {!aiPreview && <Text className='helper'>没有照片也没关系，保存后会用暖色手绘图标展示。</Text>}
        {aiPreview ? <Image className='upload-preview' src={aiPreview} mode='aspectFill' /> : null}
        {editId && aiPreview && coverAction === 'keep' && <Button className='linkline' onClick={clearCover}>移掉现有成品照 →</Button>}
        {coverAction === 'clear' && <Text className='helper'>保存后会移掉原来的照片。</Text>}
        {editId && <Button className='cta danger' onClick={deleteCurrentRecipe} loading={busy}>删掉这道菜谱</Button>}
      </View>}
    </Sheet>

    <WeeklyPlanSheet open={sheet === 'weekly'} weekStart={weekStart} plan={week.data} loading={week.loading}
      error={week.error} busy={weeklyBusy} isOwner={isOwner} recipes={recipes} memoryLoading={memory.loading}
      setup={isOwner && memory.data && needsMemorySetup(memory.data) ? (
        <MemorySetupForm key={familySpaceId} memory={memory.data} busy={weeklyBusy || memory.loading} onSave={setupMemory} />
      ) : undefined}
      onClose={() => setSheet(null)} onLoad={week.reload} onGenerate={generateWeek}
      onChangeDay={editWeekDay} onConfirm={shopForWeekDay}
    />

    {/* ===== 弹层：掌勺者确认菜单 ===== */}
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

    {/* ===== 弹层：记一下这顿饭 ===== */}
    <Sheet
      open={sheet === 'log'}
      label='记一下这顿饭'
      subtitle='勾出实际做过的菜，留句心得以后好参考'
      onClose={() => setSheet(null)}
      footer={<Button className='cta' onClick={saveLog} loading={busy}>保存这顿记录</Button>}
    >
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
              <Text className='row-sub'>这次做了 {i.plannedServings || plan.servings} 人份</Text>
            </View>
          </View>
        })}
      </View>
      <View className='star-row'>
        <Text className='mini' style={{ marginRight: rpx(16) }}>好吃吗？（选填）</Text>
        {[1, 2, 3, 4, 5].map(n => <Text key={n} className={`star ${logRating >= n ? 'on' : ''}`} onClick={() => setLogRating(v => v === n ? 0 : n)}>★</Text>)}
      </View>
      {!!logDishIds.length && <View>
        <Text className='mini'>哪些还有剩？（选填）</Text>
        <View className='chips'>
          {plan?.items.filter(item => logDishIds.includes(item.recipeId)).map(item =>
            <Text key={item.recipeId} className={`chip${logLeftovers.includes(item.recipeId) ? ' on' : ''}`}
              onClick={() => setLogLeftovers(ids => ids.includes(item.recipeId) ? ids.filter(id => id !== item.recipeId) : [...ids, item.recipeId])}>
              {item.recipeTitle}
            </Text>)}
        </View>
      </View>}
      <Textarea className='field area' placeholder='火候怎么样、咸淡合适吗、家里人喜不喜欢……' value={logNotes} onInput={e => setLogNotes(e.detail.value)} />
    </Sheet>

    {loading && <TopToast message='正在打开家庭图鉴…' />}
  </View>
}
