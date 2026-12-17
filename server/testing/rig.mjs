/**
 * Test helpers shared by the server tests: an old-style store to copy, and the real Notes server as a child
 * process. Not part of the bundle.
 */
import { spawn } from 'node:child_process'
import net from 'node:net'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore, writeAtomic, sha } from '../store.mjs'
import { APP_KEY } from './fake-tidal.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const NOTES_SERVER = path.join(HERE, '..', 'server.mjs')
const T = 1_700_000_000_000

/** The admin's Tidal account id in the tests: a fixed lowercase UUID. */
export const ADMIN_ID = '3f2c9a10-7b1e-4d55-9c3a-0a1b2c3d4e5f'

/**
 * Writes the single store as the password version of Notes leaves it in `dir`: notebooks, notes, pictures
 * (with their `.type` files) and summaries through `openStore`, then the password and device tokens that the old
 * server kept in meta.json. Text carries `marker`, so a leak shows up in a search.
 */
export async function makeOldStore(dir, { notes = 34, folders = 11, pictures = 204, summaries = 3, marker = 'SECRET' } = {}) {
  const store = await openStore(dir)
  try {
    const changes = []
    const notebookIds = []
    for (let n = 1; n <= folders; n++) {
      const id = `folder-${n}`
      notebookIds.push(id)
      const data = { id, name: `${marker}-folder-${n}`, color: '#2f5bd7', createdAt: T, updatedAt: T }
      changes.push({ kind: 'notebook', id, updatedAt: T, deleted: false, data })
    }
    const noteIds = []
    for (let n = 1; n <= notes; n++) {
      const id = `note-${n}`
      noteIds.push(id)
      const meta = {
        id,
        notebookId: notebookIds[(n - 1) % Math.max(folders, 1)] ?? null,
        title: `${marker}-title-${n}`,
        text: `${marker}-text-${n} one two three`,
        createdAt: T,
        updatedAt: T,
        trashedAt: null,
      }
      changes.push({ kind: 'note', id, updatedAt: T, deleted: false, data: { meta, content: '' } })
    }
    const reply = await store.inTurn(() => store.sync({ device: 'old-device', since: 0, changes }))
    if (reply.status !== 200) throw new Error('The old store could not be written.')

    const pictureIds = []
    for (let n = 0; n < pictures; n++) {
      const bytes = crypto.randomBytes(24 + (n % 40))
      const id = sha(bytes).slice(0, 40)
      pictureIds.push(id)
      await writeAtomic(store.assetFile(id), bytes)
      await writeAtomic(`${store.assetFile(id)}.type`, 'image/png')
    }
    for (const id of noteIds.slice(0, summaries)) {
      await writeAtomic(store.summaryFile(id), JSON.stringify({ noteId: id, text: `${marker}-summary of ${id}`, at: T }))
    }

    const serverId = store.id
    const counter = store.counter
    await store.close()
    // What the password version kept beside the id.
    const file = path.join(dir, 'meta.json')
    const meta = JSON.parse(await fsp.readFile(file, 'utf8'))
    meta.password = { salt: 'ab'.repeat(16), hash: 'cd'.repeat(32) }
    meta.tokens = [{ hash: 'ef'.repeat(32), device: 'phone', created: '2026-12-01T10:00:00.000Z' }]
    await writeAtomic(file, JSON.stringify(meta, null, 2))
    return { serverId, counter, pictureIds, noteIds }
  } catch (err) {
    await store.close().catch(() => {})
    throw err
  }
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

/**
 * Starts the real server with `env` on top of this process's environment and does not wait for anything:
 * the caller reads `output()` and `exited` (the exit code), or calls `stop()`. For tests of a start that fails.
 */
export function startNotesRaw(env) {
  const child = spawn(process.execPath, [NOTES_SERVER], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  child.stdout.on('data', (d) => (text += d))
  child.stderr.on('data', (d) => (text += d))
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve(code ?? signal)))
  return {
    child,
    output: () => text,
    exited,
    stop() {
      child.kill('SIGTERM')
      return exited
    },
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Starts the real Notes server on a free port with the settings a signed-in server needs, and waits until it listens.
 * `env` goes on top of the defaults (a value of `undefined` removes a setting). With `dir` the server uses that folder
 * (its `data` and `dist` inside) instead of a new temporary one, so a test can stop it, change a file and start it again;
 * `stop({ keep: true })` leaves the folder for that.
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {{ tidal?: { url: string }, dir?: string, nodeArgs?: string[] }} [options] `tidal` is a fake Tidal from startFakeTidal;
 *   `nodeArgs` go to node before the server's file (the service runs it with --expose-gc)
 */
export async function startNotes(env = {}, { tidal, dir, nodeArgs = [] } = {}) {
  const root = dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'notes-test-'))
  const dataDir = path.join(root, 'data')
  const distDir = path.join(root, 'dist')
  fs.mkdirSync(distDir, { recursive: true })
  const port = await freePort()
  const settings = {
    // The settings of the old versions never leak in from the machine running the tests.
    NOTES_PASSWORD: undefined,
    TIDAL_SYNC_KEY: undefined,
    TIDAL_URL: tidal?.url ?? '',
    TIDAL_PUBLIC_URL: 'http://tidal.test',
    TIDAL_APP_KEY: APP_KEY,
    TIDAL_ADMIN_ACCOUNT_ID: ADMIN_ID,
    // Summaries are off unless a test turns them on, and never reach the real Anthropic API from here.
    ANTHROPIC_API_KEY: undefined,
    ANTHROPIC_API_URL: 'http://127.0.0.1:9',
    NOTES_SUMMARY_MODEL: undefined,
    NOTES_DATA: dataDir,
    NOTES_DIST: distDir,
    PORT: String(port),
    HOST: '127.0.0.1',
    ...env,
  }
  const full = { ...process.env, ...settings }
  for (const name of Object.keys(full)) if (full[name] === undefined) delete full[name]
  const child = spawn(process.execPath, [...nodeArgs, NOTES_SERVER], { env: full, stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  child.stdout.on('data', (d) => (text += d))
  child.stderr.on('data', (d) => (text += d))
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve(code ?? signal)))
  const end = Date.now() + 15_000
  while (!text.includes('Notes is running')) {
    if ((await Promise.race([exited, sleep(50).then(() => null)])) !== null) throw new Error(`Notes exited early: ${text}`)
    if (Date.now() > end) {
      child.kill('SIGKILL')
      throw new Error(`Notes did not start: ${text}`)
    }
  }
  return {
    base: `http://127.0.0.1:${port}`,
    dir: root,
    dataDir: settings.NOTES_DATA,
    pid: child.pid,
    output: () => text,
    async stop({ keep = false } = {}) {
      child.kill('SIGTERM')
      await exited
      if (!keep) fs.rmSync(root, { recursive: true, force: true })
    },
  }
}

/** The `name=value` part of each Set-Cookie header of a reply. */
export const cookiesSet = (res) => Object.fromEntries(res.headers.getSetCookie().map((line) => line.split(';')[0].split(/=(.*)/s).slice(0, 2)))

/**
 * Signs `accountId` in the way a browser does: /auth/start, then the code Tidal would have made (the fake's issueCode,
 * checked against the challenge in the redirect), then /auth/callback with the flow cookie. Returns 'notes_session=<token>'.
 */
export async function signInAs(notes, tidal, accountId) {
  const start = await fetch(`${notes.base}/auth/start?via=password`, { redirect: 'manual' })
  const to = new URL(start.headers.get('location'))
  const flow = `notes_flow=${cookiesSet(start).notes_flow}`
  const code = tidal.issueCode(accountId, to.searchParams.get('code_challenge'))
  const done = await fetch(`${notes.base}/auth/callback?code=${code}&state=${to.searchParams.get('state')}`, {
    redirect: 'manual',
    headers: { Cookie: flow },
  })
  const session = cookiesSet(done).notes_session
  if (!session) throw new Error(`Signing in as ${accountId} did not give a session: ${done.status} ${done.headers.get('location')}`)
  return `notes_session=${session}`
}

/** One call to Notes' API as the holder of `cookie` (or nobody). A body is sent as JSON. */
export async function api(notes, cookie, method, route, body, headers = {}) {
  const res = await fetch(`${notes.base}/api${route}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, headers: res.headers, text }
}
