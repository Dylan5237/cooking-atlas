import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/layout.css'
import './styles/components.css'
import { App } from './App'
import { RenderBoundary } from './components/RenderBoundary'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RenderBoundary>
      <App />
    </RenderBoundary>
  </StrictMode>,
)
