import { useSyncExternalStore } from 'react'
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
  | 'locked' // needs the server password
  | 'gate' // something in front of the server (e.g. Cloudflare Access) wants a sign-in
  | 'syncing'
  | 'synced'
  | 'offline'
  | 'error'

interface Saved {
  /** Whether this app has ever found a sync server at its own address. */
  available: boolean
  /** Sign-in token from the server. The password itself is never stored. */
  token: string | null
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

function load(): Saved {
  const fresh: Saved = { available: false, token: null, device: uid(), server: null, seq: 0 }
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return { ...fresh, ...(JSON.parse(raw) as Partial<Saved>) }
  } catch {
    // Fall through to a fresh state.
  }
  return fresh
}

let saved = load()

function persist(patch: Partial<Saved>) {
  saved = { ...saved, ...patch }
  try {
    localStorage.setItem(KEY, JSON.stringify(saved))
  } catch {
    // Without storage, sync simply starts over next time.
  }
}

persist({})

let state: SyncState = saved.available ? (saved.token ? 'offline' : 'locked') : 'off'
const stateListeners = new Set<() => void>()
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

async function flushEditors() {
  await Promise.all([...editorFlushers].map((fn) => fn().catch(() => {})))
}

/* ---------- Pictures ---------- */

type Outcome = 'ok' | 'offline' | 'locked' | 'gate' | 'error'

const WANTED = 'folio.assets.wanted'
const assetListeners = new Set<(ids: string[]) => void>()

/** Pictures that notes on this device refer to but that have not been fetched yet. */
function wanted(): Set<string> {
  try {
    const list = JSON.parse(localStorage.getItem(WANTED) ?? 'null') as unknown
    if (Array.isArray(list)) return new Set(list.filter((id): id is string => typeof id === 'string'))
  } catch {
    // Fall through: look at every note again.
  }
  return new Set()
}

function saveWanted(ids: Set<string>) {
  try {
    localStorage.setItem(WANTED, JSON.stringify([...ids]))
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

/** Calls this server's API as the signed-in device; null when there is no server or no sign-in. */
export async function serverFetch(path: string, init: RequestInit = {}): Promise<Response | null> {
  if (!saved.available || !saved.token) return null
  return fetch(`${API}${path}`, {
    ...init,
    redirect: 'manual',
    cache: 'no-store',
    headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${saved.token}` },
  })
}

/** How full the server's notes disk is, or null if there is no server or it can't be reached. */
export async function fetchStorage(): Promise<StorageInfo | null> {
  if (!saved.available || !saved.token) return null
  try {
    const res = await fetch(`${API}/storage`, {
      headers: { Authorization: `Bearer ${saved.token}` },
      redirect: 'manual',
      cache: 'no-store',
    })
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
  if (!ids.length) return
  const list = wanted()
  ids.forEach((id) => list.add(id))
  saveWanted(list)
  if (saved.available && saved.token) void syncNow()
}

async function assetRequest(method: string, id: string, body?: BodyInit, type?: string): Promise<Response | Outcome> {
  let res: Response
  try {
    res = await fetch(`${API}/asset/${id}`, {
      method,
      redirect: 'manual',
      headers: { Authorization: `Bearer ${saved.token}`, ...(type ? { 'Content-Type': type } : {}) },
      body,
    })
  } catch {
    return 'offline'
  }
  if (res.type === 'opaqueredirect') return 'gate'
  if (res.status === 401) return 'locked'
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
  if (!saved.token) {
    setState('locked')
    return
  }

  setState('syncing')
  const changed = new Set<string>()
  let conflicts = 0

  // The first sync after pictures began to be stored separately looks through every note for ones to fetch.
  let scanned = false
  try {
    scanned = localStorage.getItem(WANTED) != null
  } catch {
    scanned = true
  }
  if (!scanned) saveWanted(new Set(await store.docRefs()))

  let finished = false
  for (let round = 0; round < 500; round++) {
    await flushEditors()
    const sent = await sendAssets()
    if (sent !== 'ok') {
      if (sent === 'locked') persist({ token: null })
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
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${saved.token}` },
        body,
      })
    } catch {
      setState('offline')
      break
    }
    if (res.type === 'opaqueredirect') {
      setState('gate')
      break
    }
    if (res.status === 401) {
      persist({ token: null })
      setState('locked')
      break
    }
    if (res.status === 409) {
      // A different server, or its data was replaced: start over and send everything.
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
    if (fetched === 'locked') persist({ token: null })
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
    } while (again && saved.token)
  } catch (err) {
    console.error(err)
    setState('error')
  } finally {
    running = false
  }
}

/** Something changed on this device: sync shortly, once typing pauses. */
function poke() {
  if (!saved.available || !saved.token) return
  window.clearTimeout(timer)
  timer = window.setTimeout(() => void syncNow(), 2500)
}

export type SignInResult = 'ok' | 'wrong' | 'blocked' | 'unreachable'

/** Exchange the server password for a token kept on this device. */
export async function signIn(password: string): Promise<SignInResult> {
  let res: Response
  try {
    res = await fetch(`${API}/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, device: saved.device }),
    })
  } catch {
    return 'unreachable'
  }
  if (res.type === 'opaqueredirect') {
    setState('gate')
    return 'unreachable'
  }
  if (res.status === 401) return 'wrong'
  if (res.status === 429) return 'blocked'
  if (!res.ok) return 'unreachable'
  const body = (await res.json()) as { token: string }
  persist({ token: body.token })
  void syncNow()
  return 'ok'
}

/** Stop syncing on this device. Notes already here stay here. */
export function signOut() {
  persist({ token: null })
  setState(saved.available ? 'locked' : 'off')
}

/**
 * Leave the app briefly so that whatever guards the server can ask for a
 * sign-in; the server then sends the browser straight back.
 */
export function passGate() {
  window.location.assign(`${API}/return`)
}

/** Start syncing, and keep it up while the app is open. */
export function startSync(): () => void {
  onLocalChange(poke)
  onNewAsset(poke)
  void syncNow()
  const wake = () => {
    if (saved.available && document.visibilityState === 'visible') void syncNow()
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
