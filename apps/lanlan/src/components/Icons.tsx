import type { SVGProps } from 'react'
import { IonIcon } from '@ionic/react'
import {
  addOutline,
  cameraOutline,
  checkmarkOutline,
  chevronBackOutline,
  chevronForwardOutline,
  closeOutline,
  copyOutline,
  createOutline,
  downloadOutline,
  flame,
  folderOutline,
  gridOutline,
  heart,
  heartOutline,
  listOutline,
  logOutOutline,
  refreshOutline,
  repeatOutline,
  searchOutline,
  settingsOutline,
  sparklesOutline,
  star,
  starOutline,
  timeOutline,
  trashOutline,
} from 'ionicons/icons'

interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number
}

function makeIonIcon(icon: string, defaultSize = 18) {
  return function WrappedIonIcon({ size = defaultSize, className = '', style, ...rest }: IconProps) {
    return (
      <IonIcon
        icon={icon}
        aria-hidden="true"
        className={className}
        style={{
          fontSize: `${size}px`,
          width: `${size}px`,
          height: `${size}px`,
          display: 'inline-flex',
          flexShrink: 0,
          verticalAlign: 'middle',
          ...((style as Record<string, string | number> | undefined) ?? {}),
        }}
        {...(rest as Record<string, unknown>)}
      />
    )
  }
}

export function SparkleIcon({ size = 18, ...props }: IconProps) {
  return makeIonIcon(sparklesOutline, 18)({ size, ...props })
}

export function CopyIcon({ size = 18, ...props }: IconProps) {
  return makeIonIcon(copyOutline, 18)({ size, ...props })
}

export function LogoutIcon({ size = 18, ...props }: IconProps) {
  return makeIonIcon(logOutOutline, 18)({ size, ...props })
}

export const SearchIcon = makeIonIcon(searchOutline, 18)
export const GridIcon = makeIonIcon(gridOutline, 18)
export const ListIcon = makeIonIcon(listOutline, 18)
export const PlusIcon = makeIonIcon(addOutline, 18)
export const CheckIcon = makeIonIcon(checkmarkOutline, 18)
export const CameraIcon = makeIonIcon(cameraOutline, 18)
export const ChevronLeftIcon = makeIonIcon(chevronBackOutline, 18)
export const ChevronRightIcon = makeIonIcon(chevronForwardOutline, 18)
export const CloseIcon = makeIonIcon(closeOutline, 18)
export const SettingsIcon = makeIonIcon(settingsOutline, 18)
export const ClockIcon = makeIonIcon(timeOutline, 18)
export const SwapIcon = makeIonIcon(repeatOutline, 18)
export const FlameIcon = makeIonIcon(flame, 18)
export const EditIcon = makeIonIcon(createOutline, 18)
export const TrashIcon = makeIonIcon(trashOutline, 18)
export const DownloadIcon = makeIonIcon(downloadOutline, 18)
export const RefreshIcon = makeIonIcon(refreshOutline, 18)
export const ArchiveIcon = makeIonIcon(folderOutline, 18)

export function HeartIcon({ filled, size = 20, ...props }: IconProps & { filled?: boolean }) {
  return makeIonIcon(filled ? heart : heartOutline, 20)({ size, ...props })
}

export function StarIcon({ filled, size = 20, ...props }: IconProps & { filled?: boolean }) {
  return makeIonIcon(filled ? star : starOutline, 20)({ size, ...props })
}

/* Custom Picnic Tab Icons (菜单 Bowl / 餐单 Board / 采购 Basket / 日记 Journal) */

export function PicnicMenuTabIcon({ active, size = 22 }: { active?: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 12.5C4 16.92 7.58 20 12 20C16.42 20 20 16.92 20 12.5H4Z"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.16 : 0}
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path d="M8.5 8.5L11.5 5M13.5 8.5L16.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M9.5 20.5H14.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  )
}

export function PicnicTonightTabIcon({ active, size = 22 }: { active?: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect
        x="5"
        y="4.5"
        width="14"
        height="16"
        rx="3"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.14 : 0}
        stroke="currentColor"
        strokeWidth="1.9"
      />
      <path d="M9 4.5V3.5H15V4.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
      <path d="M8.5 10H15.5M8.5 14H13.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

export function PicnicShoppingTabIcon({ active, size = 22 }: { active?: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M5 10.5H19L17.6 18.8C17.45 19.5 16.85 20 16.12 20H7.88C7.15 20 6.55 19.5 6.4 18.8L5 10.5Z"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.16 : 0}
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path d="M8.5 10.5L10.8 5.5M15.5 10.5L13.2 5.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
      <path d="M3.5 10.5H20.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  )
}

export function PicnicJournalTabIcon({ active, size = 22 }: { active?: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect
        x="5.5"
        y="4"
        width="13"
        height="16"
        rx="2.6"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.15 : 0}
        stroke="currentColor"
        strokeWidth="1.9"
      />
      <path d="M8.5 4V20M11.5 9.5H15.5M11.5 13.5H15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}
