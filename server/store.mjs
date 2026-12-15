/**
 * One folder of notes: the records, pictures, summaries, change log and meta.json under a single directory, with
 * the sync that keeps a person's devices in step. A server opens as many as it has people; a store never reads
 * or writes outside its own folder.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

export const KINDS = new Set(['notebook', 'note'])
const MAX_REPLY_CHARS = 8_000_000
const MAX_REPLY_ROWS = 500

export const sha = (text) => crypto.createHash('sha256').update(text).digest('hex')
const keyOf = (kind, id) => `${kind}:${id}`

/** Write a file so that a crash leaves either the old or the new version, never half of one. */
export async function writeAtomic(file, text) {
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

/** The summed size of the pictures in `assets` (the `.type` files and half-written temporaries are not pictures). */
async function sizeOfPictures(assets) {
  let total = 0
  for (const name of await fsp.readdir(assets)) {
    if (name.endsWith('.type') || name.endsWith('.tmp')) continue
    const stat = await fsp.stat(path.join(assets, name)).catch(() => null)
    if (stat?.isFile()) total += stat.size
  }
  return total
}

/**
 * Opens (and makes, if need be) the store in `dir`. `onNotebookChange` is called after a device's change to a
 * notebook is accepted, so the server can tell Tidal.
 *
 * @returns {Promise<Store>}
 */
export async function openStore(dir, { onNotebookChange = () => {} } = {}) {
  const RECORDS = path.join(dir, 'records')
  // Pictures, one file each, named by the fingerprint of their contents.
  const ASSETS = path.join(dir, 'assets')
  // Summaries, one file per note. They sit outside the note records on purpose: a summary kept in a
  // note would sync as an edit and could make a conflicted copy.
  const SUMMARIES = path.join(dir, 'summaries')
  const LOG = path.join(dir, 'index.jsonl')
  const META = path.join(dir, 'meta.json')

  /** key -> { kind, id, seq, updatedAt, deleted, writer }. The notes themselves stay on disk. */
  const index = new Map()
  /** Goes up by one with every accepted change; devices ask for "everything after N". */
  let counter = 0
  // Whatever else meta.json holds (the old password and tokens) stays as it is.
  let meta = { id: '' }
  let log = null
  let pictureBytes = 0

  // Ids come from devices, so they are hashed rather than used as file names.
  const recordFile = (kind, id) => path.join(RECORDS, kind, `${sha(id).slice(0, 40)}.json`)
  const summaryFile = (noteId) => path.join(SUMMARIES, `${sha(noteId).slice(0, 40)}.json`)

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

  async function saveMeta() {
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
  let closed = false
  // A request that was handed this store just before it was closed is told so (503) instead of failing on a shut log.
  // The check is inside the queue, so a turn queued behind the close is refused too.
  function inTurn(fn) {
    const result = queue.then(() => {
      if (closed) throw Object.assign(new Error('These notes were just closed. Try again.'), { status: 503 })
      return fn()
    })
    queue = result.catch(() => {})
    return result
  }

  async function readData(kind, id) {
    try {
      return JSON.parse(await fsp.readFile(recordFile(kind, id), 'utf8')).data ?? null
    } catch {
      return null
    }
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
        if (entry.kind === 'notebook') onNotebookChange()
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

  // ---- Opening ----

  for (const kind of KINDS) await fsp.mkdir(path.join(RECORDS, kind), { recursive: true, mode: 0o700 })
  await fsp.mkdir(ASSETS, { recursive: true, mode: 0o700 })
  await fsp.mkdir(SUMMARIES, { recursive: true, mode: 0o700 })

  try {
    meta = { ...meta, ...JSON.parse(await fsp.readFile(META, 'utf8')) }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  // A file that already has an id is never rewritten here.
  if (!meta.id) {
    meta.id = crypto.randomUUID()
    await saveMeta()
  }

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

  pictureBytes = await sizeOfPictures(ASSETS)

  return {
    dir,
    get id() {
      return meta.id
    },
    get counter() {
      return counter
    },
    index,
    inTurn,
    sync,
    readData,
    writeRecord,
    syncLog: () => log.sync(),
    assetFile: (id) => path.join(ASSETS, id),
    pictureBytes: () => pictureBytes,
    addPictureBytes(n) {
      pictureBytes += n
    },
    summaryFile,
    close() {
      closed = true
      return log.close()
    },
    // For the password code only.
    meta,
    saveMeta,
  }
}
