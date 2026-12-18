import { useEffect } from 'react'
import type { Editor } from '@tiptap/core'
import { loadImage } from '../editor/images'
import { overlayPictures } from '../ink/export'
import { overlayOf } from '../ink/extension'
import { accountKey, openAccountId } from './account'
import { ASSET_PREFIX, assets } from './assets'
import { serverFetch, syncNow } from './sync'
import { RunFailure } from './summaryRuns'

const UNREACHABLE = "Couldn't reach the server. Check your connection, or try a smaller note."

/** The most pictures one summary reads (the server refuses more). */
export const MAX_PICTURES = 20
/** Base64 characters across all pictures: the server takes 10 MB a request, and the text needs room too. */
export const MAX_REQUEST_CHARS = 9.5 * 1024 * 1024
/** The longest side a picture is sent at. */
const MAX_SIDE = 1568
const QUALITY = 0.8

export interface SummaryPicture {
  mime: 'image/jpeg'
  base64: string
}

/** What the server keeps for a note (see GET /api/summary). It is not part of the note itself. */
export interface NoteSummary {
  noteId: string
  text: string
  /** `hashText` of the note's text when the summary was made; a different hash now means it is out of date. */
  textHash: string
  at: number
  /** Pictures the summary looked at, out of `total` in the note. */
  read: number
  total: number
}

export interface PicturesRead {
  images: SummaryPicture[]
  /** Pictures sent. */
  read: number
  /** Pictures in the note, including those that were skipped or came after the limit. */
  total: number
}

/** FNV-1a over the text, as eight hex digits. A different hash later means the note has changed. */
export function hashText(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** What the server says (a 409) when the account has no AI key in Tidal; the panel links to Tidal's settings for it. */
export const ADD_KEY_MESSAGE = 'Add your AI key in Tidal.'

const TOO_SLOW = 'The AI provider took too long to make the summary. Try again, or with fewer pages.'

/** The wording for a failed request, from its status and the server's message. */
export function summaryMessage(status: number, serverMessage: string | undefined): string {
  if (status === 401) return 'Your sign-in to this server has run out. Use Sign in to sync in the sidebar, then try again.'
  if (status === 404) return "Summaries aren't set up on this server."
  // Cloudflare cuts a request that has had no answer for about 100 s, with a page of its own.
  if (status === 524) return TOO_SLOW
  if (status === 409 && serverMessage === ADD_KEY_MESSAGE) return ADD_KEY_MESSAGE
  const said = typeof serverMessage === 'string' ? serverMessage.trim() : ''
  // A proxy in front of the server can refuse a big upload with a page of its own, which has no message to read.
  if (status === 413) return said || 'That note is too big to summarise.'
  return said || 'The summary could not be made. Try again.'
}

/** True when the note holds a picture or handwriting, so it can be summarised without any text. */
export function hasPictures(editor: Editor): boolean {
  let found = overlayOf(editor.state).length > 0
  if (!found) {
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'image') found = true
      return !found
    })
  }
  return found
}

/**
 * Every picture address in the note: handwriting and free pictures first, because on an annotated
 * PDF the handwriting is what matters most and must not be the part cut off at the limits, then
 * the pictures in document order.
 */
function sourcesOf(editor: Editor): string[] {
  const sources = overlayPictures(editor).map((picture) => picture.src)
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'image' && typeof node.attrs.src === 'string' && node.attrs.src) sources.push(node.attrs.src)
  })
  return sources
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/**
 * Draws pictures one at a time until the limits are reached. `draw` gives a picture's JPEG as base64,
 * or null if it can't be read, in which case it counts in `total` only.
 */
export async function readPictures(
  sources: string[],
  draw: (src: string) => Promise<string | null>,
  signal?: AbortSignal,
): Promise<PicturesRead> {
  const images: SummaryPicture[] = []
  let chars = 0
  for (const src of sources) {
    if (images.length >= MAX_PICTURES) break
    signal?.throwIfAborted()
    const base64 = await draw(src)
    // Nothing is sent past the limit, and later pictures are not tried in case a small one would fit.
    if (base64 != null && chars + base64.length > MAX_REQUEST_CHARS) break
    if (base64 != null) {
      images.push({ mime: 'image/jpeg', base64 })
      chars += base64.length
    }
    // Let typing and drawing run between pictures.
    await tick()
  }
  signal?.throwIfAborted()
  return { images, read: images.length, total: sources.length }
}

/** Pictures the canvas can read: stored ones, and those inside the page. Other sites' pictures would taint it. */
function readable(src: string): boolean {
  if (/^(data|blob):/i.test(src)) return true
  try {
    return new URL(src, window.location.href).origin === window.location.origin
  } catch {
    return false
  }
}

/** One canvas is reused for the whole run, so a long note doesn't pile up memory. */
async function drawOn(canvas: HTMLCanvasElement, src: string, noteId: string): Promise<string | null> {
  try {
    let url = src
    if (src.startsWith(ASSET_PREFIX)) {
      const stored = await assets.resolve(noteId, src.slice(ASSET_PREFIX.length))
      if (!stored) return null
      url = stored
    } else if (!readable(src)) {
      return null
    }
    const img = await loadImage(url)
    const wide = img.naturalWidth
    const high = img.naturalHeight
    if (!wide || !high) return null
    const scale = Math.min(1, MAX_SIDE / Math.max(wide, high))
    canvas.width = Math.max(1, Math.round(wide * scale))
    canvas.height = Math.max(1, Math.round(high * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    // JPEG has no transparency: handwriting and drawings would come out on black.
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const url64 = canvas.toDataURL('image/jpeg', QUALITY)
    return url64.slice(url64.indexOf(',') + 1)
  } catch {
    // A picture that can't be decoded or that taints the canvas is skipped.
    return null
  }
}

/**
 * The note's handwriting and pictures, shrunk and turned into JPEG for the summary. The list of
 * pictures is taken when this is called, before anything is awaited, so the editor may go away after.
 */
export async function collectImages(editor: Editor, noteId: string, signal?: AbortSignal): Promise<PicturesRead> {
  const canvas = document.createElement('canvas')
  try {
    return await readPictures(sourcesOf(editor), (src) => drawOn(canvas, src, noteId), signal)
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

/** Kept summaries are per account (they hold the notes' content): `folio.summary.<account>.<note>`. Null until an account is open. */
function room(): string | null {
  const id = openAccountId()
  return id ? `${accountKey('folio.summary', id)}.` : null
}

function isSummary(value: unknown): value is NoteSummary {
  const v = value as Partial<NoteSummary> | null
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof v.noteId === 'string' &&
    typeof v.text === 'string' &&
    typeof v.textHash === 'string' &&
    Number.isFinite(v.at) &&
    Number.isInteger(v.read) &&
    Number.isInteger(v.total)
  )
}

/** The last summary read for a note, kept on this device so it can be read offline. */
export function cachedSummary(noteId: string): NoteSummary | null {
  try {
    const prefix = room()
    if (!prefix) return null
    const raw = localStorage.getItem(prefix + noteId)
    const value: unknown = raw ? JSON.parse(raw) : null
    return isSummary(value) && value.noteId === noteId ? value : null
  } catch {
    return null
  }
}

/** The notes this device has, once the library has loaded; null before that. */
let known: Set<string> | null = null

function keepSummary(noteId: string, summary: NoteSummary | null) {
  try {
    const prefix = room()
    if (!prefix) return
    if (summary) {
      // A run or a read that ends after the note was deleted must not bring its key back.
      if (known && !known.has(noteId)) return
      localStorage.setItem(prefix + noteId, JSON.stringify(summary))
    } else {
      localStorage.removeItem(prefix + noteId)
    }
  } catch {
    // Private windows may refuse writes; the summary is simply read again next time.
  }
}

/**
 * Drops the kept summary of every note that is not in `noteIds` (deleted here, or deleted on another
 * device). Call it only with the whole library, never before it has loaded: a note that simply
 * hasn't loaded yet would lose its copy.
 */
export function pruneSummaries(noteIds: Iterable<string>) {
  known = new Set(noteIds)
  // Only the open account's own keys: another account's summaries are not this library's to judge.
  const prefix = room()
  if (!prefix) return
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (key?.startsWith(prefix) && !known.has(key.slice(prefix.length))) localStorage.removeItem(key)
    }
  } catch {
    // Without storage there is nothing kept to remove.
  }
}

/** Prunes after the library loads and after every change to it (including those a sync brings in). */
export function useSummaryCleanup(ready: boolean, notes: { id: string }[]) {
  useEffect(() => {
    if (ready) pruneSummaries(notes.map((n) => n.id))
  }, [ready, notes])
}

/**
 * Asks the server for a note's summary and keeps what it says on this device. Gives the summary,
 * null when the server has none, or undefined when it couldn't be asked (offline, signed out), in
 * which case whatever was kept stays.
 */
export async function loadSummary(noteId: string, signal?: AbortSignal): Promise<NoteSummary | null | undefined> {
  try {
    const res = await serverFetch(`/summary?note=${encodeURIComponent(noteId)}`, { signal })
    if (!res) return undefined
    if (res.status === 404) {
      keepSummary(noteId, null)
      return null
    }
    if (!res.ok) return undefined
    const value: unknown = await res.json()
    if (!isSummary(value) || value.noteId !== noteId) return undefined
    if (!signal?.aborted) keepSummary(noteId, value)
    return value
  } catch {
    return undefined
  }
}

/** What goes to the server: the note as it was saved, and the pictures taken from it. */
export interface SummaryRequest {
  noteId: string
  title: string
  text: string
  images: SummaryPicture[]
  read: number
  total: number
}

/**
 * Makes the summary and returns what the server stored. The server keeps it, so failing leaves any
 * earlier summary as it was. The failures it throws are in words meant to be shown.
 */
export async function requestSummary(request: SummaryRequest, signal: AbortSignal): Promise<NoteSummary> {
  const query = new URLSearchParams({
    note: request.noteId,
    hash: hashText(request.text),
    read: String(request.read),
    total: String(request.total),
  })
  let res: Response | null
  try {
    res = await serverFetch(`/summary?${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: request.title, text: request.text, images: request.images }),
      signal,
    })
  } catch (err) {
    if (signal.aborted) throw err
    throw new RunFailure(UNREACHABLE)
  }
  if (!res) throw new RunFailure('Sign in to sync to make summaries.')
  const data = (await res.json().catch(() => null)) as { error?: string } | null
  // A redirect to some other sign-in page (kept manual by serverFetch) is also a sign-in problem.
  const status = res.type === 'opaqueredirect' ? 401 : res.status
  if (status === 401) void syncNow()
  if (!res.ok || status === 401) throw new RunFailure(summaryMessage(status, data?.error))
  if (!isSummary(data) || !data.text.trim()) throw new RunFailure('The summary came back empty. Try again.')
  keepSummary(request.noteId, data)
  return data
}
