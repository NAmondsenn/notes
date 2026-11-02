#!/usr/bin/env node
/**
 * Notes server.
 *
 * Serves the built app and keeps one copy of the notes so that all of one
 * person's devices stay in step. It has no dependencies beyond Node itself
 * (version 18 or newer) and stores everything as plain files under NOTES_DATA.
 *
 * Settings (environment variables):
 *   NOTES_PASSWORD  required; the password devices use to sign in
 *   NOTES_DATA      where notes are stored      (default: ../data)
 *   NOTES_DIST      the built app to serve      (default: ../dist)
 *   PORT            port to listen on           (default: 8787)
 *   HOST            address to listen on        (default: 0.0.0.0)
 *   TIDAL_URL       Tidal's address, e.g. http://127.0.0.1:8790 (optional)
 *   TIDAL_SYNC_KEY  the key Tidal was given; with TIDAL_URL, notebooks stay in step with Tidal's subjects
 *   FLASHCARDS_URL  GetFlashed's address, e.g. http://127.0.0.1:3005 (optional); with TIDAL_SYNC_KEY, notes can be summarised, and each summary is kept as a file in NOTES_DATA/summaries
 *   FLASHCARDS_TIMEOUT_MS  how long to wait for a summary (default: 100000, a little over GetFlashed's own 90 seconds)
 *   FLASHCARDS_UPLOAD_TIMEOUT_MS  how long the browser has to send its summary request (default: 60000)
 */
import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DIST = path.resolve(process.env.NOTES_DIST ?? path.join(HERE, '..', 'dist'))
const DATA = path.resolve(process.env.NOTES_DATA ?? path.join(HERE, '..', 'data'))
const PORT = Number(process.env.PORT ?? 8787)
const HOST = process.env.HOST ?? '0.0.0.0'
const PASSWORD = process.env.NOTES_PASSWORD ?? ''
const TIDAL_URL = (process.env.TIDAL_URL ?? '').replace(/\/+$/, '')
const TIDAL_SYNC_KEY = process.env.TIDAL_SYNC_KEY ?? ''
const FLASHCARDS_URL = (process.env.FLASHCARDS_URL ?? '').replace(/\/+$/, '')
const SUMMARY_TIMEOUT = Number(process.env.FLASHCARDS_TIMEOUT_MS) || 100_000
const SUMMARY_UPLOAD_TIMEOUT = Number(process.env.FLASHCARDS_UPLOAD_TIMEOUT_MS) || 60_000

if (PASSWORD.length < 8) {
  console.error('Set NOTES_PASSWORD to a password of at least 8 characters before starting the server.')
  process.exit(1)
}

const KINDS = new Set(['notebook', 'note'])
const MAX_BODY = 32 * 1024 * 1024
// One picture (a photo, a page of a PDF). Cloudflare's free plan stops uploads at 100 MB.
const MAX_ASSET = 64 * 1024 * 1024
const ASSET_ID = /^[a-f0-9]{40}$/
const MAX_REPLY_CHARS = 8_000_000
const MAX_REPLY_ROWS = 500
// A summary request carries the note's text and up to 20 page pictures as base64.
const MAX_SUMMARY = 10 * 1024 * 1024
// A summary is a few pages of text; anything bigger from GetFlashed is not one.
const MAX_SUMMARY_REPLY = 1024 * 1024
const LOGIN_WINDOW = 15 * 60 * 1000
// After this many wrong tries from one address, sign-in is timed out for a while,
// and the wait doubles with each further try (1, 2, 4… minutes) up to LOCK_CAP.
const LOGIN_SOFT_LIMIT = 5
const LOCK_CAP = 60 * 60 * 1000
// A backstop against a flood from many addresses at once. Generous, so normal use never hits it.
const LOGIN_TRIES_OVERALL = 200

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
}

// The app only ever loads its own scripts. Notes may contain pasted pictures
// from other sites, so images are allowed from anywhere.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  // 'wasm-unsafe-eval' lets the PDF reader run its image decoders; it does not allow ordinary eval.
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ')

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
}

/* ---------- Storage ---------- */

const RECORDS = path.join(DATA, 'records')
// Pictures, one file each, named by the fingerprint of their contents.
const ASSETS = path.join(DATA, 'assets')
// Summaries, one file per note. They sit outside the note records on purpose: a summary kept in a
// note would sync as an edit and could make a conflicted copy.
const SUMMARIES = path.join(DATA, 'summaries')
const LOG = path.join(DATA, 'index.jsonl')
const META = path.join(DATA, 'meta.json')

/** key -> { kind, id, seq, updatedAt, deleted, writer }. The notes themselves stay on disk. */
const index = new Map()
/** Goes up by one with every accepted change; devices ask for "everything after N". */
let counter = 0
let meta = { id: '', password: null, tokens: [] }
let tokens = new Set()
let log = null

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex')
const keyOf = (kind, id) => `${kind}:${id}`
// Ids come from devices, so they are hashed rather than used as file names.
const recordFile = (kind, id) => path.join(RECORDS, kind, `${sha(id).slice(0, 40)}.json`)
const summaryFile = (noteId) => path.join(SUMMARIES, `${sha(noteId).slice(0, 40)}.json`)

/** Write a file so that a crash leaves either the old or the new version, never half of one. */
async function writeAtomic(file, text) {
  const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`
  try {
    const handle = await fsp.open(tmp, 'w', 0o600)
    try {
      await handle.writeFile(text)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await fsp.rename(tmp, file)
  } catch (err) {
    await fsp.rm(tmp, { force: true })
    throw err
  }
}

function isEntry(e) {
  return (
    e && KINDS.has(e.kind) && typeof e.id === 'string' && Number.isInteger(e.seq) && e.seq > 0 && typeof e.deleted === 'boolean'
  )
}

const entryOf = (e) => ({
  kind: e.kind,
  id: e.id,
  seq: e.seq,
  updatedAt: Number(e.updatedAt) || 0,
  deleted: e.deleted,
  writer: String(e.writer ?? ''),
})

function remember(entry) {
  const key = keyOf(entry.kind, entry.id)
  const known = index.get(key)
  if (!known || entry.seq > known.seq) index.set(key, entry)
  if (entry.seq > counter) counter = entry.seq
}

async function rebuildIndexFromRecords() {
  for (const kind of KINDS) {
    for (const name of await fsp.readdir(path.join(RECORDS, kind))) {
      if (!name.endsWith('.json')) continue
      try {
        const record = JSON.parse(await fsp.readFile(path.join(RECORDS, kind, name), 'utf8'))
        if (isEntry(record)) remember(entryOf(record))
      } catch {
        console.warn(`Skipping unreadable record ${kind}/${name}`)
      }
    }
  }
}

async function openStorage() {
  for (const kind of KINDS) await fsp.mkdir(path.join(RECORDS, kind), { recursive: true, mode: 0o700 })
  await fsp.mkdir(ASSETS, { recursive: true, mode: 0o700 })
  await fsp.mkdir(SUMMARIES, { recursive: true, mode: 0o700 })

  try {
    meta = { ...meta, ...JSON.parse(await fsp.readFile(META, 'utf8')) }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  if (!meta.id) meta.id = crypto.randomUUID()

  // Changing the password signs every device out.
  const salt = meta.password?.salt ?? crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(PASSWORD, salt, 32).toString('hex')
  if (meta.password?.hash !== hash) {
    if (meta.password) console.log('The password has changed: all devices will need to sign in again.')
    meta.password = { salt, hash }
    meta.tokens = []
  }
  await saveMeta()

  let lines = null
  try {
    lines = (await fsp.readFile(LOG, 'utf8')).split('\n')
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  if (lines) {
    for (const line of lines) {
      if (!line) continue
      try {
        const entry = JSON.parse(line)
        if (isEntry(entry)) remember(entryOf(entry))
      } catch {
        // A line cut short by a crash; the device that sent it will send it again.
      }
    }
  } else {
    await rebuildIndexFromRecords()
  }

  // Rewrite the log with one line per record, then keep adding to it.
  const entries = [...index.values()].sort((a, b) => a.seq - b.seq)
  await writeAtomic(LOG, entries.map((e) => JSON.stringify(e) + '\n').join(''))
  log = await fsp.open(LOG, 'a', 0o600)
}

async function saveMeta() {
  tokens = new Set(meta.tokens.map((t) => t.hash))
  await writeAtomic(META, JSON.stringify(meta, null, 2))
}

async function writeRecord(entry, data) {
  await writeAtomic(recordFile(entry.kind, entry.id), JSON.stringify({ ...entry, data }))
  await log.appendFile(JSON.stringify(entry) + '\n')
  remember(entry)
  // A deleted note's summary goes with it (the Trash keeps it). Best effort: never fails the write.
  if (entry.kind === 'note' && entry.deleted) await fsp.rm(summaryFile(entry.id), { force: true }).catch(() => {})
}

/** Requests that change notes run one at a time. */
let queue = Promise.resolve()
function inTurn(fn) {
  const result = queue.then(fn)
  queue = result.catch(() => {})
  return result
}

/* ---------- Sync ---------- */

function parseChange(c) {
  if (!c || typeof c !== 'object' || !KINDS.has(c.kind)) return null
  if (typeof c.id !== 'string' || !c.id || c.id.length > 200) return null
  const updatedAt = Number(c.updatedAt)
  if (!Number.isFinite(updatedAt)) return null
  const deleted = c.deleted === true || c.data == null
  if (!deleted && typeof c.data !== 'object') return null
  const base = Number.isInteger(c.base) && c.base > 0 ? c.base : 0
  return { kind: c.kind, id: c.id, updatedAt, deleted, base, data: deleted ? null : c.data }
}

/**
 * Take a device's changes and reply with everyone else's.
 *
 * A change is accepted when it was made on top of the version stored here
 * (`base` matches), when the record is new, or when the stored version came
 * from the same device. Otherwise two devices edited the record separately:
 * the stored version stands and is sent back, and the device keeps its own
 * version as a separate note.
 */
async function sync(body) {
  const since = Number.isInteger(body.since) && body.since > 0 ? body.since : 0
  const device = typeof body.device === 'string' ? body.device.slice(0, 100) : ''
  const wrongServer = typeof body.server === 'string' && body.server !== meta.id
  if (wrongServer || since > counter) return { status: 409, text: JSON.stringify({ reset: true, id: meta.id }) }

  const accepted = []
  const settled = new Set()
  const disputed = new Set()
  let wrote = false

  for (const raw of Array.isArray(body.changes) ? body.changes : []) {
    const change = parseChange(raw)
    if (!change) continue
    const key = keyOf(change.kind, change.id)
    const stored = index.get(key)
    if (!stored || stored.seq === change.base || (device && stored.writer === device)) {
      const entry = {
        kind: change.kind,
        id: change.id,
        seq: counter + 1,
        updatedAt: change.updatedAt,
        deleted: change.deleted,
        writer: device,
      }
      await writeRecord(entry, change.data)
      wrote = true
      if (entry.kind === 'notebook') scheduleTidal(1000)
      accepted.push({ kind: entry.kind, id: entry.id, seq: entry.seq })
      settled.add(key)
    } else if (stored.deleted && change.deleted) {
      accepted.push({ kind: stored.kind, id: stored.id, seq: stored.seq })
      settled.add(key)
    } else {
      disputed.add(key)
    }
  }
  if (wrote) await log.sync()

  const outgoing = [...index.entries()]
    .filter(([key, entry]) => disputed.has(key) || (entry.seq > since && !settled.has(key)))
    .map(([, entry]) => entry)
    .sort((a, b) => a.seq - b.seq)

  const pieces = []
  let chars = 0
  let reached = since
  let more = false
  for (const entry of outgoing) {
    if (pieces.length >= MAX_REPLY_ROWS || (pieces.length && chars >= MAX_REPLY_CHARS)) {
      more = true
      break
    }
    try {
      const text = await fsp.readFile(recordFile(entry.kind, entry.id), 'utf8')
      pieces.push(text)
      chars += text.length
    } catch {
      console.warn(`Record ${keyOf(entry.kind, entry.id)} is listed but its file is missing.`)
    }
    if (entry.seq > reached) reached = entry.seq
  }

  const head = JSON.stringify({ id: meta.id, seq: more ? reached : counter, more, accepted })
  return { status: 200, text: `${head.slice(0, -1)},"changes":[${pieces.join(',')}]}` }
}

/* ---------- Tidal ---------- */

/*
 * Tidal holds one list of subjects shared by Tidal, Notes and GetFlashed; here a
 * subject is a top-level notebook (a folder with no parentId). Each round sends Tidal
 * the notebooks (and the ones deleted) and makes the changes it asks for, written as
 * ordinary records so every device picks them up on its next sync. Subfolders are
 * sent with topLevel: false, so Tidal never makes one a subject. Removing a subject
 * removes its subfolders too and moves the notes in all of them to the Trash, as
 * deleting it in the app does. The top-level Templates notebook is never a subject.
 */
const TIDAL_WRITER = 'tidal'
const TIDAL_EVERY = 15_000
let tidalTimer = null
let tidalRunning = false
let tidalLastError = ''

async function readData(kind, id) {
  try {
    return JSON.parse(await fsp.readFile(recordFile(kind, id), 'utf8')).data ?? null
  } catch {
    return null
  }
}

async function tidalSnapshot() {
  const items = []
  const deleted = []
  for (const entry of index.values()) {
    if (entry.kind !== 'notebook') continue
    if (entry.deleted) {
      deleted.push(entry.id)
      continue
    }
    const nb = await readData('notebook', entry.id)
    if (!nb || typeof nb.name !== 'string') continue
    const topLevel = !nb.parentId
    if (topLevel && nb.name.trim().toLowerCase() === 'templates') continue
    items.push({
      id: entry.id,
      name: nb.name,
      color: nb.color ?? null,
      topLevel,
      updatedAt: Number(nb.updatedAt) || entry.updatedAt,
      seq: entry.seq,
    })
  }
  return { items, deleted }
}

/** A notebook and every subfolder below it, by the parentId in the records. A repeat ends the walk. */
async function tidalSubtree(rootId) {
  const kids = new Map()
  for (const e of index.values()) {
    if (e.kind !== 'notebook' || e.deleted) continue
    const parent = (await readData('notebook', e.id))?.parentId
    if (typeof parent !== 'string' || !parent) continue
    if (!kids.has(parent)) kids.set(parent, [])
    kids.get(parent).push(e.id)
  }
  const found = new Set([rootId])
  const queue = [rootId]
  while (queue.length) {
    for (const id of kids.get(queue.shift()) ?? []) {
      if (found.has(id)) continue
      found.add(id)
      queue.push(id)
    }
  }
  return found
}

async function tidalApply(actions, snapshot) {
  const seqAtSnapshot = new Map(snapshot.items.map((i) => [i.id, i.seq]))
  const now = Date.now()
  let wrote = false
  const put = async (kind, id, data, updatedAt, deleted = false) => {
    await writeRecord({ kind, id, seq: counter + 1, updatedAt, deleted, writer: TIDAL_WRITER }, data)
    wrote = true
  }
  const valid = (a) => a && typeof a.id === 'string' && a.id.length <= 200
  const named = (a) => typeof a.name === 'string' && a.name.trim() && typeof a.color === 'string'

  for (const a of actions.create ?? []) {
    if (!valid(a) || !named(a)) continue
    // Never overwrite a notebook that is already there (for example one renamed to "Templates").
    if (index.get(keyOf('notebook', a.id))?.deleted === false) continue
    await put('notebook', a.id, { id: a.id, name: a.name, color: a.color, createdAt: now, updatedAt: a.updatedAt }, a.updatedAt)
  }
  for (const a of actions.update ?? []) {
    if (!valid(a) || !named(a)) continue
    const entry = index.get(keyOf('notebook', a.id))
    // Edited on a device since the snapshot: leave it, and Tidal sorts it out next round.
    if (!entry || entry.deleted || entry.seq !== seqAtSnapshot.get(a.id)) continue
    const nb = await readData('notebook', a.id)
    if (!nb) continue
    await put('notebook', a.id, { ...nb, name: a.name, color: a.color, updatedAt: a.updatedAt }, a.updatedAt)
  }
  for (const a of actions.remove ?? []) {
    if (!valid(a)) continue
    const entry = index.get(keyOf('notebook', a.id))
    if (!entry || entry.deleted) continue
    const gone = await tidalSubtree(a.id)
    for (const id of gone) await put('notebook', id, null, now, true)
    for (const e of [...index.values()]) {
      if (e.kind !== 'note' || e.deleted) continue
      const note = await readData('note', e.id)
      if (!note?.meta || !gone.has(note.meta.notebookId) || note.meta.trashedAt != null) continue
      await put('note', e.id, { ...note, meta: { ...note.meta, trashedAt: now, updatedAt: now } }, now)
    }
  }
  if (wrote) await log.sync()
}

async function tidalRound() {
  const snapshot = await inTurn(tidalSnapshot)
  const res = await fetch(`${TIDAL_URL}/internal/reconcile/notes`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TIDAL_SYNC_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: snapshot.items.map(({ seq, ...item }) => item), deleted: snapshot.deleted }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`Tidal answered ${res.status}`)
  const { actions } = await res.json()
  const count = (actions?.create?.length ?? 0) + (actions?.update?.length ?? 0) + (actions?.remove?.length ?? 0)
  if (count) await inTurn(() => tidalApply(actions, snapshot))
  return count
}

async function syncWithTidal() {
  if (tidalRunning) return scheduleTidal(1000)
  tidalRunning = true
  try {
    // A second round right after any changes tells Tidal how they went.
    if (await tidalRound()) await tidalRound()
    if (tidalLastError) console.log('Syncing subjects with Tidal again.')
    tidalLastError = ''
  } catch (err) {
    const message = err?.message ?? String(err)
    if (message !== tidalLastError) console.warn(`Could not sync subjects with Tidal: ${message}`)
    tidalLastError = message
  } finally {
    tidalRunning = false
  }
}

/** The Tidal timer for the app: GET reads it, POST { action, notebookId?, detail? } changes it. */
async function tidalTimerProxy(req, res) {
  if (!TIDAL_URL || !TIDAL_SYNC_KEY) return send(res, 404, { error: 'Tidal is not set up on this server.' })
  const init = { headers: { Authorization: `Bearer ${TIDAL_SYNC_KEY}` }, signal: AbortSignal.timeout(8000) }
  let url = `${TIDAL_URL}/internal/timer?app=notes`
  if (req.method === 'POST') {
    const body = await readJson(req, 10_000)
    url = `${TIDAL_URL}/internal/timer`
    init.method = 'POST'
    init.headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify({
      app: 'notes',
      action: typeof body?.action === 'string' ? body.action : '',
      itemId: typeof body?.notebookId === 'string' ? body.notebookId : undefined,
      detail: typeof body?.detail === 'string' ? body.detail.slice(0, 120) : undefined,
    })
  }
  try {
    const reply = await fetch(url, init)
    return send(res, reply.status, await reply.text())
  } catch {
    return send(res, 502, { error: 'Tidal can’t be reached right now.' })
  }
}

let summaryBusy = false

/**
 * Sends JSON bytes to GetFlashed and returns { status, text }. This is node:http rather than fetch
 * because fetch copies a Buffer body (about 75 MB more at the peak for a 10 MB request).
 */
function postBytes(url, body, signal) {
  return new Promise((resolve, reject) => {
    const client = new URL(url).protocol === 'https:' ? https : http
    const call = client.request(
      url,
      { method: 'POST', headers: { Authorization: `Bearer ${TIDAL_SYNC_KEY}`, 'Content-Type': 'application/json', 'Content-Length': body.length }, signal },
      (reply) => {
        const parts = []
        let size = 0
        reply.on('data', (part) => {
          size += part.length
          if (size > MAX_SUMMARY_REPLY) {
            reject(Object.assign(new Error('Reply too large'), { tooLarge: true }))
            call.destroy()
            return
          }
          parts.push(part)
        })
        reply.on('end', () => resolve({ status: reply.statusCode, text: Buffer.concat(parts).toString('utf8') }))
        reply.on('error', reject)
      },
    )
    call.on('error', reject)
    call.end(body)
  })
}

const NOTE_ID_MAX = 200
const COUNT = /^\d{1,9}$/

/** The note id from a query string, or null when it is missing or not 1 to 200 characters. */
function noteParam(params) {
  const id = params.get('note')
  return id && id.length <= NOTE_ID_MAX ? id : null
}

/** What a summary request says about itself, or null if any part is not valid. */
function summaryQuery(params) {
  const noteId = noteParam(params)
  const textHash = params.get('hash') ?? ''
  const readText = params.get('read') ?? ''
  const totalText = params.get('total') ?? ''
  if (!noteId || !/^[A-Za-z0-9]{1,64}$/.test(textHash) || !COUNT.test(readText) || !COUNT.test(totalText)) return null
  const read = Number(readText)
  const total = Number(totalText)
  return read <= total ? { noteId, textHash, read, total } : null
}

/** Sends a note's stored summary, or 404 when there is none. */
async function readSummary(req, res) {
  const noteId = noteParam(new URL(req.url ?? '/', 'http://notes').searchParams)
  if (!noteId) return send(res, 400, { error: 'Bad request.' })
  try {
    return send(res, 200, await fsp.readFile(summaryFile(noteId), 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return send(res, 404, { error: 'No summary for this note.' })
    throw err
  }
}

/**
 * Asks GetFlashed to summarise a note and keeps the result in its own file (see SUMMARIES). The body
 * is not parsed here (GetFlashed checks it): the same bytes are read once and sent on, so a 10 MB
 * request costs about one extra copy. Only the reply is parsed. Nothing from the request or the
 * reply is ever logged. A failed request writes nothing, so an older summary survives.
 */
async function summary(req, res) {
  if (!FLASHCARDS_URL || !TIDAL_SYNC_KEY) return send(res, 404, { error: "Summaries aren't set up on this server." })
  // Checked before the body is read, so a bad request never has its body buffered.
  const about = summaryQuery(new URL(req.url ?? '/', 'http://notes').searchParams)
  if (!about) return send(res, 400, { error: 'Bad request.' })
  // The flag comes before the body is read, so a second caller never has its body buffered.
  if (summaryBusy) return send(res, 429, { error: 'A summary is already being made. Try again in a moment.' })
  summaryBusy = true
  const controller = new AbortController()
  let timedOut = false
  let timer
  // A browser that stalls partway through its upload must not hold the only slot. Destroying the
  // request with an error makes readBytes fail, and the finally below frees the slot.
  const uploadTimer = setTimeout(() => req.destroy(Object.assign(new Error('Upload too slow'), { status: 408 })), SUMMARY_UPLOAD_TIMEOUT)
  // If the browser goes away before the answer is sent, stop waiting on GetFlashed too.
  res.on('close', () => {
    if (!res.writableFinished) controller.abort()
  })
  try {
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) {
      return send(res, 415, { error: 'Send the summary request as JSON.' })
    }
    // A stated length over the limit gets a proper answer. A body sent in chunks has no length to
    // check, so it is cut off by readBytes at the limit and the browser sees a dropped connection.
    if (Number(req.headers['content-length']) > MAX_SUMMARY) {
      return send(res, 413, { error: 'That note is too big to summarise.' })
    }
    const body = await readBytes(req, MAX_SUMMARY)
    clearTimeout(uploadTimer)
    // The clock starts once the upload is in, so a slow connection doesn't eat into GetFlashed's time.
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, SUMMARY_TIMEOUT)
    let reply
    try {
      reply = await postBytes(`${FLASHCARDS_URL}/internal/ai/summary`, body, controller.signal)
    } catch (err) {
      if (res.destroyed) return
      if (err?.tooLarge) return send(res, 502, { error: 'GetFlashed sent a reply this server could not read.' })
      if (timedOut) return send(res, 504, { error: 'GetFlashed took too long to make the summary. Try again, or with fewer pages.' })
      return send(res, 502, { error: "GetFlashed can't be reached right now." })
    }
    // GetFlashed answers 401 only when the key this server sends is wrong. Passed on as 401, the
    // app would read it as the browser being signed out, so it goes as a bad gateway instead.
    if (reply.status === 401) return send(res, 502, { error: "GetFlashed refused this server's key." })
    let parsed
    try {
      parsed = JSON.parse(reply.text)
    } catch {
      return send(res, 502, { error: 'GetFlashed sent a reply this server could not read.' })
    }
    if (reply.status !== 200) return send(res, reply.status, reply.text)
    const text = typeof parsed?.text === 'string' ? parsed.text.trim() : ''
    if (!text) return send(res, 502, { error: 'The summary came back empty. Try again.' })
    const stored = { noteId: about.noteId, text, textHash: about.textHash, at: Date.now(), read: about.read, total: about.total }
    // A note deleted while its summary was being made must not leave a file behind.
    const deleted = () => index.get(keyOf('note', about.noteId))?.deleted === true
    if (!deleted()) {
      await writeAtomic(summaryFile(about.noteId), JSON.stringify(stored))
      if (deleted()) await fsp.rm(summaryFile(about.noteId), { force: true }).catch(() => {})
    }
    return send(res, 200, stored)
  } finally {
    clearTimeout(uploadTimer)
    clearTimeout(timer)
    summaryBusy = false
  }
}

let tidalDue = Infinity

/** Sync with Tidal after `delay` ms, unless a round is already due sooner. */
function scheduleTidal(delay) {
  if (!TIDAL_URL || !TIDAL_SYNC_KEY) return
  const due = Date.now() + delay
  if (tidalTimer && due >= tidalDue) return
  clearTimeout(tidalTimer)
  tidalDue = due
  tidalTimer = setTimeout(() => {
    tidalTimer = null
    tidalDue = Infinity
    syncWithTidal().finally(() => scheduleTidal(TIDAL_EVERY))
  }, delay)
  tidalTimer.unref?.()
}

/* ---------- Pictures ---------- */

function readBytes(req, limit) {
  return new Promise((resolve, reject) => {
    // When the sender says how long the body is, copy it into one buffer as it arrives. Keeping
    // every small chunk and joining them at the end costs twice the size at the peak, and the
    // scattered chunks leave memory that is slow to come back. (Node stops a body at its stated
    // length, so the buffer never overflows.)
    const declared = Number(req.headers['content-length'])
    const whole = Number.isInteger(declared) && declared > 0 && declared <= limit ? Buffer.allocUnsafe(declared) : null
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      if (size + chunk.length > limit) {
        reject(Object.assign(new Error('Request too large'), { status: 413 }))
        req.destroy()
        return
      }
      if (whole) chunk.copy(whole, size)
      else chunks.push(chunk)
      size += chunk.length
    })
    req.on('end', () => resolve(whole ? whole.subarray(0, size) : Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/**
 * Pictures are kept apart from the notes that show them, so that a note with
 * many pictures in it stays small to sync. A picture's name is the start of
 * the SHA-256 of its contents: it can never change, and the same picture sent
 * twice is stored once.
 */
async function asset(req, res, id) {
  if (!ASSET_ID.test(id)) return send(res, 400, { error: 'Bad request.' })
  const file = path.join(ASSETS, id)

  if (req.method === 'GET' || req.method === 'HEAD') {
    const stat = await fsp.stat(file).catch(() => null)
    if (!stat?.isFile()) return send(res, 404, { error: 'Not found.' })
    const type = (await fsp.readFile(`${file}.type`, 'utf8').catch(() => '')).trim()
    res.writeHead(200, {
      'Content-Type': type || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'private, max-age=31536000, immutable',
      ...SECURITY_HEADERS,
    })
    if (req.method === 'HEAD') return res.end()
    return fs
      .createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res)
  }

  if (req.method === 'PUT') {
    const body = await readBytes(req, MAX_ASSET)
    // The name has to match what arrived, which also catches an upload cut short.
    if (crypto.createHash('sha256').update(body).digest('hex').slice(0, 40) !== id) {
      return send(res, 422, { error: 'The picture did not arrive intact.' })
    }
    const given = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    const type = /^image\/[a-z0-9.+-]+$/.test(given) ? given : 'application/octet-stream'
    await writeAtomic(file, body)
    await writeAtomic(`${file}.type`, type)
    return send(res, 201, { ok: true })
  }

  send(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, HEAD, PUT' })
}

/* ---------- Signing in ---------- */

const failures = new Map()

function recentFailures(key) {
  const cutoff = Date.now() - LOGIN_WINDOW
  const times = (failures.get(key) ?? []).filter((t) => t > cutoff)
  if (times.length) failures.set(key, times)
  else failures.delete(key)
  return times
}

function noteFailure(key) {
  failures.set(key, [...recentFailures(key), Date.now()])
}

/** How long this address is timed out for right now, in ms (0 = may try). */
function lockRemaining(key) {
  const times = recentFailures(key)
  if (times.length < LOGIN_SOFT_LIMIT) return 0
  const over = times.length - LOGIN_SOFT_LIMIT
  const wait = Math.min(LOCK_CAP, 60_000 * 2 ** over)
  return Math.max(0, times[times.length - 1] + wait - Date.now())
}

function waitWords(ms) {
  const mins = Math.ceil(ms / 60_000)
  return mins <= 1 ? 'a minute' : `${mins} minutes`
}

// Forget old failures so the list cannot grow without limit.
setInterval(() => {
  for (const key of failures.keys()) recentFailures(key)
}, LOGIN_WINDOW).unref()

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

function addressOf(req) {
  const peer = req.socket.remoteAddress ?? 'unknown'
  // Behind a Cloudflare Tunnel the visitor's address arrives in this header. The tunnel runs on this
  // machine, so only a connection from here is believed: anyone else could send any value and so
  // never reach the timeout. (A tunnel pointed at this machine's own address connects from that address.)
  const fromHere = LOOPBACK.has(peer) || peer === req.socket.localAddress
  return String((fromHere && req.headers['cf-connecting-ip']) || peer)
}

function samePassword(given) {
  const a = crypto.createHash('sha256').update(String(given)).digest()
  const b = crypto.createHash('sha256').update(PASSWORD).digest()
  return crypto.timingSafeEqual(a, b)
}

async function login(req, res) {
  const address = addressOf(req)
  const locked = lockRemaining(address)
  if (locked > 0 || recentFailures('*').length >= LOGIN_TRIES_OVERALL) {
    const ms = locked || 60_000
    return send(
      res,
      429,
      { error: `Too many wrong attempts. Try again in ${waitWords(ms)}.` },
      { 'Retry-After': String(Math.ceil(ms / 1000)) },
    )
  }
  const body = await readJson(req, 10_000)
  if (typeof body?.password !== 'string' || !samePassword(body.password)) {
    noteFailure(address)
    noteFailure('*')
    console.log(`Sign-in failed from ${address}`)
    await new Promise((resolve) => setTimeout(resolve, 400))
    const after = lockRemaining(address)
    if (after > 0) {
      return send(
        res,
        429,
        { error: `Too many wrong attempts. Try again in ${waitWords(after)}.` },
        { 'Retry-After': String(Math.ceil(after / 1000)) },
      )
    }
    return send(res, 401, { error: 'Wrong password.' })
  }
  // A correct sign-in clears this address's record, so earlier mistakes don't count against it.
  failures.delete(address)
  const token = crypto.randomBytes(32).toString('base64url')
  await inTurn(async () => {
    meta.tokens.push({
      hash: sha(token),
      device: typeof body.device === 'string' ? body.device.slice(0, 100) : '',
      created: new Date().toISOString(),
    })
    meta.tokens = meta.tokens.slice(-50)
    await saveMeta()
  })
  console.log(`Device signed in from ${address}`)
  send(res, 200, { token })
}

function signedIn(req) {
  const header = String(req.headers.authorization ?? '')
  return header.startsWith('Bearer ') && tokens.has(sha(header.slice(7)))
}

/* ---------- HTTP ---------- */

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...headers,
  })
  res.end(typeof body === 'string' ? body : JSON.stringify(body))
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('Request too large'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(Object.assign(new Error('Not valid JSON'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

async function api(req, res, route) {
  if (route === '/status' && req.method === 'GET') {
    // "folio" (the app's first name) is how the app recognises its server.
    return send(res, 200, { folio: 2, id: meta.id })
  }
  if (route === '/return' && req.method === 'GET') {
    // Used after signing in to something in front of this server: straight back to the app.
    res.writeHead(302, { Location: '../', 'Cache-Control': 'no-store', ...SECURITY_HEADERS })
    return res.end()
  }
  if (route === '/login' && req.method === 'POST') {
    return login(req, res)
  }
  if (route === '/storage' && req.method === 'GET') {
    if (!signedIn(req)) return send(res, 401, { error: 'Sign in first.' })
    try {
      // The notes live on their own disk, so this is how full that disk is.
      const fsStat = await fsp.statfs(DATA)
      const total = fsStat.blocks * fsStat.bsize
      const available = fsStat.bavail * fsStat.bsize
      return send(res, 200, { total, available, used: total - fsStat.bfree * fsStat.bsize })
    } catch {
      return send(res, 500, { error: 'Could not read storage.' })
    }
  }
  if (route === '/sync' && req.method === 'POST') {
    if (!signedIn(req)) return send(res, 401, { error: 'Sign in first.' })
    const body = await readJson(req, MAX_BODY)
    if (!body || typeof body !== 'object') return send(res, 400, { error: 'Bad request.' })
    const reply = await inTurn(() => sync(body))
    return send(res, reply.status, reply.text)
  }
  if (route.startsWith('/asset/')) {
    if (!signedIn(req)) return send(res, 401, { error: 'Sign in first.' })
    return asset(req, res, route.slice('/asset/'.length))
  }
  if (route === '/summary' && (req.method === 'POST' || req.method === 'GET')) {
    if (!signedIn(req)) return send(res, 401, { error: 'Sign in first.' })
    return req.method === 'GET' ? readSummary(req, res) : summary(req, res)
  }
  if (route === '/tidal' && (req.method === 'GET' || req.method === 'POST')) {
    if (!signedIn(req)) return send(res, 401, { error: 'Sign in first.' })
    return tidalTimerProxy(req, res)
  }
  send(res, 404, { error: 'Not found.' })
}

async function serveApp(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, HEAD' })
  }
  let relative
  try {
    relative = decodeURIComponent(pathname)
  } catch {
    return send(res, 400, { error: 'Bad request.' })
  }
  if (relative.includes('\0')) return send(res, 400, { error: 'Bad request.' })

  let file = path.join(DIST, relative)
  if (file !== DIST && !file.startsWith(DIST + path.sep)) return send(res, 403, { error: 'Forbidden.' })

  let stat = await fsp.stat(file).catch(() => null)
  if (stat?.isDirectory()) {
    file = path.join(file, 'index.html')
    stat = await fsp.stat(file).catch(() => null)
  }
  if (!stat?.isFile()) {
    // A missing file is an error; any other address opens the app.
    if (path.extname(relative)) return send(res, 404, { error: 'Not found.' })
    file = path.join(DIST, 'index.html')
    stat = await fsp.stat(file).catch(() => null)
    if (!stat?.isFile()) {
      return send(res, 503, { error: 'The app has not been built yet. Run "npm run build" and copy the dist folder here.' })
    }
  }

  const extension = path.extname(file).toLowerCase()
  const etag = `W/"${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"`
  const headers = {
    'Content-Type': CONTENT_TYPES[extension] ?? 'application/octet-stream',
    // Files under /assets have their contents in their names, so they never change.
    'Cache-Control': relative.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    ETag: etag,
    ...SECURITY_HEADERS,
  }
  if (extension === '.html') headers['Content-Security-Policy'] = CONTENT_SECURITY_POLICY

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers)
    return res.end()
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size })
  if (req.method === 'HEAD') return res.end()
  fs.createReadStream(file)
    .on('error', () => res.destroy())
    .pipe(res)
}

async function handle(req, res) {
  const { pathname } = new URL(req.url ?? '/', 'http://notes')
  if (pathname === '/api' || pathname.startsWith('/api/')) return api(req, res, pathname.slice(4))
  return serveApp(req, res, pathname)
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    // The browser left partway through sending a request: nobody to answer, nothing to report.
    if (err?.code === 'ECONNRESET' && err.message === 'aborted') return res.destroy()
    const status = Number.isInteger(err?.status) ? err.status : 500
    if (status === 500) console.error(err)
    if (res.headersSent) res.destroy()
    else send(res, status, { error: status === 500 ? 'Something went wrong on the server.' : err.message })
  })
})

await openStorage()

server.listen(PORT, HOST, () => {
  console.log(`Notes is running on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`)
  console.log(`Notes are stored in ${DATA} (${index.size} records)`)
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.warn(`No built app found in ${DIST}. Run "npm run build" first.`)
  }
  if (TIDAL_URL && TIDAL_SYNC_KEY) {
    console.log(`Notebooks stay in step with Tidal's subjects at ${TIDAL_URL}`)
    scheduleTidal(2000)
  }
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close()
    // Let a request that is being written finish, then stop.
    inTurn(() => log?.close()).finally(() => process.exit(0))
  })
}
