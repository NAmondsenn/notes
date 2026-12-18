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
  ;(await import('./account')).setDatabases({ notes: 'folio', assets: 'folio-assets' }, 'acc1')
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

describe('getNote', () => {
  test('sees a change made a moment ago, before a render shows it', async () => {
    const lib = await open([book('maths')], [note('n1', 'maths', { title: 'Before' })])
    const seen: (string | undefined)[] = []
    await act(async () => {
      lib().updateNote('n1', { title: 'After' })
      seen.push(lib().getNote('n1')?.title, lib().getNote('missing')?.title)
    })
    expect(seen).toEqual(['After', undefined])
  })
})

describe('kept summaries follow the library', () => {
  const keep = (id: string) => localStorage.setItem(`folio.summary.acc1.${id}`, JSON.stringify({ noteId: id, text: 'T', textHash: 'abcd1234', at: 1, read: 0, total: 0 }))
  const kept = (id: string) => localStorage.getItem(`folio.summary.acc1.${id}`) != null

  /** The library with the clean-up App runs beside it. */
  async function openWithCleanup(notes: NoteMeta[]) {
    const { store } = mods.db
    await store.putNotebook(book('maths'))
    for (const n of notes) await store.putNoteWithDoc(n, { id: n.id, content: '' })
    const summary = await import('./summary')
    const seen: { lib: Library | null } = { lib: null }
    function Probe() {
      seen.lib = mods.library.useLibrary(() => {})
      summary.useSummaryCleanup(seen.lib.ready, seen.lib.notes)
      return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => root!.render(createElement(Probe)))
    for (let i = 0; i < 50 && !seen.lib?.ready; i++) await act(async () => new Promise((r) => setTimeout(r, 5)))
    expect(seen.lib?.ready).toBe(true)
    return { lib: () => seen.lib!, summary }
  }

  test('delete forever removes the note\'s kept summary, and the others stay', async () => {
    keep('n1')
    keep('n2')
    const { lib } = await openWithCleanup([note('n1', 'maths'), note('n2', 'maths')])
    expect(kept('n1') && kept('n2')).toBe(true) // loaded notes keep theirs
    await run(() => lib().deleteForever(['n1']))
    expect(kept('n1')).toBe(false)
    expect(kept('n2')).toBe(true)
  })

  test('a note deleted on another device loses its kept summary after the sync brings it in', async () => {
    keep('n1')
    keep('n2')
    const { lib } = await openWithCleanup([note('n1', 'maths'), note('n2', 'maths')])
    await mods.db.store.applyRemote([], {}, [{ kind: 'note', id: 'n1', seq: 9, updatedAt: T + 5, deleted: true, data: null }])
    await act(async () => lib().reload())
    // (This device's unsent copy may come back under a new id; the deleted id does not.)
    expect(lib().notes.map((n) => n.id)).not.toContain('n1')
    expect(kept('n1')).toBe(false)
    expect(kept('n2')).toBe(true)
  })

  test('a run that ends after the note was deleted does not write its summary back', async () => {
    const { lib, summary } = await openWithCleanup([note('n1', 'maths')])
    await run(() => lib().deleteForever(['n1']))
    const sync = await import('./sync')
    const mine = { noteId: 'n1', text: 'Late.', textHash: 'abcd1234', at: 1, read: 0, total: 0 }
    const fetchSpy = vi.spyOn(sync, 'serverFetch').mockResolvedValue({ ok: true, status: 200, type: 'basic', json: async () => mine } as Response)
    await summary.requestSummary({ noteId: 'n1', title: 'T', text: 'x', images: [], read: 0, total: 0 }, new AbortController().signal)
    expect(fetchSpy).toHaveBeenCalled()
    expect(kept('n1')).toBe(false)
  })

  test('nothing is dropped before the library has loaded', async () => {
    keep('n1')
    const summary = await import('./summary')
    function Probe() {
      summary.useSummaryCleanup(false, [])
      return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => root!.render(createElement(Probe)))
    expect(kept('n1')).toBe(true)
  })
})

describe('drafts and blank notes', () => {
  const stored = async () => (await mods.db.store.loadAll()).notes.map((n) => n.id).sort()

  test('a draft is not stored until a title is typed, and goes when left blank', async () => {
    const lib = await open([book('maths')])
    const draft = await run(() => lib().createNote('maths', undefined, { draft: true }))
    expect(lib().isDraft(draft.id)).toBe(true)
    expect(await stored()).toEqual([])
    await run(() => lib().updateNote(draft.id, { paper: 'lined' }))
    expect(await stored()).toEqual([])
    await act(async () => lib().leave(draft.id))
    expect(lib().notes.find((n) => n.id === draft.id)).toBeUndefined()

    const kept = await run(() => lib().createNote('maths', undefined, { draft: true }))
    await run(() => lib().updateNote(kept.id, { title: 'Vectors' }))
    expect(lib().isDraft(kept.id)).toBe(false)
    expect(await stored()).toEqual([kept.id])
  })

  test('leaving a stored blank note deletes it for good, but not if it is open again', async () => {
    const lib = await open([book('maths')], [note('a', 'maths', { title: '' }), note('b', 'maths', { title: '' })])
    await act(async () => lib().leave('a'))
    await act(async () => lib().leave('b', (id) => id === 'b'))
    expect(await stored()).toEqual(['b'])
    expect((await mods.db.store.loadAll()).notes.some((n) => n.trashedAt != null)).toBe(false)
  })

  test('the sweep spares the open note, written notes and notes with no stored body', async () => {
    const lib = await open(
      [book('maths')],
      [note('blank', 'maths', { title: '' }), note('open', 'maths', { title: '' }), note('trashed', 'maths', { title: '', trashedAt: T }), note('written', 'maths')],
    )
    // A note whose body is missing is not proof of nothing written.
    await mods.db.store.putNote(note('nobody', 'maths', { title: '' }))
    await act(async () => lib().reload())
    let count = 0
    await act(async () => {
      count = await lib().sweepBlank((id) => id === 'open', 0)
    })
    expect(count).toBe(2)
    expect(await stored()).toEqual(['nobody', 'open', 'written'])
  })

  test('moving a blank note to the Trash deletes it for good', async () => {
    const lib = await open([book('maths')], [note('a', 'maths', { title: '' })])
    await run(() => lib().trashNote('a'))
    for (let i = 0; i < 20 && (await stored()).length; i++) await act(async () => new Promise((r) => setTimeout(r, 5)))
    expect(await stored()).toEqual([])
  })

  test('deleting a folder drops its draft without storing it', async () => {
    const lib = await open([book('maths')])
    const draft = await run(() => lib().createNote('maths', undefined, { draft: true }))
    await run(() => lib().deleteNotebook('maths'))
    expect(lib().notes.find((n) => n.id === draft.id)).toBeUndefined()
    expect(await stored()).toEqual([])
  })
})
