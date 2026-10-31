import type { Editor } from '@tiptap/core'
import { loadImage } from '../editor/images'
import { overlayPictures } from '../ink/export'
import { overlayOf } from '../ink/extension'
import { ASSET_PREFIX, assets } from './assets'

/** The most pictures one summary reads (GetFlashed refuses more). */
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

/** The wording for a failed request, from its status and the server's message. */
export function summaryMessage(status: number, serverMessage: string | undefined): string {
  if (status === 401) return 'Your sign-in to this server has run out. Use Sign in to sync in the sidebar, then try again.'
  if (status === 404) return "Summaries aren't set up on this server."
  const said = typeof serverMessage === 'string' ? serverMessage.trim() : ''
  // GetFlashed says "Settings"; the key is saved in GetFlashed, not here.
  if (status === 400 && /api key/i.test(said)) return said.replace(/\bSettings\b/, 'GetFlashed Settings')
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

/** Every picture address in the note: pictures in document order, then handwriting and free pictures. */
function sourcesOf(editor: Editor): string[] {
  const sources: string[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'image' && typeof node.attrs.src === 'string' && node.attrs.src) sources.push(node.attrs.src)
  })
  for (const picture of overlayPictures(editor)) sources.push(picture.src)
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

/** The note's pictures and handwriting, shrunk and turned into JPEG for the summary. */
export async function collectImages(editor: Editor, noteId: string, signal?: AbortSignal): Promise<PicturesRead> {
  const canvas = document.createElement('canvas')
  try {
    return await readPictures(sourcesOf(editor), (src) => drawOn(canvas, src, noteId), signal)
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}
