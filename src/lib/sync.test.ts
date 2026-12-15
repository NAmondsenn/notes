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
      if (String(url).endsWith('/api/me')) return json(200, { account: SAM, tidalUrl: 't' })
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
    let asked = 0
    fetchMock.mockImplementation(async (url: string) => {
      // The first answer is the check before syncing; the session ends after it.
      if (String(url).endsWith('/api/me')) return json(200, ++asked === 1 ? { account: SAM, tidalUrl: 't' } : me)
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
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/me')) return json(200, { account: SAM, tidalUrl: 't' })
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

describe('the cookie changes under an open page', () => {
  const OTHER: Account = { ...SAM, id: '33333333-3333-4333-8333-333333333333', username: 'kim', displayName: 'Kim' }
  const syncCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/api/sync')).length
  const assetCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/asset/')).length

  async function put() {
    await m.db.store.putNotebook({ id: 'b', name: 'b', color: '#fff', createdAt: 1, updatedAt: 1 })
    await m.assets.assets.put({ id: 'a'.repeat(40), type: 'image/png', data: new ArrayBuffer(4), at: 1 }, true)
    localStorage.setItem(`folio.sync.${SAM.id}`, JSON.stringify({ available: true, device: 'd', server: 'S', seq: 3 }))
  }

  test('a 409 while /api/me names another account leaves the outbox and the database untouched', async () => {
    await put()
    const reset = vi.spyOn(m.db.store, 'resetSync')
    const waiting = vi.spyOn(m.assets.assets, 'markAllWaiting')
    let asked = 0
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/me')) return json(200, { account: ++asked === 1 ? SAM : OTHER, tidalUrl: 't' })
      if (init?.method === 'HEAD') return json(200, {})
      return json(409, { id: 'THEIRS' })
    })
    const signedOut = vi.fn()
    m.sync.onSignedOut(signedOut)
    stop = m.sync.startSync(SAM)
    await settle()
    expect(syncCalls()).toBe(1)
    expect(reset).not.toHaveBeenCalled()
    expect(waiting).not.toHaveBeenCalled()
    expect(await m.db.store.unsentCount()).toBe(1)
    const saved = JSON.parse(localStorage.getItem(`folio.sync.${SAM.id}`)!) as Record<string, unknown>
    expect(saved.server).toBe('S')
    expect(saved.seq).toBe(3)
    expect(signedOut).toHaveBeenCalledTimes(1)
  })

  test('another account already signed in stops the sync before anything is sent', async () => {
    await put()
    fetchMock.mockImplementation(async (url: string) =>
      String(url).endsWith('/api/me') ? json(200, { account: OTHER, tidalUrl: 't' }) : json(200, { id: 'x', seq: 1, more: false, accepted: [], changes: [] }),
    )
    const signedOut = vi.fn()
    m.sync.onSignedOut(signedOut)
    stop = m.sync.startSync(SAM)
    await settle()
    expect(syncCalls()).toBe(0)
    expect(assetCalls()).toBe(0)
    expect(await m.db.store.unsentCount()).toBe(1)
    expect(signedOut).toHaveBeenCalledTimes(1)
  })

  test('a 401 while /api/me names another account counts as signed out here', async () => {
    await put()
    let asked = 0
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/me')) return json(200, { account: ++asked === 1 ? SAM : OTHER, tidalUrl: 't' })
      if (init?.method === 'HEAD') return json(401, {})
      return json(401, {})
    })
    const signedOut = vi.fn()
    m.sync.onSignedOut(signedOut)
    stop = m.sync.startSync(SAM)
    await settle()
    expect(signedOut).toHaveBeenCalledTimes(1)
  })
})

describe('which account a request is for', () => {
  const headerOf = (init: RequestInit | undefined, name: string) => new Headers(init?.headers).get(name)
  const ASSET = 'a'.repeat(40)

  async function putWork() {
    await m.db.store.putNotebook({ id: 'b', name: 'b', color: '#fff', createdAt: 1, updatedAt: 1 })
    await m.assets.assets.put({ id: ASSET, type: 'image/png', data: new ArrayBuffer(4), at: 1 }, true)
  }

  test('every data request names the open account, and pictures are never taken from the browser cache', async () => {
    await putWork()
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/me')) return json(200, { account: SAM, tidalUrl: 't' })
      if (String(url).endsWith('/asset/' + ASSET)) return init?.method === 'HEAD' ? json(404, {}) : json(201, { ok: true })
      return json(200, { id: 'S', seq: 4, more: false, accepted: [], changes: [], total: 10, used: 1 })
    })
    stop = m.sync.startSync(SAM)
    await settle()
    await m.sync.serverFetch('/tidal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    await m.sync.fetchStorage()
    const data = (fetchMock.mock.calls as [string, RequestInit | undefined][]).filter(([u]) => /\/api\/(sync|asset|storage|tidal)/.test(String(u)))
    const routes = new Set(data.map(([u]) => /\/api\/(sync|asset|storage|tidal)/.exec(String(u))![1]))
    expect([...routes].sort()).toEqual(['asset', 'storage', 'sync', 'tidal'])
    for (const [url, init] of data) expect(headerOf(init, 'X-Notes-Account'), String(url)).toBe(SAM.id)
    // A caller's own headers are kept beside it.
    const tidal = data.find(([u]) => String(u).endsWith('/api/tidal'))!
    expect(headerOf(tidal[1], 'Content-Type')).toBe('application/json')
    for (const [, init] of data.filter(([u]) => String(u).includes('/api/asset/'))) expect(init?.cache).toBe('no-store')
  })

  const refused = () => json(409, { error: 'account_changed' })

  test('a sync answered account_changed stops: signed out here, nothing reset, nothing lost', async () => {
    await putWork()
    localStorage.setItem(`folio.sync.${SAM.id}`, JSON.stringify({ available: true, device: 'd', server: 'S', seq: 3 }))
    const reset = vi.spyOn(m.db.store, 'resetSync')
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/me')) return json(200, { account: SAM, tidalUrl: 't' })
      if (init?.method === 'HEAD') return json(200, {})
      return refused()
    })
    const signedOut = vi.fn()
    m.sync.onSignedOut(signedOut)
    stop = m.sync.startSync(SAM)
    await settle()
    expect(signedOut).toHaveBeenCalledTimes(1)
    expect(reset).not.toHaveBeenCalled()
    expect(await m.db.store.unsentCount()).toBe(1)
    const saved = JSON.parse(localStorage.getItem(`folio.sync.${SAM.id}`)!) as Record<string, unknown>
    expect(saved.server).toBe('S')
    expect(saved.seq).toBe(3)
    // No second try: the sync is over until the page starts again.
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/api/sync')).length).toBe(1)
  })

  test('a picture, the storage count and any other data request answered account_changed count as signed out too', async () => {
    for (const route of ['asset', 'storage', 'serverFetch']) {
      vi.resetModules()
      globalThis.indexedDB = new IDBFactory()
      localStorage.clear()
      m = { sync: await import('./sync'), account: await import('./account'), db: await import('./db'), assets: await import('./assets') }
      m.account.setDatabases({ notes: 'folio:' + SAM.id, assets: 'folio-assets:' + SAM.id }, SAM.id)
      await putWork()
      fetchMock.mockReset().mockImplementation(async (url: string, init?: RequestInit) => {
        const u = String(url)
        if (u.endsWith('/api/me')) return json(200, { account: SAM, tidalUrl: 't' })
        if (route === 'asset' && u.includes('/asset/')) return init?.method === 'HEAD' ? refused() : json(201, {})
        if (route === 'storage' && u.endsWith('/storage')) return refused()
        if (route === 'serverFetch' && u.endsWith('/tidal')) return refused()
        return json(200, { id: 'S', seq: 4, more: false, accepted: [], changes: [] })
      })
      const signedOut = vi.fn()
      m.sync.onSignedOut(signedOut)
      stop = m.sync.startSync(SAM)
      await settle()
      if (route === 'storage') expect(await m.sync.fetchStorage()).toBeNull()
      if (route === 'serverFetch') await m.sync.serverFetch('/tidal')
      expect(signedOut, route).toHaveBeenCalledTimes(1)
      expect(await m.db.store.unsentCount(), route).toBe(1)
      stop()
      stop = null
    }
  })

  test('a 409 that is a reset, not account_changed, still resets as before', async () => {
    await putWork()
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/me')) return json(200, { account: SAM, tidalUrl: 't' })
      if (init?.method === 'HEAD') return json(200, {})
      if (String(url).endsWith('/api/sync') && !String(init?.body).includes('"server":"NEW"')) return json(409, { id: 'NEW' })
      return json(200, { id: 'NEW', seq: 1, more: false, accepted: [], changes: [] })
    })
    const signedOut = vi.fn()
    m.sync.onSignedOut(signedOut)
    stop = m.sync.startSync(SAM)
    await settle()
    expect(signedOut).not.toHaveBeenCalled()
    const saved = JSON.parse(localStorage.getItem(`folio.sync.${SAM.id}`)!) as Record<string, unknown>
    expect(saved.server).toBe('NEW')
  })
})

describe('syncing before sign-out', () => {
  test('typing not yet written out is sent, even while a sync is already running', async () => {
    let releaseFirst: (res: Response) => void = () => {}
    const bodies: string[] = []
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/me')) return json(200, { account: SAM, tidalUrl: 't' })
      if (init?.method === 'HEAD') return json(404, {})
      if (String(url).endsWith('/api/sync')) {
        bodies.push(String(init?.body))
        if (bodies.length === 1) return new Promise<Response>((resolve) => (releaseFirst = resolve))
        return json(200, { id: 'S', seq: 5, more: false, accepted: [{ kind: 'notebook', id: 'typed', seq: 5 }], changes: [] })
      }
      return json(200, {})
    })
    stop = m.sync.startSync(SAM)
    await settle()
    expect(bodies).toHaveLength(1)
    // Typing the editor has not written out yet: it only reaches the database when it is asked to.
    let typed = false
    const unregister = m.sync.registerEditorFlush(async () => {
      if (typed) return
      typed = true
      await m.db.store.putNotebook({ id: 'typed', name: 'typed', color: '#fff', createdAt: 1, updatedAt: 1 })
    })
    expect(await m.account.countUnsent()).toBe(0)
    const done = m.sync.syncBeforeSignOut()
    await settle()
    releaseFirst(json(200, { id: 'S', seq: 1, more: false, accepted: [], changes: [] }))
    await done
    unregister()
    expect(typed).toBe(true)
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).toContain('"id":"typed"')
    expect(await m.account.countUnsent()).toBe(0)
  })
})
