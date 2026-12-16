import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }
type TabIconProps = IconProps & { active?: boolean }

function BaseIcon({ size = 20, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.55}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  )
}

export function MenuTabIcon({ active = false, ...rest }: TabIconProps) {
  return (
    <BaseIcon {...rest}>
      <path
        d="M5.5 4.75A2.25 2.25 0 0 1 7.75 2.5H18.5v17.25H7.75A2.25 2.25 0 0 0 5.5 22z"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.12 : 0}
      />
      <path d="M5.5 4.75V22" />
      <path d="M9.5 7.75h5.5M9.5 11.5h4" />
    </BaseIcon>
  )
}

export function TonightTabIcon({ active = false, ...rest }: TabIconProps) {
  return (
    <BaseIcon {...rest}>
      <path d="M9 5.5c-.6-1 .5-1.9 0-2.8M12 5c-.6-1 .5-1.9 0-2.8M15 5.5c-.6-1 .5-1.9 0-2.8" />
      <path
        d="M4 11h16c0 4.6-3.4 8-8 8s-8-3.4-8-8z"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.12 : 0}
      />
      <path d="M9.2 19v1.8h5.6V19" />
    </BaseIcon>
  )
}

export function WishTabIcon({ active = false, ...rest }: TabIconProps) {
  return (
    <BaseIcon {...rest}>
      <path
        d="M12 3.2l2.1 5 5.4.4-4.1 3.5 1.3 5.3-4.7-2.9-4.7 2.9 1.3-5.3-4.1-3.5 5.4-.4z"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.14 : 0}
      />
    </BaseIcon>
  )
}

export function JournalTabIcon({ active = false, ...rest }: TabIconProps) {
  return (
    <BaseIcon {...rest}>
      <rect
        x="4.5"
        y="3.5"
        width="15"
        height="17"
        rx="2"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.12 : 0}
      />
      <path d="M8.5 3.5v17M11.5 8.5h4.5M11.5 12.5h4.5M13.5 3.5v4l1.2-.9 1.3.9v-4" />
    </BaseIcon>
  )
}

export function SearchIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.2 4.2" />
    </BaseIcon>
  )
}

export function GridIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="3.5" y="4" width="7" height="7" rx="1.2" />
      <rect x="13.5" y="4" width="7" height="7" rx="1.2" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.2" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.2" />
    </BaseIcon>
  )
}

export function ListIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none" />
    </BaseIcon>
  )
}

export function PlusIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M12 5v14M5 12h14" />
    </BaseIcon>
  )
}

export function CheckIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </BaseIcon>
  )
}

export function HeartIcon({ filled = false, ...rest }: IconProps & { filled?: boolean }) {
  return (
    <BaseIcon {...rest}>
      <path
        d="M12 20s-7-4.5-9-9.2C1.7 7.6 3.9 4.5 7 4.5c1.9 0 3.5 1 5 2.7 1.5-1.7 3.1-2.7 5-2.7 3.1 0 5.3 3.1 4 6.3-2 4.7-9 9.2-9 9.2z"
        fill={filled ? 'currentColor' : 'none'}
      />
    </BaseIcon>
  )
}

export function SparkleIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M12 3l1.6 4.7L18.3 9.3l-4.7 1.6L12 15.6l-1.6-4.7-4.7-1.6 4.7-1.6z" />
      <path d="M19 15l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" />
    </BaseIcon>
  )
}

export function CameraIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4 7.5h3l1.8-2.5h6.4L17 7.5h3A1.5 1.5 0 0 1 21.5 9v9A1.5 1.5 0 0 1 20 19.5H4A1.5 1.5 0 0 1 2.5 18V9A1.5 1.5 0 0 1 4 7.5z" />
      <circle cx="12" cy="13" r="3.5" />
    </BaseIcon>
  )
}

export function ChevronLeftIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="m15 18-6-6 6-6" />
    </BaseIcon>
  )
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="m9 6 6 6-6 6" />
    </BaseIcon>
  )
}

export function CloseIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M6 6l12 12M18 6 6 18" />
    </BaseIcon>
  )
}

export function SettingsIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.65 1.65 0 0 0-1.8-.3 1.65 1.65 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.65 1.65 0 0 0-1-1.5 1.65 1.65 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.65 1.65 0 0 0 .3-1.8 1.65 1.65 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.65 1.65 0 0 0 1.5-1 1.65 1.65 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.65 1.65 0 0 0 1.8.3h.1a1.65 1.65 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.65 1.65 0 0 0 1 1.5 1.65 1.65 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.65 1.65 0 0 0-.3 1.8v.1a1.65 1.65 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.65 1.65 0 0 0-1.5 1z" />
    </BaseIcon>
  )
}

export function ClockIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </BaseIcon>
  )
}

export function SwapIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M7 7h12l-3-3M17 17H5l3 3" />
    </BaseIcon>
  )
}

export function CopyIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a1.5 1.5 0 0 1-1.5-1.5V4A1.5 1.5 0 0 1 4 2.5h9.5A1.5 1.5 0 0 1 15 4v1" />
    </BaseIcon>
  )
}

export function FlameIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M12 3c1.5 3 5 5.2 5 9.2a5 5 0 1 1-10 0c0-2 1-3.8 2.3-5.2.3 1.5 1.3 2.5 2.7 2.5-1-2.2 0-4.6 0-6.5z" />
    </BaseIcon>
  )
}

export function EditIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M15.5 4.5 19.5 8.5 8 20H4v-4L15.5 4.5z" />
    </BaseIcon>
  )
}

export function TrashIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4 7h16M9 7V4.5h6V7M7 7l1 13h8l1-13" />
    </BaseIcon>
  )
}

export function DownloadIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M12 4v11M7.5 11.5 12 16l4.5-4.5M4 19.5h16" />
    </BaseIcon>
  )
}

export function LogoutIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M10 4H5a1.5 1.5 0 0 0-1.5 1.5v13A1.5 1.5 0 0 0 5 20h5M15 16l4-4-4-4M19 12H9" />
    </BaseIcon>
  )
}

export function RefreshIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M20 11a8 8 0 1 0-2.3 5.6M20 4v7h-7" />
    </BaseIcon>
  )
}

export function ArchiveIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="3.5" y="4.5" width="17" height="4" rx="1" />
      <path d="M5 8.5v10a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-10M10 12.5h4" />
    </BaseIcon>
  )
}

export function StarIcon({ filled = false, ...rest }: IconProps & { filled?: boolean }) {
  return (
    <BaseIcon {...rest}>
      <path
        d="M12 3.2l2.5 5.1 5.6.8-4 4 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4-4 5.6-.8z"
        fill={filled ? 'currentColor' : 'none'}
      />
    </BaseIcon>
  )
}
