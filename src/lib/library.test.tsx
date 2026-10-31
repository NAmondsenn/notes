// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { Blob as NodeBlob } from 'node:buffer'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Library } from './library'
import type { NoteMeta, Notebook } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Modules = { library: typeof import('./library'); db: typeof import('./db') }
let mods: Modules
let root: Root | null = null

const T = 1_700_000_000_000
const book = (id: string, parentId?: string | null, at = T): Notebook => {
  const b: Notebook = { id, name: id, color: '#2f5bd7', createdAt: at, updatedAt: at }
  if (parentId !== undefined) b.parentId = parentId
  return b
}
const note = (id: string, notebookId: string, extra: Partial<NoteMeta> = {}): NoteMeta => ({
  id,
  notebookId,
  title: id,
  text: '',
  createdAt: T,
  updatedAt: T,
  trashedAt: null,
  ...extra,
})

/** Fresh module state and an empty database for every test. */
beforeEach(async () => {
  vi.resetModules()
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  mods = { library: await import('./library'), db: await import('./db') }
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
})

/** Stores what the test starts with, then opens the library the way the app does. */
async function open(books: Notebook[], notes: NoteMeta[] = [], onError: (message: string) => void = () => {}) {
  const { store } = mods.db
  for (const b of books) await store.putNotebook(b)
  for (const n of notes) await store.putNoteWithDoc(n, { id: n.id, content: '' })
  const seen: { lib: Library | null } = { lib: null }
  function Probe() {
    seen.lib = mods.library.useLibrary(onError)
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root!.render(createElement(Probe)))
  for (let i = 0; i < 50 && !seen.lib?.ready; i++) await act(async () => new Promise((r) => setTimeout(r, 5)))
  expect(seen.lib?.ready).toBe(true)
  return () => seen.lib!
}

/** Runs a library action and waits for its writes to reach storage. */
async function run<T>(fn: () => T): Promise<T> {
  let out!: T
  await act(async () => {
    out = fn()
  })
  await mods.db.store.loadAll()
  return out
}

describe('folders in the library', () => {
  test('createNotebook can place a folder under another', async () => {
    const lib = await open([book('maths')])
    const sub = await run(() => lib().createNotebook('Algebra', 'maths'))
    expect(sub.parentId).toBe('maths')
    expect(lib().notebooks.find((n) => n.id === sub.id)?.parentId).toBe('maths')
    const top = await run(() => lib().createNotebook('Art'))
    expect(top.parentId).toBeUndefined()
    const stored = (await mods.db.store.loadAll()).notebooks
    expect(stored.find((n) => n.id === sub.id)?.parentId).toBe('maths')
  })

  test('moveNotebook moves a subfolder and bumps updatedAt', async () => {
    const lib = await open([book('maths'), book('art'), book('algebra', 'maths')])
    expect(await run(() => lib().moveNotebook('algebra', 'art'))).toBe(true)
    const moved = lib().notebooks.find((n) => n.id === 'algebra')!
    expect(moved.parentId).toBe('art')
    expect(moved.updatedAt).toBeGreaterThan(T)
    const stored = (await mods.db.store.loadAll()).notebooks.find((n) => n.id === 'algebra')
    expect(stored?.parentId).toBe('art')
  })

  test('moveNotebook refuses what canMoveFolder refuses, and changes nothing', async () => {
    const lib = await open([book('maths'), book('art'), book('algebra', 'maths'), book('linear', 'algebra')])
    const before = JSON.stringify(lib().notebooks)
    expect(await run(() => lib().moveNotebook('maths', 'art'))).toBe(false) // top level
    expect(await run(() => lib().moveNotebook('algebra', 'linear'))).toBe(false) // into its own subtree
    expect(await run(() => lib().moveNotebook('algebra', 'nope'))).toBe(false) // unknown parent
    expect(await run(() => lib().moveNotebook('algebra', null as never))).toBe(false) // would become a subject
    expect(JSON.stringify(lib().notebooks)).toBe(before)
    expect(JSON.stringify((await mods.db.store.loadAll()).notebooks.sort((a, b) => a.id.localeCompare(b.id)))).toBe(
      JSON.stringify([...lib().notebooks].sort((a, b) => a.id.localeCompare(b.id))),
    )
  })

  test('updateNotebook never writes parentId', async () => {
    const lib = await open([book('maths'), book('art'), book('algebra', 'maths')])
    await run(() => lib().updateNotebook('algebra', { name: 'Algebra', parentId: 'art' } as never))
    expect(lib().notebooks.find((n) => n.id === 'algebra')?.parentId).toBe('maths')
  })

  test('delete trashes notes in subfolders', async () => {
    const lib = await open(
      [book('maths'), book('art'), book('algebra', 'maths'), book('linear', 'algebra')],
      [note('n1', 'maths'), note('n2', 'algebra'), note('n3', 'linear'), note('n4', 'art'), note('old', 'linear', { trashedAt: T + 5 })],
    )
    await run(() => lib().deleteNotebook('maths'))
    expect(lib().notebooks.map((n) => n.id)).toEqual(['art'])
    const byId = new Map(lib().notes.map((n) => [n.id, n]))
    for (const id of ['n1', 'n2', 'n3']) expect(byId.get(id)?.trashedAt).not.toBeNull()
    expect(byId.get('n4')?.trashedAt).toBeNull()
    expect(byId.get('old')?.trashedAt).toBe(T + 5) // already in the Trash: left as it was

    const stored = await mods.db.store.loadAll()
    expect(stored.notebooks.map((n) => n.id)).toEqual(['art'])
    expect(stored.notes.find((n) => n.id === 'n3')?.trashedAt).not.toBeNull()

    // Every folder is sent to the server as deleted, not just the one clicked.
    const { pieces } = await mods.db.store.readOutbox(1_000_000)
    const sent = pieces.map((p) => JSON.parse(p) as { kind: string; id: string; deleted: boolean })
    for (const id of ['maths', 'algebra', 'linear']) {
      expect(sent.find((s) => s.kind === 'notebook' && s.id === id)?.deleted).toBe(true)
    }
  })

  test('a failed delete changes nothing, in storage or on screen, and shows the save error', async () => {
    const errors: string[] = []
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const books = [book('maths'), book('algebra', 'maths')]
    const lib = await open(books, [note('n1', 'maths'), note('n2', 'algebra')], (m) => errors.push(m))
    const notesBefore = JSON.stringify(lib().notes)
    const stored = async () => JSON.stringify(await mods.db.store.loadAll())
    const storedBefore = await stored()
    vi.spyOn(mods.db.store, 'deleteFolders').mockRejectedValueOnce(new Error('quota'))
    await run(() => lib().deleteNotebook('maths'))
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    expect(errors).toEqual(['Could not save. Your device may be out of storage.'])
    expect(lib().notebooks.map((n) => n.id).sort()).toEqual(['algebra', 'maths'])
    expect(JSON.stringify(lib().notes)).toBe(notesBefore)
    expect(await stored()).toBe(storedBefore)
    log.mockRestore()
  })

  test('the store writes notes, folders and outbox together or not at all', async () => {
    const { store } = mods.db
    await store.putNotebook(book('maths'))
    await store.putNotebook(book('algebra', 'maths'))
    await store.putNoteWithDoc(note('n1', 'algebra'), { id: 'n1', content: '' })
    const before = JSON.stringify([await store.loadAll(), (await store.readOutbox(1_000_000)).pieces])
    // The second note cannot be stored, after the first and the folder deletes were queued.
    const bad = { ...note('n2', 'algebra', { trashedAt: T + 1 }), oops: () => {} } as unknown as NoteMeta
    await expect(store.deleteFolders([note('n1', 'algebra', { trashedAt: T + 1 }), bad], ['maths', 'algebra'])).rejects.toThrow()
    expect(JSON.stringify([await store.loadAll(), (await store.readOutbox(1_000_000)).pieces])).toBe(before)
    // And when it works, all of it lands.
    await store.deleteFolders([note('n1', 'algebra', { trashedAt: T + 1 })], ['maths', 'algebra'])
    const after = await store.loadAll()
    expect(after.notebooks).toEqual([])
    expect(after.notes[0].trashedAt).toBe(T + 1)
  })

  test('deleting a subfolder leaves its parent and siblings', async () => {
    const lib = await open([book('maths'), book('algebra', 'maths'), book('calculus', 'maths')], [note('n1', 'algebra'), note('n2', 'calculus')])
    await run(() => lib().deleteNotebook('algebra'))
    expect(lib().notebooks.map((n) => n.id).sort()).toEqual(['calculus', 'maths'])
    expect(lib().notes.find((n) => n.id === 'n1')?.trashedAt).not.toBeNull()
    expect(lib().notes.find((n) => n.id === 'n2')?.trashedAt).toBeNull()
  })

  test('restore goes to the original folder', async () => {
    const lib = await open([book('maths'), book('algebra', 'maths')], [note('n1', 'algebra', { trashedAt: T + 1 })])
    await run(() => lib().restoreNote('n1'))
    const restored = lib().notes.find((n) => n.id === 'n1')!
    expect(restored.notebookId).toBe('algebra')
    expect(restored.trashedAt).toBeNull()
  })

  test('restore with a deleted folder is Unfiled', async () => {
    const lib = await open([book('maths')], [note('n1', 'maths')])
    await run(() => lib().deleteNotebook('maths'))
    expect(lib().notebooks).toEqual([])
    await run(() => lib().restoreNote('n1'))
    const restored = lib().notes.find((n) => n.id === 'n1')!
    // Keeps its folder id, so it is Unfiled until that folder comes back; no "Notes" notebook appears.
    expect(restored.notebookId).toBe('maths')
    expect(restored.trashedAt).toBeNull()
    expect(lib().notebooks).toEqual([])
    expect((await mods.db.store.loadAll()).notebooks).toEqual([])
  })

  test('restore into another existing folder is not reassigned', async () => {
    const lib = await open([book('a', undefined, T), book('b', undefined, T + 1)], [note('n1', 'gone', { trashedAt: T + 1 })])
    await run(() => lib().restoreNote('n1'))
    expect(lib().notes.find((n) => n.id === 'n1')?.notebookId).toBe('gone')
  })
})

describe('folders in storage', () => {
  test('an old backup restores flat', async () => {
    const lines = [
      { app: 'folio', version: 2, exportedAt: T },
      { t: 'notebook', v: book('old-nb') },
      { t: 'note', v: note('old-note', 'old-nb') },
      { t: 'doc', v: { id: 'old-note', content: '<p>Invented text.</p>' } },
    ]
    const file = new NodeBlob([lines.map((l) => JSON.stringify(l) + '\n').join('')]) as unknown as Blob
    const backup = await mods.db.readBackup(file)
    await mods.db.store.mergeBackup(backup)
    const lib = await open([])
    expect(lib().notebooks.map((n) => n.id)).toEqual(['old-nb'])
    expect(lib().notebooks[0].parentId).toBeUndefined()
    const { folderTree } = await import('./folders')
    expect(folderTree(lib().notebooks).roots.map((n) => n.notebook.id)).toEqual(['old-nb'])
    expect(lib().notes.map((n) => n.id)).toEqual(['old-note'])
  })

  test('a backup keeps parentId', async () => {
    const { store, readBackup } = mods.db
    await store.putNotebook(book('maths'))
    await store.putNotebook(book('algebra', 'maths'))
    const text = await (await store.exportBackup()).text()
    const backup = await readBackup(new NodeBlob([text]) as unknown as Blob)
    expect(backup.notebooks.find((n) => n.id === 'algebra')?.parentId).toBe('maths')
  })

  test('folder survives a sync round trip with parentId', async () => {
    const { store } = mods.db
    await store.putNotebook(book('maths'))
    await store.putNotebook(book('algebra', 'maths'))
    const { pieces } = await store.readOutbox(1_000_000)
    const sent = pieces.map((p) => JSON.parse(p) as { kind: string; id: string; data: Notebook })
    expect(sent.find((s) => s.id === 'algebra')?.data.parentId).toBe('maths')

    // Another device's copy arrives as the server would send it.
    const remote = book('linear', 'algebra', T + 9)
    await store.applyRemote([], {}, [{ kind: 'notebook', id: 'linear', seq: 7, updatedAt: remote.updatedAt, deleted: false, data: remote }])
    const stored = (await store.loadAll()).notebooks
    expect(stored.find((n) => n.id === 'linear')?.parentId).toBe('algebra')
    expect(stored.find((n) => n.id === 'algebra')?.parentId).toBe('maths')
    expect(stored.find((n) => n.id === 'maths')?.parentId).toBeUndefined()
  })
})

describe('note summaries', () => {
  const summary = { text: 'Cells divide.', textHash: 'abcd1234', at: T + 500, read: 2, total: 3 }

  test('setSummary keeps updatedAt', async () => {
    const lib = await open([book('maths')], [note('n1', 'maths', { text: 'Body', updatedAt: T + 10 })])
    await run(() => lib().setSummary('n1', summary))
    expect(lib().notes[0].summary).toEqual(summary)
    expect(lib().notes[0].updatedAt).toBe(T + 10)
    const stored = (await mods.db.store.loadAll()).notes[0]
    expect(stored.summary).toEqual(summary)
    expect(stored.updatedAt).toBe(T + 10)
  })

  test('setSummary queues the note for sync', async () => {
    const lib = await open([book('maths')], [note('n1', 'maths')])
    // Everything seeded so far has been sent, so the outbox is empty before the summary is saved.
    const sentAlready = await mods.db.store.readOutbox(1_000_000)
    await mods.db.store.applyRemote(
      [
        { kind: 'notebook', id: 'maths', seq: 1 },
        { kind: 'note', id: 'n1', seq: 2 },
      ],
      sentAlready.stamps,
      [],
    )
    expect((await mods.db.store.readOutbox(1_000_000)).pieces).toHaveLength(0)
    await run(() => lib().setSummary('n1', summary))
    const { pieces } = await mods.db.store.readOutbox(1_000_000)
    const sent = pieces.map((p) => JSON.parse(p) as { id: string; data: { meta: NoteMeta } })
    expect(sent.find((s) => s.id === 'n1')?.data.meta.summary).toEqual(summary)
  })

  test('setSummary with nothing removes it cleanly', async () => {
    const lib = await open([book('maths')], [note('n1', 'maths', { summary })])
    await run(() => lib().setSummary('n1', null))
    expect('summary' in lib().notes[0]).toBe(false)
    expect('summary' in (await mods.db.store.loadAll()).notes[0]).toBe(false)
  })

  test('setSummary on a note that is gone does nothing', async () => {
    const lib = await open([book('maths')], [])
    await run(() => lib().setSummary('missing', summary))
    expect(lib().notes).toEqual([])
  })

  test('editing the text, title or tags keeps the summary', async () => {
    const lib = await open([book('maths')], [note('n1', 'maths', { summary })])
    await run(() => lib().updateNote('n1', { title: 'Renamed', tags: ['bio'] }))
    await run(() => lib().saveContent('n1', { type: 'doc', content: [] }, 'New text'))
    expect(lib().notes[0].summary).toEqual(summary)
    expect(lib().notes[0].text).toBe('New text')
    expect((await mods.db.store.loadAll()).notes[0].summary).toEqual(summary)
  })

  test('Duplicate note does not carry the summary over', async () => {
    const lib = await open([book('maths')], [note('n1', 'maths', { text: 'Body', summary })])
    const copy = await run(() => lib().duplicateNote('n1'))
    const made = lib().notes.find((n) => n.id === copy!.id)!
    expect(made.text).toBe('Body')
    expect('summary' in made).toBe(false)
    expect(lib().notes.find((n) => n.id === 'n1')?.summary).toEqual(summary)
  })

  test('summary-only change makes no conflicted copy', async () => {
    const { store } = mods.db
    const content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Same words' }] }] }
    const base = note('n1', 'maths', { text: 'Same words' })
    await store.putNotebook(book('maths'))
    await store.putNoteWithDoc(base, { id: 'n1', content })
    // This device has a summary not yet sent; another device's version (no summary, a newer tag) arrives.
    await store.putNote({ ...base, summary })
    const remote = { ...base, tags: ['bio'], updatedAt: T + 99 }
    const result = await store.applyRemote([], {}, [
      { kind: 'note', id: 'n1', seq: 5, updatedAt: remote.updatedAt, deleted: false, data: { meta: remote, content } },
    ])
    expect(result.conflicts).toBe(0)
    const stored = (await store.loadAll()).notes
    expect(stored.map((n) => n.id)).toEqual(['n1'])
    expect(stored.some((n) => n.title.includes('conflicted copy'))).toBe(false)
  })

  test('a real text difference still makes a conflicted copy', async () => {
    const { store } = mods.db
    const mine = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Mine' }] }] }
    const theirs = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Theirs' }] }] }
    const base = note('n1', 'maths', { text: 'Mine' })
    await store.putNotebook(book('maths'))
    await store.putNoteWithDoc({ ...base, summary }, { id: 'n1', content: mine })
    const result = await store.applyRemote([], {}, [
      { kind: 'note', id: 'n1', seq: 5, updatedAt: T + 99, deleted: false, data: { meta: { ...base, text: 'Theirs', updatedAt: T + 99 }, content: theirs } },
    ])
    expect(result.conflicts).toBe(1)
  })
})
