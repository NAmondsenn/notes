import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import './fonts.css'
import './styles.css'

// When a newer version of the app has been downloaded, switch to it without
// interrupting anyone: straight away if the page hasn't been used yet, otherwise
// the next time it is left in the background.
if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
  let used = false
  const markUsed = () => {
    used = true
  }
  window.addEventListener('pointerdown', markUsed, { capture: true, once: true })
  window.addEventListener('keydown', markUsed, { capture: true, once: true })
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!used) {
      window.location.reload()
      return
    }
    document.addEventListener('visibilitychange', () => {
      // A short pause lets the note being typed finish saving first.
      if (document.visibilityState === 'hidden') window.setTimeout(() => window.location.reload(), 1500)
    })
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
