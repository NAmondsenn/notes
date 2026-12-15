import { createContext, useContext } from 'react'
import { assets } from './assets'
import { store } from './db'
import { syncBeforeSignOut } from './sync'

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

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null) {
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
  try {
    const res = await fetch(`${API}/me`, { cache: 'no-store', redirect: 'manual', credentials: 'same-origin' })
    if (!res.ok || res.type === 'opaqueredirect') return 'offline'
    const body = (await res.json()) as Partial<Me> | null
    if (!body || typeof body !== 'object' || !('account' in body)) return 'offline'
    return { account: body.account ?? null, tidalUrl: typeof body.tidalUrl === 'string' ? body.tidalUrl : '' }
  } catch {
    return 'offline'
  }
}

/* ---------- Which databases are open ---------- */

let current: Databases | null = null
let currentId: string | null = null

/** Names the databases this page works in. Anything open under other names is closed first. */
export function setDatabases(names: Databases, accountId: string | null = null): void {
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

/** Whether this browser has the old single database. Where the browser can't say, assume it does: opening it is harmless, leaving it behind is not. */
async function hasLegacy(): Promise<boolean> {
  try {
    if (typeof indexedDB.databases !== 'function') return true
    return (await indexedDB.databases()).some((d) => d.name === LEGACY.notes)
  } catch {
    return true
  }
}

/** The admin takes over the old database as it stands: only its sync position moves, as new keys. */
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
  // The old token is of no use any more, and scripts should never see it: take it out of the old state too.
  if (old) {
    try {
      const { token: _token, ...rest } = JSON.parse(old) as Record<string, unknown>
      write('folio.sync', JSON.stringify(rest))
    } catch {
      // Left as it is.
    }
  }
  moveSummaries(accountId)
  for (const base of ['folio.assets.wanted', 'folio.seeded']) {
    const value = read(base)
    if (value !== null && read(accountKey(base, accountId)) === null) write(accountKey(base, accountId), value)
  }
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
 * Signs this device out. Unsent changes are sent first; if some can't be, `ask` says so and nothing is touched unless
 * the answer is yes. The server is told before anything is deleted, so a failed request leaves everything as it was
 * (and throws, for the caller to say so).
 */
export async function signOutHere(account: Account, ask: (question: string) => Promise<boolean>): Promise<'signed-out' | 'stayed'> {
  const names = knownDatabases(account)
  setDatabases(names, account.id)
  await syncBeforeSignOut()
  const unsent = await countUnsent()
  if (unsent > 0 && !(await ask(`${changesText(unsent)} ${unsent === 1 ? "hasn't" : "haven't"} reached the server. Sign out anyway?`))) {
    return 'stayed'
  }
  // A redirect answered by some other page must not count as signed out.
  const res = await fetch(`${API}/logout`, { method: 'POST', cache: 'no-store', redirect: 'manual', credentials: 'same-origin' })
  if (!res.ok || res.type === 'opaqueredirect') throw new Error(`Sign-out was refused (${res.status}).`)
  await deleteLocalData(account.id, names)
  if (read(ADOPTED) === account.id) write(ADOPTED, null)
  forgetSummaries()
  write(CACHED, null)
  window.location.assign('./')
  return 'signed-out'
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

/* ---------- Starting up ---------- */

export type Boot =
  | { kind: 'app'; account: Account; tidalUrl: string | null }
  | { kind: 'front'; account: Account | null; notice: string | null; kept: Kept[] } // account set only when pending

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
