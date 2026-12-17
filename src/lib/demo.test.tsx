// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Library } from './library'
import type { Account } from './account'
import type { NoteMeta, Notebook } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Mods = {
  account: typeof import('./account')
  db: typeof import('./db')
  assets: typeof import('./assets')
  sync: typeof import('./sync')
  library: typeof import('./library')
  demo: typeof import('./demo')
  util: typeof import('./util')
}
let m: Mods
let root: Root | null = null
let fetchSpy: ReturnType<typeof vi.fn>

const T = 1_700_000_000_000
const ADMIN: Account = { id: '11111111-1111-4111-8111-111111111111', username: 'nathaniel', displayName: 'Nathaniel', status: 'approved', role: 'admin' }
const book = (id: string): Notebook => ({ id, name: `SECRET ${id}`, color: '#2f5bd7', createdAt: T, updatedAt: T })
const note = (id: string, notebookId: string): NoteMeta => ({ id, notebookId, title: `SECRET ${id}`, text: 'secret words', createdAt: T, updatedAt: T, trashedAt: null })
const PICTURE = 'data:image/png;base64,' + 'A'.repeat(2000)

async function load() {
  vi.resetModules()
  m = {
    account: await import('./account'),
    db: await import('./db'),
    assets: await import('./assets'),
    sync: await import('./sync'),
    library: await import('./library'),
    demo: await import('./demo'),
    util: await import('./util'),
  }
}

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  fetchSpy = vi.fn(async () => {
    throw new Error('the demo must not call the server')
  })
  vi.stubGlobal('fetch', fetchSpy)
  await load()
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const names = async () => (await indexedDB.databases()).map((d) => d.name ?? '').sort()

/** Every row of every store of a database, read without going through the app's own handles. */
async function dump(name: string): Promise<string> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  const out: Record<string, unknown> = { version: db.version }
  for (const store of [...db.objectStoreNames]) {
    out[store] = await new Promise((resolve, reject) => {
      const req = db.transaction(store, 'readonly').objectStore(store).getAll()
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  }
  db.close()
  return JSON.stringify(out, (_k, v) => (v instanceof ArrayBuffer ? Array.from(new Uint8Array(v)) : v))
}

function localStorageDump(): string {
  const all: Record<string, string | null> = {}
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!
    all[key] = localStorage.getItem(key)
  }
  return JSON.stringify(Object.entries(all).sort())
}

/** An admin's device as account mode leaves it: the old single database, his own account database, and their keys. */
async function adminDevice() {
  m.account.setDatabases(m.account.LEGACY)
  await m.db.store.putNotebook(book('legacy-folder'))
  await m.db.store.putNoteWithDoc(note('legacy-note', 'legacy-folder'), { id: 'legacy-note', content: '' })
  await m.assets.assets.put({ id: 'a'.repeat(40), type: 'image/png', data: new Uint8Array([1, 2, 3]).buffer, at: T }, true)
  m.account.setDatabases({ notes: `folio:${ADMIN.id}`, assets: `folio-assets:${ADMIN.id}` }, ADMIN.id)
  await m.assets.assets.put({ id: 'c'.repeat(40), type: 'image/png', data: new Uint8Array([4, 5]).buffer, at: T }, false)
  await m.db.store.putNotebook(book('account-folder'))
  await m.db.store.putNoteWithDoc(note('account-note', 'account-folder'), { id: 'account-note', content: '' })
  await m.db.store.close()
  await m.assets.assets.close()
  localStorage.setItem('folio.adopted', ADMIN.id)
  localStorage.setItem('folio.account', JSON.stringify({ id: ADMIN.id, username: 'nathaniel', displayName: 'Nathaniel', role: 'admin' }))
  localStorage.setItem(`folio.sync.${ADMIN.id}`, JSON.stringify({ available: true, device: 'd', server: 'S', seq: 9 }))
  localStorage.setItem(`folio.seeded.${ADMIN.id}`, '1')
  localStorage.setItem(`folio.assets.wanted.${ADMIN.id}`, '[]')
  localStorage.setItem(`folio.summary.${ADMIN.id}.account-note`, '{}')
  localStorage.setItem('folio.kept', '[]')
  localStorage.setItem('folio.current', JSON.stringify('account-note'))
  localStorage.setItem('folio.theme', JSON.stringify('dark'))
  // The next page load: fresh modules, same browser storage.
  await load()
}

const ACCOUNT_DBS = ['folio', 'folio-assets', `folio:${ADMIN.id}`, `folio-assets:${ADMIN.id}`]

async function open() {
  const seen: { lib: Library | null } = { lib: null }
  function Probe() {
    seen.lib = m.library.useLibrary(() => {})
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root!.render(createElement(Probe)))
  for (let i = 0; i < 50 && !seen.lib?.ready; i++) await act(async () => new Promise((r) => setTimeout(r, 5)))
  expect(seen.lib?.ready).toBe(true)
  return () => seen.lib!
}

const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)))

describe('the demo database', () => {
  test('a demo page starts with the welcome note in Getting started, and nothing else', async () => {
    await m.demo.startDemo()
    const lib = await open()
    expect(lib().notebooks.map((n) => n.name)).toEqual(['Getting started'])
    expect(lib().notes.map((n) => n.title)).toEqual(['Welcome to Notes'])
    expect(lib().notes[0].notebookId).toBe(lib().notebooks[0].id)
    const demo = (await names()).filter((n) => n.startsWith('folio-demo-'))
    expect(demo.length).toBeGreaterThanOrEqual(1)
    expect(await names()).toEqual(demo)
  })

  test('the demo databases are named folio-demo-<random>, a different one each page load', async () => {
    await m.demo.startDemo()
    const first = m.account.databaseNames()
    expect(first.notes).toMatch(/^folio-demo-[a-z0-9]{8,}$/)
    expect(first.assets).toMatch(/^folio-demo-[a-z0-9]{8,}-assets$/)
    await load()
    await m.demo.startDemo()
    expect(m.account.databaseNames().notes).not.toBe(first.notes)
  })

  test('edits, pictures and a backup restore land only in the demo database', async () => {
    await adminDevice()
    const before = Object.fromEntries(await Promise.all(ACCOUNT_DBS.map(async (n) => [n, await dump(n)])))
    const keys = localStorageDump()
    await m.demo.startDemo()
    const lib = await open()
    const welcome = lib().notes[0]
    const folder = lib().createNotebook('Chemistry')
    const made = lib().createNote(folder.id, { title: 'Atoms', content: `<p>x</p><img src="${PICTURE}">`, text: 'x' })
    await act(async () => lib().updateNote(welcome.id, { pinned: true, tags: ['a'] }))
    await act(async () => lib().trashNote(made.id))
    await act(async () => lib().deleteNotebook(folder.id))
    await act(async () => lib().deleteForever([made.id]))
    await m.db.store.putNoteWithDoc(note('own', folder.id), { id: 'own', content: `<img src="${PICTURE}">` })
    await m.db.store.exportBackup()
    await settle()

    for (const name of ACCOUNT_DBS) expect(await dump(name), name).toBe(before[name])
    expect(localStorageDump()).toBe(keys)
    expect(fetchSpy).not.toHaveBeenCalled()
    // What was typed is in the demo database.
    const demoName = m.account.databaseNames().notes
    expect(await dump(demoName)).toContain('"id":"own"')
    // Nothing else appeared in the browser.
    expect((await names()).filter((n) => !n.startsWith('folio-demo-'))).toEqual([...ACCOUNT_DBS].sort())
  })

  test('the next boot deletes every earlier demo database and seeds again', async () => {
    await adminDevice()
    await m.demo.startDemo()
    const first = m.account.databaseNames()
    const lib = await open()
    const extra = lib().createNote(lib().notebooks[0].id, { title: 'Typed in the demo' })
    await settle()
    expect(await dump(first.notes)).toContain('Typed in the demo')
    expect(extra.id).toBeTruthy()
    await act(async () => root?.unmount())
    root = null

    // A stray demo database from a crashed tab too.
    await new Promise<void>((resolve) => {
      const req = indexedDB.open('folio-demo-stray', 1)
      req.onsuccess = () => {
        req.result.close()
        resolve()
      }
    })
    await load()
    await m.demo.startDemo()
    const second = m.account.databaseNames()
    const lib2 = await open()
    expect(lib2().notes.map((n) => n.title)).toEqual(['Welcome to Notes'])
    const left = await names()
    expect(left.filter((n) => n.startsWith('folio-demo-') && ![second.notes, second.assets].includes(n))).toEqual([])
    expect(left).not.toContain(first.notes)
    expect(left).not.toContain('folio-demo-stray')
    // Only the demo ones were touched.
    for (const name of ACCOUNT_DBS) expect(left).toContain(name)
  })

  test('a demo that another open tab is using is left alone', async () => {
    const held = new Set<string>()
    const locks = {
      request: vi.fn(async (name: string, options: { ifAvailable?: boolean }, run: (lock: object | null) => Promise<unknown>) => {
        if (options?.ifAvailable && held.has(name)) return run(null)
        held.add(name)
        try {
          return await run({})
        } finally {
          // A lock held "for ever" is the tab's own; one asked for only to check is let go at once.
          if (options?.ifAvailable) held.delete(name)
        }
      }),
    }
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { locks }))
    await m.demo.startDemo()
    const tabA = m.account.databaseNames()
    await m.db.store.loadAll()
    // Another tab loads while the first is still open.
    await load()
    await m.demo.startDemo()
    expect(await names()).toContain(tabA.notes)
  })

  test('closing the page deletes the demo databases, but a page kept for going back to is left', async () => {
    await m.demo.startDemo()
    const names0 = m.account.databaseNames()
    await open()
    await settle()
    expect(await names()).toContain(names0.notes)
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }))
    await settle()
    expect(await names()).toContain(names0.notes)
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }))
    await settle()
    await settle()
    expect((await names()).filter((n) => n.startsWith('folio-demo-'))).toEqual([])
  })
})

describe('demo mode keeps away from the account', () => {
  test('it cannot be pointed at an account or legacy database, adopt one, delete one or sign out', async () => {
    await adminDevice()
    await m.demo.startDemo()
    expect(() => m.account.setDatabases({ notes: 'folio', assets: 'folio-assets' })).toThrow()
    expect(() => m.account.setDatabases({ notes: `folio:${ADMIN.id}`, assets: `folio-assets:${ADMIN.id}` }, ADMIN.id)).toThrow()
    await expect(m.account.chooseDatabases(ADMIN)).rejects.toThrow()
    await expect(m.account.deleteLocalData(ADMIN.id, { notes: 'folio', assets: 'folio-assets' })).rejects.toThrow()
    await expect(m.account.signOutHere(ADMIN, async () => true)).rejects.toThrow()
    expect(fetchSpy).not.toHaveBeenCalled()
    for (const name of ACCOUNT_DBS) expect(await names()).toContain(name)
    expect(localStorage.getItem('folio.adopted')).toBe(ADMIN.id)
  })

  test('the keys account mode reads are never written, whatever the page does', async () => {
    await m.demo.startDemo()
    const lib = await open()
    const before = localStorageDump()
    // Pictures a note is missing would be looked for on the server; there is none.
    m.sync.needAssets(['b'.repeat(40)])
    await act(async () => {
      lib().createNote(lib().notebooks[0].id, { title: 'x' })
    })
    await settle()
    expect(localStorageDump()).toBe(before)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(m.sync.fetchStorage).toBeTypeOf('function')
    expect(await m.sync.fetchStorage()).toBeNull()
  })

  test('the pieces that ask the server for their data answer nothing, and make no request', async () => {
    await m.demo.startDemo()
    const tidal = await import('./tidal')
    expect(await m.sync.serverFetch('/tidal')).toBeNull()
    expect(await m.sync.serverFetch('/summary/x')).toBeNull()
    expect(typeof tidal.useTidal).toBe('function')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  test('remembered choices are read for the device-wide look only, and never written', async () => {
    localStorage.setItem('folio.theme', JSON.stringify('dark'))
    localStorage.setItem('folio.current', JSON.stringify('some-admin-note'))
    await m.demo.startDemo()
    const before = localStorageDump()
    const seen: Record<string, unknown> = {}
    function Probe() {
      const [theme, setTheme] = m.util.useLocalState('folio.theme', 'system')
      const [current, setCurrent] = m.util.useLocalState<string | null>('folio.current', null)
      seen.theme = theme
      seen.current = current
      seen.set = () => {
        setTheme('light')
        setCurrent('welcome-note')
      }
      return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => root!.render(createElement(Probe)))
    expect(seen.theme).toBe('dark')
    expect(seen.current).toBeNull()
    await act(async () => (seen.set as () => void)())
    expect(seen.theme).toBe('light')
    expect(localStorageDump()).toBe(before)
  })
})
