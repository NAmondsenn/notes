// @vitest-environment jsdom
// The admin signs out while another tab keeps the old database from being deleted, then signs in again: every note
// must come back, whatever the browser can say about its databases.
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Account } from './account'
import type { Notebook, NoteMeta } from './types'

type Mods = { account: typeof import('./account'); db: typeof import('./db'); sync: typeof import('./sync') }
let m: Mods
let stop: (() => void) | null = null

const T = 1_700_000_000_000
const ADMIN: Account = { id: '11111111-1111-4111-8111-111111111111', username: 'nathaniel', displayName: 'Nathaniel', status: 'approved', role: 'admin' }

const book = (id: string): Notebook => ({ id, name: id, color: '#2f5bd7', createdAt: T, updatedAt: T })
const note = (id: string, notebookId: string): NoteMeta => ({ id, notebookId, title: id, text: '', createdAt: T, updatedAt: T, trashedAt: null })

/** What the server holds for him: two notebooks and a note, at versions 1 to 3 of server S1. */
const SERVER = [
  { kind: 'notebook', id: 'b1', seq: 1, updatedAt: T, deleted: false, data: book('b1') },
  { kind: 'notebook', id: 'b2', seq: 2, updatedAt: T, deleted: false, data: book('b2') },
  { kind: 'note', id: 'n1', seq: 3, updatedAt: T, deleted: false, data: { meta: note('n1', 'b1'), content: '' } },
]

const json = (status: number, body: unknown) =>
  ({ ok: status < 400, status, type: 'basic', json: async () => body, clone() { return json(status, body) } }) as unknown as Response

let fetchMock: ReturnType<typeof vi.fn>
let sinces: number[]
let assign: ReturnType<typeof vi.fn>

async function load() {
  vi.resetModules()
  m = { account: await import('./account'), db: await import('./db'), sync: await import('./sync') }
}

async function settle() {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 5))
}

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  sinces = []
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    if (u.endsWith('/api/me')) return json(200, { account: ADMIN, tidalUrl: 't' })
    if (u.endsWith('/api/logout')) return json(200, { ok: true })
    if (u.endsWith('/api/status')) return json(200, { folio: 2 })
    if (u.endsWith('/api/sync')) {
      const body = JSON.parse(String(init?.body)) as { since: number }
      sinces.push(body.since)
      return json(200, { id: 'S1', seq: 3, more: false, accepted: [], changes: SERVER.filter((r) => r.seq > body.since) })
    }
    return json(404, {})
  })
  vi.stubGlobal('fetch', fetchMock)
  assign = vi.fn()
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign } })
  await load()
})

afterEach(() => {
  stop?.()
  stop = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** His phone as the password version left it: the old database, all of it already sent, and the old sync position. */
async function oldDevice() {
  m.account.setDatabases(m.account.LEGACY)
  await m.db.store.putNotebook(book('b1'))
  await m.db.store.putNotebook(book('b2'))
  await m.db.store.putNoteWithDoc(note('n1', 'b1'), { id: 'n1', content: '' })
  const batch = await m.db.store.readOutbox(1_000_000)
  await m.db.store.applyRemote(
    [
      { kind: 'notebook', id: 'b1', seq: 1 },
      { kind: 'notebook', id: 'b2', seq: 2 },
      { kind: 'note', id: 'n1', seq: 3 },
    ],
    batch.stamps,
    [],
  )
  localStorage.setItem('folio.sync', JSON.stringify({ available: true, token: 'old', device: 'dev1', server: 'S1', seq: 3 }))
  await m.db.store.close()
  await load()
}

/** Opens the page as the admin and lets the first sync run; returns how many notes and notebooks it holds. */
async function signInAndSync(): Promise<{ held: number; names: string }> {
  const b = await m.account.boot('')
  expect(b.kind).toBe('app')
  stop = m.sync.startSync(ADMIN)
  await settle()
  const all = await m.db.store.loadAll()
  stop()
  stop = null
  return { held: all.notes.length + all.notebooks.length, names: m.account.databaseNames().notes }
}

/** Signs out as a person does, with another tab holding the database open so that its delete is held up. */
async function signOutWhileAnotherTabHoldsIt(): Promise<() => void> {
  const holder = indexedDB.open('folio')
  const connection = await new Promise<IDBDatabase>((resolve) => (holder.onsuccess = () => resolve(holder.result)))
  // Another tab does not step aside for the delete (an older version of the page, say).
  connection.onversionchange = () => {}
  await m.account.signOutHere(ADMIN, async () => true)
  expect(localStorage.getItem('folio.adopted')).toBeNull()
  return () => connection.close()
}

describe('signing in again after a sign-out whose delete another tab held up', () => {
  test('the old sync position does not outlive the adoption', async () => {
    await oldDevice()
    const b = await m.account.boot('')
    expect(b.kind).toBe('app')
    expect(localStorage.getItem('folio.sync')).toBeNull()
    const release = await signOutWhileAnotherTabHoldsIt()
    expect(localStorage.getItem('folio.sync')).toBeNull()
    expect(localStorage.getItem(`folio.sync.${ADMIN.id}`)).toBeNull()
    release()
  })

  test('a browser that cannot list databases: the database comes back empty and every note is downloaded again', async () => {
    await oldDevice()
    ;(indexedDB as { databases?: unknown }).databases = undefined
    await m.account.boot('')
    const release = await signOutWhileAnotherTabHoldsIt()
    // The other tab lets go (or is closed): the held-up delete goes through.
    release()
    await new Promise((r) => setTimeout(r, 20))
    await load()
    fetchMock.mockClear()
    const { held } = await signInAndSync()
    expect(held).toBe(3)
    expect(sinces[0]).toBe(0)
  })

  test('the old database survives the sign-out with its notes: it is adopted again, with no old position, and synced from 0', async () => {
    await oldDevice()
    await m.account.boot('')
    // A delete that does nothing: whatever the reason, the database is still there afterwards.
    vi.spyOn(indexedDB, 'deleteDatabase').mockImplementation(() => {
      const req = {} as { onsuccess?: () => void }
      setTimeout(() => req.onsuccess?.(), 0)
      return req as unknown as IDBOpenDBRequest
    })
    await m.account.signOutHere(ADMIN, async () => true)
    vi.restoreAllMocks()
    await load()
    expect((await indexedDB.databases()).map((d) => d.name)).toContain('folio')
    fetchMock.mockClear()
    const { held, names } = await signInAndSync()
    expect(names).toBe('folio')
    expect(held).toBe(3)
    expect(sinces[0]).toBe(0)
  })
})
