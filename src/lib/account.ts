import { createContext, useContext } from 'react'
import { assets } from './assets'
import { store } from './db'
import { enterDemo, inDemo } from './demoMode'
import { flushEditors, pauseSync, syncBeforeSignOut } from './sync'

/**
 * Who is signed in on this device, and which browser database holds their notes.
 *
 * Each account's notes live in a database of their own, opened only after the server has said who is signed in.
 * The one exception is the admin's first sign-in on a device that already has Notes' old single database: he
 * adopts it in place, so its unsent changes and its sync position carry over and nothing is downloaded again.
 * Nobody else ever opens that database.
 */

export interface Account {
  id: string
  username: string
  displayName: string
  status: 'pending' | 'approved' | 'declined'
  role: 'admin' | 'user'
}

export interface Me {
  account: Account | null
  tidalUrl: string
}

export interface Databases {
  notes: string
  assets: string
}

/** An account whose database was kept at a sign-out it didn't choose, because it holds changes the server hasn't got. */
export interface Kept {
  accountId: string
  displayName: string
  count: number
}

/** The database this app used before there were accounts. */
export const LEGACY: Databases = { notes: 'folio', assets: 'folio-assets' }

const ADOPTED = 'folio.adopted'
const CACHED = 'folio.account'
const KEPT = 'folio.kept'
const API = `${import.meta.env.BASE_URL}api`
const ME_TIMEOUT_MS = 10_000

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null) {
  // The demo is not an account: nothing it does may touch what account mode reads at the next sign-in.
  if (inDemo()) return
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Without storage this device simply asks again next time.
  }
}

export function accountKey(base: string, accountId: string): string {
  return `${base}.${accountId}`
}

/* ---------- Who the server says is signed in ---------- */

/** Asks this server who is signed in. 'offline' for anything that is not a plain answer, so nobody is signed out by a bad moment. */
export async function fetchMe(): Promise<Me | 'offline'> {
  // A server that never answers must not leave a check hanging for ever.
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), ME_TIMEOUT_MS)
  try {
    const res = await fetch(`${API}/me`, { cache: 'no-store', redirect: 'manual', credentials: 'same-origin', signal: stop.signal })
    if (!res.ok || res.type === 'opaqueredirect') return 'offline'
    const body = (await res.json()) as Partial<Me> | null
    if (!body || typeof body !== 'object' || !('account' in body)) return 'offline'
    return { account: body.account ?? null, tidalUrl: typeof body.tidalUrl === 'string' ? body.tidalUrl : '' }
  } catch {
    return 'offline'
  } finally {
    clearTimeout(timer)
  }
}

/* ---------- Which databases are open ---------- */

let current: Databases | null = null
let currentId: string | null = null

/** Every database the demo makes starts with this; nothing else ever does. */
export const DEMO_PREFIX = 'folio-demo-'

/** The signed-out demo's databases, and no others. Once this page is the demo, it can only ever work in these. */
export function setDemoDatabases(names: Databases): void {
  if (!names.notes.startsWith(DEMO_PREFIX) || !names.assets.startsWith(DEMO_PREFIX)) throw new Error('Not a demo database.')
  enterDemo()
  setDatabases(names, null)
}

/** The demo has no account and no database of its own to sign out of, adopt or delete: refuse, rather than risk one. */
function refuseInDemo(): void {
  if (inDemo()) throw new Error('The demo has no account.')
}

/** Names the databases this page works in. Anything open under other names is closed first. */
export function setDatabases(names: Databases, accountId: string | null = null): void {
  if (inDemo() && (!names.notes.startsWith(DEMO_PREFIX) || !names.assets.startsWith(DEMO_PREFIX))) {
    throw new Error('The demo works in its own databases only.')
  }
  if (current && (current.notes !== names.notes || current.assets !== names.assets)) {
    void store.close()
    void assets.close()
  }
  current = { notes: names.notes, assets: names.assets }
  currentId = accountId
}

export function databaseNames(): Databases {
  if (!current) throw new Error('No account is open yet.')
  return current
}

/** The account whose database is open, when the page knows it. */
export function openAccountId(): string | null {
  return currentId
}

async function closeDatabases(): Promise<void> {
  await Promise.all([store.close(), assets.close()])
  current = null
  currentId = null
}

function namedFor(accountId: string): Databases {
  return { notes: `${LEGACY.notes}:${accountId}`, assets: `${LEGACY.assets}:${accountId}` }
}

/**
 * Whether this browser has the old single database with something in it. An empty or missing one is never adopted:
 * only a database that holds notes, notebooks or unsent changes is the admin's to take over. Where the browser can't
 * say, assume it does: opening it is harmless, leaving it behind is not.
 */
async function hasLegacy(): Promise<boolean> {
  try {
    if (typeof indexedDB.databases === 'function' && !(await indexedDB.databases()).some((d) => d.name === LEGACY.notes)) return false
  } catch {
    // Fall through to looking inside.
  }
  return legacyHasContent()
}

/** Looks inside the old database without ever creating it: a database that did not exist is left as it was. */
function legacyHasContent(): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    let absent = false
    const finish = (answer: boolean, db?: IDBDatabase) => {
      db?.close()
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(answer)
    }
    // A delete still waiting on another tab holds this open for a while: don't hold the sign-in up for it.
    const timer = setTimeout(() => finish(true), 3000)
    let req: IDBOpenDBRequest
    try {
      req = indexedDB.open(LEGACY.notes)
    } catch {
      return finish(true)
    }
    req.onupgradeneeded = () => {
      // Opening made a new, empty database: there was none. Stop that happening.
      absent = true
      req.transaction?.abort()
    }
    req.onerror = () => finish(!absent)
    req.onblocked = () => {}
    req.onsuccess = () => {
      const db = req.result
      if (done) return db.close()
      const names = ['notebooks', 'notes', 'docs', 'outbox'].filter((n) => db.objectStoreNames.contains(n))
      if (!names.length) return finish(false, db)
      let left = names.length
      let found = false
      try {
        const tx = db.transaction(names, 'readonly')
        tx.onerror = tx.onabort = () => finish(true, db)
        for (const name of names) {
          const count = tx.objectStore(name).count()
          count.onsuccess = () => {
            if (count.result > 0) found = true
            if (--left === 0) finish(found, db)
          }
        }
      } catch {
        finish(true, db)
      }
    }
  })
}

/** The admin takes over the old database as it stands: its sync position moves to his own keys, and the old keys go. */
function adopt(accountId: string) {
  const syncKey = accountKey('folio.sync', accountId)
  const old = read('folio.sync')
  if (old && read(syncKey) === null) {
    try {
      const was = JSON.parse(old) as Record<string, unknown>
      // Never the token: the session is a cookie now.
      const kept = { available: was.available, device: was.device, server: was.server, seq: was.seq }
      write(syncKey, JSON.stringify(kept))
    } catch {
      // A sync state that can't be read starts over, which only costs a full sync.
    }
  }
  moveSummaries(accountId)
  for (const base of ['folio.assets.wanted', 'folio.seeded']) {
    const value = read(base)
    if (value !== null && read(accountKey(base, accountId)) === null) write(accountKey(base, accountId), value)
  }
  // What was copied is the only copy that counts from now on. Left behind, the old sync position would outlive this
  // database: after a sign-out the next adoption would pair that position with a database that came back empty, and
  // notes changed before it would never be downloaded again. (It also took the token's place as the thing to remove.)
  for (const base of ['folio.sync', 'folio.assets.wanted', 'folio.seeded']) write(base, null)
  write(ADOPTED, accountId)
}

/** Summaries kept before there were accounts (`folio.summary.<note>`) were the admin's: they move under his id. */
function moveSummaries(accountId: string) {
  try {
    const base = 'folio.summary.'
    const old: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      // A per-account key has a dot after the id; an old one is the prefix and a note id, which has none.
      if (key?.startsWith(base) && !key.slice(base.length).includes('.')) old.push(key)
    }
    for (const key of old) {
      const value = localStorage.getItem(key)
      if (value !== null) localStorage.setItem(`${accountKey('folio.summary', accountId)}.${key.slice(base.length)}`, value)
      localStorage.removeItem(key)
    }
  } catch {
    // Summaries are read from the server again.
  }
}

/** Which databases hold this account's notes, deciding (and recording) the admin's adoption of the old one. */
export async function chooseDatabases(account: Account): Promise<Databases> {
  refuseInDemo()
  if (account.role !== 'admin') return namedFor(account.id)
  const adopted = read(ADOPTED)
  if (adopted === account.id) return { ...LEGACY }
  if (adopted === null && (await hasLegacy())) {
    adopt(account.id)
    return { ...LEGACY }
  }
  return namedFor(account.id)
}

/** Which databases an account already uses on this device: the same answer as before, without adopting anything new. */
function knownDatabases(account: Pick<Account, 'id' | 'role'>): Databases {
  return account.role === 'admin' && read(ADOPTED) === account.id ? { ...LEGACY } : namedFor(account.id)
}

/** Changes in the open databases that the server hasn't got: notes and notebooks, and pictures. */
export async function countUnsent(): Promise<number> {
  return (await store.unsentCount()) + (await assets.waitingCount())
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(name)
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      // Another tab still has it open: the delete goes through when that tab lets go, so don't wait for it.
      req.onblocked = () => resolve()
    } catch {
      resolve()
    }
  })
}

/** Removes an account's databases and the per-account keys that go with them. */
export async function deleteLocalData(accountId: string, names: Databases): Promise<void> {
  refuseInDemo()
  if (current && (current.notes === names.notes || current.assets === names.assets)) await closeDatabases()
  await deleteDatabase(names.notes)
  await deleteDatabase(names.assets)
  for (const base of ['folio.sync', 'folio.assets.wanted', 'folio.seeded']) write(accountKey(base, accountId), null)
  forgetKept(accountId)
  // The kept summaries hold the notes' text, so they go with the database.
  try {
    const prefix = `${accountKey('folio.summary', accountId)}.`
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (key?.startsWith(prefix)) localStorage.removeItem(key)
    }
  } catch {
    // Without storage there is nothing kept.
  }
}

/* ---------- Other tabs of the same account ---------- */

/**
 * A sign-out deletes the account's database, and another tab of the same account may have typing in it. So the tab
 * signing out asks the others, over a channel per account, to write out their editors, finish syncing and close their
 * databases first. Each tab answers at once ('here'), then again when it has let go ('released'); when the sign-out ends
 * they are told how ('finished') and reload.
 */
type TabMessage =
  | { type: 'asking'; from: string }
  | { type: 'here'; to: string }
  | { type: 'released'; to: string }
  | { type: 'finished'; from: string }

const TAB = Math.random().toString(36).slice(2) + Date.now().toString(36)
/** How long a tab has to say it is there. A healthy one answers in a moment. */
export const TAB_ANSWER_MS = 2000
/** How long a tab that is there has to finish its last sync. */
export const TAB_RELEASE_MS = 20_000

function channelFor(accountId: string): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === 'function' ? new BroadcastChannel(`folio.tabs.${accountId}`) : null
  } catch {
    return null
  }
}

let signingOut = false

/**
 * Each tab with the account open holds a shared lock named for it, so a sign-out can tell at once whether there are
 * other tabs, without waiting to hear. Where the browser has no locks, it asks and waits.
 */
const lockName = (accountId: string) => `folio.tab.${accountId}`
let ownLock: string | null = null

function holdTabLock(accountId: string): () => void {
  try {
    if (!navigator.locks) return () => {}
    const name = lockName(accountId)
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    void navigator.locks.request(name, { mode: 'shared' }, () => held).catch(() => {})
    ownLock = name
    return () => {
      if (ownLock === name) ownLock = null
      release()
    }
  } catch {
    return () => {}
  }
}

/** Whether another tab has this account open: null when the browser can't say. */
async function othersOpen(accountId: string): Promise<boolean | null> {
  try {
    if (!navigator.locks) return null
    const name = lockName(accountId)
    const others = ((await navigator.locks.query()).held ?? []).filter((l) => l.name === name).length - (ownLock === name ? 1 : 0)
    return others > 0
  } catch {
    return null
  }
}

/**
 * Answers other tabs' sign-outs for the open account. The returned function stops listening. `reload` is what happens
 * once a tab that asked has finished (or given up): the page starts over, as signed out or as before.
 */
export function watchSignOuts(accountId: string, reload: () => void = () => window.location.reload()): () => void {
  const channel = channelFor(accountId)
  if (!channel) return () => {}
  const releaseLock = holdTabLock(accountId)
  let letGo = false
  channel.onmessage = (event: MessageEvent<TabMessage>) => {
    const msg = event.data
    // Not this tab's own sign-out: a channel object doesn't hear itself, but this tab has two.
    if (!msg || typeof msg !== 'object' || (msg as { from?: string }).from === TAB) return
    if (msg.type === 'asking') {
      channel.postMessage({ type: 'here', to: msg.from } satisfies TabMessage)
      // A tab that is signing out itself has already written out and synced what it has.
      if (signingOut || letGo) return void channel.postMessage({ type: 'released', to: msg.from } satisfies TabMessage)
      void (async () => {
        try {
          await syncBeforeSignOut()
        } catch (err) {
          console.error(err)
        }
        // Whatever happened, let go: the other tab is about to delete the database.
        letGo = true
        pauseSync()
        await closeDatabases().catch(() => {})
        channel.postMessage({ type: 'released', to: msg.from } satisfies TabMessage)
      })()
    } else if (msg.type === 'finished' && letGo) {
      reload()
    }
  }
  return () => {
    channel.onmessage = null
    channel.close()
    releaseLock()
  }
}

/** What the other tabs said: none was there, all let go, or one was there and did not finish in time. */
type Others = 'none' | 'released' | 'busy'

/** Asks the other tabs of this account to let go, and waits for them (see `TAB_ANSWER_MS` and `TAB_RELEASE_MS`). */
async function askOtherTabs(accountId: string, channel: BroadcastChannel | null): Promise<Others> {
  if (!channel || (await othersOpen(accountId)) === false) return 'none'
  let heard = 0
  let released = 0
  let wake: () => void = () => {}
  channel.onmessage = (event: MessageEvent<TabMessage>) => {
    const msg = event.data
    if (!msg || typeof msg !== 'object' || (msg as { to?: string }).to !== TAB) return
    if (msg.type === 'here') heard++
    if (msg.type === 'released') released++
    wake()
  }
  const until = (done: () => boolean, ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms)
      wake = () => {
        if (done()) {
          clearTimeout(timer)
          resolve()
        }
      }
      wake()
    })
  channel.postMessage({ type: 'asking', from: TAB } satisfies TabMessage)
  // Several tabs answer one after another; a short pause after the first lets the rest in.
  await until(() => heard > 0, TAB_ANSWER_MS)
  if (heard === 0) return 'none'
  await new Promise((r) => setTimeout(r, 50))
  await until(() => released >= heard, TAB_RELEASE_MS)
  return released >= heard ? 'released' : 'busy'
}

/* ---------- A sign-out the person chose ---------- */

/** Every cached summary on this device, whoever's: they hold notes' text, and leave with the account. */
function forgetSummaries() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (key?.startsWith('folio.summary.')) localStorage.removeItem(key)
    }
  } catch {
    // Without storage there is nothing kept.
  }
}

/**
 * Signs this device out. Other tabs of the account let go of its database first. Unsent changes are sent; if some
 * can't be, `ask` says so and nothing is touched unless the answer is yes. The server is told before anything is
 * deleted, so a failed request leaves everything as it was (and throws, for the caller to say so).
 */
export async function signOutHere(account: Account, ask: (question: string) => Promise<boolean>): Promise<'signed-out' | 'stayed'> {
  refuseInDemo()
  const names = knownDatabases(account)
  setDatabases(names, account.id)
  const channel = channelFor(account.id)
  let done = false
  signingOut = true
  try {
    const others = await askOtherTabs(account.id, channel)
    await syncBeforeSignOut()
    const unsent = await countUnsent()
    const another = others === 'busy' ? ' Another tab is open for this account and may have changes of its own.' : ''
    const question = `${changesText(unsent)} ${unsent === 1 ? "hasn't" : "haven't"} reached the server. Sign out anyway?${another}`
    if (unsent > 0 && !(await ask(question))) return 'stayed'
    // A redirect answered by some other page must not count as signed out.
    const res = await fetch(`${API}/logout`, { method: 'POST', cache: 'no-store', redirect: 'manual', credentials: 'same-origin' })
    if (!res.ok || res.type === 'opaqueredirect') throw new Error(`Sign-out was refused (${res.status}).`)
    await deleteLocalData(account.id, names)
    if (read(ADOPTED) === account.id) write(ADOPTED, null)
    forgetSummaries()
    write(CACHED, null)
    done = true
    return 'signed-out'
  } finally {
    signingOut = false
    // The other tabs reload either way: signed out, or back to how they were.
    channel?.postMessage({ type: 'finished', from: TAB } satisfies TabMessage)
    channel?.close()
    if (done) window.location.assign('./')
  }
}

/* ---------- A sign-out the person didn't make ---------- */

export function keptChanges(): Kept[] {
  try {
    const list = JSON.parse(read(KEPT) ?? '[]') as unknown
    if (!Array.isArray(list)) return []
    return list.filter(
      (k): k is Kept =>
        !!k && typeof k.accountId === 'string' && typeof k.displayName === 'string' && typeof k.count === 'number',
    )
  } catch {
    return []
  }
}

function saveKept(list: Kept[]) {
  write(KEPT, list.length ? JSON.stringify(list) : null)
}

export function forgetKept(accountId: string): void {
  const list = keptChanges()
  if (list.some((k) => k.accountId === accountId)) saveKept(list.filter((k) => k.accountId !== accountId))
}

export function changesText(n: number): string {
  return n === 1 ? '1 change' : `${n} changes`
}

export function keptNotice(k: Kept): string {
  return `You were signed out. ${changesText(k.count)} on this device ${k.count === 1 ? "hasn't" : "haven't"} reached the server yet; sign in again as ${k.displayName} to send them.`
}

/**
 * The server ended this device's session. Unsent changes keep their database (only this account can open it, at its
 * next sign-in); with none, the database goes as it does at a sign-out the person chose.
 */
export async function signedOutElsewhere(account: Pick<Account, 'id' | 'role' | 'displayName'>): Promise<string | null> {
  const names = knownDatabases(account)
  setDatabases(names, account.id)
  let count = 0
  try {
    // The last typing is still in the editor; written out first it is counted, and kept with the rest.
    await flushEditors()
    count = await countUnsent()
  } catch (err) {
    // If the database can't be read, it is left alone rather than deleted.
    console.error(err)
    await closeDatabases()
    write(CACHED, null)
    return null
  }
  write(CACHED, null)
  if (count > 0) {
    await closeDatabases()
    saveKept([
      ...keptChanges().filter((k) => k.accountId !== account.id),
      { accountId: account.id, displayName: account.displayName, count },
    ])
    return keptNotice({ accountId: account.id, displayName: account.displayName, count })
  }
  await deleteLocalData(account.id, names)
  return null
}

/* ---------- Who is signed in, for the components ---------- */

export const AccountContext = createContext<Account | null>(null)

export function useAccount(): Account | null {
  return useContext(AccountContext)
}

/** Where Tidal is, for links to its pages ('' when this server doesn't say). */
export const TidalUrlContext = createContext<string>('')

export function useTidalUrl(): string {
  return useContext(TidalUrlContext)
}

/* ---------- Starting up ---------- */

export type Boot =
  | { kind: 'app'; account: Account; tidalUrl: string | null }
  | { kind: 'front'; account: Account | null; notice: string | null; kept: Kept[] } // account set only when pending

/** What the signed-out demo is told: the sign-in message to show, and the waiting account if there is one. */
export type FrontBoot = Extract<Boot, { kind: 'front' }>

function noticeOf(params: URLSearchParams): string | null {
  if (params.get('signin') !== 'failed') return null
  const reason = params.get('reason')
  if (reason === 'unreachable') return "Tidal can't be reached right now. Try again in a little while."
  if (reason === 'busy') return 'Too many sign-in attempts. Try again in a few minutes.'
  return "Signing in didn't finish. Try again."
}

/** The sign-in result is shown once: take it out of the address so a reload doesn't show it again. */
function takeOutOfAddress(params: URLSearchParams) {
  if (!params.has('signin') && !params.has('reason')) return
  params.delete('signin')
  params.delete('reason')
  const query = params.toString()
  try {
    history.replaceState(history.state, '', location.pathname + (query ? `?${query}` : '') + location.hash)
  } catch {
    // The address stays as it is.
  }
}

function cachedAccount(): Account | null {
  try {
    const c = JSON.parse(read(CACHED) ?? 'null') as Partial<Account> | null
    if (!c || typeof c.id !== 'string' || typeof c.displayName !== 'string') return null
    return {
      id: c.id,
      username: typeof c.username === 'string' ? c.username : '',
      displayName: c.displayName,
      role: c.role === 'admin' ? 'admin' : 'user',
      status: 'approved',
    }
  } catch {
    return null
  }
}

function cache(a: Account) {
  write(CACHED, JSON.stringify({ id: a.id, username: a.username, displayName: a.displayName, role: a.role }))
}

/** Decides what the page shows, and opens the signed-in account's database (and no other) when it shows the app. */
export async function boot(search: string): Promise<Boot> {
  const params = new URLSearchParams(search)
  const notice = noticeOf(params)
  takeOutOfAddress(params)

  const me = await fetchMe()
  if (me !== 'offline') {
    const a = me.account
    if (a && a.status === 'approved') {
      const names = await chooseDatabases(a)
      setDatabases(names, a.id)
      cache(a)
      // Whatever was kept for this account is sent by the sync that follows.
      forgetKept(a.id)
      return { kind: 'app', account: a, tidalUrl: me.tidalUrl }
    }
    if (a && a.status === 'pending') return { kind: 'front', account: a, notice, kept: keptChanges() }
    // The server doesn't know this device any more (or the account was declined).
    const was = cachedAccount()
    if (was) await signedOutElsewhere(was)
    return { kind: 'front', account: null, notice, kept: keptChanges() }
  }

  const was = cachedAccount()
  if (was) {
    setDatabases(knownDatabases(was), was.id)
    return { kind: 'app', account: was, tidalUrl: null }
  }
  return { kind: 'front', account: null, notice, kept: keptChanges() }
}
