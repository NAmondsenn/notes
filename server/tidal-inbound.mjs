/**
 * What Tidal may read of an account's notes, so another study app can test a person on what they wrote. Notes never
 * calls that app: Tidal asks here and passes the answer on.
 *
 *   GET /internal/tidal/notes       { notes: [{ id, title, notebookId, notebook, updatedAt, headings: [{ level, text }] }] }
 *   GET /internal/tidal/notes/<id>  { note: { id, title, notebookId, updatedAt, blocks } }   (blocks: see note-blocks.mjs)
 *
 * Only for the servers on this machine: a request that came through the tunnel (Cloudflare adds cf-connecting-ip), or from
 * any address but this machine's own (Notes may listen on every address), is 403 whatever it carries. Tidal sends Notes' own key (TIDAL_APP_KEY, the one Notes uses to call Tidal) as a bearer, compared
 * timing-safe: wrong or missing 401, not set here 503. X-Tidal-Account names the account; only that account's folder is
 * read, and nothing is ever written or made. An account Notes has never seen has no notes.
 *
 * A note is listed when it and its folder are not in the Trash and its folders lead up to a top-level folder (its subject)
 * that is not Templates. notebookId is that top-level folder. Newest first, at most 2000.
 *
 * The list reads only titles and headings, never pictures, and keeps what it read of each note and folder until that
 * record changes (by its place in the change log), so a second look reads only what changed since.
 */
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { send } from './http.mjs'
import { ACCOUNT_ID } from './config.mjs'
import { noteBlocks, noteHeadings, withPictures } from './note-blocks.mjs'

export const MAX_LIST = 2000
const NOTE_ID_MAX = 200
const TEMPLATES = 'templates'
// This machine, as Node gives the other end of a connection.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/** Whether a connection came from this machine. */
export const fromThisMachine = (req) => LOOPBACK.has(req.socket?.remoteAddress ?? '')

function sameSecret(given, secret) {
  const a = crypto.createHash('sha256').update(String(given)).digest()
  const b = crypto.createHash('sha256').update(secret).digest()
  return crypto.timingSafeEqual(a, b)
}

/** The key in an Authorization: Bearer header, or null. */
function bearerOf(req) {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(String(req.headers.authorization ?? ''))
  return match ? match[1] : null
}

/**
 * What has been read of each store's records: key -> { seq, value }. A record whose seq is unchanged is not read again.
 * Kept by store, so a store that is closed and forgotten takes its copy with it.
 */
const seen = new WeakMap()

async function remembered(store, entry, read) {
  let byKey = seen.get(store)
  if (!byKey) seen.set(store, (byKey = new Map()))
  const key = `${entry.kind}:${entry.id}`
  const known = byKey.get(key)
  if (known && known.seq === entry.seq) return known.value
  const value = read(await store.readData(entry.kind, entry.id))
  byKey.set(key, { seq: entry.seq, value })
  return value
}

const folderOf = (id) => (nb) =>
  nb && typeof nb === 'object' ? { id, name: typeof nb.name === 'string' ? nb.name : '', parentId: typeof nb.parentId === 'string' && nb.parentId ? nb.parentId : null } : null

/** What the list needs of a note: its meta and its headings, never its pictures. */
function listingOf(data) {
  const meta = data?.meta
  if (!meta || typeof meta !== 'object') return null
  // Only what is shown, so the copy kept stays small (the meta also holds the note's whole text).
  const { title, notebookId, updatedAt, trashedAt } = meta
  return { meta: { title, notebookId, updatedAt, trashedAt }, headings: noteHeadings(data.content) }
}

/** This account's live folders by id: { id, name, parentId }. */
async function foldersOf(store) {
  const folders = new Map()
  for (const entry of [...store.index.values()]) {
    if (entry.kind !== 'notebook' || entry.deleted) continue
    const folder = await remembered(store, entry, folderOf(entry.id))
    if (folder) folders.set(entry.id, folder)
  }
  return folders
}

/**
 * The top-level folder a folder sits in, or null when the chain reaches a folder in the Trash or missing, loops, or ends
 * at Templates.
 */
function subjectOf(folders, id) {
  const seen = new Set()
  for (let nb = folders.get(id); nb; nb = folders.get(nb.parentId)) {
    if (seen.has(nb.id)) return null
    seen.add(nb.id)
    if (!nb.parentId) return nb.name.trim().toLowerCase() === TEMPLATES ? null : nb
  }
  return null
}

/** The note's record when it can be shown: not in the Trash, in a folder that leads to a subject. */
function shownNote(data, folders) {
  const meta = data?.meta
  if (!meta || typeof meta !== 'object' || meta.trashedAt != null) return null
  const subject = typeof meta.notebookId === 'string' ? subjectOf(folders, meta.notebookId) : null
  if (!subject) return null
  return {
    title: typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : 'Untitled',
    subject,
    updatedAt: Number(meta.updatedAt) || 0,
  }
}

/**
 * @param {{ appKey: string, dataDir: string, accounts: object }} context `appKey` is TIDAL_APP_KEY ('' when not set)
 * @returns {(req, res, pathname: string) => Promise<void>}
 */
export function tidalInbound({ appKey, dataDir, accounts }) {
  /** The account's store, or null when Notes has never kept notes for it. Nothing is made on disk for an unknown one. */
  async function storeOf(id) {
    const dir = path.join(dataDir, 'accounts', id)
    const stat = await fsp.stat(dir).catch(() => null)
    if (!stat?.isDirectory()) return null
    try {
      return await accounts.storeFor(id)
    } catch (err) {
      // A deleted account's folder is never opened again.
      if (err?.status === 401) return null
      throw err
    }
  }

  async function list(res, store) {
    if (!store) return send(res, 200, { notes: [] })
    const folders = await foldersOf(store)
    const notes = []
    for (const entry of [...store.index.values()]) {
      if (entry.kind !== 'note' || entry.deleted) continue
      const listing = await remembered(store, entry, listingOf)
      const shown = shownNote(listing, folders)
      if (!shown) continue
      notes.push({
        id: entry.id,
        title: shown.title,
        notebookId: shown.subject.id,
        notebook: shown.subject.name,
        updatedAt: shown.updatedAt,
        headings: listing.headings,
      })
    }
    notes.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1))
    return send(res, 200, { notes: notes.slice(0, MAX_LIST) })
  }

  async function item(res, store, id) {
    const missing = () => send(res, 404, { error: 'No such note.' })
    if (!store) return missing()
    const entry = store.index.get(`note:${id}`)
    if (!entry || entry.deleted) return missing()
    const data = await store.readData('note', id)
    const folders = await foldersOf(store)
    const shown = shownNote(data, folders)
    if (!shown) return missing()
    const blocks = await withPictures(noteBlocks(data.content), { assetFile: store.assetFile })
    return send(res, 200, { note: { id, title: shown.title, notebookId: shown.subject.id, updatedAt: shown.updatedAt, blocks } })
  }

  return async function handle(req, res, pathname) {
    if (req.headers['cf-connecting-ip'] !== undefined || !fromThisMachine(req)) {
      return send(res, 403, { error: 'Internal routes are not open from outside.' })
    }
    if (!appKey) return send(res, 503, { error: 'Tidal is not set up on this server.' })
    const given = bearerOf(req)
    if (!given || !sameSecret(given, appKey)) return send(res, 401, { error: 'Wrong key.' })

    const one = /^\/internal\/tidal\/notes\/([^/]+)$/.exec(pathname)
    if (pathname !== '/internal/tidal/notes' && !one) return send(res, 404, { error: 'Not found.' })
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET' })

    const accountId = req.headers['x-tidal-account']
    if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId)) return send(res, 400, { error: 'X-Tidal-Account must name an account.' })

    let noteId = null
    if (one) {
      try {
        noteId = decodeURIComponent(one[1])
      } catch {
        return send(res, 400, { error: 'Bad request.' })
      }
      if (!noteId || noteId.length > NOTE_ID_MAX) return send(res, 400, { error: 'Bad request.' })
    }

    const store = await storeOf(accountId)
    return noteId === null ? list(res, store) : item(res, store, noteId)
  }
}
