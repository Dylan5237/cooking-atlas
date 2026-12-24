export function readStorageJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function writeStorageJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // ignore storage quota errors
  }
}

export function removeStorageKey(key: string): void {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

export function readSessionJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.sessionStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function writeSessionJson(key: string, value: unknown): void {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value))
  } catch {
    // ignore
  }
}

export type StorageIdentity = {
  restaurantId: string
  memberId: string
}

export function storageIdentityOf(state: { id: string; me: { id: string } }): StorageIdentity {
  return { restaurantId: state.id, memberId: state.me.id }
}

const SCOPED_STORAGE_PREFIX = 'lanlan:v2:'

/** 身份作用域键：restaurant + member 双向编码，历史全局 lanlan:tray:v1 / lanlan:draft:* 永不再读取。 */
export function scopedStoragePrefix(identity: StorageIdentity): string {
  return `${SCOPED_STORAGE_PREFIX}${encodeURIComponent(identity.restaurantId)}:${encodeURIComponent(identity.memberId)}:`
}

export function scopedStorageKey(identity: StorageIdentity, suffix: string): string {
  return scopedStoragePrefix(identity) + suffix
}

export function readScopedJson<T>(identity: StorageIdentity, suffix: string, fallback: T): T {
  return readStorageJson<T>(scopedStorageKey(identity, suffix), fallback)
}

export function writeScopedJson(identity: StorageIdentity, suffix: string, value: unknown): void {
  writeStorageJson(scopedStorageKey(identity, suffix), value)
}

export function removeScopedKey(identity: StorageIdentity, suffix: string): void {
  removeStorageKey(scopedStorageKey(identity, suffix))
}

export function removeStorageByPrefix(prefix: string, kind: 'localStorage' | 'sessionStorage' = 'localStorage'): void {
  try {
    const storage = window[kind]
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key !== null && key.startsWith(prefix)) keys.push(key)
    }
    for (const key of keys) storage.removeItem(key)
  } catch {
    // ignore storage access errors
  }
}

/** 仅清空该身份名下（托盘、草稿等）持久化记录，不影响其他成员、餐厅和未归属历史键。 */
export function clearIdentityStorage(identity: StorageIdentity): void {
  removeStorageByPrefix(scopedStoragePrefix(identity))
  removeStorageByPrefix(scopedStoragePrefix(identity), 'sessionStorage')
}

export type DraftWriteGuard = {
  loadedKey: string | null
  loadedSerialized: string | null
  pendingKey: string | null
  pendingSerialized: string | null
}

export function emptyDraftWriteGuard(): DraftWriteGuard {
  return { loadedKey: null, loadedSerialized: null, pendingKey: null, pendingSerialized: null }
}

/**
 * 草稿只在当前展示值已从存储水合完成、且与已载入/上次写入内容不同时落盘。
 * 打开抽屉未编辑、旧渲染帧里的旧表单都不会触发写入。
 */
export function decideScopedDraftWrite(
  guard: DraftWriteGuard,
  currentKey: string | null,
  currentSerialized: string,
): { write: boolean; guard: DraftWriteGuard } {
  if (!currentKey || guard.loadedKey !== currentKey) return { write: false, guard }
  if (guard.pendingKey === currentKey) {
    if (guard.pendingSerialized === currentSerialized) {
      return {
        write: false,
        guard: { ...guard, pendingKey: null, pendingSerialized: null },
      }
    }
    return { write: false, guard }
  }
  if (currentSerialized === guard.loadedSerialized) return { write: false, guard }
  return {
    write: true,
    guard: { ...guard, loadedSerialized: currentSerialized },
  }
}
