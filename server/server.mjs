#!/usr/bin/env node
/**
 * Notes server.
 *
 * Serves the built app and keeps one copy of the notes so that all of one
 * person's devices stay in step. It has no dependencies beyond Node itself
 * (version 18 or newer) and stores everything as plain files under NOTES_DATA.
 *
 * Visitors who are not signed in see the admin's numbers (counts only, see preview.mjs) at /api/preview, and the page asks
 * /api/auth-options whether Tidal offers Google.
 *
 * Each account's notes are in NOTES_DATA/accounts/<Tidal account id>/, opened when that account first uses them.
 *
 * Settings (environment variables):
 *   TIDAL_ADMIN_ACCOUNT_ID  required; the admin's Tidal account id (a lowercase UUID). On the first start the old single store in NOTES_DATA is copied into accounts/<this id>/
 *   TIDAL_URL       Tidal's address for server-to-server calls, e.g. http://127.0.0.1:8790; notebooks stay in step with each account's subjects there, and its timer is passed on
 *   TIDAL_PUBLIC_URL  Tidal's public address, where the browser is sent to sign in
 *   TIDAL_APP_KEY   the key Tidal gave Notes (32 or more characters)
 *   NOTES_DATA      where notes are stored      (default: ../data); accounts.json, sessions.json and flow-key (the sign-in cookie's key) live here too
 *   NOTES_DIST      the built app to serve      (default: ../dist)
 *   PORT            port to listen on           (default: 8787)
 *   HOST            address to listen on        (default: 0.0.0.0)
 *   SUMMARY_KEY     32 or more characters, shared with GetFlashed only
 *   FLASHCARDS_URL  GetFlashed's address, e.g. http://127.0.0.1:3005 (optional); with SUMMARY_KEY, notes can be summarised, and each summary is kept as a file in NOTES_DATA/summaries
 *   FLASHCARDS_TIMEOUT_MS  how long to wait for a summary (default: 100000, a little over GetFlashed's own 90 seconds)
 *   FLASHCARDS_UPLOAD_TIMEOUT_MS  how long the browser has to send its summary request (default: 60000)
 *   NOTES_PICTURE_LIMIT_BYTES     one account's pictures (default: 1 GiB)
 */
import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { SECURITY_HEADERS, send, readJson, readBytes, sameOrigin, rateLimit, setCookie } from './http.mjs'
import { writeAtomic } from './store.mjs'
import { readConfig, describeSize } from './config.mjs'
import { copyOldStore, MigrationError } from './migrate.mjs'
import { tidalClient, refusalOf } from './tidal-client.mjs'
import { openAccounts } from './accounts.mjs'
import { startDeletedSweep } from './deleted.mjs'
import { startTidalRounds } from './tidal-sync.mjs'
import { previewNumbers } from './preview.mjs'
import { openFlowKey, flowCookie, authStart, authCallback, sessionOf, sessionToken, sessionCookie, SESSION_COOKIE } from './auth.mjs'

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
const FLASHCARDS_URL = config.flashcardsUrl
const SUMMARY_TIMEOUT = config.summaryTimeoutMs
const SUMMARY_UPLOAD_TIMEOUT = config.summaryUploadTimeoutMs

const MAX_BODY = 32 * 1024 * 1024
// One picture (a photo, a page of a PDF). Cloudflare's free plan stops uploads at 100 MB.
const MAX_ASSET = 64 * 1024 * 1024
const ASSET_ID = /^[a-f0-9]{40}$/
// A summary request carries the note's text and up to 20 page pictures as base64.
const MAX_SUMMARY = 10 * 1024 * 1024
// A summary is a few pages of text; anything bigger from GetFlashed is not one.
const MAX_SUMMARY_REPLY = 1024 * 1024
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

// The notes live in a store (see store.mjs).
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
const keyOf = (kind, id) => `${kind}:${id}`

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
      { method: 'POST', headers: { Authorization: `Bearer ${config.summaryKey}`, 'Content-Type': 'application/json', 'Content-Length': body.length }, signal },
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
  if (!FLASHCARDS_URL || !config.summaryKey) return send(res, 404, { error: "Summaries aren't set up on this server." })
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

/* ---------- Pictures ---------- */

/**
 * Pictures are kept apart from the notes that show them, so that a note with
 * many pictures in it stays small to sync. A picture's name is the start of
 * the SHA-256 of its contents: it can never change, and the same picture sent
 * twice is stored once.
 */
async function asset(store, req, res, id, { limit = null } = {}) {
  if (!ASSET_ID.test(id)) return send(res, 400, { error: 'Bad request.' })
  const file = store.assetFile(id)

  if (req.method === 'GET' || req.method === 'HEAD') {
    const stat = await fsp.stat(file).catch(() => null)
    if (!stat?.isFile()) return send(res, 404, { error: 'Not found.' })
    const type = (await fsp.readFile(`${file}.type`, 'utf8').catch(() => '')).trim()
    res.writeHead(200, {
      'Content-Type': type || 'application/octet-stream',
      'Content-Length': stat.size,
      // Never kept by the browser: on a shared device another account must not be given this picture from the cache by its name.
      'Cache-Control': 'no-store',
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
    // Whether it is new, whether it fits and the count all happen in one turn, so two uploads at once cannot
    // both pass the limit or both be counted.
    return store.inTurn(async () => {
      const known = await fsp.stat(file).catch(() => null)
      // A picture the account already has is never refused; `limit` is null for the admin.
      if (!known && limit !== null && store.pictureBytes() + body.length > limit) {
        return send(res, 507, {
          error: `Pictures on this account have reached the ${describeSize(limit)} limit. Text still saves; new pictures stay on this device until some are removed.`,
        })
      }
      await writeAtomic(file, body)
      await writeAtomic(`${file}.type`, type)
      if (!known) store.addPictureBytes(body.length)
      return send(res, 201, { ok: true })
    })
  }

  send(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, HEAD, PUT' })
}

/* ---------- Signing in ---------- */

const client = tidalClient({ url: config.tidalUrl, appKey: config.appKey })
let accounts
let flow
// Started below, once the server is up; a notebook changed before then is picked up by the first round.
let rounds = null
try {
  // A notebook changed on a device brings that account's round forward.
  accounts = await openAccounts(DATA, { adminId: config.adminId, client, onNotebookChange: (id) => rounds?.soon(id) })
  flow = flowCookie(await openFlowKey(DATA))
} catch (err) {
  console.error(`Sign-ins could not be set up (${err.message}). Nothing was changed; the server will not start.`)
  process.exit(EX_CONFIG)
}
// The admin's notes open now, so a folder that cannot be read stops the start instead of the first request.
let adminRecords
try {
  adminRecords = (await accounts.storeFor(config.adminId)).index.size
} catch (err) {
  console.error(`The admin's notes could not be opened (${err.code ?? err.message}). Nothing was changed; the server will not start.`)
  process.exit(EX_CONFIG)
}
// 30 starts in 15 minutes for each visitor.
const startLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 30 })
const authContext = { config, flow, limit: startLimit, client, accounts }

/**
 * The session behind the request, or null. A session that is due a longer life has its cookie renewed on this reply.
 * A due check with Tidal is started here without waiting for it (`who.checked` resolves when it is over); the request
 * goes on with what is known, and a refusal from Tidal takes effect from the next request.
 */
function sessionFor(req, res) {
  const who = sessionOf(req, accounts)
  if (!who) return null
  if (who.slide) res.setHeader('Set-Cookie', sessionCookie(req, sessionToken(req)))
  accounts.touch(who.accountId)
  return { ...who, checked: accounts.checkStatus(who.accountId) }
}

/** Waits for a check, but never longer than `ms`: a Tidal that is slow must not hold the page. */
async function within(promise, ms) {
  let timer
  try {
    await Promise.race([promise, new Promise((resolve) => (timer = setTimeout(resolve, ms)))])
  } finally {
    clearTimeout(timer)
  }
}

/* ---------- The timer ---------- */

/**
 * Tidal's timer for this account: GET reads it, POST { action, notebookId?, detail? } changes it. The account and the
 * grant come from the session, and the app is always Notes: nothing in the request can name another. Tidal ending the
 * grant signs the account out; Tidal being down, or answering oddly, changes nothing but this reply.
 */
async function timerProxy(req, res, id, entry) {
  if (!config.tidalUrl || !config.appKey || !entry.grant) return send(res, 404, { error: 'Tidal is not set up on this server.' })
  const { grant } = entry
  let sent = null
  if (req.method === 'POST') {
    const body = await readJson(req, 10_000)
    sent = {
      action: typeof body?.action === 'string' ? body.action : '',
      itemId: typeof body?.notebookId === 'string' ? body.notebookId : undefined,
      detail: typeof body?.detail === 'string' ? body.detail.slice(0, 120) : undefined,
    }
  }
  let reply
  try {
    reply = await client.timer(grant, sent)
  } catch {
    return send(res, 502, { error: 'Tidal can’t be reached right now.' })
  }
  const reason = refusalOf(reply)
  if (reason) {
    // The account may have signed in again while Tidal was answering: that answer is about the old grant.
    if (accounts.get(id)?.grant === grant) await accounts.endAccount(id, reason)
    return send(res, 401, { error: 'Sign in first.' })
  }
  // A 401 or 403 from Tidal is about Notes' grant, not about the browser: as a status here the page would read it as being signed out.
  if (reply.status === 401 || reply.status === 403 || reply.body === null) return send(res, 502, { error: 'Tidal can’t be reached right now.' })
  return send(res, reply.status, reply.body)
}

/* ---------- HTTP ---------- */

const CHANGES = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/* ---------- What visitors see before signing in ---------- */

const PREVIEW_MS = 60_000
const OPTIONS_MS = 5 * 60_000
// An answer that is only "Tidal can't be reached" is kept briefly: long enough that a crowd costs one call, short enough
// that Google appears soon after Tidal is back.
const OPTIONS_FAILED_MS = 30_000

// The last numbers made and when. The promise is what is kept, so visitors arriving together share one pass over the notes.
let previewCache = null
// The answer about Google and when it runs out.
let optionsCache = null

/** The admin's numbers, made at most once a minute. A failed pass is not kept. */
function adminNumbers() {
  const now = Date.now()
  if (previewCache && now - previewCache.at < PREVIEW_MS) return previewCache.numbers
  const entry = { at: now, numbers: accounts.storeFor(config.adminId).then((store) => previewNumbers(store, now)) }
  previewCache = entry
  entry.numbers.catch(() => {
    if (previewCache === entry) previewCache = null
  })
  return entry.numbers
}

async function preview(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET' })
  // previewNumbers builds each value itself, from counts and dates of weeks; nothing from a note is passed through.
  const { totals, thisWeek, weeks } = await adminNumbers()
  return send(res, 200, { totals, thisWeek, weeks }, { 'Cache-Control': 'public, max-age=60' })
}

/**
 * Whether Tidal offers Google, asked of Tidal at most every 5 minutes (a call under way is shared, so a crowd is one call).
 * Tidal being down, or answering oddly, means no, and that answer is kept for 30 seconds only.
 */
function googleOffered() {
  const now = Date.now()
  if (optionsCache && now < optionsCache.until) return optionsCache.google
  if (!config.tidalUrl) return Promise.resolve(false)
  // Until the call ends the entry never runs out, so a second visitor waits for the same answer.
  const entry = { until: Infinity, google: null }
  entry.google = (async () => {
    let reply = null
    try {
      reply = await client.authOptions()
    } catch {
      /* not reachable */
    }
    const known = reply?.status === 200 && typeof reply.body?.google === 'boolean'
    entry.until = Date.now() + (known ? OPTIONS_MS : OPTIONS_FAILED_MS)
    return known && reply.body.google
  })()
  optionsCache = entry
  return entry.google
}

async function authOptions(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET' })
  return send(res, 200, { google: await googleOffered() })
}

async function api(req, res, route) {
  // A page on another site must not be able to change anything for a signed-in visitor.
  if (CHANGES.has(req.method) && !sameOrigin(req)) return send(res, 403, { error: 'Cross-site request refused.' })
  if (route === '/status' && req.method === 'GET') {
    // "folio" (the app's first name) is how the app recognises its server.
    return send(res, 200, { folio: 2 })
  }
  if (route === '/preview') return preview(req, res)
  if (route === '/auth-options') return authOptions(req, res)
  if (route === '/me' && req.method === 'GET') {
    const who = sessionFor(req, res)
    // This is the page asking who it is, so a check that is due is waited for (up to 5 seconds): a person who was
    // revoked or approved sees it now rather than a minute later.
    if (who) await within(who.checked, 5000)
    const live = who && !accounts.get(who.accountId)?.ended
    return send(res, 200, { account: live ? accounts.publicAccount(who.accountId) : null, tidalUrl: config.tidalPublicUrl })
  }
  if (route === '/logout' && req.method === 'POST') {
    // This device only; signed in or not, it ends with no cookie.
    const token = sessionToken(req)
    if (token) await accounts.endSession(token)
    return send(res, 200, { ok: true }, { 'Set-Cookie': setCookie(req, SESSION_COOKIE, '', { path: '/', maxAgeSecs: 0 }) })
  }

  const data =
    (route === '/storage' && req.method === 'GET') ||
    (route === '/sync' && req.method === 'POST') ||
    (route === '/tidal' && (req.method === 'GET' || req.method === 'POST')) ||
    route.startsWith('/asset/') ||
    (route === '/summary' && (req.method === 'POST' || req.method === 'GET'))
  if (!data) return send(res, 404, { error: 'Not found.' })

  const who = sessionFor(req, res)
  const entry = who && accounts.get(who.accountId)
  if (!entry) return send(res, 401, { error: 'Sign in first.' })
  // The page says which account it is working for. If the cookie has changed hands under it (another tab signed in as
  // someone else), nothing is read or written, so this account's notes can never land in that one.
  const claimed = req.headers['x-notes-account']
  if (claimed !== undefined && claimed !== who.accountId) return send(res, 409, { error: 'account_changed' })
  if (entry.status === 'pending') return send(res, 403, { error: 'Your account is waiting for approval.' })
  if (entry.status !== 'approved') return send(res, 401, { error: 'Sign in first.' })
  // Summaries are made with the admin's GetFlashed key, so they are his alone.
  const admin = accounts.isAdmin(who.accountId)
  if (route === '/summary' && !admin) return send(res, 403, { error: 'Summaries are only on the admin account.' })

  if (route === '/tidal') return timerProxy(req, res, who.accountId, entry)
  if (route === '/storage') {
    if (!admin) {
      // Other accounts have a limit on pictures, and that is the whole of their storage as far as they can tell.
      const used = (await accounts.storeFor(who.accountId)).pictureBytes()
      return send(res, 200, { total: config.pictureLimitBytes, used, available: Math.max(0, config.pictureLimitBytes - used) })
    }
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
  // The account's own folder, and no other: the id comes from the session, never from the request.
  const store = await accounts.storeFor(who.accountId)
  if (route === '/sync') {
    const body = await readJson(req, MAX_BODY)
    if (!body || typeof body !== 'object') return send(res, 400, { error: 'Bad request.' })
    const reply = await store.inTurn(() => store.sync(body))
    return send(res, reply.status, reply.text)
  }
  if (route.startsWith('/asset/')) return asset(store, req, res, route.slice('/asset/'.length), { limit: admin ? null : config.pictureLimitBytes })
  return req.method === 'GET' ? readSummary(store, req, res) : summary(store, req, res)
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
  if (pathname.startsWith('/auth/')) {
    if (pathname !== '/auth/start' && pathname !== '/auth/callback') return send(res, 404, { error: 'Not found.' })
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET' })
    return pathname === '/auth/start' ? authStart(req, res, authContext) : authCallback(req, res, authContext)
  }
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

for (const name of ['NOTES_PASSWORD', 'TIDAL_SYNC_KEY']) {
  if (process.env[name]) {
    console.warn(
      name === 'NOTES_PASSWORD'
        ? 'NOTES_PASSWORD is no longer used: Notes signs in through Tidal.'
        : 'TIDAL_SYNC_KEY is no longer used: Notes talks to Tidal with TIDAL_APP_KEY.',
    )
  }
}

// Tidal's list of deleted accounts, once an hour (the first look a minute after the start).
const stopSweep = config.tidalUrl && config.appKey ? startDeletedSweep({ client, accounts, dataDir: DATA, adminId: config.adminId }) : () => {}
// Each account's subjects with Tidal, every 15 seconds and soon after a notebook changes.
if (config.tidalUrl && config.appKey) rounds = startTidalRounds({ accounts, client })

server.listen(PORT, HOST, () => {
  console.log(`Notes is running on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`)
  console.log(`The admin's notes are in ${path.join(DATA, 'accounts', config.adminId)} (${adminRecords} records)`)
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.warn(`No built app found in ${DIST}. Run "npm run build" first.`)
  }
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close()
    stopSweep()
    rounds?.stop()
    // Let a request that is being written finish, then stop.
    Promise.allSettled([accounts.closeAll(), accounts.flush()]).finally(() => process.exit(0))
  })
}
