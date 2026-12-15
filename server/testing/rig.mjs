/**
 * Test helpers shared by the server tests: an old-style store to copy, and the real Notes server as a child
 * process. Not part of the bundle.
 */
import { spawn } from 'node:child_process'
import net from 'node:net'
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore, writeAtomic, sha } from '../store.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const NOTES_SERVER = path.join(HERE, '..', 'server.mjs')
const T = 1_700_000_000_000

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
