import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@ionic/react/css/core.css'
import { setupIonicReact } from '@ionic/react'
import './styles/tokens.css'
import './styles/layout.css'
import './styles/components.css'
import './styles/picnic.css'
import { App } from './App'
import { RenderBoundary } from './components/RenderBoundary'

setupIonicReact({
  mode: 'ios',
  animated: true,
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RenderBoundary>
      <App />
    </RenderBoundary>
  </StrictMode>,
)

if (import.meta.env.PROD && typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
