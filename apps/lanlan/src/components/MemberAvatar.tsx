import type { Person } from '../../contract'
import { photoUrl } from '../lib/api'

type Props = {
  person?: Pick<Person, 'name' | 'avatar'> | null
  size?: number
}

export function MemberAvatar({ person, size = 32 }: Props) {
  const initial = person?.name.trim().slice(0, 1) || '客'
  return (
    <span
      className="avatar"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(12, Math.round(size * 0.44)),
      }}
      title={person?.name}
    >
      {person?.avatar ? (
        <img src={photoUrl(person.avatar, 'thumb')} alt={person.name} />
      ) : (
        <span>{initial}</span>
      )}
    </span>
  )
}
