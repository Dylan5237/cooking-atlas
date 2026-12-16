import type { Meal } from '../../contract'

const CHINA_TZ = 'Asia/Shanghai'

function formatPartsInChina(date: Date): { year: string; month: string; day: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: CHINA_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)

  const map: Record<string, string> = {}
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value
  }
  return {
    year: map.year ?? '2026',
    month: map.month ?? '01',
    day: map.day ?? '01',
  }
}

/** 获取中国时区当前 YYYY-MM-DD */
export function chinaToday(): string {
  const { year, month, day } = formatPartsInChina(new Date())
  return `${year}-${month}-${day}`
}

/** 按中国日历日偏移天数，返回 YYYY-MM-DD */
export function chinaDateOffset(days: number): string {
  const today = chinaToday()
  const [y, m, d] = today.split('-').map(Number)
  const utc = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0))
  const { year, month, day } = formatPartsInChina(utc)
  return `${year}-${month}-${day}`
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export function formatChinaDateLabel(ymd: string): string {
  const today = chinaToday()
  const tomorrow = chinaDateOffset(1)
  const yesterday = chinaDateOffset(-1)
  const [, m, d] = ymd.split('-').map(Number)
  const base = `${m}月${d}日`
  if (ymd === today) return `今天 · ${base}`
  if (ymd === tomorrow) return `明天 · ${base}`
  if (ymd === yesterday) return `昨天 · ${base}`

  const [y, mm, dd] = ymd.split('-').map(Number)
  const utc = new Date(Date.UTC(y, mm - 1, dd, 12, 0, 0))
  const weekday = WEEKDAYS[utc.getUTCDay()] ?? ''
  return `${base} ${weekday}`
}

export function formatShortChinaDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const { month, day } = formatPartsInChina(date)
  return `${Number(month)}月${Number(day)}日`
}

export function formatChinaDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: CHINA_TZ,
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

export function formatMonthHeading(ymd: string): string {
  const [y, m] = ymd.split('-').map(Number)
  if (!y || !m) return ymd
  return `${y}年${m}月`
}

export function formatCountdown(expiresAtIso: string, nowMs: number): string {
  const diffMs = new Date(expiresAtIso).getTime() - nowMs
  if (!Number.isFinite(diffMs) || diffMs <= 0) return '已过期，请重置'
  const totalSec = Math.floor(diffMs / 1000)
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  if (hours > 0) return `剩余 ${hours} 小时 ${mins} 分钟`
  if (mins > 0) return `剩余 ${mins} 分 ${String(secs).padStart(2, '0')} 秒`
  return `剩余 ${secs} 秒`
}

export function formatShortYmd(ymd: string): string {
  const [, m, d] = ymd.split('-').map(Number)
  return m && d ? `${m}月${d}日` : ymd
}

export function formatMealDaySlot(
  meal: Pick<Meal, 'date' | 'slot'>,
  today: string,
  tomorrow: string,
  yesterday: string,
): string {
  const slotName = meal.slot === 'lunch' ? '午餐' : '晚餐'
  if (meal.date === today) return `今天${slotName}`
  if (meal.date === tomorrow) return `明天${slotName}`
  if (meal.date === yesterday) return `昨天${slotName}`
  return `${formatShortYmd(meal.date)}${slotName}`
}

export function formatMealFullLabel(meal: Pick<Meal, 'date' | 'slot'>): string {
  return `${formatChinaDateLabel(meal.date)} · ${meal.slot === 'lunch' ? '午餐' : '晚餐'}`
}
