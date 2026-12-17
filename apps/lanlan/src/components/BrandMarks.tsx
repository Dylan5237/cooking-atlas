import emblemMoonPlateUrl from '../assets/picnic/emblem-moon-plate.webp'
import picnicBasketSoloUrl from '../assets/picnic/picnic-basket-solo.webp'
import twinBowlsPicnicUrl from '../assets/picnic/twin-bowls-picnic.webp'

export function LanlanSeal({
  size = 40,
  className = '',
  label,
  name,
}: {
  size?: number
  className?: string
  label?: string
  name?: string
}) {
  const altText = label ?? name
  return (
    <img
      src={emblemMoonPlateUrl}
      alt={altText ?? ''}
      aria-hidden={altText ? undefined : true}
      width={size}
      height={size}
      className={className}
      style={{
        width: size,
        height: size,
        borderRadius: '999px',
        objectFit: 'cover',
        display: 'inline-block',
        flexShrink: 0,
      }}
    />
  )
}

export function BistroWelcomeIllustration({ className = '' }: { className?: string }) {
  return (
    <div className={`ll-welcome-hero-clean ${className}`.trim()}>
      <img
        src={twinBowlsPicnicUrl}
        alt="双人碗"
        className="ll-welcome-hero-img"
        width={480}
        height={320}
      />
    </div>
  )
}

export function EmptyMenuIllustration({
  className = '',
  size = 160,
}: {
  className?: string
  size?: number
}) {
  return (
    <img
      src={picnicBasketSoloUrl}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      className={`ll-solo-basket-img ${className}`.trim()}
      style={{ width: size, height: 'auto' }}
    />
  )
}

export function EditorialDivider({ className = '' }: { className?: string }) {
  return (
    <div className={`editorial-divider ${className}`.trim()} aria-hidden="true">
      <span className="editorial-divider-line" />
      <span className="editorial-divider-gem" />
      <span className="editorial-divider-line" />
    </div>
  )
}
