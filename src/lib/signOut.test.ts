// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Account } from './account'
import type { Notebook, NoteMeta } from './types'

const sync = vi.hoisted(() => ({ syncBeforeSignOut: vi.fn(async () => {}) }))
vi.mock('./sync', () => sync)

type Mods = { account: typeof import('./account'); db: typeof import('./db') }
let m: Mods

const T = 1_700_000_000_000
const ADMIN: Account = { id: '11111111-1111-4111-8111-111111111111', username: 'nathaniel', displayName: 'Nathaniel', status: 'approved', role: 'admin' }
const SAM: Account = { id: '22222222-2222-4222-8222-222222222222', username: 'sam', displayName: 'Sam', status: 'approved', role: 'user' }
const KIM: Account = { id: '33333333-3333-4333-8333-333333333333', username: 'kim', displayName: 'Kim', status: 'approved', role: 'user' }

const book = (id: string): Notebook => ({ id, name: id, color: '#2f5bd7', createdAt: T, updatedAt: T })
const note = (id: string, notebookId: string): NoteMeta => ({ id, notebookId, title: id, text: '', createdAt: T, updatedAt: T, trashedAt: null })

async function load() {
  vi.resetModules()
  m = { account: await import('./account'), db: await import('./db') }
}

async function listed(): Promise<string[]> {
  return (await indexedDB.databases()).map((d) => d.name ?? '').sort()
}

/** Two unsent changes in the database the page has open: a notebook and a note. */
async function putTwo() {
  await m.db.store.putNotebook(book('b1'))
  await m.db.store.putNoteWithDoc(note('n1', 'b1'), { id: 'n1', content: '' })
}

/** Makes the account's own database exist on this device, holding two unsent changes. */
async function signedInAs(account: Account) {
  const names = await m.account.chooseDatabases(account)
  m.account.setDatabases(names, account.id)
  await putTwo()
  localStorage.setItem('folio.account', JSON.stringify({ id: account.id }))
  return names
}

const ok = () => ({ ok: true, status: 200, type: 'basic', json: async () => ({ ok: true }) }) as Response
let fetchMock: ReturnType<typeof vi.fn>
let assign: ReturnType<typeof vi.fn>

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  sync.syncBeforeSignOut.mockClear()
  fetchMock = vi.fn(async () => ok())
  vi.stubGlobal('fetch', fetchMock)
  assign = vi.fn()
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign } })
  await load()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const logouts = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith('api/logout')).length

/** Empties the outbox as a finished sync would, so nothing counts as unsent. */
async function sent() {
  const batch = await m.db.store.readOutbox(1_000_000)
  const accepted = [
    { kind: 'notebook' as const, id: 'b1', seq: 1 },
    { kind: 'note' as const, id: 'n1', seq: 2 },
  ]
  await m.db.store.applyRemote(accepted, batch.stamps, [])
}

describe('signing out', () => {
  test("a logout answered by a redirect deletes nothing", async () => {
    await signedInAs(SAM)
    fetchMock.mockImplementation(async () => ({ ok: false, status: 0, type: 'opaqueredirect' }) as Response)
    await expect(m.account.signOutHere(SAM, async () => true)).rejects.toThrow()
    expect(await listed()).toContain(`folio:${SAM.id}`)
    expect(assign).not.toHaveBeenCalled()
  })

  test('with nothing unsent it signs out without asking', async () => {
    await signedInAs(SAM)
    await sent()
    expect(await m.account.countUnsent()).toBe(0)
    const ask = vi.fn(async () => true)
    expect(await m.account.signOutHere(SAM, ask)).toBe('signed-out')
    expect(ask).not.toHaveBeenCalled()
    expect(logouts()).toBe(1)
    expect(sync.syncBeforeSignOut).toHaveBeenCalled()
    expect(await listed()).not.toContain(`folio:${SAM.id}`)
    expect(assign).toHaveBeenCalledWith('./')
  })

  test('with unsent changes it asks first', async () => {
    await signedInAs(SAM)
    const ask = vi.fn(async () => true)
    await m.account.signOutHere(SAM, ask)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledWith("2 changes haven't reached the server. Sign out anyway?")
  })

  test('one change reads in the singular', async () => {
    await signedInAs(SAM)
    await m.db.store.putNotebook(book('b1'))
    await sent()
    await m.db.store.putNotebook({ ...book('b1'), name: 'renamed' })
    expect(await m.account.countUnsent()).toBe(1)
    const ask = vi.fn(async () => false)
    await m.account.signOutHere(SAM, ask)
    expect(ask).toHaveBeenCalledWith("1 change hasn't reached the server. Sign out anyway?")
  })

  test('saying no changes nothing', async () => {
    await signedInAs(SAM)
    const before = await m.account.countUnsent()
    const names = await listed()
    expect(await m.account.signOutHere(SAM, async () => false)).toBe('stayed')
    expect(logouts()).toBe(0)
    expect(await listed()).toEqual(names)
    expect(localStorage.getItem('folio.account')).not.toBeNull()
    expect(await m.account.countUnsent()).toBe(before)
    expect(assign).not.toHaveBeenCalled()
  })

  test("saying yes deletes this account's database only", async () => {
    // Kim's database is on this device too, with unsent changes of her own.
    await signedInAs(KIM)
    await signedInAs(SAM)
    expect(await m.account.signOutHere(SAM, async () => true)).toBe('signed-out')
    const names = await listed()
    expect(names).toContain(`folio:${KIM.id}`)
    expect(names).not.toContain(`folio:${SAM.id}`)
    expect(names).not.toContain(`folio-assets:${SAM.id}`)
    expect(localStorage.getItem('folio.account')).toBeNull()
  })

  test("the admin's adopted database goes and folio.adopted is cleared", async () => {
    // His device had the old database: signing in adopted it.
    m.account.setDatabases(m.account.LEGACY)
    await putTwo()
    await m.account.chooseDatabases(ADMIN)
    expect(localStorage.getItem('folio.adopted')).toBe(ADMIN.id)
    const names = await m.account.chooseDatabases(ADMIN)
    m.account.setDatabases(names, ADMIN.id)
    localStorage.setItem('folio.sync.' + ADMIN.id, '{}')
    expect(await m.account.signOutHere(ADMIN, async () => true)).toBe('signed-out')
    expect(await listed()).not.toContain('folio')
    expect(localStorage.getItem('folio.adopted')).toBeNull()
    expect(localStorage.getItem('folio.sync.' + ADMIN.id)).toBeNull()
  })

  test('cached summaries leave with the account', async () => {
    await signedInAs(SAM)
    localStorage.setItem(`folio.summary.${SAM.id}.n1`, '{"x":1}')
    localStorage.setItem(`folio.summary.${KIM.id}.n9`, '{"x":2}')
    localStorage.setItem('folio.summary.n3', '{"x":3}')
    localStorage.setItem('folio.theme', '"dark"')
    await m.account.signOutHere(SAM, async () => true)
    const keys = Object.keys(localStorage)
    expect(keys.filter((k) => k.startsWith('folio.summary.')).length).toBe(0)
    // Display preferences stay on the device.
    expect(localStorage.getItem('folio.theme')).toBe('"dark"')
  })

  test("a logout that doesn't reach the server deletes nothing", async () => {
    await signedInAs(SAM)
    fetchMock.mockImplementation(async () => {
      throw new TypeError('Failed to fetch')
    })
    await expect(m.account.signOutHere(SAM, async () => true)).rejects.toThrow()
    expect(await listed()).toContain(`folio:${SAM.id}`)
    expect(localStorage.getItem('folio.account')).not.toBeNull()
    expect(assign).not.toHaveBeenCalled()
  })
})
