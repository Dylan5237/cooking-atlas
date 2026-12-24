import { useCallback, useEffect, useState } from 'react'

export type RouteMatch =
  | { name: 'welcome' }
  | { name: 'menu'; query: URLSearchParams }
  | { name: 'dish'; id: string }
  | { name: 'tonight'; query: URLSearchParams }
  | { name: 'shopping'; query: URLSearchParams }
  | { name: 'cook'; mealId?: string }
  | { name: 'wishes' }
  | { name: 'journal'; query: URLSearchParams }
  | { name: 'settings' }

function decodeSegment(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

export function parseRoute(pathname: string, search: string): RouteMatch {
  const clean = pathname.replace(/\/+$/, '') || '/'
  const query = new URLSearchParams(search)

  if (clean === '/welcome') return { name: 'welcome' }
  if (clean === '/' || clean === '/menu') return { name: 'menu', query }
  if (clean.startsWith('/menu/')) {
    const id = decodeSegment(clean.slice('/menu/'.length))
    if (id) return { name: 'dish', id }
    return { name: 'menu', query }
  }
  if (clean === '/tonight') return { name: 'tonight', query }
  if (clean === '/shopping') return { name: 'shopping', query }
  if (clean === '/tonight/cook') return { name: 'cook' }
  if (clean.startsWith('/tonight/cook/')) {
    const mealId = decodeSegment(clean.slice('/tonight/cook/'.length))
    return mealId ? { name: 'cook', mealId } : { name: 'tonight', query }
  }
  if (clean === '/wishes') return { name: 'wishes' }
  if (clean === '/journal') return { name: 'journal', query }
  if (clean === '/settings') return { name: 'settings' }

  return { name: 'menu', query }
}

export function useRouter() {
  const [locationState, setLocationState] = useState(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
  }))

  useEffect(() => {
    const onPopState = () => {
      setLocationState({
        pathname: window.location.pathname,
        search: window.location.search,
      })
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    const targetUrl = new URL(to, window.location.origin)
    if (
      targetUrl.pathname === window.location.pathname &&
      targetUrl.search === window.location.search
    ) {
      return
    }
    if (options?.replace) {
      window.history.replaceState(null, '', targetUrl.pathname + targetUrl.search)
    } else {
      window.history.pushState(null, '', targetUrl.pathname + targetUrl.search)
    }
    setLocationState({
      pathname: targetUrl.pathname,
      search: targetUrl.search,
    })
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [])

  const route = parseRoute(locationState.pathname, locationState.search)
  return { route, navigate, pathname: locationState.pathname }
}
