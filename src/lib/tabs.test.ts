// @vitest-environment jsdom
// Signing out in one tab while another tab of the same account is open. Two page instances are two sets of modules
// (vi.resetModules) over one fake IndexedDB and one fake BroadcastChannel, which is what two real tabs share.
// Not covered: a real browser's locks (navigator.locks has no fake here, so the "is another tab open" shortcut is
// untested and the tests take the slower ask-and-wait path), and real delivery timing between tabs.
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Account } from './account'
import type { Notebook } from './types'

const T = 1_700_000_000_000
const SAM: Account = { id: '22222222-2222-4222-8222-222222222222', username: 'sam', displayName: 'Sam', status: 'approved', role: 'user' }
const NAMES = { notes: `folio:${SAM.id}`, assets: `folio-assets:${SAM.id}` }
const book = (id: string): Notebook => ({ id, name: id, color: '#2f5bd7', createdAt: T, updatedAt: T })

/** Same-name channels hear each other, never themselves, as the real ones do. */
class FakeChannel {
  static all = new Set<FakeChannel>()
  onmessage: ((e: MessageEvent) => void) | null = null
  constructor(readonly name: string) {
    FakeChannel.all.add(this)
  }
  postMessage(data: unknown) {
    for (const c of FakeChannel.all) if (c !== this && c.name === this.name) queueMicrotask(() => c.onmessage?.({ data } as MessageEvent))
  }
  close() {
    FakeChannel.all.delete(this)
  }
}

type Tab = { account: typeof import('./account'); db: typeof import('./db'); sync: typeof import('./sync') }
async function openTab(): Promise<Tab> {
  vi.resetModules()
  return { account: await import('./account'), db: await import('./db'), sync: await import('./sync') }
}

const logoutCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith('api/logout')).length
const listed = async () => (await indexedDB.databases()).map((d) => d.name ?? '')
const tick = () => new Promise((r) => setTimeout(r, 20))

let fetchMock: ReturnType<typeof vi.fn>
let assign: ReturnType<typeof vi.fn>
const stops: (() => void)[] = []

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  FakeChannel.all.clear()
  vi.stubGlobal('BroadcastChannel', FakeChannel)
  fetchMock = vi.fn(async (url: string) => {
    const ok = String(url).endsWith('api/logout')
    return { ok, status: ok ? 200 : 404, type: 'basic', json: async () => ({}), clone() { return this } } as unknown as Response
  })
  vi.stubGlobal('fetch', fetchMock)
  assign = vi.fn()
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign } })
})

afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Tab A with typing in its editor and tab B that signs out, both on Sam's database. */
async function twoTabs() {
  const A = await openTab()
  const B = await openTab()
  A.account.setDatabases(NAMES, SAM.id)
  B.account.setDatabases(NAMES, SAM.id)
  const reloadA = vi.fn()
  stops.push(A.account.watchSignOuts(SAM.id, reloadA), B.account.watchSignOuts(SAM.id, vi.fn()))
  const flushed = vi.fn()
  // What an open editor does when told to write out: its last typing becomes an unsent change.
  A.sync.registerEditorFlush(async () => {
    flushed()
    await A.db.store.putNotebook(book('typed-in-a'))
  })
  return { A, B, reloadA, flushed }
}

describe('signing out while another tab of the account is open', () => {
  test('the other tab writes out its typing and lets go first, so the count includes it, and it reloads after', async () => {
    const { A, B, reloadA, flushed } = await twoTabs()
    const ask = vi.fn(async () => true)
    expect(await B.account.signOutHere(SAM, ask)).toBe('signed-out')
    expect(flushed).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledWith("1 change hasn't reached the server. Sign out anyway?")
    expect(() => A.account.databaseNames()).toThrow('No account is open yet.')
    expect(logoutCalls()).toBe(1)
    expect(await listed()).not.toContain(NAMES.notes)
    expect(assign).toHaveBeenCalledWith('./')
    await tick()
    expect(reloadA).toHaveBeenCalledTimes(1)
  })

  test('saying no leaves the database, and the other tab reloads to open it again', async () => {
    const { reloadA, B } = await twoTabs()
    expect(await B.account.signOutHere(SAM, async () => false)).toBe('stayed')
    expect(logoutCalls()).toBe(0)
    expect(await listed()).toContain(NAMES.notes)
    expect(assign).not.toHaveBeenCalled()
    await tick()
    expect(reloadA).toHaveBeenCalledTimes(1)
  })

  test('a sign-out the server refuses still sends the other tab back to how it was', async () => {
    const { reloadA, B } = await twoTabs()
    fetchMock.mockImplementation(async () => {
      throw new TypeError('Failed to fetch')
    })
    await expect(B.account.signOutHere(SAM, async () => true)).rejects.toThrow()
    expect(await listed()).toContain(NAMES.notes)
    await tick()
    expect(reloadA).toHaveBeenCalledTimes(1)
  })

  test('a tab of another account is not asked', async () => {
    const A = await openTab()
    const B = await openTab()
    const KIM = '33333333-3333-4333-8333-333333333333'
    A.account.setDatabases({ notes: `folio:${KIM}`, assets: `folio-assets:${KIM}` }, KIM)
    B.account.setDatabases(NAMES, SAM.id)
    const reload = vi.fn()
    const flushed = vi.fn()
    stops.push(A.account.watchSignOuts(KIM, reload))
    A.sync.registerEditorFlush(async () => flushed())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const done = B.account.signOutHere(SAM, async () => true)
    await vi.advanceTimersByTimeAsync(B.account.TAB_ANSWER_MS)
    expect(await done).toBe('signed-out')
    expect(flushed).not.toHaveBeenCalled()
    expect(A.account.databaseNames().notes).toBe(`folio:${KIM}`)
  })

  test('a tab that never answers is waited for 2 seconds, then the count is of what the database holds', async () => {
    const B = await openTab()
    B.account.setDatabases(NAMES, SAM.id)
    await B.db.store.putNotebook(book('b1'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ask = vi.fn(async (_question: string) => true)
    const done = B.account.signOutHere(SAM, ask)
    await vi.advanceTimersByTimeAsync(B.account.TAB_ANSWER_MS - 1)
    expect(ask).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await done).toBe('signed-out')
    expect(ask).toHaveBeenCalledWith("1 change hasn't reached the server. Sign out anyway?")
  })

  test('a tab that answers but does not finish letting go is said to be open, in the question', async () => {
    const B = await openTab()
    B.account.setDatabases(NAMES, SAM.id)
    await B.db.store.putNotebook(book('b1'))
    // A tab that says it is there and then goes quiet.
    const quiet = new FakeChannel(`folio.tabs.${SAM.id}`)
    quiet.onmessage = (e) => {
      const msg = e.data as { type: string; from: string }
      if (msg.type === 'asking') quiet.postMessage({ type: 'here', to: msg.from })
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ask = vi.fn(async (_question: string) => false)
    const done = B.account.signOutHere(SAM, ask)
    await vi.advanceTimersByTimeAsync(B.account.TAB_RELEASE_MS + 1000)
    expect(await done).toBe('stayed')
    expect(ask).toHaveBeenCalledTimes(1)
    expect(String(ask.mock.calls[0][0])).toBe(
      "1 change hasn't reached the server. Sign out anyway? Another tab is open for this account and may have changes of its own.",
    )
  })

  test('a tab signing out at the same moment is not told to close under its own sign-out', async () => {
    const { A, B } = await twoTabs()
    A.sync.registerEditorFlush(async () => {})
    const askA = vi.fn(async () => true)
    const askB = vi.fn(async () => true)
    const results = await Promise.all([A.account.signOutHere(SAM, askA), B.account.signOutHere(SAM, askB)])
    expect(results).toEqual(['signed-out', 'signed-out'])
    expect(await listed()).not.toContain(NAMES.notes)
  })
})
