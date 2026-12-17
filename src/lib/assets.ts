import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { databaseNames } from './account'
import { inDemo } from './demoMode'
import type { NoteDoc } from './types'

/**
 * Pictures are kept apart from the text of the notes they are in.
 *
 * In the editor a picture is a data URL inside the note. Stored, and sent to
 * the sync server, the note holds only a short reference ("asset:" and the
 * picture's fingerprint) and the picture itself is kept once, here. A note
 * with fifty slides in it then costs a few kilobytes to save and to sync each
 * time a word changes, instead of several megabytes.
 */

type Content = NoteDoc['content']

export interface Asset {
  /** The first 40 hex digits of the SHA-256 of `data`. */
  id: string
  type: string
  data: ArrayBuffer
  at: number
}

interface AssetDB extends DBSchema {
  assets: { key: string; value: Asset }
  /** Pictures the sync server has not been given yet. Kept apart so that checking it never reads a picture. */
  waiting: { key: string; value: { id: string } }
}

export const ASSET_PREFIX = 'asset:'
const REF = /asset:([a-f0-9]{40})/g
const DATA_URL = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,/i
/** Anything smaller is not worth a file of its own. */
const MIN_CHARS = 1024

let handle: Promise<IDBPDatabase<AssetDB>> | null = null

// A database of its own, so the notes database keeps the layout older versions of the app expect.
function db() {
  return (handle ??= openDB<AssetDB>(databaseNames().assets, 1, {
    upgrade(d) {
      d.createObjectStore('assets', { keyPath: 'id' })
      d.createObjectStore('waiting', { keyPath: 'id' })
    },
    // The demo's database is deleted as its page closes (or by a later page): let it go.
    blocking: inDemo()
      ? (_current, _blocked, event) => {
          ;(event.target as IDBDatabase).close()
          handle = null
        }
      : undefined,
  }))
}

/* ---------- Fingerprints ---------- */

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

/** SHA-256 in plain JavaScript, for pages served over plain http where the browser's own is switched off. */
function sha256Slow(data: Uint8Array): Uint8Array {
  const K = new Uint32Array(64)
  const H = new Uint32Array(8)
  let found = 0
  for (let n = 2; found < 64; n++) {
    let prime = true
    for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false
    if (!prime) continue
    if (found < 8) H[found] = (Math.sqrt(n) * 2 ** 32) >>> 0
    K[found++] = (Math.cbrt(n) * 2 ** 32) >>> 0
  }
  const length = data.length
  const padded = new Uint8Array(((length + 9 + 63) >> 6) << 6)
  padded.set(data)
  padded[length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor((length * 8) / 2 ** 32))
  view.setUint32(padded.length - 4, (length * 8) >>> 0)
  const w = new Uint32Array(64)
  const rot = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = H
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    H[0] += a
    H[1] += b
    H[2] += c
    H[3] += d
    H[4] += e
    H[5] += f
    H[6] += g
    H[7] += h
  }
  const out = new Uint8Array(32)
  const outView = new DataView(out.buffer)
  H.forEach((value, i) => outView.setUint32(i * 4, value))
  return out
}

export async function fingerprint(data: Uint8Array): Promise<string> {
  const digest = crypto.subtle
    ? new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>))
    : sha256Slow(data)
  return hex(digest).slice(0, 40)
}

/* ---------- Converting ---------- */

function bytesOf(dataUrl: string): Uint8Array {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function dataUrlOf(asset: Asset): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(new Blob([asset.data], { type: asset.type }))
  })
}

/**
 * Pictures already seen in a note, both ways round, so that saving the note
 * again doesn't have to fingerprint megabytes of picture each time. Only the
 * few notes used most recently are remembered.
 */
interface Seen {
  ids: Map<string, string>
  urls: Map<string, string>
}

const seen = new Map<string, Seen>()

function seenFor(noteId: string): Seen {
  let entry = seen.get(noteId)
  if (entry) seen.delete(noteId)
  else entry = { ids: new Map(), urls: new Map() }
  seen.set(noteId, entry)
  while (seen.size > 3) seen.delete(seen.keys().next().value as string)
  return entry
}

/** Call `visit` with every picture address in a note; whatever it returns takes that address's place. */
function mapSources<T>(value: T, visit: (src: string) => string): T {
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const mapped = mapSources(item, visit)
      if (mapped !== item) changed = true
      return mapped
    })
    return (changed ? next : value) as T
  }
  if (value && typeof value === 'object') {
    let copy: Record<string, unknown> | null = null
    for (const [key, item] of Object.entries(value)) {
      const mapped = key === 'src' && typeof item === 'string' ? visit(item) : mapSources(item, visit)
      if (mapped !== item) (copy ??= { ...(value as Record<string, unknown>) })[key] = mapped
    }
    return (copy ?? value) as T
  }
  return value
}

/** The same for a note still held as HTML (one that was imported and not yet edited). */
function mapHtmlSources(html: string, visit: (src: string) => string): string {
  return html.replace(/(\ssrc=")([^"]+)(")/g, (_all, before: string, src: string, after: string) => before + visit(src) + after)
}

function mapAll(content: Content, visit: (src: string) => string): Content {
  return typeof content === 'string' ? mapHtmlSources(content, visit) : mapSources(content, visit)
}

/** The ids of every stored picture a note refers to. */
export function refsIn(content: Content | undefined): string[] {
  if (content == null) return []
  const text = typeof content === 'string' ? content : JSON.stringify(content)
  return [...new Set(Array.from(text.matchAll(REF), (m) => m[1]))]
}

export const assets = {
  /** Lets go of the open database, so another can be opened or this one deleted. */
  async close(): Promise<void> {
    const open = handle
    handle = null
    if (open) (await open.catch(() => null))?.close()
  },

  /** How many pictures are waiting to be sent to the server. */
  async waitingCount(): Promise<number> {
    return (await db()).count('waiting')
  },

  /** Before a note is stored: move its pictures out, leaving references. */
  async pack(noteId: string, content: Content): Promise<Content> {
    const known = seenFor(noteId)
    const fresh = new Set<string>()
    mapAll(content, (src) => {
      if (src.length >= MIN_CHARS && !known.ids.has(src) && DATA_URL.test(src)) fresh.add(src)
      return src
    })
    if (fresh.size) {
      const d = await db()
      for (const src of fresh) {
        const data = bytesOf(src)
        const id = await fingerprint(data)
        if (!(await d.getKey('assets', id))) {
          const type = DATA_URL.exec(src)![1].toLowerCase()
          await store({ id, type, data: data.buffer as ArrayBuffer, at: Date.now() }, true)
          changed?.()
        }
        known.ids.set(src, id)
        known.urls.set(id, src)
      }
    }
    return mapAll(content, (src) => {
      const id = known.ids.get(src)
      return id ? ASSET_PREFIX + id : src
    })
  },

  /** After a note is read: put its pictures back in. Any not on this device yet are left as references. */
  async unpack(noteId: string, content: Content): Promise<{ content: Content; missing: string[] }> {
    const ids = refsIn(content)
    if (!ids.length) return { content, missing: [] }
    const known = seenFor(noteId)
    const d = await db()
    const missing: string[] = []
    await Promise.all(
      ids.map(async (id) => {
        if (known.urls.has(id)) return
        const asset = await d.get('assets', id)
        if (!asset) {
          missing.push(id)
          return
        }
        const url = await dataUrlOf(asset)
        known.urls.set(id, url)
        known.ids.set(url, id)
      }),
    )
    const filled = mapAll(content, (src) => {
      if (!src.startsWith(ASSET_PREFIX)) return src
      return known.urls.get(src.slice(ASSET_PREFIX.length)) ?? src
    })
    return { content: filled, missing }
  },

  /** A picture that has just arrived, as a data URL for the note that was waiting for it. */
  async resolve(noteId: string, id: string): Promise<string | null> {
    const asset = await (await db()).get('assets', id)
    if (!asset) return null
    const url = await dataUrlOf(asset)
    const known = seenFor(noteId)
    known.urls.set(id, url)
    known.ids.set(url, id)
    return url
  },

  async get(id: string): Promise<Asset | undefined> {
    return (await db()).get('assets', id)
  },

  /** Keep a picture. `unsent` queues it for the sync server (false for one that came from there). */
  put(asset: Asset, unsent: boolean) {
    return store(asset, unsent)
  },

  /** Which of these pictures are not on this device. */
  async lacking(ids: string[]): Promise<string[]> {
    if (!ids.length) return []
    const d = await db()
    const have = await Promise.all(ids.map((id) => d.getKey('assets', id)))
    return ids.filter((_id, i) => have[i] == null)
  },

  /** Pictures the sync server has not been given yet. */
  async waiting(): Promise<string[]> {
    return (await db()).getAllKeys('waiting')
  },

  async markSent(id: string) {
    await (await db()).delete('waiting', id)
  },

  /** For a new or replaced server: everything has to be sent again. */
  async markAllWaiting() {
    const d = await db()
    const ids = await d.getAllKeys('assets')
    const tx = d.transaction('waiting', 'readwrite')
    for (const id of ids) tx.store.put({ id })
    await tx.done
  },
}

async function store(asset: Asset, unsent: boolean) {
  const tx = (await db()).transaction(['assets', 'waiting'], 'readwrite')
  tx.objectStore('assets').put(asset)
  if (unsent) tx.objectStore('waiting').put({ id: asset.id })
  await tx.done
}

let changed: (() => void) | null = null

/** Be told when a new picture has been stored on this device. */
export function onNewAsset(fn: (() => void) | null) {
  changed = fn
}

export function base64Of(data: ArrayBuffer): Promise<string> {
  return dataUrlOf({ id: '', type: 'application/octet-stream', data, at: 0 }).then((url) => url.slice(url.indexOf(',') + 1))
}

export function bytesFromBase64(base64: string): ArrayBuffer {
  return bytesOf(`,${base64}`).buffer as ArrayBuffer
}
