import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { m } from 'motion/react'
import { picnicSprings } from '../lib/motion'

export type PicnicButtonVariant =
  | 'default'
  | 'primary'
  | 'olive'
  | 'subtle'
  | 'ghost'
  | 'danger'
  | 'danger-outline'

export type PicnicButtonSize = 'xs' | 'sm' | 'md'

export interface PicnicButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: PicnicButtonVariant
  size?: PicnicButtonSize
  block?: boolean
  pill?: boolean
  loading?: boolean
  children: ReactNode
}

const VARIANT_CLASS: Record<PicnicButtonVariant, string> = {
  default: '',
  primary: 'btn-primary',
  olive: 'btn-olive',
  subtle: 'btn-subtle',
  ghost: 'btn-ghost',
  danger: 'btn-danger',
  'danger-outline': 'btn-danger-outline',
}

export function PicnicButton({
  variant = 'default',
  size = 'md',
  block = false,
  pill = false,
  loading = false,
  className = '',
  disabled,
  type = 'button',
  children,
  ...rest
}: PicnicButtonProps) {
  const classes = [
    'btn',
    VARIANT_CLASS[variant],
    size === 'sm' ? 'btn-sm' : size === 'xs' ? 'btn-xs' : '',
    block ? 'btn-block' : '',
    pill ? 'btn-pill' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      type={type}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {children}
    </button>
  )
}

export interface PicnicTabItem<T extends string> {
  key: T
  label: ReactNode
  badge?: number | string
  badgeClassName?: string
  testId?: string
}

export function PicnicTabs<T extends string>({
  items,
  activeKey,
  onChange,
  layoutId = 'picnic-tab-indicator',
  className = '',
  tabClassName = 'mm-segment-tab',
  ariaLabel,
}: {
  items: PicnicTabItem<T>[]
  activeKey: T
  onChange: (key: T) => void
  layoutId?: string
  className?: string
  tabClassName?: string
  ariaLabel?: string
}) {
  return (
    <div
      className={`mm-segment-tabs ${className}`.trim()}
      role="tablist"
      aria-label={ariaLabel}
    >
      {items.map((item) => {
        const active = item.key === activeKey
        return (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={active}
            className={`${tabClassName} ${active ? 'is-active' : ''}`.trim()}
            onClick={() => onChange(item.key)}
            data-testid={item.testId}
          >
            {active && (
              <m.span
                layoutId={layoutId}
                className="seg-pill-bg"
                transition={picnicSprings.pillSwitch}
                aria-hidden="true"
              />
            )}
            <span className="mm-tab-label">{item.label}</span>
            {item.badge !== undefined && (
              <span className={`tab-count ${item.badgeClassName ?? ''}`.trim()}>
                {item.badge}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

export function PicnicProgressBar({
  percent,
  label,
  className = '',
}: {
  percent: number
  label?: string
  className?: string
}) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0))
  return (
    <div
      className={`ll-progress-track ${className}`.trim()}
      role="progressbar"
      aria-valuenow={Math.round(clamped)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
    >
      <div className="ll-progress-fill" style={{ width: `${clamped}%` }} />
    </div>
  )
}

export function PicnicSwitch({
  checked,
  onChange,
  disabled,
  ariaLabel,
  id,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  ariaLabel?: string
  id?: string
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      className={`picnic-switch ${checked ? 'is-checked' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="picnic-switch-thumb" aria-hidden="true" />
    </button>
  )
}
