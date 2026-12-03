import { useState } from 'react'
import { View, Text, Textarea, Input, Button, ScrollView } from '@tarojs/components'
import type { Recipe, MealRequest } from '@cooking-atlas/shared'
import { dishRole } from '@cooking-atlas/meal-engine'
import type { AgentRunResult } from '../services/agent'
import {
  AI_QUICK_CHIPS,
  displayDishReason,
  friendlyTraceLabel,
  matchRecipeFridgeItems,
} from '../services/mealUi'
import type { ExcludedRecipeInfo, FriendlyAgentErrorInfo, QuickChip } from '../services/mealUi'
import { Cover } from './Cover'
import Icon from './Icon'

const ROLE_LABEL: Record<string, string> = { main: '荤菜', veg: '素菜', soup: '汤羹', staple: '主食' }
const CATS = ['全部', '荤菜', '素菜', '汤羹', '主食', '家常菜', '甜品']

export default function MenuTab({
  isOwner,
  menuMode,
  onChangeMode,
  meal,
  onChangeMeal,
  people,
  onBumpPeople,
  stapleLabel,
  onOpenStaple,
  recipes,
  chosenRecipes,
  chosenComposition,
  wishIds,
  manualPicks,
  pendingRequests,
  fridgeItems,
  sampleCoverIds,
  agentText,
  appliedSummaryText,
  waitingSummaryText = '',
  selectedStapleId = null,
  noStaple = false,
  onChangeAgentText,
  onSelectQuickChip,
  agentBusy,
  onCancelAgent,
  onRunAgent,
  agentRun,
  agentErrorInfo,
  menuSource,
  editingPrompt,
  onStartEditPrompt,
  onEditPromptFromError,
  onDiscardEdit,
  onReturnToLastMenu,
  onFallbackLocal,
  onApplyClarification,
  constraintSummary,
  excludedRecipes,
  reasonMap,
  getRecipeViolation,
  onSwapDish,
  onReroll,
  onRecommend,
  onToggleManualDish,
  onOpenDetail,
  onOpenBrowsePick,
  onOpenBrowseWish,
  orderNote,
  onChangeOrderNote,
  onConfirmOpen,
  onSubmitOrder,
  busy,
  restrictionText,
  justSwappedId = '',
  onShowToast,
}: {
  isOwner: boolean
  menuMode: 'ai' | 'manual'
  onChangeMode: (m: 'ai' | 'manual') => void
  meal: 'lunch' | 'dinner'
  onChangeMeal: (m: 'lunch' | 'dinner') => void
  people: number
  onBumpPeople: (delta: number) => void
  stapleLabel: string
  onOpenStaple: () => void
  recipes: Recipe[]
  chosenRecipes: Recipe[]
  chosenComposition: string
  wishIds: string[]
  manualPicks: string[]
  pendingRequests: MealRequest[]
  fridgeItems: string[]
  sampleCoverIds: string[]
  agentText: string
  appliedSummaryText: string
  waitingSummaryText?: string
  selectedStapleId?: string | null
  noStaple?: boolean
  onChangeAgentText: (v: string) => void
  onSelectQuickChip: (chip: QuickChip) => void
  agentBusy: boolean
  onCancelAgent: () => void
  onRunAgent: (overrideText?: string) => void
  agentRun: AgentRunResult | null
  agentErrorInfo: FriendlyAgentErrorInfo | null
  menuSource: 'none' | 'agent' | 'local' | 'manual'
  editingPrompt: boolean
  onStartEditPrompt: () => void
  onEditPromptFromError: () => void
  onDiscardEdit: () => void
  onReturnToLastMenu: () => void
  onFallbackLocal: () => void
  onApplyClarification: (suggestion: string) => void
  constraintSummary: string
  excludedRecipes: ExcludedRecipeInfo[]
  reasonMap: Record<string, string>
  getRecipeViolation: (recipeId: string) => string | undefined
  onSwapDish: (recipeId: string) => void
  onReroll: () => void
  onRecommend: () => void
  onToggleManualDish: (recipe: Recipe) => void
  onOpenDetail: (recipe: Recipe) => void
  onOpenBrowsePick: () => void
  onOpenBrowseWish: () => void
  orderNote: string
  onChangeOrderNote: (v: string) => void
  onConfirmOpen: () => void
  onSubmitOrder: () => void
  busy: boolean
  restrictionText: string
  justSwappedId?: string
  onShowToast: (msg: string) => void
}) {
  const [manualCat, setManualCat] = useState('全部')
  const [showExcluded, setShowExcluded] = useState(false)
  const [showProcess, setShowProcess] = useState(false)

  const mealLabel = meal === 'dinner' ? '晚餐' : '午餐'
  const hasPreviousMenu = (menuSource === 'agent' || menuSource === 'local') && chosenRecipes.length > 0
  const showResultState = menuMode === 'ai' && !agentBusy && !agentErrorInfo && hasPreviousMenu && !editingPrompt
  const showErrorState = menuMode === 'ai' && !agentBusy && !!agentErrorInfo
  const showInitialState = menuMode === 'ai' && !agentBusy && !showErrorState && !showResultState

  const wishTitles = wishIds
    .map(id => recipes.find(r => r.id === id)?.title)
    .filter(Boolean) as string[]
  const wishNote = pendingRequests.find(q => q.note?.trim())?.note?.trim()

  const manualList = recipes.filter(r => manualCat === '全部' || r.category === manualCat)
  const chosenIds = new Set(chosenRecipes.map(r => r.id))
  const menuBusy = busy || agentBusy

  const showActionBar = !agentBusy && (menuMode === 'manual' || showResultState)

  const subtitleText = (() => {
    if (menuMode === 'manual') {
      return isOwner ? `从家里菜谱里直接勾出${mealLabel}想做的菜` : '挑几道今天想吃的，写句备注发给掌勺者'
    }
    if (agentBusy) return '正在翻看家里的菜谱和忌口'
    if (showErrorState) return agentErrorInfo?.isClarification ? '为了家人饮食安全，先确认需要避开的食材' : '可以先改改描述，或按现有菜谱搭配'
    if (showResultState) {
      return isOwner ? '先看看这桌合适吗，确认后就能生成买菜清单' : '先看看这桌喜欢吗，确认后发给掌勺者'
    }
    return isOwner ? '说说人数、口味或冰箱里有什么，我来配一桌' : '说说你想吃什么，搭好了再告诉掌勺者'
  })()

  const renderConstraintBar = () => (
    <View className='compact-bar'>
      <View className='compact-seg' onClick={() => onChangeMeal(meal === 'dinner' ? 'lunch' : 'dinner')}>
        <Text className='compact-k'>餐次</Text>
        <Text className='compact-v'>{mealLabel} ▾</Text>
      </View>
      <View className='compact-people'>
        <View className='pbtn' onClick={() => onBumpPeople(-1)}><Text>−</Text></View>
        <Text className='people-num'>{people}人</Text>
        <View className='pbtn' onClick={() => onBumpPeople(1)}><Text>＋</Text></View>
      </View>
      <View className='compact-seg' onClick={onOpenStaple}>
        <Text className='compact-k'>主食</Text>
        <Text className='compact-v'>{stapleLabel} ›</Text>
      </View>
    </View>
  )

  const renderMemberNote = () => (
    <View className='member-note-box'>
      <Input
        className='field'
        placeholder='想对掌勺的人说点什么…'
        value={orderNote}
        onInput={e => onChangeOrderNote(e.detail.value)}
      />
      <Text className='helper'>点菜还不是最终菜单，掌勺者确认后才会生成买菜清单。</Text>
    </View>
  )

  return <View className='menu-page'>
    {/* 顶部标题 + 双模式分段控制器 */}
    <View className='menu-header'>
      <Text className='h2 menu-title'>{isOwner ? (meal === 'dinner' ? '今晚吃什么' : '午餐吃什么') : '我来点菜'}</Text>
      <View className='mode-switch'>
        <View className={`mode-btn ${menuMode === 'ai' ? 'on' : ''}`} onClick={() => onChangeMode('ai')}>
          <Icon name='spark' size={14} />
          <Text>帮我搭配</Text>
        </View>
        <View className={`mode-btn ${menuMode === 'manual' ? 'on' : ''}`} onClick={() => onChangeMode('manual')}>
          <Text>自己选菜</Text>
        </View>
      </View>
    </View>
    <Text className='subtitle'>{subtitleText}</Text>

    {/* ===== 模式 1：帮我搭配 ===== */}
    {menuMode === 'ai' && <View className='menu-ai-wrap'>
      {/* 状态 A：初始态 / 修改想法态 */}
      {showInitialState && <View className='soft-enter'>
        <View className='agent-panel'>
          <View className='agent-input-wrap'>
            <Textarea
              className='field area agent-input'
              placeholder='例如：今晚 4 个人，清淡一点，孩子不能吃辣也不能碰花生，冰箱里有番茄和鸡蛋…'
              value={agentText}
              maxlength={200}
              onInput={e => onChangeAgentText(e.detail.value)}
            />
            {!!agentText && (
              <View className='clear-input-btn' onClick={() => onChangeAgentText('')}>
                <Icon name='close' size={14} />
              </View>
            )}
          </View>
          <Text className='chip-label'>试试这样说：</Text>
          <ScrollView className='chip-scroll' scrollX>
            <View className='chip-scroll-inner'>
              {AI_QUICK_CHIPS.map(chip => (
                <View key={chip.label} className='quick-chip' onClick={() => onSelectQuickChip(chip)}>
                  <Text>{chip.label}</Text>
                </View>
              ))}
            </View>
          </ScrollView>
          {!!restrictionText && (
            <Text className='agent-family-guard'>已自动记着家庭忌口：{restrictionText}</Text>
          )}
        </View>

        {renderConstraintBar()}

        <Button className={`cta green ${menuBusy ? 'is-disabled' : ''}`} onClick={() => onRunAgent()} loading={agentBusy} {...(menuBusy ? { disabled: true } : {})}>
          {editingPrompt && hasPreviousMenu
            ? '按新想法重新推荐 →'
            : isOwner ? '帮我推荐一桌 →' : '帮我挑几道菜 →'}
        </Button>

        {editingPrompt && hasPreviousMenu && (
          <View className='back-result-row'>
            <Text className='textbtn' onClick={onDiscardEdit}>放弃修改，继续用上次推荐 ›</Text>
          </View>
        )}

        {/* 家人想吃：仅存在时展示，为空时整行折叠 */}
        {pendingRequests.length > 0 && (
          <View className='wish-banner'>
            <View className='wish-banner-head'>
              <Text className='wish-banner-title'>家人想吃（{wishIds.length || pendingRequests.length} 道）</Text>
              <Text className='textbtn' onClick={onOpenBrowseWish}>去看看 ›</Text>
            </View>
            <Text className='wish-banner-sub'>
              想吃：{wishTitles.slice(0, 4).join('、') || '还没写菜名'}{wishNote ? ` · “${wishNote}”` : ''}
            </Text>
          </View>
        )}
      </View>}

      {/* 状态 B：等待态（诚实提示 + 停止等待 + 骨架屏，无模拟假勾选） */}
      {agentBusy && <View className='soft-enter'>
        <View className='summary-bar'>
          <Text className='summary-text'>{waitingSummaryText || `${people}人${mealLabel}`}</Text>
        </View>
        <View className='trace-card'>
          <View className='trace-head'>
            <View className='trace-title-row'>
              <View className='loading-pulse' />
              <Text className='trace-title'>正在帮你搭配{mealLabel}菜单…</Text>
            </View>
            <Text className='textbtn' onClick={onCancelAgent}>停止等待</Text>
          </View>
          <Text className='trace-desc'>
            参考家人的忌口{restrictionText ? `（${restrictionText}）` : ''}、现有 {recipes.length} 道菜谱与食材，通常需要十几秒。
          </Text>
        </View>
        <View className='skeleton-card'>
          {[1, 2, 3].map(n => (
            <View key={n} className='skeleton-row'>
              <View className='skeleton-thumb' />
              <View className='skeleton-lines'>
                <View className='skeleton-line short' />
                <View className='skeleton-line long' />
              </View>
            </View>
          ))}
        </View>
      </View>}

      {/* 状态 D：过敏原澄清与异常态 */}
      {showErrorState && agentErrorInfo && <View className='soft-enter'>
        <View className='summary-bar'>
          <Text className='summary-text'>
            {agentErrorInfo.isClarification
              ? `「${agentText.trim() || '这顿饭的想法'}」`
              : (waitingSummaryText || agentText.trim() || `${people}人${mealLabel}`)}
          </Text>
          <Text className='textbtn' onClick={onEditPromptFromError}>改改我的想法</Text>
        </View>
        {agentErrorInfo.isClarification ? (
          <View className='clarify-card'>
            <Text className='state-card-title'>{agentErrorInfo.title}</Text>
            <Text className='state-card-body'>{agentErrorInfo.message}</Text>
            {agentErrorInfo.suggestions.length > 0 && (
              <View className='chips'>
                {agentErrorInfo.suggestions.map(s => (
                  <Text key={s} className='chip on' onClick={() => onApplyClarification(s)}>{s}</Text>
                ))}
              </View>
            )}
            <Button className='cta' onClick={onEditPromptFromError}>改改我的想法，写明具体食材</Button>
          </View>
        ) : (
          <View className='fallback-card'>
            <Text className='state-card-title'>{agentErrorInfo.title}</Text>
            <Text className='state-card-body'>{agentErrorInfo.message}</Text>
            <View className='paired'>
              {agentErrorInfo.canFallbackLocal && (
                <Button className='cta green' onClick={onFallbackLocal}>按现有菜谱搭配</Button>
              )}
              <Button className='cta ghost' onClick={() => onRunAgent()}>再试一次</Button>
            </View>
            {agentErrorInfo.canFallbackLocal && (
              <Text className='helper'>「按现有菜谱搭配」会按人数、忌口、时长和主食设置做基础推荐，不会理解复杂描述。</Text>
            )}
            {hasPreviousMenu && (
              <View className='back-result-row'>
                <Text className='textbtn' onClick={onReturnToLastMenu}>先看之前推荐的那一桌 ›</Text>
              </View>
            )}
          </View>
        )}
      </View>}

      {/* 状态 C：去冗余融合结果态 */}
      {showResultState && <View className='soft-enter'>
        <View className='summary-bar'>
          <Text className='summary-text'>{appliedSummaryText || `${people}人${mealLabel}`}</Text>
          <Text className='textbtn' onClick={onStartEditPrompt}>改改我的想法</Text>
        </View>

        <View className='safety-bar'>
          <Text className='safety-text'>
            ✓ {constraintSummary || '已按家庭忌口与菜谱搭配'}
            {menuSource === 'local' ? ' · 按现有菜谱搭配' : ''}
          </Text>
          {constraintSummary.includes('分钟') && (
            <View className='help-dot' onClick={() => onShowToast('按每道菜图鉴标注耗时筛选；整桌做完时间请按实际下厨节奏估算')}>
              <Icon name='help' size={15} />
            </View>
          )}
        </View>

        <View className='panel menu-result-panel'>
          <View className='panel-top'>
            <Text>推荐菜单 · {people}人{mealLabel}</Text>
            <Text className='textbtn' onClick={onReroll}>换一桌</Text>
          </View>
          {chosenRecipes.map(r => {
            const isWish = wishIds.includes(r.id)
            const isStaple = dishRole(r) === 'staple'
            const roleLabel = ROLE_LABEL[dishRole(r)] || r.category
            const fridgeHits = matchRecipeFridgeItems(r, fridgeItems)
            const reason = displayDishReason(reasonMap[r.id], {
              isWish,
              isCustomStaple: isStaple && selectedStapleId === r.id,
            })
            return <View key={r.id} className={`recipe-row${justSwappedId === r.id ? ' just-swapped' : ''}`}>
              <View className='thumb' onClick={() => onOpenDetail(r)}>
                <Cover url={r.coverUrl} sample={sampleCoverIds.includes(r.id)} size='sm' category={r.category} />
              </View>
              <View className='copy' onClick={() => onOpenDetail(r)}>
                <View className='row-title-line'>
                  <Text className='row-title'>{r.title}</Text>
                  <Text className='row-time'>{r.cookingMinutes ? `${r.cookingMinutes}分` : '—'}</Text>
                </View>
                <Text className='row-sub'>{reason ? `${roleLabel} · ${reason}` : roleLabel}</Text>
                {fridgeHits.length > 0 && (
                  <View className='fridge-pill'>
                    <Text>冰箱可能有：{fridgeHits.join('、')}</Text>
                  </View>
                )}
              </View>
              {isStaple ? (
                <View className='row-chip-btn' onClick={onOpenStaple}><Text>换主食</Text></View>
              ) : (
                <View className='row-chip-btn' onClick={() => onSwapDish(r.id)}><Text>换一道</Text></View>
              )}
            </View>
          })}
          <View className='menu-add-row' onClick={onOpenBrowsePick}>
            <Text className='textbtn'>＋ 从图鉴加一道</Text>
          </View>
        </View>

        {!isOwner && renderMemberNote()}

        {agentRun && (!!agentRun.model?.name || !!agentRun.trace?.length) && (
          <View className='process-card'>
            <View className='excluded-head' onClick={() => setShowProcess(v => !v)}>
              <View className='excluded-head-left'>
                <Icon name='spark' size={15} />
                <Text>查看推荐过程</Text>
              </View>
              <Text className='textbtn'>{showProcess ? '收起' : '展开'}</Text>
            </View>
            {showProcess && (
              <View className='process-body'>
                <Text className='process-meta'>
                  {agentRun.usedFallback
                    ? '按现有菜谱搭配规则生成'
                    : `由 ${agentRun.model.name} 搭配（调用 ${agentRun.model.calls} 次）`}
                </Text>
                {!!agentRun.reply && <Text className='process-reply'>{agentRun.reply}</Text>}
                {agentRun.trace?.length > 0 && (
                  <View className='process-steps'>
                    {agentRun.trace.map(step => (
                      <Text key={step.index} className='process-step'>
                        {step.index}. {friendlyTraceLabel(step)}
                      </Text>
                    ))}
                  </View>
                )}
              </View>
            )}
          </View>
        )}

        {excludedRecipes.length > 0 && (
          <View className='excluded-card'>
            <View className='excluded-head' onClick={() => setShowExcluded(v => !v)}>
              <View className='excluded-head-left'>
                <Icon name='info' size={16} />
                <Text>已帮你避开 {excludedRecipes.length} 道菜</Text>
              </View>
              <Text className='textbtn'>{showExcluded ? '收起' : '展开'}</Text>
            </View>
            {showExcluded && (
              <View className='excluded-list'>
                {excludedRecipes.map(item => (
                  <Text key={item.recipe.id} className='excluded-item'>
                    · {item.recipe.title}：{item.reason}
                  </Text>
                ))}
              </View>
            )}
          </View>
        )}
      </View>}
    </View>}

    {/* ===== 模式 2：自己选菜 ===== */}
    {menuMode === 'manual' && <View className='soft-enter'>
      {renderConstraintBar()}

      <Button className={`cta ghost ${menuBusy ? 'is-disabled' : ''}`} onClick={chosenRecipes.length ? onReroll : onRecommend} loading={busy} {...(menuBusy ? { disabled: true } : {})}>
        {chosenRecipes.length ? '换一桌搭配' : '帮我搭配几道菜'} <Icon name='shuffle' size={15} />
      </Button>

      {!isOwner && renderMemberNote()}

      <ScrollView className='chip-scroll' scrollX>
        <View className='chip-scroll-inner'>
          {CATS.map(c => (
            <Text key={c} className={`chip ${manualCat === c ? 'on' : ''}`} onClick={() => setManualCat(c)}>{c}</Text>
          ))}
        </View>
      </ScrollView>

      <View className='panel'>
        <View className='panel-top'>
          <Text>家里菜谱（{manualList.length} 道）</Text>
          <Text className='mini'>点一下加入或取消</Text>
        </View>
        {manualList.map(r => {
          const picked = chosenIds.has(r.id)
          const isWish = wishIds.includes(r.id)
          const isManual = manualPicks.includes(r.id)
          const violation = getRecipeViolation(r.id)
          return <View key={r.id} className={`recipe-row ${picked ? 'picked' : ''} ${violation ? 'muted-row' : ''}`}>
            <View className='thumb' onClick={() => onOpenDetail(r)}>
              <Cover url={r.coverUrl} sample={sampleCoverIds.includes(r.id)} size='sm' category={r.category} />
            </View>
            <View className='copy' onClick={() => onToggleManualDish(r)}>
              <View className='row-title-left'>
                <Text className='row-title'>{r.title}</Text>
                {violation && <Text className='conflict-tag'>不可选</Text>}
              </View>
              <Text className='row-sub'>
                {r.category} · {r.cookingMinutes || '—'} 分钟{isWish ? ' · 家人想吃' : isManual ? ' · 换桌时保留' : ''}
              </Text>
            </View>
            <View className={`pick-pill ${picked ? 'on' : ''}`} onClick={() => onToggleManualDish(r)}>
              <Text>{picked ? '✓ 已选' : '＋ 选'}</Text>
            </View>
          </View>
        })}
        {!manualList.length && <Text className='mini'>这个分类下还没有菜谱。</Text>}
      </View>
    </View>}

    {/* 吸底状态栏：掌勺者待确认菜单 / 家人已选想吃的菜 */}
    {showActionBar && (
      <View className='actionbar'>
        <View className='actionbar-info'>
          <Text className='actionbar-count'>
            {chosenRecipes.length
              ? (isOwner ? `待确认菜单 · ${chosenComposition}` : `已选 ${chosenComposition}`)
              : (isOwner ? '待确认菜单' : '还没选想吃的菜')}
          </Text>
          <Text className='actionbar-sub'>
            {chosenRecipes.length
              ? `${people}人${mealLabel}${noStaple ? ' · 不吃主食' : ''}`
              : (isOwner ? `先选几道${mealLabel}想做的菜` : '先挑几道想吃的菜')}
          </Text>
        </View>
        <Button
          className={`actionbar-cta ${(chosenRecipes.length === 0 || menuBusy) ? 'is-disabled' : ''}`}
          {...(chosenRecipes.length === 0 || menuBusy ? { disabled: true } : {})}
          loading={busy}
          onClick={isOwner ? onConfirmOpen : onSubmitOrder}
        >
          {isOwner ? '去确认菜单 →' : '告诉掌勺者 →'}
        </Button>
      </View>
    )}
  </View>
}
