import { Image } from '@tarojs/components'

/**
 * 统一圆润图标集：底部导航四枚沿用暖色卡牌原稿，
 * 补齐按菜品分类的暖色线描插画与轻量交互操作图标。
 * 小程序与 H5 统一使用 <Image src="data:image/svg+xml,...">。
 */
const BODIES: Record<string, string> = {
  // 导航四枚：菜谱册 / 餐碗 / 采购袋 / 围裙
  atlas: '<path fill="#dcead9" d="M5 3.5c4-.9 8.4-.8 13 .1l.2 16.8c-4.3-.8-8.6-.8-13 .1Z"/><path d="M5 3.5c4-.9 8.4-.8 13 .1l.2 16.8c-4.3-.8-8.6-.8-13 .1ZM8 4v16"/><path stroke="#b36850" d="m11 8 4 .2m-4 3.2 3-.1"/>',
  plate: '<path fill="#dcead9" d="M3.8 12c.9 5.1 3.5 7.5 8.2 7.5s7.3-2.4 8.2-7.5Z"/><path d="M3.8 12c.9 5.1 3.5 7.5 8.2 7.5s7.3-2.4 8.2-7.5M3.5 12h17M9 20h6"/><path stroke="#b36850" d="m14 4-5 7m9-6-5 6"/>',
  bag: '<path fill="#f3d3bc" d="m5 8-1 9.3c-.2 2.7 2.2 3.1 8 3.1s8.2-.4 8-3.1L19 8Z"/><path d="m5 8-1 9.3c-.2 2.7 2.2 3.1 8 3.1s8.2-.4 8-3.1L19 8ZM8 9V7a4 4 0 0 1 8 0v2"/><path stroke="#b36850" d="m9 15 1.8 1.8 4-4.2"/>',
  apron: '<path fill="#dcead9" d="M8.5 8h7c.1 4 1.4 6 3 7.1V21h-13v-5.9C7.1 14 8.4 12 8.5 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2M8.5 8h7c.1 4 1.4 6 3 7.1V21h-13v-5.9C7.1 14 8.4 12 8.5 8Z"/><path stroke="#b36850" d="M9 15h6v3H9Z"/>',
  // 菜品分类暖色线描插画（缺图主卡与 40px 缩略图共用）
  'cat-meat': '<ellipse fill="#f3d3bc" cx="12" cy="14" rx="7.5" ry="4.8"/><ellipse cx="12" cy="14" rx="7.5" ry="4.8"/><path stroke="#b36850" d="M8.5 13.5c1.5-1.2 5.5-1.2 7 0"/><path d="M9 9.2c0-1.4 1-2.5 2.5-2.5M14 9c0-1.2.8-2 2-2"/>',
  'cat-veg': '<path fill="#dcead9" d="M6 17c0-6.5 4.8-11 12-11.5-.5 7.2-5 12-12 11.5Z"/><path d="M6 17c0-6.5 4.8-11 12-11.5-.5 7.2-5 12-12 11.5ZM6 17l7.5-7.5M10 13h3.2M12.5 10.5v2.8"/>',
  'cat-soup': '<path fill="#f3ead2" d="M4.5 11.5h15c-.5 5.2-3.1 7.8-7.5 7.8s-7-2.6-7.5-7.8Z"/><path d="M4.5 11.5h15c-.5 5.2-3.1 7.8-7.5 7.8s-7-2.6-7.5-7.8ZM3 11.5h18M9 19.5h6"/><path stroke="#b36850" d="M8.5 7.5c0-1.2 1-1.6 1-2.8M12 7.5c0-1.2 1-1.6 1-2.8M15.5 7.5c0-1.2 1-1.6 1-2.8"/>',
  'cat-staple': '<path fill="#f3ead2" d="M5 13h14c-.6 4.5-3 7-7 7s-6.4-2.5-7-7Z"/><path d="M6.5 13a5.5 5.5 0 0 1 11 0M5 13h14c-.6 4.5-3 7-7 7s-6.4-2.5-7-7ZM9 20h6"/><path stroke="#b36850" d="m14.5 4.5-3.2 4.5m5.2-3.5-3 3.5"/>',
  // 家常菜：带提手的锅（旧图是「圆圈加号」，容易被看成添加图片按钮）
  'cat-home': '<path fill="#f3d3bc" d="M5.5 11h13v4.5a4 4 0 0 1-4 4h-5a4 4 0 0 1-4-4Z"/><path d="M5.5 11h13v4.5a4 4 0 0 1-4 4h-5a4 4 0 0 1-4-4ZM3.8 11h16.4"/><path stroke="#b36850" d="M9.8 11V8a2.2 2.2 0 0 1 4.4 0v3"/>',
  'cat-sweet': '<path fill="#f3d3bc" d="M7 11h10l-1.5 8h-7Z"/><path d="M7 11h10l-1.5 8h-7ZM6.5 11a5.5 4.5 0 0 1 11 0"/><circle stroke="#b36850" cx="12" cy="6" r="1.4"/>',
  // 操作小图标
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  heart: '<path d="M12 20S3 14.5 3 8.5c0-5 6.6-5.4 9-.9 2.4-4.5 9-4.1 9 .9 0 6-9 11.5-9 11.5Z"/>',
  'heart-on': '<path fill="#c95b42" stroke="#c95b42" d="M12 20S3 14.5 3 8.5c0-5 6.6-5.4 9-.9 2.4-4.5 9-4.1 9 .9 0 6-9 11.5-9 11.5Z"/>',
  shuffle: '<path d="M5 8a7.5 7.5 0 0 1 13-2l2 2M20 4v4h-4M19 16a7.5 7.5 0 0 1-13 2l-2-2M4 20v-4h4"/>',
  camera: '<rect x="3" y="6" width="18" height="14" rx="4"/><path d="m8 6 2-3h4l2 3"/><circle cx="12" cy="13" r="4"/>',
  home: '<path fill="#fffdf7" d="m5 11 7-6.5 7 6.5V20h-5v-5h-4v5H5Z"/><path d="m5 11 7-6.5 7 6.5V20h-5v-5h-4v5H5Z"/>',
  next: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  spark: '<path fill="#f3d3bc" stroke="#b36850" d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/><path stroke="#b36850" d="M18.5 15.5v3m-1.5-1.5h3"/>',
  trash: '<path d="M5 7h14M9 7V5h6v2m-8 0 1 12h8l1-12M10 11v5m4-5v5"/>',
  check: '<path d="m5.5 12.5 4.2 4.2L18.5 8"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5m0-8h.01"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.5 9.5a2.5 2.5 0 0 1 4.8.8c0 1.7-2.3 2-2.3 3.4m0 2.8h.01"/>',
  swap: '<path d="M7 7h12m0 0-3-3m3 3-3 3M17 17H5m0 0 3-3m-3 3 3 3"/>',
}

export type IconName = keyof typeof BODIES
export type IconTone = 'ink' | 'light'

const STROKE: Record<IconTone, string> = { ink: '#254b42', light: '#fffdf7' }

function svgDataUri(body: string, tone: IconTone) {
  // 浅色描边用于深色选中底，线宽略加粗以保证勾选可见
  const width = tone === 'light' ? 2 : 1.4
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${STROKE[tone]}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

const cache: Record<string, string> = {}
export default function Icon({ name, size = 24, tone = 'ink', className = '' }: {
  name: IconName | string
  size?: number
  /** light：浅色描边，用于深色选中底上（勾选、家中已有） */
  tone?: IconTone
  className?: string
}) {
  const key = `${name}:${tone}`
  if (!cache[key]) cache[key] = svgDataUri(BODIES[name] || '', tone)
  return <Image
    className={`icon ${className}`}
    src={cache[key]}
    mode='aspectFit'
    style={{ width: `${size}px`, height: `${size}px` }}
  />
}
