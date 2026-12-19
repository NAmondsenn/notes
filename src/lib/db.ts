import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { databaseNames } from './account'
import { inDemo } from './demoMode'
import { assets, base64Of, bytesFromBase64, refsIn } from './assets'
import type { Backup, NoteDoc, NoteMeta, Notebook } from './types'
import { uid } from './util'

export type RecordKind = 'notebook' | 'note'

/** A note as it travels to and from the sync server. */
export interface NoteRecord {
  meta: NoteMeta
  content: NoteDoc['content']
}

/** A change made on this device that the server has not received yet. */
interface OutboxEntry {
  key: string
  kind: RecordKind
  id: string
  deleted: boolean
  at: number
  /** Changes on every local edit, so a send can tell if the record moved on meanwhile. */
  stamp: string
}

/** The server version this device last saw for a record. */
interface SyncedEntry {
  key: string
  seq: number
}

export interface RemoteChange {
  kind: RecordKind
  id: string
  seq: number
  updatedAt: number
  deleted: boolean
  data: Notebook | NoteRecord | null
}

export interface Accepted {
  kind: RecordKind
  id: string
  seq: number
}

interface FolioDB extends DBSchema {
  notebooks: { key: string; value: Notebook }
  notes: { key: string; value: NoteMeta }
  docs: { key: string; value: NoteDoc }
  outbox: { key: string; value: OutboxEntry }
  synced: { key: string; value: SyncedEntry }
}

const keyOf = (kind: RecordKind, id: string) => `${kind}:${id}`

function pending(kind: RecordKind, id: string, deleted = false): OutboxEntry {
  return { key: keyOf(kind, id), kind, id, deleted, at: Date.now(), stamp: uid() }
}

let handle: Promise<IDBPDatabase<FolioDB>> | null = null

function db() {
  return (handle ??= openDB<FolioDB>(databaseNames().notes, 2, {
    async upgrade(d, oldVersion, _newVersion, tx) {
      if (oldVersion < 1) {
        d.createObjectStore('notebooks', { keyPath: 'id' })
        d.createObjectStore('notes', { keyPath: 'id' })
        d.createObjectStore('docs', { keyPath: 'id' })
      }
      if (oldVersion < 2) {
        const outbox = d.createObjectStore('outbox', { keyPath: 'key' })
        d.createObjectStore('synced', { keyPath: 'key' })
        if (oldVersion === 1) {
          // Notes written before sync existed still need to be sent.
          for (const nb of await tx.objectStore('notebooks').getAll()) outbox.put(pending('notebook', nb.id))
          for (const note of await tx.objectStore('notes').getAll()) outbox.put(pending('note', note.id))
        }
      }
    },
    blocking(_current, _blocked, event) {
      ;(event.target as IDBDatabase).close()
      // The demo's database is deleted as its page closes (or by a later page): let it go, and don't reload into a loop.
      if (inDemo()) {
        handle = null
        return
      }
      // A newer version of the app is opening in another tab. Step aside so it
      // can upgrade the stored notes, then load that version here too.
      window.location.reload()
    },
  }))
}

let localChange: (() => void) | null = null

/** Be told whenever something is written on this device. */
export function onLocalChange(fn: (() => void) | null) {
  localChange = fn
}

/**
 * Everything that reads or writes notes takes its turn in one queue. Storing a
 * note's pictures takes a moment, and without this a later, quicker call (a
 * rename, or opening the note that is still being written) could overtake it.
 */
let busy: Promise<unknown> = Promise.resolve()
function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const result = busy.then(fn, fn)
  busy = result.catch(() => {})
  return result
}

function sameNote(meta: NoteMeta, content: NoteDoc['content'] | undefined, remote: NoteRecord | null): boolean {
  return (
    remote != null &&
    meta.title === remote.meta.title &&
    meta.notebookId === remote.meta.notebookId &&
    meta.trashedAt === remote.meta.trashedAt &&
    JSON.stringify(content ?? '') === JSON.stringify(remote.content ?? '')
  )
}

export const store = {
  /** Lets go of the open database, so another can be opened or this one deleted. */
  async close(): Promise<void> {
    const open = handle
    handle = null
    if (open) (await open.catch(() => null))?.close()
  },

  /**
   * Whether the server has this record, as far as this device can tell: it has accepted it from here or sent it here, or
   * nothing of it is waiting to be sent. Only a record never seen by the server and still queued counts as not there: a
   * device whose sync records were cleared (a reset, or an older version of Notes) keeps none for notes that are long
   * on the server.
   */
  async onServer(kind: RecordKind, id: string): Promise<boolean> {
    const d = await db()
    const key = keyOf(kind, id)
    if ((await d.get('synced', key)) !== undefined) return true
    return (await d.get('outbox', key)) === undefined
  },

  /** How many changes are waiting to be sent to the server. */
  async unsentCount(): Promise<number> {
    return (await db()).count('outbox')
  },

  async loadAll(): Promise<{ notebooks: Notebook[]; notes: NoteMeta[] }> {
    const d = await db()
    const [notebooks, notes] = await Promise.all([d.getAll('notebooks'), d.getAll('notes')])
    return { notebooks, notes }
  },

  async putNotebook(nb: Notebook) {
    const tx = (await db()).transaction(['notebooks', 'outbox'], 'readwrite')
    tx.objectStore('notebooks').put(nb)
    tx.objectStore('outbox').put(pending('notebook', nb.id))
    await tx.done
    localChange?.()
  },

  /**
   * Deletes folders and trashes their notes as one change: either all of it is
   * stored or none, so closing the app or running out of space part way can't
   * leave a live note whose folder is gone, or the reverse.
   */
  async deleteFolders(trashed: NoteMeta[], folderIds: string[]) {
    const tx = (await db()).transaction(['notebooks', 'notes', 'outbox'], 'readwrite')
    const writes: Promise<unknown>[] = []
    try {
      for (const note of trashed) {
        writes.push(tx.objectStore('notes').put(note))
        writes.push(tx.objectStore('outbox').put(pending('note', note.id)))
      }
      for (const id of folderIds) {
        writes.push(tx.objectStore('notebooks').delete(id))
        writes.push(tx.objectStore('outbox').put(pending('notebook', id, true)))
      }
    } catch (err) {
      tx.abort()
      // Writes already queued fail with the abort; that is expected here.
      for (const w of writes) w.catch(() => {})
      await tx.done.catch(() => {})
      throw err
    }
    await tx.done
    localChange?.()
  },

  async putNote(note: NoteMeta) {
    const tx = (await db()).transaction(['notes', 'outbox'], 'readwrite')
    tx.objectStore('notes').put(note)
    tx.objectStore('outbox').put(pending('note', note.id))
    await tx.done
    localChange?.()
  },

  async putNoteWithDoc(note: NoteMeta, doc: NoteDoc) {
    // Pictures go into their own store; the note keeps a short reference to each.
    const content = await assets.pack(note.id, doc.content)
    const tx = (await db()).transaction(['notes', 'docs', 'outbox'], 'readwrite')
    tx.objectStore('notes').put(note)
    tx.objectStore('docs').put({ id: doc.id, content })
    tx.objectStore('outbox').put(pending('note', note.id))
    await tx.done
    localChange?.()
  },

  /**
   * The starter notebook and note. These are not queued for sync: every device
   * creates the same ones, so they only travel once somebody edits them.
   */
  async seed(nb: Notebook, note: NoteMeta, doc: NoteDoc) {
    const tx = (await db()).transaction(['notebooks', 'notes', 'docs'], 'readwrite')
    tx.objectStore('notebooks').put(nb)
    tx.objectStore('notes').put(note)
    tx.objectStore('docs').put(doc)
    await tx.done
  },

  /** A note's text with its pictures put back in. `missing` lists any that have not reached this device yet. */
  async getDoc(id: string): Promise<(NoteDoc & { missing: string[] }) | undefined> {
    const doc = await (await db()).get('docs', id)
    if (!doc) return undefined
    const { content, missing } = await assets.unpack(id, doc.content)
    return { id, content, missing }
  },

  /** The stored pictures that these notes (or, with no ids, all notes) refer to. */
  async docRefs(ids?: string[]): Promise<string[]> {
    const d = await db()
    const docs = ids ? await Promise.all(ids.map((id) => d.get('docs', id))) : await d.getAll('docs')
    const found = new Set<string>()
    for (const doc of docs) for (const ref of refsIn(doc?.content)) found.add(ref)
    return [...found]
  },

  async deleteNotes(ids: string[]) {
    const tx = (await db()).transaction(['notes', 'docs', 'outbox'], 'readwrite')
    for (const id of ids) {
      tx.objectStore('notes').delete(id)
      tx.objectStore('docs').delete(id)
      tx.objectStore('outbox').put(pending('note', id, true))
    }
    await tx.done
    localChange?.()
  },

  /**
   * Everything on this device as one file: a line for each notebook, note and
   * picture, so that a large library never has to be held in memory as one piece.
   */
  async exportBackup(): Promise<Blob> {
    const d = await db()
    const [notebooks, notes, docs] = await Promise.all([d.getAll('notebooks'), d.getAll('notes'), d.getAll('docs')])
    const parts: string[] = [JSON.stringify({ app: 'folio', version: 2, exportedAt: Date.now() }) + '\n']
    for (const nb of notebooks) parts.push(JSON.stringify({ t: 'notebook', v: nb }) + '\n')
    for (const note of notes) parts.push(JSON.stringify({ t: 'note', v: note }) + '\n')
    const wanted = new Set<string>()
    for (const doc of docs) {
      parts.push(JSON.stringify({ t: 'doc', v: doc }) + '\n')
      for (const ref of refsIn(doc.content)) wanted.add(ref)
    }
    const blobs: BlobPart[] = [...parts]
    for (const id of wanted) {
      const asset = await assets.get(id)
      if (asset) blobs.push(JSON.stringify({ t: 'asset', id, type: asset.type, data: await base64Of(asset.data) }) + '\n')
    }
    return new Blob(blobs, { type: 'application/json' })
  },

  /**
   * Merge a backup into this device. Anything newer in the backup wins and
   * nothing is removed, so the same file can be restored repeatedly, or used
   * to carry notes between devices.
   */
  async mergeBackup(backup: Backup): Promise<{ notes: number; notebooks: number }> {
    const d = await db()
    // Older backups hold their pictures inside the notes; move them out first.
    const docsById = new Map<string, NoteDoc>()
    for (const doc of backup.docs) docsById.set(doc.id, { id: doc.id, content: await assets.pack(doc.id, doc.content) })
    const tx = d.transaction(['notebooks', 'notes', 'docs', 'outbox'], 'readwrite')
    let notebooks = 0
    let notes = 0
    for (const nb of backup.notebooks) {
      const mine = await tx.objectStore('notebooks').get(nb.id)
      if (!mine || (nb.updatedAt ?? 0) > (mine.updatedAt ?? 0)) {
        tx.objectStore('notebooks').put(nb)
        tx.objectStore('outbox').put(pending('notebook', nb.id))
        notebooks++
      }
    }
    for (const note of backup.notes) {
      const mine = await tx.objectStore('notes').get(note.id)
      if (!mine || note.updatedAt > mine.updatedAt) {
        tx.objectStore('notes').put(note)
        const doc = docsById.get(note.id)
        if (doc) tx.objectStore('docs').put(doc)
        tx.objectStore('outbox').put(pending('note', note.id))
        notes++
      }
    }
    await tx.done
    localChange?.()
    return { notes, notebooks }
  },

  /**
   * The next batch of unsent changes, each already encoded as JSON, oldest first.
   * `stamps` identifies exactly which edits were read, for `applyRemote` later.
   */
  async readOutbox(maxChars: number): Promise<{ pieces: string[]; stamps: Record<string, string>; remaining: boolean }> {
    const tx = (await db()).transaction(['outbox', 'synced', 'notebooks', 'notes', 'docs'], 'readonly')
    const entries = (await tx.objectStore('outbox').getAll()).sort((a, b) => a.at - b.at)
    const pieces: string[] = []
    const stamps: Record<string, string> = {}
    let chars = 0
    let remaining = false

    for (const entry of entries) {
      if (pieces.length && chars >= maxChars) {
        remaining = true
        break
      }
      const base = (await tx.objectStore('synced').get(entry.key))?.seq ?? 0
      let updatedAt = entry.at
      let data: Notebook | NoteRecord | null = null
      if (!entry.deleted && entry.kind === 'notebook') {
        const nb = await tx.objectStore('notebooks').get(entry.id)
        if (nb) {
          data = nb
          updatedAt = nb.updatedAt
        }
      } else if (!entry.deleted) {
        const meta = await tx.objectStore('notes').get(entry.id)
        if (meta) {
          const doc = await tx.objectStore('docs').get(entry.id)
          data = { meta, content: doc?.content ?? '' }
          updatedAt = meta.updatedAt
        }
      }
      const piece = JSON.stringify({ kind: entry.kind, id: entry.id, base, updatedAt, deleted: data == null, data })
      pieces.push(piece)
      stamps[entry.key] = entry.stamp
      chars += piece.length
    }
    return { pieces, stamps, remaining }
  },

  /**
   * Record what the server accepted, then bring in what changed elsewhere.
   *
   * If a note was edited here (and not yet sent) while another device changed
   * it too, the server's version is taken and this device's version is kept as
   * a separate note, so neither edit is lost.
   */
  async applyRemote(
    accepted: Accepted[],
    stamps: Record<string, string>,
    changes: RemoteChange[],
  ): Promise<{ changed: string[]; conflicts: number }> {
    const tx = (await db()).transaction(['notebooks', 'notes', 'docs', 'outbox', 'synced'], 'readwrite')
    const notebooks = tx.objectStore('notebooks')
    const notes = tx.objectStore('notes')
    const docs = tx.objectStore('docs')
    const outbox = tx.objectStore('outbox')
    const synced = tx.objectStore('synced')
    const changed: string[] = []
    let conflicts = 0

    for (const a of accepted) {
      const key = keyOf(a.kind, a.id)
      synced.put({ key, seq: a.seq })
      const waiting = await outbox.get(key)
      // Keep it queued if it was edited again while the request was on its way.
      if (waiting && waiting.stamp === stamps[key]) outbox.delete(key)
    }

    for (const c of changes) {
      if ((c.kind !== 'notebook' && c.kind !== 'note') || typeof c.id !== 'string') continue
      const key = keyOf(c.kind, c.id)
      const seen = (await synced.get(key))?.seq ?? 0
      if (seen >= c.seq) continue
      const waiting = await outbox.get(key)

      if (c.kind === 'notebook') {
        const remote = c.deleted ? null : (c.data as Notebook | null)
        if (remote && remote.id === c.id) notebooks.put(remote)
        else notebooks.delete(c.id)
      } else {
        const data = c.deleted ? null : (c.data as NoteRecord | null)
        const remote = data && data.meta?.id === c.id ? data : null
        if (waiting && !waiting.deleted) {
          const meta = await notes.get(c.id)
          const doc = await docs.get(c.id)
          if (meta && !sameNote(meta, doc?.content, remote)) {
            const now = Date.now()
            const copy: NoteMeta = {
              ...meta,
              id: uid(),
              title: `${meta.title.trim() || 'Untitled'} (conflicted copy)`,
              createdAt: now,
              updatedAt: now,
            }
            notes.put(copy)
            docs.put({ id: copy.id, content: doc?.content ?? '' })
            outbox.put(pending('note', copy.id))
            changed.push(copy.id)
            conflicts++
          }
        }
        if (remote) {
          notes.put(remote.meta)
          docs.put({ id: c.id, content: remote.content ?? '' })
        } else {
          notes.delete(c.id)
          docs.delete(c.id)
        }
      }

      if (waiting) outbox.delete(key)
      synced.put({ key, seq: c.seq })
      changed.push(c.id)
    }

    await tx.done
    return { changed, conflicts }
  },

  /** Forget what the server knows and queue everything again, for a new or replaced server. */
  async resetSync() {
    const tx = (await db()).transaction(['notebooks', 'notes', 'outbox', 'synced'], 'readwrite')
    tx.objectStore('synced').clear()
    for (const nb of await tx.objectStore('notebooks').getAll()) tx.objectStore('outbox').put(pending('notebook', nb.id))
    for (const note of await tx.objectStore('notes').getAll()) tx.objectStore('outbox').put(pending('note', note.id))
    await tx.done
    await assets.markAllWaiting()
  },
}

// Put every operation above into the queue.
for (const name of Object.keys(store) as (keyof typeof store)[]) {
  const run = store[name] as (...args: unknown[]) => Promise<unknown>
  ;(store as Record<string, unknown>)[name] = (...args: unknown[]) => inTurn(() => run.apply(store, args))
}

function checkBackup(b: Partial<Backup>): Backup {
  if (b?.app !== 'folio' || !Array.isArray(b.notebooks) || !Array.isArray(b.notes) || !Array.isArray(b.docs)) {
    throw new Error('That file is not a backup from Notes.')
  }
  const okId = (x: { id?: unknown }) => typeof x?.id === 'string'
  if (![...b.notebooks, ...b.notes, ...b.docs].every(okId)) {
    throw new Error('That backup file looks damaged.')
  }
  return b as Backup
}

/** Read a file one line at a time, however large it is. */
async function* linesOf(file: Blob): AsyncGenerator<string> {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader()
  let rest = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    rest += value
    let end: number
    while ((end = rest.indexOf('\n')) >= 0) {
      yield rest.slice(0, end)
      rest = rest.slice(end + 1)
    }
  }
  if (rest.trim()) yield rest
}

/**
 * Read a backup file. Its pictures are stored on this device as they are
 * read; the notes are returned for `store.mergeBackup`.
 */
export async function readBackup(file: Blob): Promise<Backup> {
  const backup: Backup = { app: 'folio', version: 1, exportedAt: 0, notebooks: [], notes: [], docs: [] }
  let first = true
  for await (const line of linesOf(file)) {
    if (!line.trim()) continue
    let row: { app?: string; version?: number; t?: string; v?: unknown; id?: string; type?: string; data?: string }
    try {
      row = JSON.parse(line)
    } catch {
      throw new Error(first ? 'That file is not a backup from Notes.' : 'That backup file looks damaged.')
    }
    if (first) {
      first = false
      // Backups made before pictures were stored separately are one piece of JSON.
      if (row.version !== 2) return checkBackup(row as Partial<Backup>)
      if (row.app !== 'folio') throw new Error('That file is not a backup from Notes.')
      continue
    }
    if (row.t === 'notebook') backup.notebooks.push(row.v as Notebook)
    else if (row.t === 'note') backup.notes.push(row.v as NoteMeta)
    else if (row.t === 'doc') backup.docs.push(row.v as NoteDoc)
    else if (row.t === 'asset' && typeof row.id === 'string' && typeof row.data === 'string') {
      if (!(await assets.get(row.id))) {
        await assets.put({ id: row.id, type: row.type || 'image/png', data: bytesFromBase64(row.data), at: Date.now() }, true)
      }
    }
  }
  if (first) throw new Error('That file is not a backup from Notes.')
  return checkBackup(backup)
}
