import { useState } from 'react'
import { View, Text, Textarea, Input, Button, ScrollView } from '@tarojs/components'
import type { Recipe, MealRequest } from '@cooking-atlas/shared'
import { dishRole } from '@cooking-atlas/meal-engine'
import type { MealConstraints } from '@cooking-atlas/meal-engine'
import type { AgentRunResult } from '../services/agent'
import { AI_QUICK_CHIPS, matchRecipeFridgeItems } from '../services/mealUi'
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
  onChangeAgentText,
  onSelectQuickChip,
  agentBusy,
  agentStage,
  onCancelAgent,
  onRunAgent,
  agentRun,
  agentErrorInfo,
  editingPrompt,
  onSetEditingPrompt,
  onFallbackLocal,
  onApplyClarification,
  localResultActive,
  constraintSummary,
  excludedRecipes,
  reasonMap,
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
  onChangeAgentText: (v: string) => void
  onSelectQuickChip: (chip: QuickChip) => void
  agentBusy: boolean
  agentStage: number
  onCancelAgent: () => void
  onRunAgent: (overrideText?: string) => void
  agentRun: AgentRunResult | null
  agentErrorInfo: FriendlyAgentErrorInfo | null
  editingPrompt: boolean
  onSetEditingPrompt: (v: boolean) => void
  onFallbackLocal: () => void
  onApplyClarification: (suggestion: string) => void
  localResultActive: boolean
  constraintSummary: string
  excludedRecipes: ExcludedRecipeInfo[]
  reasonMap: Record<string, string>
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
  onShowToast: (msg: string) => void
}) {
  const [manualCat, setManualCat] = useState('全部')
  const [showExcluded, setShowExcluded] = useState(false)

  const mealLabel = meal === 'dinner' ? '晚餐' : '午餐'
  const hasAiOrLocalResult = (!!agentRun?.proposal || localResultActive) && chosenRecipes.length > 0
  const showResultState = menuMode === 'ai' && !agentBusy && !agentErrorInfo && hasAiOrLocalResult && !editingPrompt
  const showErrorState = menuMode === 'ai' && !agentBusy && !!agentErrorInfo
  const showInitialState = menuMode === 'ai' && !agentBusy && !showErrorState && !showResultState

  const wishTitles = pendingRequests
    .flatMap(q => q.recipeIds)
    .map(id => recipes.find(r => r.id === id)?.title)
    .filter(Boolean) as string[]
  const wishNote = pendingRequests.find(q => q.note?.trim())?.note?.trim()

  const manualList = recipes.filter(r => manualCat === '全部' || r.category === manualCat)
  const chosenIds = new Set(chosenRecipes.map(r => r.id))
  const menuBusy = busy || agentBusy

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

  return <View className='menu-page'>
    {/* 顶部标题 + 双模式分段控制器 */}
    <View className='menu-header'>
      <Text className='h2 menu-title'>{isOwner ? (meal === 'dinner' ? '今晚吃什么' : '午餐吃什么') : '我来点菜'}</Text>
      <View className='mode-switch'>
        <View className={`mode-btn ${menuMode === 'ai' ? 'on' : ''}`} onClick={() => onChangeMode('ai')}>
          <Icon name='spark' size={14} />
          <Text>AI配餐</Text>
        </View>
        <View className={`mode-btn ${menuMode === 'manual' ? 'on' : ''}`} onClick={() => onChangeMode('manual')}>
          <Text>自行点菜</Text>
        </View>
      </View>
    </View>
    <Text className='subtitle'>
      {isOwner ? '说出忌口与冰箱食材，或自行点选搭配' : '选好想吃的菜，提交给掌勺者统一安排'}
    </Text>

    {/* ===== 模式 1：AI 配餐 ===== */}
    {menuMode === 'ai' && <View className='menu-ai-wrap'>
      {/* 状态 A：初始态 / 修改需求态 */}
      {showInitialState && <View>
        <View className='agent-panel'>
          <Text className='agent-lead'>说出人数、口味、忌口或冰箱里的食材</Text>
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
        </View>

        {renderConstraintBar()}

        <Button className='cta green' onClick={() => onRunAgent()} loading={agentBusy} disabled={menuBusy}>
          让智能体配一桌 →
        </Button>

        {editingPrompt && chosenRecipes.length > 0 && (
          <View className='back-result-row'>
            <Text className='textbtn' onClick={() => onSetEditingPrompt(false)}>返回当前推荐菜单 ›</Text>
          </View>
        )}

        {/* 家人点菜愿望：仅存在时展示，为空时整行折叠 */}
        {pendingRequests.length > 0 && (
          <View className='wish-banner'>
            <View className='wish-banner-head'>
              <Text className='wish-banner-title'>家人点菜愿望（{pendingRequests.length}）</Text>
              <Text className='textbtn' onClick={onOpenBrowseWish}>去补充 ›</Text>
            </View>
            <Text className='wish-banner-sub'>
              想吃：{wishTitles.slice(0, 4).join('、') || '暂无菜名'}{wishNote ? ` · “${wishNote}”` : ''}
            </Text>
          </View>
        )}
      </View>}

      {/* 状态 B：配餐中（12 秒等待态：单行摘要 + 工具轨迹步进 + 骨架屏） */}
      {agentBusy && <View>
        <View className='summary-bar'>
          <Text className='summary-text'>「{agentText.trim() || '正在生成家庭菜单'}」</Text>
        </View>
        <View className='trace-card'>
          <View className='trace-head'>
            <Text className='trace-title'>正在为你配餐…</Text>
            <Text className='textbtn' onClick={onCancelAgent}>取消</Text>
          </View>
          <View className='trace-steps'>
            <View className={`trace-step ${agentStage >= 1 ? 'done' : 'active'}`}>
              <Text className='trace-dot'>{agentStage >= 1 ? '✓' : '◌'}</Text>
              <Text className='trace-step-text'>读取家庭档案（{restrictionText || '按家庭偏好'}）</Text>
            </View>
            <View className={`trace-step ${agentStage >= 2 ? (agentStage > 2 ? 'done' : 'active') : ''}`}>
              <Text className='trace-dot'>{agentStage > 2 ? '✓' : '◌'}</Text>
              <Text className='trace-step-text'>检索自家图鉴（共 {recipes.length} 道候选题）</Text>
            </View>
            <View className={`trace-step ${agentStage >= 3 ? 'active' : ''}`}>
              <Text className='trace-dot'>◌</Text>
              <Text className='trace-step-text'>本地配餐引擎核算荤素与时长…</Text>
            </View>
          </View>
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

      {/* 状态 D：服务异常与过敏原澄清态 */}
      {showErrorState && agentErrorInfo && <View>
        <View className='summary-bar'>
          <Text className='summary-text'>「{agentText.trim() || '家庭配餐请求'}」</Text>
          <Text className='textbtn' onClick={() => onSetEditingPrompt(true)}>修改需求</Text>
        </View>
        {agentErrorInfo.isClarification ? (
          <View className='clarify-card'>
            <Text className='state-card-title'>{agentErrorInfo.title}</Text>
            <Text className='state-card-body'>{agentErrorInfo.message}</Text>
            <View className='chips'>
              {agentErrorInfo.suggestions.map(s => (
                <Text key={s} className='chip on' onClick={() => onApplyClarification(s)}>{s}</Text>
              ))}
            </View>
            <Button className='cta ghost' onClick={onFallbackLocal}>直接用本地规则配一桌</Button>
          </View>
        ) : (
          <View className='fallback-card'>
            <Text className='state-card-title'>{agentErrorInfo.title}</Text>
            <Text className='state-card-body'>{agentErrorInfo.message}</Text>
            <View className='paired'>
              <Button className='cta green' onClick={onFallbackLocal}>用本地引擎配一桌</Button>
              <Button className='cta ghost' onClick={() => onRunAgent()}>重试智能体</Button>
            </View>
          </View>
        )}
      </View>}

      {/* 状态 C：去冗余融合结果态 */}
      {showResultState && <View>
        <View className='summary-bar'>
          <Text className='summary-text'>「{agentText.trim() || `${people}人${mealLabel}`}」</Text>
          <Text className='textbtn' onClick={() => onSetEditingPrompt(true)}>修改需求</Text>
        </View>

        <View className='safety-bar'>
          <Text className='safety-text'>
            ✓ {constraintSummary || '已按家庭口味搭配'}
            {agentRun ? ` · ${agentRun.model.name} ${agentRun.model.calls}步` : ' · 本地引擎配餐'}
          </Text>
          {constraintSummary.includes('分钟') && (
            <View className='help-dot' onClick={() => onShowToast('时间条件按单道菜图鉴标注耗时筛选')}>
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
            const fridgeHits = matchRecipeFridgeItems(r, fridgeItems)
            const reason = reasonMap[r.id] || (isWish ? '家人想吃 · 已保留' : isStaple ? '配餐主食 · 自动搭配' : `${ROLE_LABEL[dishRole(r)] || r.category} · 均衡搭配`)
            return <View key={r.id} className='recipe-row'>
              <View className='thumb' onClick={() => onOpenDetail(r)}>
                <Cover url={r.coverUrl} sample={sampleCoverIds.includes(r.id)} size='sm' category={r.category} />
              </View>
              <View className='copy' onClick={() => onOpenDetail(r)}>
                <View className='row-title-line'>
                  <Text className='row-title'>{r.title}</Text>
                  <Text className='row-time'>{r.cookingMinutes ? `${r.cookingMinutes}分` : '—'}</Text>
                </View>
                <Text className='row-sub'>{ROLE_LABEL[dishRole(r)] || r.category} · {reason}</Text>
                {fridgeHits.length > 0 && (
                  <View className='fridge-pill'>
                    <Text>冰箱已有：{fridgeHits.join('、')}</Text>
                  </View>
                )}
              </View>
              {isStaple ? (
                <View className='row-chip-btn' onClick={onOpenStaple}><Text>改</Text></View>
              ) : (
                <View className='row-chip-btn' onClick={() => onSwapDish(r.id)}><Text>换</Text></View>
              )}
            </View>
          })}
          <View className='menu-add-row' onClick={onOpenBrowsePick}>
            <Text className='textbtn'>＋ 从图鉴加一道</Text>
          </View>
        </View>

        {excludedRecipes.length > 0 && (
          <View className='excluded-card'>
            <View className='excluded-head' onClick={() => setShowExcluded(v => !v)}>
              <View className='excluded-head-left'>
                <Icon name='info' size={16} />
                <Text>已按条件自动避开 {excludedRecipes.length} 道菜</Text>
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

    {/* ===== 模式 2：自行点菜 ===== */}
    {menuMode === 'manual' && <View>
      {renderConstraintBar()}

      <Button className='cta ghost' onClick={chosenRecipes.length ? onReroll : onRecommend} loading={busy} disabled={menuBusy}>
        {chosenRecipes.length ? '换一组推荐' : '本地随机凑一桌'} <Icon name='shuffle' size={15} />
      </Button>

      <ScrollView className='chip-scroll' scrollX>
        <View className='chip-scroll-inner'>
          {CATS.map(c => (
            <Text key={c} className={`chip ${manualCat === c ? 'on' : ''}`} onClick={() => setManualCat(c)}>{c}</Text>
          ))}
        </View>
      </ScrollView>

      <View className='panel'>
        <View className='panel-top'>
          <Text>自家菜谱（{manualList.length} 道）</Text>
          <Text className='mini'>点击整行加入或移出</Text>
        </View>
        {manualList.map(r => {
          const picked = chosenIds.has(r.id)
          const isWish = wishIds.includes(r.id)
          const isManual = manualPicks.includes(r.id)
          return <View key={r.id} className={`recipe-row ${picked ? 'picked' : ''}`}>
            <View className='thumb' onClick={() => onOpenDetail(r)}>
              <Cover url={r.coverUrl} sample={sampleCoverIds.includes(r.id)} size='sm' category={r.category} />
            </View>
            <View className='copy' onClick={() => onToggleManualDish(r)}>
              <Text className='row-title'>{r.title}</Text>
              <Text className='row-sub'>
                {r.category} · {r.cookingMinutes || '—'} 分钟{isWish ? ' · 家人点菜' : isManual ? ' · 已锁定' : ''}
              </Text>
            </View>
            <View className={`pick-pill ${picked ? 'on' : ''}`} onClick={() => onToggleManualDish(r)}>
              <Text>{picked ? '✓ 已选' : '＋ 选'}</Text>
            </View>
          </View>
        })}
        {!manualList.length && <Text className='mini'>该分类下暂无菜谱。</Text>}
      </View>
    </View>}

    {/* 家庭成员点菜备注 */}
    {!isOwner && (
      <View className='member-note-box'>
        <Input
          className='field'
          placeholder='给掌勺者的备注：少辣、想喝汤…'
          value={orderNote}
          onInput={e => onChangeOrderNote(e.detail.value)}
        />
        <Text className='helper'>点菜还不是最终菜单，掌勺者确认后再生成采购清单。</Text>
      </View>
    )}

    {/* 吸底待确认栏：0 道菜时置灰禁用，始终在拇指热区 */}
    {!agentBusy && (
      <View className='actionbar'>
        <View className='actionbar-info'>
          <Text className='actionbar-count'>待确认菜单：{chosenRecipes.length} 道菜</Text>
          <Text className='actionbar-sub'>
            {chosenRecipes.length ? `${chosenComposition} · ${people}人份` : '先选几道喜欢的菜'}
          </Text>
        </View>
        <Button
          className='actionbar-cta'
          disabled={chosenRecipes.length === 0 || menuBusy}
          loading={busy}
          onClick={isOwner ? onConfirmOpen : onSubmitOrder}
        >
          {isOwner ? '确认菜单 →' : '提交点菜 →'}
        </Button>
      </View>
    )}
  </View>
}
