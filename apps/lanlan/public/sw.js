const CACHE_NAME = 'lanlan-static-v1'
const ICON_PATHS = new Set([
  '/icon.svg',
  '/icon-192.png',
  '/icon-192-maskable.png',
  '/icon-512.png',
  '/icon-512-maskable.png',
  '/apple-touch-icon.png',
  '/manifest.webmanifest',
])

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('lanlan-static-') && k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

function isApiPathname(pathname) {
  return pathname === '/lanlan-api' || pathname.startsWith('/lanlan-api/') || pathname === '/api' || pathname.startsWith('/api/')
}

self.addEventListener('fetch', event => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (isApiPathname(url.pathname)) return

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async cache => {
        const hit = await cache.match(req)
        if (hit) return hit
        const res = await fetch(req)
        if (res.ok && res.type === 'basic') {
          void cache.put(req, res.clone())
        }
        return res
      }),
    )
    return
  }

  if (ICON_PATHS.has(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async cache => {
        const hit = await cache.match(req)
        const networkPromise = fetch(req)
          .then(res => {
            if (res.ok && res.type === 'basic') {
              void cache.put(req, res.clone())
            }
            return res
          })
          .catch(() => hit)
        return hit || networkPromise
      }),
    )
    return
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(res => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone()
            void caches.open(CACHE_NAME).then(cache => cache.put('/', copy))
          }
          return res
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME)
          return (await cache.match('/')) || Response.error()
        }),
    )
  }
})
