import { useSyncExternalStore } from 'react'
import { serverFetch } from './sync'

export interface TidalSubject {
  id: string
  name: string
  color: string
  /** The notebook this subject is in Notes. */
  itemId: string | null
  /** The flashcards deck behind this subject. Missing when Tidal is older than folders. */
  deckId?: string | null
}

export interface TidalSession {
  id: string
  name: string
  color: string
  endTime: number
  duration: number
  source: string | null
  detail: string | null
}

export interface TidalState {
  timer: {
    active: boolean
    paused: boolean
    /** Paused by Tidal because nothing happened for a while; carries on at the next activity. */
    idle: boolean
    elapsedMs: number
    source: string | null
    detail: string | null
    subject: TidalSubject | null
  }
  goalSecs: number
  /** The "Studying?" card's settings. Missing when Tidal is older than this app. */
  prompt?: { enabled: boolean; afterMins: number; snoozedUntil: number }
  subjects: TidalSubject[]
  sessions: TidalSession[]
  url: string | null
  /** The flashcards app's public address, for the Flashcards row. */
  flashcardsUrl?: string | null
}

export interface TidalSnapshot {
  data: TidalState | null
  /** Whether the last ask got an answer. Old data stays through a hiccup; the Flashcards row and the card must not. */
  reachable: boolean
  /** When the last answer came, so a running clock can count on from it. */
  syncedAt: number
}

const POLL_MS = 10_000

/*
 * One shared copy of what Tidal last said, asked for once however many parts of the app use it:
 * the pill, the "Studying?" card and the sidebar. It asks while at least one of them is mounted.
 */
let snapshot: TidalSnapshot = { data: null, reachable: false, syncedAt: 0 }
const listeners = new Set<() => void>()

function publish(patch: Partial<TidalSnapshot>) {
  const next = { ...snapshot, ...patch }
  if (next.data === snapshot.data && next.reachable === snapshot.reachable && next.syncedAt === snapshot.syncedAt) return
  snapshot = next
  for (const listener of [...listeners]) listener()
}

/** Takes Tidal's answer, from a poll or from a timer action. */
export function applyTidal(next: TidalState) {
  publish({ data: next, reachable: true, syncedAt: Date.now() })
}

async function load() {
  try {
    const res = await serverFetch('/tidal')
    if (!res) return publish({ data: null })
    if (res.ok) applyTidal(await res.json())
    else publish(res.status === 401 || res.status === 404 ? { reachable: false, data: null } : { reachable: false })
  } catch {
    // Offline: keep showing what we had.
    publish({ reachable: false })
  }
}

let stopPolling: (() => void) | null = null

function startPolling() {
  void load()
  const poll = window.setInterval(() => {
    if (document.visibilityState === 'visible') void load()
  }, POLL_MS)
  const onWake = () => {
    if (document.visibilityState === 'visible') void load()
  }
  window.addEventListener('focus', onWake)
  document.addEventListener('visibilitychange', onWake)
  stopPolling = () => {
    window.clearInterval(poll)
    window.removeEventListener('focus', onWake)
    document.removeEventListener('visibilitychange', onWake)
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) startPolling()
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      stopPolling?.()
      stopPolling = null
    }
  }
}

/** Tidal's state, shared; `apply` takes the answer to a timer action so every user sees it at once. */
export function useTidal() {
  const { data, reachable, syncedAt } = useSyncExternalStore(subscribe, () => snapshot)
  return { data, reachable, syncedAt, apply: applyTidal }
}

/**
 * Where a top-level folder's flashcards are, or null: Tidal not answering right now, no deck for it
 * yet, or no public address. Only a web address is ever linked.
 */
export function flashcardsHref(data: TidalState | null, reachable: boolean, folderId: string): string | null {
  if (!data || !reachable || !data.flashcardsUrl || !/^https?:\/\//i.test(data.flashcardsUrl)) return null
  const deckId = data.subjects.find((s) => s.itemId === folderId)?.deckId
  return deckId ? `${data.flashcardsUrl}/#/deck/${deckId}` : null
}
