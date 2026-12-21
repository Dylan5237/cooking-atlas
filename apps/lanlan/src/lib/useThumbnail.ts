import { createContext, useContext, useEffect, useState, type RefObject } from 'react'
import { photoUrl } from './api'
import { readThumbnail, writeThumbnail } from './thumbnailStore'

export const ThumbnailOwner = createContext<string | null>(null)

export function useThumbnail(id: string | null, ref: RefObject<HTMLImageElement>, eager = false) {
  const owner = useContext(ThumbnailOwner)
  const [result, setResult] = useState<{ owner: string; id: string; url: string }>()
  useEffect(() => {
    const image = ref.current
    if (!owner || !id || !image) return
    const controller = new AbortController()
    const { signal } = controller
    const remote = photoUrl(id, 'thumb')
    let objectUrl: string | undefined
    let timer: number | undefined
    const fallback = () => {
      window.clearTimeout(timer)
      if (!signal.aborted) setResult({ owner, id, url: remote })
    }
    async function load(scope: string, photo: string) {
      // Storage can stall in embedded browsers. Never hold rendering hostage to it.
      let expired = false
      timer = window.setTimeout(() => { expired = true; fallback() }, 700)
      const cached = await readThumbnail(scope, photo)
      window.clearTimeout(timer)
      if (signal.aborted || expired) return
      let blob = cached.blob
      if (!blob) {
        const response = await fetch(remote, {
          signal, credentials: 'same-origin',
          headers: { 'X-Lanlan-Member': JSON.parse(scope)[1] },
        })
        if (!response.ok) return fallback()
        blob = await response.blob()
        if (signal.aborted) return
        if (!blob.type.startsWith('image/')) return fallback()
        void writeThumbnail(scope, photo, cached.generation, blob).catch(() => {})
      }
      objectUrl = URL.createObjectURL(blob)
      setResult({ owner: scope, id: photo, url: objectUrl })
    }
    const start = () => void load(owner, id).catch(fallback)
    let observer: IntersectionObserver | undefined
    if (!eager && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return
        observer?.disconnect()
        start()
      }, { rootMargin: '400px' })
      observer.observe(image)
    } else start()
    return () => {
      controller.abort()
      observer?.disconnect()
      window.clearTimeout(timer)
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [owner, id, ref, eager])
  if (!id) return undefined
  if (!owner) return photoUrl(id, 'thumb')
  return result?.owner === owner && result.id === id ? result.url : undefined
}
