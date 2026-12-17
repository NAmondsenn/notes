import { useSyncExternalStore } from 'react'
import { accountKey, fetchMe, type Account } from './account'
import { assets, onNewAsset } from './assets'
import { onLocalChange, store, type Accepted, type RemoteChange } from './db'
import { uid } from './util'

/**
 * Sync with the Notes server, when the app is being served by one.
 *
 * Every device keeps its full copy in IndexedDB and works offline. A sync
 * sends the changes made here and receives the changes made elsewhere. Each
 * change says which server version it was based on, so the server can tell
 * when two devices edited the same note separately; `store.applyRemote` then
 * keeps both versions rather than letting one overwrite the other.
 */

export type SyncState =
  | 'off' // not served by a Notes server
  | 'locked' // signed out
  | 'syncing'
  | 'synced'
  | 'offline'
  | 'error'

interface Saved {
  /** Whether this app has ever found a sync server at its own address. */
  available: boolean
  /** Identifies this browser to the server. */
  device: string
  /** Which server `seq` belongs to. */
  server: string | null
  /** The server's change counter as of the last sync. */
  seq: number
}

interface Reply {
  id: string
  seq: number
  more: boolean
  accepted: Accepted[]
  changes: RemoteChange[]
}

export interface RemoteUpdate {
  /** Notes and notebooks that changed on this device because of the sync. */
  ids: string[]
  /** How many notes had to be kept as a conflicted copy. */
  conflicts: number
}

const KEY = 'folio.sync'
const API = `${import.meta.env.BASE_URL}api`
const MAX_PUSH_CHARS = 6_000_000

/** The signed-in account. Nothing here syncs until `startSync` has been told who it is. */
let accountId: string | null = null

function load(id: string): Saved {
  const fresh: Saved = { available: false, device: uid(), server: null, seq: 0 }
  try {
    const raw = localStorage.getItem(accountKey(KEY, id))
    if (raw) {
      const { available, device, server, seq } = JSON.parse(raw) as Partial<Saved>
      return {
        available: available === true,
        device: typeof device === 'string' ? device : fresh.device,
        server: typeof server === 'string' ? server : null,
        seq: typeof seq === 'number' ? seq : 0,
      }
    }
  } catch {
    // Fall through to a fresh state.
  }
  return fresh
}

let saved: Saved = { available: false, device: '', server: null, seq: 0 }

function persist(patch: Partial<Saved>) {
  saved = { ...saved, ...patch }
  if (!accountId) return
  try {
    localStorage.setItem(accountKey(KEY, accountId), JSON.stringify(saved))
  } catch {
    // Without storage, sync simply starts over next time.
  }
}

let state: SyncState = 'off'
const stateListeners = new Set<() => void>()
const signedOutListeners = new Set<() => void>()
const noticeListeners = new Set<(text: string) => void>()
const remoteListeners = new Set<(update: RemoteUpdate) => void>()
const editorFlushers = new Set<() => Promise<void>>()
const replaced = new Set<string>()

function setState(next: SyncState) {
  if (state === next) return
  state = next
  stateListeners.forEach((fn) => fn())
}

export function useSyncState(): SyncState {
  return useSyncExternalStore(
    (fn) => {
      stateListeners.add(fn)
      return () => stateListeners.delete(fn)
    },
    () => state,
  )
}

/** Be told when the server says this device is no longer signed in. */
export function onSignedOut(fn: () => void): () => void {
  signedOutListeners.add(fn)
  return () => signedOutListeners.delete(fn)
}

/** Be told something the person should read about syncing (for now, a picture refused for lack of space). */
export function onSyncNotice(fn: (text: string) => void): () => void {
  noticeListeners.add(fn)
  return () => noticeListeners.delete(fn)
}

export function onRemoteUpdate(fn: (update: RemoteUpdate) => void): () => void {
  remoteListeners.add(fn)
  return () => remoteListeners.delete(fn)
}

/**
 * The open editor registers a way to write out what is being typed, so a sync
 * always compares against the latest text.
 */
export function registerEditorFlush(fn: () => Promise<void>): () => void {
  editorFlushers.add(fn)
  return () => editorFlushers.delete(fn)
}

/** True if a sync has just replaced this note, so an editor still showing the old text must not save it back. */
export function wasReplaced(id: string): boolean {
  return replaced.has(id)
}

export function clearReplaced(id: string) {
  replaced.delete(id)
}

/** Writes out whatever the open editors are holding. */
export async function flushEditors() {
  await Promise.all([...editorFlushers].map((fn) => fn().catch(() => {})))
}

/* ---------- Pictures ---------- */

type Outcome = 'ok' | 'offline' | 'locked' | 'error'

const WANTED = 'folio.assets.wanted'
const wantedKey = () => accountKey(WANTED, accountId ?? '')
const assetListeners = new Set<(ids: string[]) => void>()

/** Pictures that notes on this device refer to but that have not been fetched yet. */
function wanted(): Set<string> {
  try {
    const list = JSON.parse(localStorage.getItem(wantedKey()) ?? 'null') as unknown
    if (Array.isArray(list)) return new Set(list.filter((id): id is string => typeof id === 'string'))
  } catch {
    // Fall through: look at every note again.
  }
  return new Set()
}

function saveWanted(ids: Set<string>) {
  try {
    localStorage.setItem(wantedKey(), JSON.stringify([...ids]))
  } catch {
    // They will be looked for again when a note that needs them is opened.
  }
}

/** Be told when pictures that were missing have arrived. */
export function onAssets(fn: (ids: string[]) => void): () => void {
  assetListeners.add(fn)
  return () => assetListeners.delete(fn)
}

export interface StorageInfo {
  /** Bytes, for the disk the notes are kept on. */
  total: number
  used: number
  available: number
}

/**
 * Asks the server who is signed in, and compares with the account this page has open. A page must never go on
 * syncing as someone else: if another account has signed in on this browser since (the cookie is shared by
 * every tab), this page counts as signed out and leaves its database untouched. 'same' when it is still the
 * same account, 'locked' when it is not (listeners are told once), 'offline' when that couldn't be found out.
 */
type Refusal = 'locked' | 'offline' | 'error'

/** This page counts as signed out: the listeners are told once, and nothing more is sent from here. */
function tellSignedOut(): 'locked' {
  if (!toldSignedOut) {
    toldSignedOut = true
    signedOutListeners.forEach((fn) => fn())
  }
  return 'locked'
}

async function whoIsSignedIn(): Promise<'same' | Refusal> {
  const me = await fetchMe()
  if (me === 'offline') return 'offline'
  if (me.account === null || me.account.id !== accountId) return tellSignedOut()
  if (me.account.status === 'pending') window.location.reload()
  return 'same'
}

/**
 * A 401 means the session may have ended and a 403 that the account may be waiting for approval. Neither is taken
 * at its word: only the server's answer to /api/me signs anyone out. Gives 'locked' when the account is gone (or
 * is someone else now), 'offline' when that couldn't be found out, and 'error' when it is still signed in.
 */
let asking: Promise<Refusal> | null = null
let toldSignedOut = false

function checkSignedIn(): Promise<Refusal> {
  return (asking ??= whoIsSignedIn()
    .then((who): Refusal => (who === 'same' ? 'error' : who))
    .finally(() => {
      asking = null
    }))
}

/** Looks at a reply for the two statuses that mean the sign-in may have changed. */
function watch(res: Response): Response {
  if (res.status === 401 || res.status === 403) {
    void checkSignedIn().then((outcome) => {
      if (outcome === 'locked') setState('locked')
    })
  }
  return res
}

/**
 * The server answers 409 account_changed when the cookie now belongs to another account than the one this page is
 * working for (another tab signed in as someone else). Nothing was read or written there; this page is signed out.
 */
async function accountChanged(res: Response): Promise<boolean> {
  if (res.status !== 409) return false
  const said = (await res.clone().json().catch(() => null)) as { error?: unknown } | null
  return said?.error === 'account_changed'
}

/** Every data request says which account the page is working for, so the server can refuse it if the cookie has moved on. */
function withAccount(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {}
  new Headers(headers).forEach((value, name) => (out[name] = value))
  out['X-Notes-Account'] = accountId ?? ''
  return out
}

/** Calls this server's API as the signed-in account (the session is a cookie); null when there is no server. */
export async function serverFetch(path: string, init: RequestInit = {}): Promise<Response | null> {
  if (!accountId || !saved.available) return null
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: withAccount(init.headers),
    redirect: 'manual',
    cache: 'no-store',
    credentials: 'same-origin',
  })
  if (await accountChanged(res)) {
    tellSignedOut()
    setState('locked')
    return res
  }
  return watch(res)
}

/** How full the server's notes disk is, or null if there is no server or it can't be reached. */
export async function fetchStorage(): Promise<StorageInfo | null> {
  if (!accountId || !saved.available) return null
  try {
    const res = await fetch(`${API}/storage`, { headers: withAccount(), redirect: 'manual', cache: 'no-store', credentials: 'same-origin' })
    if (await accountChanged(res)) {
      tellSignedOut()
      setState('locked')
      return null
    }
    watch(res)
    if (!res.ok) return null
    const b = (await res.json()) as Partial<StorageInfo>
    if (typeof b.total !== 'number' || typeof b.used !== 'number') return null
    return { total: b.total, used: b.used, available: b.available ?? b.total - b.used }
  } catch {
    return null
  }
}

/** A note has been opened that is missing these pictures: fetch them soon. */
export function needAssets(ids: string[]) {
  // With no account (the demo) there is no server to fetch from, and no list of its own to keep.
  if (!ids.length || !accountId) return
  const list = wanted()
  ids.forEach((id) => list.add(id))
  saveWanted(list)
  if (accountId && saved.available) void syncNow()
}

let toldNoSpace = false

async function assetRequest(method: string, id: string, body?: BodyInit, type?: string): Promise<Response | Outcome> {
  let res: Response
  try {
    // Never from the browser's cache: a picture is named by its contents, so on a shared device another account
    // could otherwise be handed this one's bytes by name.
    res = await fetch(`${API}/asset/${id}`, {
      method,
      redirect: 'manual',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: withAccount(type ? { 'Content-Type': type } : undefined),
      body,
    })
  } catch {
    return 'offline'
  }
  // Nothing redirects the API now: a redirect is something odd on the way, so it counts as not reaching the server.
  if (res.type === 'opaqueredirect') return 'offline'
  if (res.status === 401 || res.status === 403) return checkSignedIn()
  if (await accountChanged(res)) return tellSignedOut()
  if (method === 'PUT' && res.status === 507 && !toldNoSpace) {
    // The account is over its picture limit: say so once, and the picture stays here.
    toldNoSpace = true
    const said = (await res.clone().json().catch(() => null)) as { error?: unknown } | null
    if (typeof said?.error === 'string') noticeListeners.forEach((fn) => fn(said.error as string))
  }
  return res
}

/** How many times each picture has failed to upload this session, so one bad one is skipped rather than retried forever. */
const assetFails = new Map<string, number>()
const MAX_ASSET_TRIES = 3

/**
 * Give the server every picture it does not have yet. A problem reaching the
 * server stops the whole sync (so it is tried again later); a problem with one
 * particular picture only skips that picture, so the notes still sync and a
 * single bad upload can never hold everything up.
 */
async function sendAssets(): Promise<Outcome> {
  for (const id of await assets.waiting()) {
    if ((assetFails.get(id) ?? 0) >= MAX_ASSET_TRIES) continue
    const there = await assetRequest('HEAD', id)
    if (typeof there === 'string') return there
    if (there.status === 404) {
      const asset = await assets.get(id)
      if (!asset) {
        await assets.markSent(id)
        continue
      }
      const sent = await assetRequest('PUT', id, asset.data, asset.type)
      if (typeof sent === 'string') return sent
      if (!sent.ok) {
        assetFails.set(id, (assetFails.get(id) ?? 0) + 1)
        continue
      }
    } else if (!there.ok) {
      assetFails.set(id, (assetFails.get(id) ?? 0) + 1)
      continue
    }
    assetFails.delete(id)
    await assets.markSent(id)
  }
  return 'ok'
}

/** Fetch the pictures that notes here refer to. One that the server lacks so far is tried again next time. */
async function fetchAssets(extra: string[]): Promise<Outcome> {
  const list = wanted()
  extra.forEach((id) => list.add(id))
  const lacking = await assets.lacking([...list])
  const arrived: string[] = []
  let outcome: Outcome = 'ok'
  for (const id of lacking) {
    const res = await assetRequest('GET', id)
    if (typeof res === 'string') {
      outcome = res
      break
    }
    if (!res.ok) continue
    const data = await res.arrayBuffer()
    await assets.put({ id, type: res.headers.get('content-type') || 'image/png', data, at: Date.now() }, false)
    arrived.push(id)
  }
  const got = new Set(arrived)
  saveWanted(new Set(lacking.filter((id) => !got.has(id))))
  if (arrived.length) assetListeners.forEach((fn) => fn(arrived))
  return outcome
}

async function findServer(): Promise<boolean> {
  try {
    const res = await fetch(`${API}/status`, { cache: 'no-store', redirect: 'manual' })
    if (res.type === 'opaqueredirect') {
      // Something is guarding this address, so there is a server behind it.
      persist({ available: true })
      return true
    }
    if (!res.ok || !res.headers.get('content-type')?.includes('json')) return false
    const body = (await res.json()) as { folio?: unknown }
    if (!body.folio) return false
    persist({ available: true })
    return true
  } catch {
    return false
  }
}

let running = false
let again = false
let timer = 0

async function run(): Promise<void> {
  if (!saved.available && !(await findServer())) return
  if (state === 'locked') return

  // Before anything is sent: this page's account must still be the one the cookie belongs to.
  const who = await whoIsSignedIn()
  if (who !== 'same') {
    setState(who)
    return
  }

  setState('syncing')
  const changed = new Set<string>()
  let conflicts = 0

  // The first sync after pictures began to be stored separately looks through every note for ones to fetch.
  let scanned = false
  try {
    scanned = localStorage.getItem(wantedKey()) != null
  } catch {
    scanned = true
  }
  if (!scanned) saveWanted(new Set(await store.docRefs()))

  let finished = false
  for (let round = 0; round < 500; round++) {
    await flushEditors()
    const sent = await sendAssets()
    if (sent !== 'ok') {
      setState(sent)
      break
    }
    const batch = await store.readOutbox(MAX_PUSH_CHARS)
    const body =
      `{"since":${saved.seq},"server":${JSON.stringify(saved.server)},` +
      `"device":${JSON.stringify(saved.device)},"changes":[${batch.pieces.join(',')}]}`

    let res: Response
    try {
      res = await fetch(`${API}/sync`, {
        method: 'POST',
        redirect: 'manual',
        credentials: 'same-origin',
        headers: withAccount({ 'Content-Type': 'application/json' }),
        body,
      })
    } catch {
      setState('offline')
      break
    }
    if (res.type === 'opaqueredirect') {
      setState('offline')
      break
    }
    if (res.status === 401 || res.status === 403) {
      setState(await checkSignedIn())
      break
    }
    if (await accountChanged(res)) {
      // Nothing was read or written on the server; this page's database stays as it is, and the page counts as signed out.
      setState(tellSignedOut())
      break
    }
    if (res.status === 409) {
      // A different server, or its data was replaced: start over and send everything. But not when the cookie
      // now belongs to another account: that is a different server id for the wrong reason, and starting
      // over would push this account's notes into theirs.
      const who = await whoIsSignedIn()
      if (who !== 'same') {
        setState(who)
        break
      }
      const info = (await res.json()) as { id: string }
      await store.resetSync()
      persist({ server: info.id, seq: 0 })
      continue
    }
    if (!res.ok) {
      setState('error')
      break
    }

    const reply = (await res.json()) as Reply
    // Anything typed while the request was on its way counts as an unsent edit.
    await flushEditors()
    const result = await store.applyRemote(reply.accepted, batch.stamps, reply.changes)
    persist({ server: reply.id, seq: reply.seq })
    result.changed.forEach((id) => changed.add(id))
    conflicts += result.conflicts

    if (!reply.more && !batch.remaining) {
      finished = true
      break
    }
  }

  if (finished) {
    const fetched = await fetchAssets(await store.docRefs([...changed]))
    setState(fetched === 'ok' ? 'synced' : fetched)
  }
  if (state === 'syncing') setState('synced')
  // A conflicted copy is a new note that still has to be sent.
  if (conflicts) again = true
  if (changed.size) {
    changed.forEach((id) => replaced.add(id))
    remoteListeners.forEach((fn) => fn({ ids: [...changed], conflicts }))
  }
}

/** Callers waiting for the running sync to finish. */
const idleWaiters: (() => void)[] = []
function whenIdle(): Promise<void> {
  return running ? new Promise((resolve) => idleWaiters.push(resolve)) : Promise.resolve()
}

export async function syncNow(): Promise<void> {
  if (running) {
    again = true
    return
  }
  running = true
  try {
    do {
      again = false
      await run()
    } while (again && state !== 'locked')
  } catch (err) {
    console.error(err)
    setState('error')
  } finally {
    running = false
    idleWaiters.splice(0).forEach((fn) => fn())
  }
}

/**
 * A sync that is certain to include whatever has been typed so far, for sign-out: the open editors are written out
 * first, and a sync already running (which may have read the outbox before that) is waited for, then one more is made.
 */
export async function syncBeforeSignOut(): Promise<void> {
  await flushEditors()
  await whenIdle()
  await syncNow()
}

/**
 * Stops syncing from this page without signing anyone out: another tab is signing this account out and has asked this
 * one to let go of its databases. The page shows as signed out until it is told how that ended and reloads.
 */
export function pauseSync(): void {
  window.clearTimeout(timer)
  setState('locked')
}

/** Something changed on this device: sync shortly, once typing pauses. */
function poke() {
  if (!accountId || !saved.available || state === 'locked') return
  window.clearTimeout(timer)
  timer = window.setTimeout(() => void syncNow(), 2500)
}

/** Start syncing for this account, and keep it up while the app is open. */
export function startSync(account: Account): () => void {
  accountId = account.id
  saved = load(account.id)
  // The page was just served by this server, so it is there.
  persist({ available: true })
  toldSignedOut = false
  if (state === 'off' || state === 'locked') setState('offline')
  onLocalChange(poke)
  onNewAsset(poke)
  void syncNow()
  const wake = () => {
    if (state !== 'locked' && document.visibilityState === 'visible') void syncNow()
  }
  const interval = window.setInterval(wake, 30_000)
  document.addEventListener('visibilitychange', wake)
  window.addEventListener('online', wake)
  return () => {
    onLocalChange(null)
    onNewAsset(null)
    window.clearInterval(interval)
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', wake)
    window.removeEventListener('online', wake)
  }
}
