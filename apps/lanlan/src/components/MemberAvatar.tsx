import type { Person } from '../../contract'
import { useRef } from 'react'
import { useThumbnail } from '../lib/useThumbnail'

const SIZE_MAP = {
  sm: 28,
  md: 36,
  lg: 48,
} as const

export function MemberAvatar({
  person,
  size = 'md',
}: {
  person?: (Pick<Person, 'name' | 'avatar'> & Partial<Pick<Person, 'role'>>) | null
  size?: number | 'sm' | 'md' | 'lg'
}) {
  const px = typeof size === 'number' ? size : SIZE_MAP[size]
  const image = useRef<HTMLImageElement>(null)
  const thumbnail = useThumbnail(person?.avatar ?? null, image)
  const letter = (person?.name || '客').trim().slice(0, 1).toUpperCase()
  const roleClass = person?.role === 'taster' ? 'is-taster' : 'is-chef'
  const fontSize = Math.max(12, Math.round(px * 0.44))

  return (
    <span
      className={`avatar ${roleClass}`}
      style={{ width: px, height: px, fontSize }}
      title={person?.name || ''}
      aria-hidden={person?.avatar ? undefined : true}
    >
      {person?.avatar ? (
        <img
          ref={image}
          src={thumbnail}
          alt={person.name}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />
      ) : (
        <span>{letter}</span>
      )}
    </span>
  )
}
