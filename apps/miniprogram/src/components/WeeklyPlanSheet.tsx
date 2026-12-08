import {useState} from 'react'
import type {ReactNode} from 'react'
import {Button, Input, Picker, Text, View} from '@tarojs/components'
import {formatShoppingQuantity} from '@cooking-atlas/shopping-engine'
import type {Recipe} from '@cooking-atlas/shared'
import type {DayChange} from '../services/weekly'
import {displayShoppingHint, parsePresentMembers, weekCells} from '../services/weeklyUi'
import type {TableDay, TableWeek} from '../services/weeklyUi'
import Sheet from './Sheet'

function DayEditor({day, recipes, busy, onSave, onCancel}: {
  day: TableDay; recipes: Recipe[]; busy: boolean; onSave: (change: DayChange) => Promise<boolean>; onCancel: () => void
}) {
  const [people, setPeople] = useState(String(day.servings))
  const [minutes, setMinutes] = useState(String(day.maxMinutes ?? 30))
  const [attendance, setAttendance] = useState(day.presentMemberNames?.join('、') ?? '')
  const [mealType, setMealType] = useState(day.mealType)
  const [recipeId, setRecipeId] = useState<string>()
  const presentMemberNames = parsePresentMembers(attendance)
  const valid = /^\d+$/.test(people) && Number(people) >= 1 && Number(people) <= 20 &&
    /^\d+$/.test(minutes) && Number(minutes) >= 1 && Number(minutes) <= 240 &&
    (presentMemberNames?.length ?? 0) <= 20
  return <View className='week-editor'>
    <View className='form-pair'>
      <View>
        <Text className='field-label'>人数（1–20）</Text>
        <Input className='field' type='number' value={people} onInput={e => setPeople(e.detail.value)} />
      </View>
      <View>
        <Text className='field-label'>每道菜最多几分钟（1–240）</Text>
        <Input className='field' type='number' value={minutes} onInput={e => setMinutes(e.detail.value)} />
      </View>
    </View>
    <Text className='field-label'>这天谁在家吃？（留空表示全家）</Text>
    <Input className='field' value={attendance} placeholder='例如：小满、妈妈' disabled={busy} maxlength={-1}
      onInput={e => setAttendance(e.detail.value)} />
    {(presentMemberNames?.length ?? 0) > 20 && <Text className='mini'>最多填写 20 位家人。</Text>}
    <View className='week-actions'>
      <Button className='week-control' disabled={busy} onClick={() => setMealType(mealType === 'dinner' ? 'lunch' : 'dinner')}>
        {mealType === 'dinner' ? '晚餐' : '午餐'} ▾
      </Button>
      <Picker mode='selector' range={['自动搭配', ...recipes.map(recipe => recipe.title)]} disabled={busy}
        onChange={e => setRecipeId(recipes[Number(e.detail.value) - 1]?.id ?? '')}>
        <View className='week-control'>{recipes.find(recipe => recipe.id === recipeId)?.title ?? '点一道菜（选填）'} ▾</View>
      </Picker>
    </View>
    <View className='week-actions'>
      <Button className='week-control' disabled={busy} onClick={onCancel}>取消</Button>
      <Button className='week-control primary' disabled={!valid || busy} onClick={async () => {
        if (await onSave({servings: Number(people), maxMinutes: Number(minutes), mealType, presentMemberNames,
          ...(recipeId !== undefined && {requestedRecipeIds: recipeId ? [recipeId] : []})})) onCancel()
      }}>保存并重排</Button>
    </View>
  </View>
}

export default function WeeklyPlanSheet({open, weekStart, plan, loading, error, busy, isOwner, memoryLoading, setup,
  recipes, onClose, onLoad, onGenerate, onChangeDay, onConfirm}: {
  open: boolean; weekStart: string; plan: TableWeek | null; loading: boolean; error?: string; busy: boolean; isOwner: boolean
  memoryLoading: boolean; setup?: ReactNode
  recipes: Recipe[]; onClose: () => void; onLoad: () => void; onGenerate: () => void
  onChangeDay: (date: string, change?: DayChange) => Promise<boolean>; onConfirm: (date: string) => void
}) {
  const [editing, setEditing] = useState('')
  const [preview, setPreview] = useState(false)
  const days = weekCells(weekStart, plan?.days)
  const inactive = busy || loading
  return <Sheet open={open} label='本周安排' subtitle={`${days[0].dateLabel} – ${days[6].dateLabel}`}
    onClose={() => { if (!busy) { setEditing(''); setPreview(false); onClose() } }}>
    {error && <View className='tip'>
      <Text>{error}</Text>
      <Button className='week-control' disabled={inactive} onClick={onLoad}>重新读取</Button>
    </View>}
    {loading && <Text className='mini'>正在读取本周安排…</Text>}
    {!plan && !error && !loading && <View className='panel'>
      <Text className='mini'>按家里人数、忌口和做饭时间，从图鉴里排一周。</Text>
      <Button className='cta' disabled={inactive || memoryLoading} loading={busy || memoryLoading} onClick={onGenerate}>帮我排一周</Button>
      {setup}
    </View>}
    {plan && <View className='week-cards'>
      {!isOwner && <Text className='mini'>调整安排和确认买菜清单由掌勺者操作。</Text>}
      {days.map(({date, label, dateLabel, status, statusLabel, day}) => (
        <View className='panel week-day-card' key={date}>
          <View className='panel-top'>
            <Text>{label} <Text className='week-date'>{dateLabel}</Text></Text>
            <Text className={`week-badge ${status}`}>{day?.confirmedMealPlanId ? '✓ 已确认' : statusLabel}</Text>
          </View>
          {day && <>
            {status !== 'skipped' && <>
              <Text className='mini'>{day.mealType === 'lunch' ? '午餐' : '晚餐'} · {day.servings} 人 · 每道菜最多 {day.maxMinutes ?? 30} 分钟</Text>
              <Text className='mini'>{day.presentMemberNames?.length ? `在家吃 · ${day.presentMemberNames.join('、')}`
                : day.presentMemberNames ? '只按全家共同忌口安排' : '在家吃 · 全家'}</Text>
              {day.items.map(item => <View className='week-dish' key={item.recipeId}>
                <Text>{item.title}</Text><Text className='mini'>{item.cookingMinutes} 分钟</Text>
              </View>)}
            </>}
            {status === 'empty' && !day.warnings.length && <Text className='mini'>这一天还没有可用菜谱，可以调整人数或时间再试。</Text>}
            {day.warnings.map((warning, index) => <Text className='week-warning' key={index}>{warning}</Text>)}
            {editing === date && <DayEditor key={date} day={day} recipes={recipes} busy={inactive}
              onSave={change => onChangeDay(date, change)} onCancel={() => setEditing('')} />}
            {isOwner && editing !== date && <View className='week-actions'>
              {day.confirmedMealPlanId ? <Button className='week-control primary' disabled={inactive} onClick={() => onConfirm(date)}>看这天清单</Button>
                : status === 'skipped' ? <Button className='week-control' disabled={inactive} onClick={() => onChangeDay(date, {enabled: true})}>改为在家吃</Button>
                : <>
                  {status !== 'locked' && <>
                    <Button className='week-control' disabled={inactive} onClick={() => setEditing(date)}>调整</Button>
                    <Button className='week-control' disabled={inactive} onClick={() => onChangeDay(date)}>重排这天</Button>
                    <Button className='week-control' disabled={inactive} onClick={() => onChangeDay(date, {enabled: false})}>这天出去吃</Button>
                  </>}
                  {!!day.items.length && <>
                    <Button className='week-control' disabled={inactive} onClick={() => onChangeDay(date, {locked: status !== 'locked'})}>
                      {status === 'locked' ? '解锁' : '锁定'}
                    </Button>
                    <Button className='week-control primary' disabled={inactive} onClick={() => onConfirm(date)}>确认这天</Button>
                  </>}
                </>}
            </View>}
          </>}
        </View>
      ))}
      {!!plan.shoppingPreview.length && <View className='panel'>
        <Button className='week-control' onClick={() => setPreview(value => !value)}>
          {preview ? '收起采购预览' : `本周采购预览 · ${plan.shoppingPreview.length} 项`}
        </Button>
        {preview && plan.shoppingPreview.map(item => <View className='week-dish' key={item.id}>
          <View><Text>{item.name}</Text><Text className='mini'>{displayShoppingHint(item.note)}</Text></View>
          <Text>{formatShoppingQuantity(item.quantity, item.unit)}</Text>
        </View>)}
      </View>}
    </View>}
  </Sheet>
}
