// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Account } from './account'
import type { Notebook, NoteMeta } from './types'

type Mods = { account: typeof import('./account'); db: typeof import('./db'); assets: typeof import('./assets'); sync: typeof import('./sync') }
let m: Mods

const T = 1_700_000_000_000
const ADMIN: Account = { id: '11111111-1111-4111-8111-111111111111', username: 'nathaniel', displayName: 'Nathaniel', status: 'approved', role: 'admin' }
const SAM: Account = { id: '22222222-2222-4222-8222-222222222222', username: 'sam', displayName: 'Sam', status: 'approved', role: 'user' }
const KIM: Account = { id: '33333333-3333-4333-8333-333333333333', username: 'kim', displayName: 'Kim', status: 'approved', role: 'user' }

const book = (id: string): Notebook => ({ id, name: id, color: '#2f5bd7', createdAt: T, updatedAt: T })
const note = (id: string, notebookId: string): NoteMeta => ({ id, notebookId, title: id, text: '', createdAt: T, updatedAt: T, trashedAt: null })

async function load() {
  vi.resetModules()
  m = { account: await import('./account'), db: await import('./db'), assets: await import('./assets'), sync: await import('./sync') }
}

/** Reads what a database holds without going through the app's own handle. */
async function listed(): Promise<string[]> {
  return (await indexedDB.databases()).map((d) => d.name ?? '').sort()
}

/** Three unsent changes in the database the page has open: two notebooks and a note. */
async function putThree() {
  await m.db.store.putNotebook(book('b1'))
  await m.db.store.putNotebook(book('b2'))
  await m.db.store.putNoteWithDoc(note('n1', 'b1'), { id: 'n1', content: '' })
}

function me(account: Account | null) {
  return { ok: true, status: 200, type: 'basic', json: async () => ({ account, tidalUrl: 'https://tidal.test' }) } as Response
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  await load()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** The old password version's device: the legacy database with three unsent changes, and its sync state. */
async function legacyDevice() {
  m.account.setDatabases(m.account.LEGACY)
  await putThree()
  localStorage.setItem('folio.sync', JSON.stringify({ available: true, token: 'old', device: 'dev1', server: 'S1', seq: 40 }))
  localStorage.setItem('folio.assets.wanted', JSON.stringify(['a'.repeat(40)]))
  await m.db.store.close()
  await load()
}

describe('which database an account opens', () => {
  test('the admin adopts the existing database and its unsent changes', async () => {
    await legacyDevice()
    const names = await m.account.chooseDatabases(ADMIN)
    expect(names.notes).toBe('folio')
    expect(names.assets).toBe('folio-assets')
    expect(localStorage.getItem('folio.adopted')).toBe(ADMIN.id)
    const kept = JSON.parse(localStorage.getItem(`folio.sync.${ADMIN.id}`)!) as Record<string, unknown>
    expect(kept.server).toBe('S1')
    expect(kept.seq).toBe(40)
    expect(kept.device).toBe('dev1')
    expect('token' in kept).toBe(false)
    expect(localStorage.getItem(`folio.assets.wanted.${ADMIN.id}`)).toContain('aaaa')
    m.account.setDatabases(names)
    expect(await m.account.countUnsent()).toBe(3)
    // Used in place: no second database appears.
    expect((await listed()).filter((n) => n.includes(ADMIN.id))).toHaveLength(0)
  })

  test('adopting moves the sync position and the summaries under his id and leaves no old keys behind', async () => {
    await legacyDevice()
    localStorage.setItem('folio.summary.n1', '{"a":1}')
    localStorage.setItem('folio.summary', 'true') // the panel's open state
    localStorage.setItem('folio.seeded', '1')
    await m.account.chooseDatabases(ADMIN)
    // The old position would outlive the database it describes, so it goes once copied.
    expect(localStorage.getItem('folio.sync')).toBeNull()
    expect(localStorage.getItem('folio.assets.wanted')).toBeNull()
    expect(localStorage.getItem('folio.seeded')).toBeNull()
    expect(localStorage.getItem(`folio.seeded.${ADMIN.id}`)).toBe('1')
    const kept = JSON.parse(localStorage.getItem(`folio.sync.${ADMIN.id}`)!) as Record<string, unknown>
    expect(kept.server).toBe('S1')
    expect(kept.seq).toBe(40)
    expect(kept.device).toBe('dev1')
    expect('token' in kept).toBe(false)
    expect(localStorage.getItem('folio.summary.n1')).toBeNull()
    expect(localStorage.getItem(`folio.summary.${ADMIN.id}.n1`)).toBe('{"a":1}')
    expect(localStorage.getItem('folio.summary')).toBe('true')
  })

  test('a sync state alone is never adopted: with no old database, nothing moves', async () => {
    localStorage.setItem('folio.sync', JSON.stringify({ available: true, device: 'dev1', server: 'S1', seq: 40 }))
    const names = await m.account.chooseDatabases(ADMIN)
    expect(names.notes).toBe('folio:' + ADMIN.id)
    expect(localStorage.getItem('folio.adopted')).toBeNull()
    expect(localStorage.getItem(`folio.sync.${ADMIN.id}`)).toBeNull()
    // And it never created the old database by looking.
    expect(await listed()).not.toContain('folio')
  })

  test('an old database with nothing in it is not adopted either', async () => {
    m.account.setDatabases(m.account.LEGACY)
    await m.db.store.loadAll()
    await m.db.store.close()
    await load()
    expect(await listed()).toContain('folio')
    const names = await m.account.chooseDatabases(ADMIN)
    expect(names.notes).toBe('folio:' + ADMIN.id)
    expect(localStorage.getItem('folio.adopted')).toBeNull()
  })

  test('a browser that cannot list databases still adopts one that has notes, and only that one', async () => {
    await legacyDevice()
    ;(indexedDB as { databases?: unknown }).databases = undefined
    expect((await m.account.chooseDatabases(ADMIN)).notes).toBe('folio')
    localStorage.clear()
    globalThis.indexedDB = new IDBFactory()
    ;(indexedDB as { databases?: unknown }).databases = undefined
    await load()
    expect((await m.account.chooseDatabases(ADMIN)).notes).toBe('folio:' + ADMIN.id)
  })

  test('another account on that device never opens the old database', async () => {
    await legacyDevice()
    const open = vi.spyOn(indexedDB, 'open')
    const names = await m.account.chooseDatabases(SAM)
    m.account.setDatabases(names)
    await m.db.store.loadAll()
    const opened = open.mock.calls.map((c) => c[0])
    expect(opened).not.toContain('folio')
    expect(opened).not.toContain('folio-assets')
    expect(names.notes).toBe('folio:' + SAM.id)
    expect(names.assets).toBe('folio-assets:' + SAM.id)
    expect(localStorage.getItem('folio.adopted')).toBeNull()
    await m.db.store.close()
    open.mockRestore()
    // Still there, still unsent, for the admin.
    m.account.setDatabases(await m.account.chooseDatabases(ADMIN))
    expect(await m.account.countUnsent()).toBe(3)
  })

  test('the admin on a device without the old database gets his own named one', async () => {
    const names = await m.account.chooseDatabases(ADMIN)
    expect(names.notes).toBe('folio:' + ADMIN.id)
    expect(localStorage.getItem('folio.adopted')).toBeNull()
  })

  test('once adopted, only the admin keeps getting it', async () => {
    await legacyDevice()
    await m.account.chooseDatabases(ADMIN)
    expect((await m.account.chooseDatabases(ADMIN)).notes).toBe('folio')
    expect((await m.account.chooseDatabases({ ...KIM, role: 'admin' })).notes).toBe('folio:' + KIM.id)
  })

  test('nothing opens before an account is known', async () => {
    expect(() => m.account.databaseNames()).toThrow('No account is open yet.')
    await expect(m.db.store.loadAll()).rejects.toThrow('No account is open yet.')
  })
})

describe('a sign-out the person did not make', () => {
  async function unsentFor(account: Account, n: number) {
    m.account.setDatabases(await m.account.chooseDatabases(account), account.id)
    const books = ['b1', 'b2', 'b3']
    for (let i = 0; i < n; i++) await m.db.store.putNotebook(book(books[i]))
    await m.db.store.close()
  }

  test('keeps a database with unsent changes and says so', async () => {
    localStorage.setItem(`folio.sync.${SAM.id}`, '{"seq":5}')
    localStorage.setItem(`folio.summary.${SAM.id}.n1`, '{}')
    await unsentFor(SAM, 2)
    const said = await m.account.signedOutElsewhere(SAM)
    expect(said).toBe("You were signed out. 2 changes on this device haven't reached the server yet; sign in again as Sam to send them.")
    expect(await listed()).toContain('folio:' + SAM.id)
    const kept = m.account.keptChanges()
    expect(kept).toHaveLength(1)
    expect(kept[0].accountId).toBe(SAM.id)
    expect(kept[0].count).toBe(2)
    expect(localStorage.getItem(`folio.sync.${SAM.id}`)).toBe('{"seq":5}')
    expect(localStorage.getItem(`folio.summary.${SAM.id}.n1`)).toBe('{}')
  })

  test('typing still in an editor is written out and counted before the database is kept', async () => {
    m.account.setDatabases(await m.account.chooseDatabases(SAM), SAM.id)
    // The editor holds one note's last keystrokes until it is told to write them.
    m.sync.registerEditorFlush(async () => {
      await m.db.store.putNotebook(book('typed'))
    })
    const said = await m.account.signedOutElsewhere(SAM)
    expect(said).toContain('1 change on this device')
    expect(m.account.keptChanges()[0].count).toBe(1)
    expect(await listed()).toContain('folio:' + SAM.id)
  })

  test('one change is worded in the singular', async () => {
    await unsentFor(SAM, 1)
    expect(await m.account.signedOutElsewhere(SAM)).toBe(
      "You were signed out. 1 change on this device hasn't reached the server yet; sign in again as Sam to send them.",
    )
  })

  test('with nothing unsent the database is deleted', async () => {
    m.account.setDatabases(await m.account.chooseDatabases(SAM), SAM.id)
    await m.db.store.loadAll()
    await m.assets.assets.waitingCount()
    localStorage.setItem(`folio.sync.${SAM.id}`, '{}')
    localStorage.setItem(`folio.summary.${SAM.id}.n1`, '{}')
    localStorage.setItem(`folio.summary.${KIM.id}.n1`, '{}')
    localStorage.setItem('folio.account', JSON.stringify(SAM))
    expect(await listed()).toContain('folio:' + SAM.id)
    expect(await m.account.signedOutElsewhere(SAM)).toBeNull()
    expect(await listed()).not.toContain('folio:' + SAM.id)
    expect(await listed()).not.toContain('folio-assets:' + SAM.id)
    expect(localStorage.getItem(`folio.sync.${SAM.id}`)).toBeNull()
    expect(localStorage.getItem('folio.account')).toBeNull()
    expect(m.account.keptChanges()).toHaveLength(0)
    // Its kept summaries go too, and nobody else's do.
    expect(localStorage.getItem(`folio.summary.${SAM.id}.n1`)).toBeNull()
    expect(localStorage.getItem(`folio.summary.${KIM.id}.n1`)).toBe('{}')
  })

  test('an unsent picture counts too', async () => {
    m.account.setDatabases(await m.account.chooseDatabases(SAM), SAM.id)
    await m.assets.assets.put({ id: 'f'.repeat(40), type: 'image/png', data: new ArrayBuffer(4), at: T }, true)
    await m.db.store.close()
    await m.assets.assets.close()
    expect(await m.account.signedOutElsewhere(SAM)).toContain('1 change on this device hasn\'t reached')
  })
})

describe('asking who is signed in', () => {
  test('a server that never answers is given up on after 10 seconds, as offline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      fetchMock.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))),
      )
      const answer = m.account.fetchMe()
      await vi.advanceTimersByTimeAsync(9_999)
      let settled = false
      void answer.then(() => (settled = true))
      await Promise.resolve()
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await answer).toBe('offline')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('boot', () => {
  test('opens the app for an approved account', async () => {
    fetchMock.mockResolvedValue(me(SAM))
    const b = await m.account.boot('')
    expect(b.kind).toBe('app')
    if (b.kind !== 'app') return
    expect(b.account.id).toBe(SAM.id)
    expect(b.tidalUrl).toBe('https://tidal.test')
    expect(m.account.databaseNames().notes).toBe('folio:' + SAM.id)
    expect(JSON.parse(localStorage.getItem('folio.account')!).id).toBe(SAM.id)
  })

  test('shows the waiting card for a pending account and opens no database', async () => {
    fetchMock.mockResolvedValue(me({ ...SAM, status: 'pending' }))
    const open = vi.spyOn(indexedDB, 'open')
    const b = await m.account.boot('')
    expect(b.kind).toBe('front')
    if (b.kind !== 'front') return
    expect(b.account?.id).toBe(SAM.id)
    expect(open).not.toHaveBeenCalled()
    expect(() => m.account.databaseNames()).toThrow()
  })

  test('opens the app offline from the cached account', async () => {
    localStorage.setItem('folio.account', JSON.stringify({ id: SAM.id, username: 'sam', displayName: 'Sam', role: 'user' }))
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const b = await m.account.boot('')
    expect(b.kind).toBe('app')
    if (b.kind !== 'app') return
    expect(b.account.id).toBe(SAM.id)
    expect(b.tidalUrl).toBeNull()
    expect(m.account.databaseNames().notes).toBe('folio:' + SAM.id)
  })

  test('a server error is not a sign-out', async () => {
    localStorage.setItem('folio.account', JSON.stringify({ id: SAM.id, username: 'sam', displayName: 'Sam', role: 'user' }))
    fetchMock.mockResolvedValue({ ok: false, status: 500, type: 'basic', json: async () => ({}) } as Response)
    expect((await m.account.boot('')).kind).toBe('app')
    expect(localStorage.getItem('folio.account')).not.toBeNull()
  })

  test('offline with no cached account shows the front page', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    expect((await m.account.boot('')).kind).toBe('front')
  })

  test('runs the forced sign-out when the server no longer knows this device', async () => {
    localStorage.setItem('folio.account', JSON.stringify({ id: SAM.id, username: 'sam', displayName: 'Sam', role: 'user' }))
    m.account.setDatabases(await m.account.chooseDatabases(SAM), SAM.id)
    await m.db.store.putNotebook(book('b1'))
    await m.db.store.putNotebook(book('b2'))
    await load()
    fetchMock.mockResolvedValue(me(null))
    const b = await m.account.boot('')
    expect(b.kind).toBe('front')
    if (b.kind !== 'front') return
    expect(b.account).toBeNull()
    expect(b.kept).toHaveLength(1)
    expect(m.account.keptNotice(b.kept[0])).toBe(
      "You were signed out. 2 changes on this device haven't reached the server yet; sign in again as Sam to send them.",
    )
    expect(localStorage.getItem('folio.account')).toBeNull()
    expect(() => m.account.databaseNames()).toThrow()
  })

  test('signin=failed becomes the message and leaves the address', async () => {
    fetchMock.mockResolvedValue(me(null))
    const replace = vi.spyOn(history, 'replaceState')
    const b = await m.account.boot('?signin=failed')
    expect(b.kind === 'front' && b.notice).toBe("Signing in didn't finish. Try again.")
    expect(String(replace.mock.calls[0][2])).not.toContain('signin')
  })

  test('the reasons have their own words', async () => {
    fetchMock.mockResolvedValue(me(null))
    const a = await m.account.boot('?signin=failed&reason=unreachable')
    expect(a.kind === 'front' && a.notice).toBe("Tidal can't be reached right now. Try again in a little while.")
    const b = await m.account.boot('?signin=failed&reason=busy')
    expect(b.kind === 'front' && b.notice).toBe('Too many sign-in attempts. Try again in a few minutes.')
    const c = await m.account.boot('?signin=cancelled')
    expect(c.kind === 'front' && c.notice).toBeNull()
  })

  test("a kept database is sent on that account's next sign-in", async () => {
    // Sam signs out unwillingly with 2 unsent changes.
    m.account.setDatabases(await m.account.chooseDatabases(SAM), SAM.id)
    await m.db.store.putNotebook(book('b1'))
    await m.db.store.putNotebook(book('b2'))
    await m.db.store.close()
    await m.account.signedOutElsewhere(SAM)
    expect(m.account.keptChanges()).toHaveLength(1)
    await load()

    // Kim signs in on the same device: her own database, Sam's untouched.
    fetchMock.mockResolvedValue(me(KIM))
    const open = vi.spyOn(indexedDB, 'open')
    await m.account.boot('')
    expect(m.account.databaseNames().notes).toBe('folio:' + KIM.id)
    await m.db.store.loadAll()
    expect(open.mock.calls.map((c) => c[0])).not.toContain('folio:' + SAM.id)
    expect(await m.account.countUnsent()).toBe(0)
    await m.db.store.close()
    await m.assets.assets.close()
    open.mockRestore()
    await load()

    // Sam signs in again: the same database, with the changes still waiting for the first sync.
    fetchMock.mockResolvedValue(me(SAM))
    await m.account.boot('')
    expect(m.account.databaseNames().notes).toBe('folio:' + SAM.id)
    expect(await m.account.countUnsent()).toBe(2)
    expect(m.account.keptChanges()).toHaveLength(0)
  })
})
