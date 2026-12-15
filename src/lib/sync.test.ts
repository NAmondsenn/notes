// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Account } from './account'

const SAM: Account = { id: '22222222-2222-4222-8222-222222222222', username: 'sam', displayName: 'Sam', status: 'approved', role: 'user' }

type Mods = { sync: typeof import('./sync'); account: typeof import('./account'); db: typeof import('./db'); assets: typeof import('./assets') }
let m: Mods
let fetchMock: ReturnType<typeof vi.fn>
let stop: (() => void) | null = null

const json = (status: number, body: unknown) =>
  ({ ok: status < 400, status, type: 'basic', json: async () => body, clone() { return json(status, body) } }) as unknown as Response

beforeEach(async () => {
  vi.resetModules()
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  m = { sync: await import('./sync'), account: await import('./account'), db: await import('./db'), assets: await import('./assets') }
  m.account.setDatabases({ notes: 'folio:' + SAM.id, assets: 'folio-assets:' + SAM.id }, SAM.id)
})

afterEach(() => {
  stop?.()
  stop = null
  vi.unstubAllGlobals()
})

async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5))
}

describe('requests', () => {
  test('carry the cookie, never a token', async () => {
    localStorage.setItem(`folio.sync.${SAM.id}`, JSON.stringify({ available: true, token: 'old', device: 'd', server: 'S', seq: 3 }))
    await m.db.store.putNotebook({ id: 'b', name: 'b', color: '#fff', createdAt: 1, updatedAt: 1 })
    await m.assets.assets.put({ id: 'a'.repeat(40), type: 'image/png', data: new ArrayBuffer(4), at: 1 }, true)
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/asset/' + 'a'.repeat(40))) return init?.method === 'HEAD' ? json(404, {}) : json(201, { ok: true })
      return json(200, { id: 'S', seq: 4, more: false, accepted: [], changes: [] })
    })
    stop = m.sync.startSync(SAM)
    await settle()
    await m.sync.serverFetch('/tidal')
    await m.sync.fetchStorage()
    expect(fetchMock.mock.calls.length).toBeGreaterThan(3)
    for (const [, init] of fetchMock.mock.calls as [string, RequestInit][]) {
      expect(init.credentials).toBe('same-origin')
      const headers = (init.headers ?? {}) as Record<string, string>
      expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain('authorization')
    }
    const saved = JSON.parse(localStorage.getItem(`folio.sync.${SAM.id}`)!) as Record<string, unknown>
    expect('token' in saved).toBe(false)
    expect(saved.server).toBe('S')
  })
})

describe('a 401', () => {
  async function run(me: unknown) {
    const signedOut = vi.fn()
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith('/api/me')) return json(200, me)
      return json(401, { error: 'Sign in first.' })
    })
    m.sync.onSignedOut(signedOut)
    stop = m.sync.startSync(SAM)
    await settle()
    return signedOut
  }

  test('asks /api/me before signing out: gone', async () => {
    const signedOut = await run({ account: null, tidalUrl: 't' })
    expect(signedOut).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/api/me'))).toBe(true)
  })

  test('asks /api/me before signing out: still there', async () => {
    const signedOut = await run({ account: SAM, tidalUrl: 't' })
    expect(signedOut).not.toHaveBeenCalled()
  })
})

describe('a picture refused for space', () => {
  test('is told once', async () => {
    const said = 'Pictures on this account have reached the 1 GB limit.'
    await m.assets.assets.put({ id: 'a'.repeat(40), type: 'image/png', data: new ArrayBuffer(4), at: 1 }, true)
    await m.assets.assets.put({ id: 'b'.repeat(40), type: 'image/png', data: new ArrayBuffer(4), at: 1 }, true)
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'HEAD') return json(404, {})
      if (init?.method === 'PUT') return json(507, { error: said })
      return json(200, { id: 'S', seq: 1, more: false, accepted: [], changes: [] })
    })
    const notices: string[] = []
    m.sync.onSyncNotice((t) => notices.push(t))
    stop = m.sync.startSync(SAM)
    await settle()
    expect(notices).toHaveLength(1)
    expect(notices[0]).toBe(said)
  })
})
