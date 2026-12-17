import { DEMO_PREFIX, setDemoDatabases, type Databases } from './account'

/**
 * The signed-out demo: the real app, working in a browser database that exists only for this page load.
 *
 * It is named `folio-demo-<random>` (notes, and pictures with `-assets`). Every boot deletes the demo databases an
 * earlier page left behind, and the page deletes its own as it closes, so a reload starts fresh. Nothing here ever
 * names an account database or the old `folio` ones: only names with the demo prefix are listed, opened or deleted.
 */

const LEFT_OPEN = new Promise<never>(() => {})

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(name)
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      // Another tab still has it open: the delete goes through when that tab lets go.
      req.onblocked = () => resolve()
    } catch {
      resolve()
    }
  })
}

/** The notes database a demo database belongs to: both of a page's databases share one lock. */
const lockOf = (name: string) => name.replace(/-assets$/, '')

/** Takes a lock for as long as this page lives, so a page starting later can tell this demo is still in use. */
function holdLock(name: string): void {
  try {
    if (navigator.locks) void navigator.locks.request(lockOf(name), () => LEFT_OPEN).catch(() => {})
  } catch {
    // Without locks a later page cannot tell, and clears every demo database.
  }
}

/** True unless another open page is using this demo database. */
async function unused(name: string): Promise<boolean> {
  try {
    if (!navigator.locks) return true
    return await navigator.locks.request(lockOf(name), { ifAvailable: true }, async (lock) => lock != null)
  } catch {
    return true
  }
}

/** Deletes the demo databases earlier pages left, except any that another page still has open. */
async function clearOld(): Promise<void> {
  try {
    if (typeof indexedDB.databases !== 'function') return
    const old = (await indexedDB.databases()).map((d) => d.name ?? '').filter((n) => n.startsWith(DEMO_PREFIX))
    for (const name of old) if (await unused(name)) await deleteDatabase(name)
  } catch {
    // A browser that cannot list databases leaves them to the page that made them.
  }
}

/** Opens a fresh demo: old ones cleared, this page's names chosen, and the clean-up at close arranged. */
export async function startDemo(): Promise<void> {
  await clearOld()
  const id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
  const names: Databases = { notes: `${DEMO_PREFIX}${id}`, assets: `${DEMO_PREFIX}${id}-assets` }
  setDemoDatabases(names)
  holdLock(names.notes)
  // Best effort: a closing page may not get to finish. A page kept for going back to (persisted) is still in use.
  window.addEventListener('pagehide', (event) => {
    if ((event as PageTransitionEvent).persisted) return
    void deleteDatabase(names.notes)
    void deleteDatabase(names.assets)
  })
}
