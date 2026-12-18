// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { FrontBoot } from './lib/account'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLElement
let fetchSpy: ReturnType<typeof vi.fn>

const out: FrontBoot = { kind: 'front', account: null, notice: null, kept: [] }
const waiting: FrontBoot = {
  ...out,
  account: { id: '22222222-2222-4222-8222-222222222222', username: 'sam', displayName: 'Sam', status: 'pending', role: 'user' },
}

beforeEach(() => {
  vi.resetModules()
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  fetchSpy = vi.fn(async (url: string) => {
    if (String(url).endsWith('/api/auth-options')) return { ok: true, status: 200, json: async () => ({ google: true }) } as Response
    throw new TypeError('Failed to fetch')
  })
  vi.stubGlobal('fetch', fetchSpy)
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  container?.remove()
  vi.unstubAllGlobals()
})

async function boot(front: FrontBoot) {
  const demo = await import('./lib/demo')
  await demo.startDemo()
  const { default: App } = await import('./App')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root!.render(createElement(App, { demo: front })))
  for (let i = 0; i < 60 && !container.textContent?.includes('Welcome to Notes'); i++) await act(async () => new Promise((r) => setTimeout(r, 10)))
  await act(async () => new Promise((r) => setTimeout(r, 50)))
}

const urls = () => fetchSpy.mock.calls.map((c) => String(c[0]))

describe('the signed-out page is the app in demo mode', () => {
  test('it shows the welcome note in its folder, as a new local user saw it', async () => {
    await boot(out)
    const side = container.querySelector('.sidebar')!
    expect(side.textContent).toContain('Getting started')
    expect(side.textContent).toContain('Welcome to Notes')
    // The note is open, in the editor, with its toolbar.
    expect(container.querySelector('.crumb-title')?.textContent).toBe('Welcome to Notes')
    expect(container.querySelector('.toolbar')).not.toBeNull()
    const draw = [...container.querySelectorAll('.toolbar button')].find((b) => b.textContent?.trim() === 'Draw')
    expect(draw?.getAttribute('title') ?? draw?.getAttribute('aria-label')).toBe('Draw or write by hand')
    // None of the admin's data, and nothing else of anyone's.
    expect(side.querySelectorAll('.note-row').length).toBe(1)
  })

  test('the server is never asked for data: only whether Tidal offers Google', async () => {
    await boot(out)
    const calls = urls()
    for (const path of ['/api/sync', '/api/asset', '/api/storage', '/api/summary', '/api/tidal', '/api/status', '/api/me', '/api/preview']) {
      expect(calls.filter((u) => u.includes(path)), path).toEqual([])
    }
    expect(calls.every((u) => u.endsWith('/api/auth-options'))).toBe(true)
  })

  test('the Tidal section is at the bottom of the sidebar, and what needs the server is not there', async () => {
    await boot(out)
    const foot = container.querySelector('.sb-foot')!
    expect(foot.querySelector('.demo-card')).not.toBeNull()
    for (const words of ['Keep your notes', 'Sign in with Tidal', 'Continue with Google', 'Create an account']) {
      expect(foot.textContent).toContain(words)
    }
    expect(foot.textContent).not.toContain("This preview doesn't save changes.")
    // No sync row, no Tidal timer pill, no summary button.
    expect(foot.querySelector('.sync-btn')).toBeNull()
    expect(container.querySelector('.tidal')).toBeNull()
    expect(container.querySelector('button[aria-label="Summary"]')).toBeNull()
    // The settings menu has the visitor's own things only.
    const settings = [...foot.querySelectorAll('button')].find((b) => b.textContent?.includes('Settings'))!
    await act(async () => settings.click())
    const menu = document.body.textContent ?? ''
    expect(menu).toContain('Back up all notes')
    expect(menu).not.toContain('Sign out')
    expect(menu).not.toContain('Signed in as')
    expect(menu).not.toContain('Storage')
  })

  test('the top bar has a compact Sign in for when the sidebar is shut', async () => {
    await boot(out)
    const top = container.querySelector('.topbar a.demo-top')
    expect(top?.textContent).toBe('Sign in')
    expect(top?.getAttribute('href')).toBe('auth/start?via=password')
  })

  test('a waiting account sees the waiting card in that section, in place of the buttons', async () => {
    await boot(waiting)
    const foot = container.querySelector('.sb-foot')!
    expect(foot.textContent).toContain('Thanks for signing up, Sam.')
    expect(foot.textContent).not.toContain('Sign in with Tidal')
    expect(container.querySelector('.topbar button.demo-top')?.textContent).toBe('Waiting')
    expect(urls().filter((u) => !u.endsWith('/api/me'))).toEqual([])
  })

  test('a sign-in that failed is told in the section', async () => {
    await boot({ ...out, notice: "Tidal can't be reached right now. Try again in a little while." })
    expect(container.querySelector('.sb-foot [role="alert"]')?.textContent).toBe("Tidal can't be reached right now. Try again in a little while.")
  })

  test('the top bar says Preview, never Saved, and turning pages view on writes nothing to the device', async () => {
    await boot(out)
    const bar = () => container.querySelector('.topbar .status-save')?.textContent
    expect(bar()).toBe('Preview')
    const before = JSON.stringify(Object.entries(localStorage))
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    const pages = container.querySelector<HTMLButtonElement>('button[aria-label="Pages view"]')!
    await act(async () => pages.click())
    await act(async () => new Promise((r) => setTimeout(r, 100)))
    // (jsdom can't lay pages out, so the view may switch itself off again: what matters is what was written.)
    expect(container.querySelector('.topbar')?.textContent).not.toContain('Saved')
    expect(JSON.stringify(Object.entries(localStorage))).toBe(before)
    expect(localStorage.getItem('folio.pages.trying')).toBeNull()
    expect(writes).not.toHaveBeenCalled()
    writes.mockRestore()
  })

  test('new notes are made and typed into, and nothing is saved to the browser beyond the demo database', async () => {
    await boot(out)
    const before = JSON.stringify(Object.entries(localStorage))
    const newNote = container.querySelector<HTMLButtonElement>('button[aria-label="New note"]')!
    await act(async () => newNote.click())
    await act(async () => new Promise((r) => setTimeout(r, 100)))
    expect(container.querySelectorAll('.sidebar .note-row').length).toBe(2)
    expect(JSON.stringify(Object.entries(localStorage))).toBe(before)
    const names = (await indexedDB.databases()).map((d) => d.name ?? '')
    expect(names.every((n) => n.startsWith('folio-demo-'))).toBe(true)
  })
})

describe('account mode is not the demo', () => {
  test('the top bar says New (a fresh open starts on a new note), not Preview', async () => {
    const account = await import('./lib/account')
    const me = { id: '11111111-1111-4111-8111-111111111111', username: 'sam', displayName: 'Sam', status: 'approved' as const, role: 'user' as const }
    account.setDatabases({ notes: `folio:${me.id}`, assets: `folio-assets:${me.id}` }, me.id)
    const { default: App } = await import('./App')
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => root!.render(createElement(App, { account: me, tidalUrl: null })))
    for (let i = 0; i < 60 && !container.querySelector('.topbar .status-save'); i++) await act(async () => new Promise((r) => setTimeout(r, 10)))
    expect(container.querySelector('.topbar .status-save')?.textContent).toBe('New')
    expect(container.querySelector('.topbar')?.textContent).not.toContain('Preview')
  })
})
