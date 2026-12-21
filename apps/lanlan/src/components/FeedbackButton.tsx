import { lazy, Suspense, useRef, useState } from 'react'
import type { RouteMatch } from '../lib/router'
import { useApp } from '../state/AppContext'
import '../styles/feedback.css'

const FeedbackPanel = lazy(() => import('./FeedbackPanel'))
const labels = {
  menu: '菜单首页', dish: '菜品详情', tonight: '餐单', shopping: '采购清单',
  cook: '做饭模式', journal: '餐厅日记', wishes: '许愿池', settings: '小馆设置', welcome: '欢迎页',
}

export function FeedbackButton({ route }: { route: RouteMatch }) {
  const { state } = useApp()
  const [source, setSource] = useState<{ page: string; viewport: string } | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const drag = useRef({ start: 0, top: 0, moved: false })
  if (!state) return null

  function open() {
    const dishId = route.name === 'dish' ? route.id : route.name === 'journal' ? route.query.get('dish') : null
    const dish = state?.dishes.find(d => d.id === dishId)
    const dialog = Array.from(document.querySelectorAll('[role="dialog"],[role="alertdialog"]')).pop()
    const title = dialog && (document.getElementById(dialog.getAttribute('aria-labelledby') || '')?.textContent ||
      dialog.getAttribute('aria-label') || '弹窗')
    const page = labels[route.name] + (dish ? ' · ' + dish.title : '') + (title ? ' / ' + title.trim() : '')
    setSource({ page: page.slice(0, 180), viewport: window.innerWidth + '×' + window.innerHeight })
  }

  return <>
    <button type="button" className="fb-tab" aria-label="体验反馈" aria-haspopup="dialog"
      aria-expanded={!!source}
      onPointerDown={e => {
        drag.current = { start: e.clientY, top: e.currentTarget.getBoundingClientRect().top, moved: false }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={e => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        const dy = e.clientY - drag.current.start
        if (!drag.current.moved && Math.abs(dy) < 6) return
        drag.current.moved = true
        e.currentTarget.style.top = 'clamp(12%, ' + (drag.current.top + dy) + 'px, 74%)'
      }}
      onClick={e => { if (!e.detail || !drag.current.moved) open() }}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 3h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3h-7l-6 3v-3a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z M7 9h10m-10 4h6"/>
      </svg>
      {source ? '收起' : '反馈'}
    </button>
    {source && <div className="fb-layer">
      <Suspense fallback={<button className="fb-tab" onClick={() => setSource(null)}>取消</button>}>
        <FeedbackPanel source={source} text={drafts[source.page] || ''}
          change={text => setDrafts(prev => ({ ...prev, [source.page]: text }))}
          close={() => setSource(null)} />
      </Suspense>
    </div>}
  </>
}
