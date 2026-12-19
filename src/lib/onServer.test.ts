// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Account } from './account'
import type { Notebook, NoteMeta } from './types'

// "Test me on this" asks the device whether the server has a note. Only a note the server has never seen and that is
// still queued counts as not there; a device whose sync records were cleared still offers it for notes long on the server.

type Mods = { account: typeof import('./account'); db: typeof import('./db') }
let m: Mods

const T = 1_700_000_000_000
const ME: Account = { id: '11111111-1111-4111-8111-111111111111', username: 'n', displayName: 'N', status: 'approved', role: 'admin' }
const book = (id: string): Notebook => ({ id, name: id, color: '#2f5bd7', createdAt: T, updatedAt: T })
const note = (id: string, notebookId: string): NoteMeta => ({ id, notebookId, title: id, text: '', createdAt: T, updatedAt: T, trashedAt: null })

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  vi.resetModules()
  m = { account: await import('./account'), db: await import('./db') }
  m.account.setDatabases(await m.account.chooseDatabases(ME), ME.id)
})

test('a new note still waiting to be sent is not on the server', async () => {
  await m.db.store.putNotebook(book('b1'))
  await m.db.store.putNoteWithDoc(note('n1', 'b1'), { id: 'n1', content: '' })
  expect(await m.db.store.onServer('note', 'n1')).toBe(false)
})

test('a note the server accepted is on the server, and stays so while a later edit waits', async () => {
  await m.db.store.putNotebook(book('b1'))
  await m.db.store.putNoteWithDoc(note('n1', 'b1'), { id: 'n1', content: '' })
  const { stamps } = await m.db.store.readOutbox(1_000_000)
  await m.db.store.applyRemote([{ kind: 'note', id: 'n1', seq: 1 }], stamps, [])
  expect(await m.db.store.onServer('note', 'n1')).toBe(true)
  await m.db.store.putNoteWithDoc({ ...note('n1', 'b1'), updatedAt: T + 1 }, { id: 'n1', content: 'more' })
  expect(await m.db.store.onServer('note', 'n1')).toBe(true)
})

test('a note pulled from the server is on the server', async () => {
  await m.db.store.applyRemote([], {}, [
    { kind: 'note', id: 'n2', seq: 3, deleted: false, updatedAt: T, data: { meta: note('n2', 'b1'), content: '' } } as never,
  ])
  expect(await m.db.store.onServer('note', 'n2')).toBe(true)
})

test('with no sync record and nothing waiting (records cleared on an older device), the note counts as on the server', async () => {
  // A note this device holds with nothing queued: what a device whose sync records were cleared is left with.
  await m.db.store.applyRemote([], {}, [
    { kind: 'note', id: 'n3', seq: 4, deleted: false, updatedAt: T, data: { meta: note('n3', 'b1'), content: '' } } as never,
  ])
  const raw = await new Promise<IDBDatabase>((ok) => {
    const names = indexedDB.databases()
    void names.then((list) => {
      const req = indexedDB.open(list.find((d) => d.name?.startsWith('folio:'))!.name!)
      req.onsuccess = () => ok(req.result)
    })
  })
  await m.db.store.close()
  await new Promise<void>((ok) => {
    const tx = raw.transaction('synced', 'readwrite')
    tx.objectStore('synced').clear()
    tx.oncomplete = () => ok()
  })
  raw.close()
  expect(await m.db.store.onServer('note', 'n3')).toBe(true)
})
