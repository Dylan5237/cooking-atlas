import {useState} from 'react'
import {Button, Input, Text, View} from '@tarojs/components'
import {memoryFactKey} from '@cooking-atlas/family-memory'
import type {FamilyFactInput, PendingConfirmation} from '@cooking-atlas/family-memory'
import type {Recipe} from '@cooking-atlas/shared'
import type {MemorySetup, MemoryView} from '../services/weekly'
import {softLabel, suggestionFact, weekdayMinutes} from '../services/weeklyUi'

export function needsMemorySetup(memory: MemoryView) {
  return !memory.brief.rhythm.defaultServings || !memory.brief.rhythm.notes.some(note => note.includes('工作日'))
}

export function MemorySetupForm({memory, busy, onSave}: {memory: MemoryView; busy: boolean; onSave: (setup: MemorySetup) => void}) {
  const [servings, setServings] = useState(String(memory.brief.rhythm.defaultServings ?? 2))
  const [maxMinutes, setMaxMinutes] = useState(String(weekdayMinutes(memory.brief)))
  const [memberName, setMemberName] = useState('')
  const [ingredient, setIngredient] = useState('')
  const valid = /^\d+$/.test(servings) && Number(servings) >= 1 && Number(servings) <= 20 &&
    /^\d+$/.test(maxMinutes) && Number(maxMinutes) >= 1 && Number(maxMinutes) <= 240 &&
    (!memberName.trim() || !!ingredient.trim())
  return <View className='memory-group'>
    <Text className='mini'>可以先按默认值排饭桌，也可以在这里记下平时的安排。</Text>
    <Text className='field-label'>平时几个人吃？</Text>
    <Input className='field' type='number' value={servings} onInput={e => setServings(e.detail.value)} />
    <Text className='field-label'>谁不能吃什么？（可跳过）</Text>
    <View className='form-pair'>
      <Input className='field' placeholder='家人名字，留空表示全家' maxlength={30} value={memberName} onInput={e => setMemberName(e.detail.value)} />
      <Input className='field' placeholder='需要避开的食材' maxlength={50} value={ingredient} onInput={e => setIngredient(e.detail.value)} />
    </View>
    <Text className='field-label'>工作日每道菜最多做几分钟？</Text>
    <Input className='field' type='number' value={maxMinutes} onInput={e => setMaxMinutes(e.detail.value)} />
    <Button className='cta' disabled={busy || !valid} onClick={() => onSave({
      servings: Number(servings), maxMinutes: Number(maxMinutes), memberName, ingredient,
    })}>记下来</Button>
  </View>
}

export default function MemoryCard({memory, loading, error, busy, isOwner, recipes, onReload, onSuggest, onRemove, onSetup}: {
  memory: MemoryView | null; loading: boolean; error?: string; busy: boolean; isOwner: boolean; recipes: Recipe[]
  onReload: () => void; onSuggest: (pending: PendingConfirmation, confirm: boolean) => void
  onRemove: (fact: FamilyFactInput) => void; onSetup: (setup: MemorySetup) => void
}) {
  const brief = memory?.brief
  const findFact = (subject: FamilyFactInput['subject'], predicate: FamilyFactInput['predicate'], object: string) => {
    if (!memory || !brief) return undefined
    const key = memoryFactKey({spaceId: brief.spaceId, subject, predicate, object})
    return memory.facts.find(fact => fact.id && fact.confirmedByUser && fact.status !== 'retracted' && memoryFactKey(fact) === key)
  }
  const displayName = (subject: string) => subject === 'family' ? '家里' : subject.slice('member:'.length)
  const inactive = busy || loading
  return <View className='panel memory-card'>
    <View className='panel-top'><Text>家里记得</Text></View>
    {loading && <Text className='mini'>正在读取家庭记忆…</Text>}
    {error && <View className='tip'><Text>{error}</Text>
      <Button className='week-control' disabled={inactive} onClick={onReload}>重新读取</Button>
    </View>}
    {brief && memory && <>
      {!brief.hardConstraints.length && !brief.softPreferences.length && !brief.recent.cooked.length && !memory.pending.length &&
        <Text className='mini'>还没记过家里爱吃什么、需要避开什么。</Text>}
      {!!brief.hardConstraints.length && <View className='memory-group'>
        <Text className='memory-heading'>已确认的忌口和过敏</Text>
        {brief.hardConstraints.map(item => {
          const fact = findFact(item.subject, item.predicate, item.ingredient)
          return <View className='week-dish' key={`${item.subject}/${item.ingredient}`}>
            <Text>{item.memberName ?? '全家'}{item.predicate === 'allergy' ? `对${item.ingredient}过敏` : `不吃${item.ingredient}`}</Text>
            {isOwner && fact && fact.source !== 'profile' && <Button className='week-control' disabled={inactive} onClick={() => onRemove(fact)}>移除</Button>}
          </View>
        })}
      </View>}
      {!!brief.softPreferences.length && <View className='memory-group'>
        <Text className='memory-heading'>口味偏好</Text>
        {brief.softPreferences.map(item => {
          const fact = findFact(item.subject, item.predicate, item.object)
          return <View className='week-dish' key={`${item.subject}/${item.object}/${item.predicate}`}>
            <Text>{displayName(item.subject)}{item.predicate === 'likes' ? '喜欢' : '不太喜欢'}{softLabel(item.object, id => recipes.find(recipe => recipe.id === id)?.title)}</Text>
            {isOwner && fact && <Button className='week-control' disabled={inactive} onClick={() => onRemove(fact)}>移除</Button>}
          </View>
        })}
      </View>}
      {!!memory.pending.length && <View className='memory-group'>
        <Text className='memory-heading'>待确认建议</Text>
        <Text className='mini'>这只是推测，确认后才会影响推荐。</Text>
        {memory.pending.map(item => <View className='memory-suggestion' key={memoryFactKey(suggestionFact(brief.spaceId, item))}>
          <Text>{item.memberName ?? '全家'}可能需要避开{item.ingredient}</Text>
          {isOwner && <View className='week-actions'>
            <Button className='week-control' disabled={inactive} onClick={() => onSuggest(item, false)}>在此设备移除</Button>
            <Button className='week-control primary' disabled={inactive} onClick={() => onSuggest(item, true)}>
              {item.restrictionType === 'allergy' ? '确认过敏' : '确认忌口'}
            </Button>
          </View>}
        </View>)}
      </View>}
      {!!brief.recent.cooked.length && <View className='memory-group'>
        <Text className='memory-heading'>最近做过</Text>
        <Text className='mini'>{brief.recent.cooked.slice(0, 6).map(item =>
          item.title ?? recipes.find(recipe => recipe.id === item.recipeId)?.title ?? '已移除的菜谱').join('、')}</Text>
      </View>}
      {needsMemorySetup(memory) && isOwner && <MemorySetupForm key={brief.spaceId} memory={memory} busy={inactive} onSave={onSetup} />}
    </>}
  </View>
}
