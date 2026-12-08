import {useCallback, useEffect, useRef, useState} from 'react'
import {loadFamilyMemory, loadWeek} from '../services/weekly'
import type {MemoryView} from '../services/weekly'
import {currentWeekStart} from '../services/weeklyUi'
import type {TableWeek} from '../services/weeklyUi'

type Resource<T> = {key: string; data: T | null; error?: string; loading: boolean}

function useResource<T>(key: string, enabled: boolean, read: () => Promise<T | null>): Resource<T> & {
  reload: () => Promise<void>; setData: (data: T) => void
} {
  const [state, setState] = useState<Resource<T>>({key, data: null, loading: !!key})
  const seq = useRef(0)
  const currentKey = useRef(key)
  currentKey.current = key

  const reload = useCallback(async () => {
    if (!key || currentKey.current !== key) return
    const attempt = ++seq.current
    setState(previous => ({key, data: previous.key === key ? previous.data : null, loading: true}))
    try {
      const data = await read()
      if (attempt === seq.current && currentKey.current === key) setState({key, data, loading: false})
    } catch (error) {
      const message = (error as Error)?.message || '暂时没能读取，请重试。'
      if (attempt === seq.current && currentKey.current === key) {
        setState(previous => ({...previous, key, error: message, loading: false}))
      }
    }
  }, [key, read])

  const setData = useCallback((data: T) => {
    if (currentKey.current !== key) return
    seq.current++
    setState({key, data, loading: false})
  }, [key])

  useEffect(() => {
    if (enabled) void reload()
    return () => { seq.current++ }
  }, [enabled, reload])

  return {
    ...(state.key === key ? state : {key, data: null, loading: !!key}),
    reload, setData,
  }
}

export function useWeeklyTable(spaceId: string, actorId: string, tab: string) {
  const weekStart = currentWeekStart()
  const readWeek = useCallback(() => loadWeek(spaceId, weekStart), [spaceId, weekStart])
  const readMemory = useCallback(() => loadFamilyMemory(spaceId, actorId), [spaceId, actorId])
  const week = useResource<TableWeek>(spaceId && `${spaceId}/${weekStart}`, tab === 'menu', readWeek)
  const memory = useResource<MemoryView>(spaceId && `${spaceId}/${actorId}`, tab === 'menu' || tab === 'profile', readMemory)
  return {weekStart, week, memory}
}
