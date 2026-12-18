import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { AccountContext, TidalUrlContext, boot } from './lib/account'
import { ErrorBoundary } from './components/ErrorBoundary'
import { startDemo } from './lib/demo'
import './fonts.css'
import './styles.css'
import { recoverPages } from './editor/pagesRecovery'

// Before anything reads the setting, so a view that couldn't finish last time doesn't get another go.
recoverPages()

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

async function start() {
  const b = await boot(location.search)
  const root = createRoot(document.getElementById('root')!)
  if (b.kind === 'front') {
    // Signed out, or waiting: the real app on a database that lasts this page load only (see lib/demo.ts).
    await startDemo()
    root.render(
      <StrictMode>
        <ErrorBoundary demo>
          <App demo={b} />
        </ErrorBoundary>
      </StrictMode>,
    )
    return
  }
  root.render(
    <StrictMode>
      <ErrorBoundary>
        <AccountContext.Provider value={b.account}>
          <TidalUrlContext.Provider value={b.tidalUrl ?? ''}>
            <App account={b.account} tidalUrl={b.tidalUrl} />
          </TidalUrlContext.Provider>
        </AccountContext.Provider>
      </ErrorBoundary>
    </StrictMode>,
  )
}

start().catch((err) => {
  // Starting failed before the app opened: nothing was changed, so a reload can try again.
  console.error(err)
  createRoot(document.getElementById('root')!).render(<p>Notes could not start. Reload to try again.</p>)
})
