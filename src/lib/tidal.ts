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
  /** Blank's public address, for "Test me on this". Missing when Blank is not set up in Tidal. */
  blankUrl?: string | null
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

/*
 * Answers can arrive out of order: a poll goes out, a Pause is made, then the poll's older answer
 * lands. Each request takes a ticket when it is sent, and an answer older than one already taken
 * (success or failure) is dropped, so the newest answer always wins.
 */
let sent = 0
let answered = 0
/** Take one just before a request to Tidal goes out, and hand it to `applyTidal` with the answer. */
export function tidalTicket(): number {
  return ++sent
}
function isLatest(ticket: number): boolean {
  if (ticket <= answered) return false
  answered = ticket
  return true
}

/** Takes Tidal's answer, from a poll or from a timer action. Without a ticket it counts as the newest. */
export function applyTidal(next: TidalState, ticket: number = tidalTicket()) {
  if (isLatest(ticket)) publish({ data: next, reachable: true, syncedAt: Date.now() })
}

// The first ask usually goes out as the page opens, before it knows its account, and so asks nothing: ask again
// shortly, a few times, rather than wait a whole poll (the Tidal button and "Test me on this" wait on it).
const EARLY_TRIES = 10
const EARLY_MS = 1000
let earlyTries = 0

async function load() {
  const ticket = tidalTicket()
  try {
    const res = await serverFetch('/tidal')
    if (!res) {
      if (stopPolling && earlyTries < EARLY_TRIES) {
        earlyTries++
        window.setTimeout(() => {
          if (stopPolling) void load()
        }, EARLY_MS)
      }
      return isLatest(ticket) && publish({ data: null })
    }
    if (res.ok) applyTidal(await res.json(), ticket)
    else if (isLatest(ticket)) publish(res.status === 401 || res.status === 404 ? { reachable: false, data: null } : { reachable: false })
  } catch {
    // Offline: keep showing what we had.
    if (isLatest(ticket)) publish({ reachable: false })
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

/**
 * Where "Test me on this" goes for a note, or for one heading of it: Blank's new topic, opened on that note. Null when
 * Tidal is not answering right now or gave no address for Blank. Only a web address is ever linked.
 */
export function testMeHref(data: TidalState | null, reachable: boolean, noteId: string, heading?: string): string | null {
  if (!data || !reachable || typeof data.blankUrl !== 'string' || !/^https?:\/\//i.test(data.blankUrl)) return null
  const base = data.blankUrl.replace(/\/+$/, '')
  return `${base}/new?notes=${encodeURIComponent(noteId)}${heading ? `&heading=${encodeURIComponent(heading)}` : ''}`
}
