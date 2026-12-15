#!/usr/bin/env node
/**
 * Notes server.
 *
 * Serves the built app and keeps one copy of the notes so that all of one
 * person's devices stay in step. It has no dependencies beyond Node itself
 * (version 18 or newer) and stores everything as plain files under NOTES_DATA.
 *
 * Settings (environment variables):
 *   TIDAL_ADMIN_ACCOUNT_ID  required; the admin's Tidal account id (a lowercase UUID). On the first start the old single store in NOTES_DATA is copied into accounts/<this id>/
 *   NOTES_PASSWORD  required for now; the password devices use to sign in
 *   NOTES_DATA      where notes are stored      (default: ../data)
 *   NOTES_DIST      the built app to serve      (default: ../dist)
 *   PORT            port to listen on           (default: 8787)
 *   HOST            address to listen on        (default: 0.0.0.0)
 *   TIDAL_URL       Tidal's address, e.g. http://127.0.0.1:8790 (optional)
 *   TIDAL_SYNC_KEY  the key Tidal was given; with TIDAL_URL, notebooks stay in step with Tidal's subjects
 *   FLASHCARDS_URL  GetFlashed's address, e.g. http://127.0.0.1:3005 (optional); with TIDAL_SYNC_KEY, notes can be summarised, and each summary is kept as a file in NOTES_DATA/summaries
 *   FLASHCARDS_TIMEOUT_MS  how long to wait for a summary (default: 100000, a little over GetFlashed's own 90 seconds)
 *   FLASHCARDS_UPLOAD_TIMEOUT_MS  how long the browser has to send its summary request (default: 60000)
 *   NOTES_PICTURE_LIMIT_BYTES     one account's pictures (default: 1 GiB)
 *   TIDAL_PUBLIC_URL, TIDAL_APP_KEY, SUMMARY_KEY  read and checked now; used from the sign-in work onwards
 */
import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { SECURITY_HEADERS, send, readJson, readBytes, addressOf } from './http.mjs'
import { openStore, writeAtomic, sha } from './store.mjs'
import { readConfig } from './config.mjs'
import { copyOldStore, MigrationError } from './migrate.mjs'

// A start that cannot work until someone changes something exits with 78 (EX_CONFIG), and the service file tells
// systemd not to restart on it: a retry every few seconds would only redo the same copy.
const EX_CONFIG = 78

let config
try {
  config = readConfig(process.env)
} catch (err) {
  console.error(err.message)
  process.exit(EX_CONFIG)
}
const DIST = config.distDir
const DATA = config.dataDir
const PORT = config.port
const HOST = config.host
const PASSWORD = process.env.NOTES_PASSWORD ?? ''
const TIDAL_URL = config.tidalUrl
const TIDAL_SYNC_KEY = process.env.TIDAL_SYNC_KEY ?? ''
const FLASHCARDS_URL = config.flashcardsUrl
const SUMMARY_TIMEOUT = config.summaryTimeoutMs
const SUMMARY_UPLOAD_TIMEOUT = config.summaryUploadTimeoutMs

if (PASSWORD.length < 8) {
  console.error('Set NOTES_PASSWORD to a password of at least 8 characters before starting the server.')
  process.exit(EX_CONFIG)
}

const MAX_BODY = 32 * 1024 * 1024
// One picture (a photo, a page of a PDF). Cloudflare's free plan stops uploads at 100 MB.
const MAX_ASSET = 64 * 1024 * 1024
const ASSET_ID = /^[a-f0-9]{40}$/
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

// The notes live in a store (see store.mjs). The password and the signed-in devices are kept in its meta.json.
// First start: the old single store is copied into the admin's folder and checked before anything opens it.
// NOTES_TEST_BREAK_COPY is for the tests only: it makes the copy differ so that the refusal can be seen.
const breakCopy = process.env.NOTES_TEST_BREAK_COPY === '1' ? (dir) => fs.appendFileSync(path.join(dir, 'meta.json'), ' ') : undefined
try {
  const copy = await copyOldStore(DATA, config.adminId, { afterCopy: breakCopy })
  if (copy.copied) {
    console.log(
      `Copied the old notes into the admin's account: ${copy.records} records, ${Math.floor(copy.assets / 2)} pictures, ${copy.summaries} summaries.`,
    )
  }
} catch (err) {
  // Whatever went wrong, the originals were only read.
  if (err instanceof MigrationError) {
    console.error(`The copy of the old notes did not match (${err.message}). Nothing was changed; the server will not start.`)
  } else {
    console.error(`The old notes could not be copied (${err.code ?? err.message}). The originals were not touched; the server will not start.`)
  }
  process.exit(EX_CONFIG)
}
// Until the accounts work lands the server still has one store: the admin's.
const STORE_DIR = path.join(DATA, 'accounts', config.adminId)
const store = await openStore(STORE_DIR, { onNotebookChange: () => scheduleTidal(1000) })
const meta = store.meta
let tokens = new Set()

const keyOf = (kind, id) => `${kind}:${id}`

async function saveMeta() {
  tokens = new Set(meta.tokens.map((t) => t.hash))
  await store.saveMeta()
}

async function openPassword() {
  meta.password ??= null
  meta.tokens ??= []
  // Changing the password signs every device out.
  const salt = meta.password?.salt ?? crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(PASSWORD, salt, 32).toString('hex')
  if (meta.password?.hash !== hash) {
    if (meta.password) console.log('The password has changed: all devices will need to sign in again.')
    meta.password = { salt, hash }
    meta.tokens = []
  }
  await saveMeta()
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

async function tidalSnapshot(store) {
  const items = []
  const deleted = []
  for (const entry of store.index.values()) {
    if (entry.kind !== 'notebook') continue
    if (entry.deleted) {
      deleted.push(entry.id)
      continue
    }
    const nb = await store.readData('notebook', entry.id)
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
async function tidalSubtree(store, rootId) {
  const kids = new Map()
  for (const e of store.index.values()) {
    if (e.kind !== 'notebook' || e.deleted) continue
    const parent = (await store.readData('notebook', e.id))?.parentId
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

async function tidalApply(store, actions, snapshot) {
  const seqAtSnapshot = new Map(snapshot.items.map((i) => [i.id, i.seq]))
  const now = Date.now()
  let wrote = false
  const put = async (kind, id, data, updatedAt, deleted = false) => {
    await store.writeRecord({ kind, id, seq: store.counter + 1, updatedAt, deleted, writer: TIDAL_WRITER }, data)
    wrote = true
  }
  const valid = (a) => a && typeof a.id === 'string' && a.id.length <= 200
  const named = (a) => typeof a.name === 'string' && a.name.trim() && typeof a.color === 'string'

  for (const a of actions.create ?? []) {
    if (!valid(a) || !named(a)) continue
    // Never overwrite a notebook that is already there (for example one renamed to "Templates").
    if (store.index.get(keyOf('notebook', a.id))?.deleted === false) continue
    await put('notebook', a.id, { id: a.id, name: a.name, color: a.color, createdAt: now, updatedAt: a.updatedAt }, a.updatedAt)
  }
  for (const a of actions.update ?? []) {
    if (!valid(a) || !named(a)) continue
    const entry = store.index.get(keyOf('notebook', a.id))
    // Edited on a device since the snapshot: leave it, and Tidal sorts it out next round.
    if (!entry || entry.deleted || entry.seq !== seqAtSnapshot.get(a.id)) continue
    const nb = await store.readData('notebook', a.id)
    if (!nb) continue
    await put('notebook', a.id, { ...nb, name: a.name, color: a.color, updatedAt: a.updatedAt }, a.updatedAt)
  }
  for (const a of actions.remove ?? []) {
    if (!valid(a)) continue
    const entry = store.index.get(keyOf('notebook', a.id))
    if (!entry || entry.deleted) continue
    const gone = await tidalSubtree(store, a.id)
    for (const id of gone) await put('notebook', id, null, now, true)
    for (const e of [...store.index.values()]) {
      if (e.kind !== 'note' || e.deleted) continue
      const note = await store.readData('note', e.id)
      if (!note?.meta || !gone.has(note.meta.notebookId) || note.meta.trashedAt != null) continue
      await put('note', e.id, { ...note, meta: { ...note.meta, trashedAt: now, updatedAt: now } }, now)
    }
  }
  if (wrote) await store.syncLog()
}

async function tidalRound() {
  const snapshot = await store.inTurn(() => tidalSnapshot(store))
  const res = await fetch(`${TIDAL_URL}/internal/reconcile/notes`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TIDAL_SYNC_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: snapshot.items.map(({ seq, ...item }) => item), deleted: snapshot.deleted }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`Tidal answered ${res.status}`)
  const { actions } = await res.json()
  const count = (actions?.create?.length ?? 0) + (actions?.update?.length ?? 0) + (actions?.remove?.length ?? 0)
  if (count) await store.inTurn(() => tidalApply(store, actions, snapshot))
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
async function readSummary(store, req, res) {
  const noteId = noteParam(new URL(req.url ?? '/', 'http://notes').searchParams)
  if (!noteId) return send(res, 400, { error: 'Bad request.' })
  try {
    return send(res, 200, await fsp.readFile(store.summaryFile(noteId), 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return send(res, 404, { error: 'No summary for this note.' })
    throw err
  }
}

/**
 * Asks GetFlashed to summarise a note and keeps the result in its own file (see store.summaryFile). The body
 * is not parsed here (GetFlashed checks it): the same bytes are read once and sent on, so a 10 MB
 * request costs about one extra copy. Only the reply is parsed. Nothing from the request or the
 * reply is ever logged. A failed request writes nothing, so an older summary survives.
 */
async function summary(store, req, res) {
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
    const deleted = () => store.index.get(keyOf('note', about.noteId))?.deleted === true
    if (!deleted()) {
      await writeAtomic(store.summaryFile(about.noteId), JSON.stringify(stored))
      if (deleted()) await fsp.rm(store.summaryFile(about.noteId), { force: true }).catch(() => {})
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

/**
 * Pictures are kept apart from the notes that show them, so that a note with
 * many pictures in it stays small to sync. A picture's name is the start of
 * the SHA-256 of its contents: it can never change, and the same picture sent
 * twice is stored once.
 */
async function asset(store, req, res, id) {
  if (!ASSET_ID.test(id)) return send(res, 400, { error: 'Bad request.' })
  const file = store.assetFile(id)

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
    const known = await fsp.stat(file).catch(() => null)
    await writeAtomic(file, body)
    await writeAtomic(`${file}.type`, type)
    if (!known) store.addPictureBytes(body.length)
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
  await store.inTurn(async () => {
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

async function api(req, res, route) {
  if (route === '/status' && req.method === 'GET') {
    // "folio" (the app's first name) is how the app recognises its server.
    return send(res, 200, { folio: 2, id: store.id })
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
    const reply = await store.inTurn(() => store.sync(body))
    return send(res, reply.status, reply.text)
  }
  if (route.startsWith('/asset/')) {
    if (!signedIn(req)) return send(res, 401, { error: 'Sign in first.' })
    return asset(store, req, res, route.slice('/asset/'.length))
  }
  if (route === '/summary' && (req.method === 'POST' || req.method === 'GET')) {
    if (!signedIn(req)) return send(res, 401, { error: 'Sign in first.' })
    return req.method === 'GET' ? readSummary(store, req, res) : summary(store, req, res)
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

await openPassword()

server.listen(PORT, HOST, () => {
  console.log(`Notes is running on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`)
  console.log(`Notes are stored in ${STORE_DIR} (${store.index.size} records)`)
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
    store.inTurn(() => store.close()).finally(() => process.exit(0))
  })
}
