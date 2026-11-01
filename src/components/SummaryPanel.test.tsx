// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Library } from '../lib/library'
import type { NoteMeta } from '../lib/types'
import type { NoteSummary } from '../lib/summary'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// A server that holds the summary request until the test lets it go, and keeps what it was given.
const server = vi.hoisted(() => ({
  posts: [] as { query: URLSearchParams; release: (res: Response) => void }[],
  stored: new Map<string, unknown>(),
  offline: false,
  // Reads fail but making a summary works: the server is reachable only for the one request.
  noReads: false,
}))
const json = (status: number, body: unknown) => ({ ok: status < 400, status, type: 'basic', json: async () => body }) as Response
vi.mock('../lib/sync', () => ({
  useSyncState: () => 'synced',
  syncNow: vi.fn(),
  serverFetch: (path: string, init?: RequestInit) => {
    if (server.offline || (server.noReads && init?.method !== 'POST')) return Promise.reject(new TypeError('Failed to fetch'))
    const url = new URL(path, 'http://x')
    const noteId = url.searchParams.get('note') ?? ''
    if (init?.method === 'POST') return new Promise<Response>((release) => server.posts.push({ query: url.searchParams, release }))
    return Promise.resolve(server.stored.has(noteId) ? json(200, server.stored.get(noteId)) : json(404, { error: 'none' }))
  },
}))
vi.mock('../ink/export', () => ({ overlayPictures: () => [] }))
vi.mock('../ink/extension', () => ({ overlayOf: () => [] }))

let mod: typeof import('./SummaryPanel')
let root: Root
let host: HTMLElement

const editor = { isDestroyed: false, state: { doc: { descendants: () => {} } } } as never
const notes: Record<string, NoteMeta> = {}
const lib = { getNote: (id: string) => notes[id] } as Library
const flush = async () => {}

for (const id of ['a', 'b']) {
  notes[id] = { id, notebookId: 'x', title: `Note ${id}`, text: `Words in ${id}.`, createdAt: 1, updatedAt: 1, trashedAt: null }
}

/** One open note: keyed by id like NoteView is, so changing the id throws the old tree away. */
function Open({ id }: { id: string }) {
  function Inner() {
    const run = mod.useSummaryRun(id, editor, flush, lib)
    return createElement(mod.SummaryPanel, { note: notes[id], editor, run, onClose: () => {} })
  }
  return createElement(Inner, { key: id })
}

const render = (id: string) => act(async () => root.render(createElement(Open, { id })))
const text = () => host.textContent ?? ''
const press = (label: string) =>
  act(async () => {
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent === label)
    if (!button) throw new Error(`no ${label} button`)
    button.click()
  })
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))

const made = (noteId: string, summaryText: string): NoteSummary => ({ noteId, text: summaryText, textHash: 'x', at: 1, read: 0, total: 0 })

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  server.posts.length = 0
  server.stored.clear()
  server.offline = false
  server.noReads = false
  mod = await import('./SummaryPanel')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await act(async () => root.unmount())
  host.remove()
})

describe('SummaryPanel', () => {
  test('a summary started in one note and left still appears when he returns', async () => {
    await render('a')
    await settle()
    expect(text()).toContain('Nothing summarised yet')
    await press('Summarise')
    await settle()
    expect(server.posts).toHaveLength(1)
    expect(text()).toContain('Summarising…')

    // He opens another note: the first note's tree is thrown away, and the request carries on.
    await render('b')
    await settle()
    expect(text()).not.toContain('Summarising…')
    expect(text()).toContain('Nothing summarised yet')

    // Back again while it is still running: the progress is there, and the button is off.
    await render('a')
    await settle()
    expect(text()).toContain('Summarising…')
    expect([...host.querySelectorAll('button')].find((b) => b.textContent === 'Summarise')?.disabled).toBe(true)

    // The reply comes in after he has returned, and the summary shows.
    const done = made('a', 'Cells divide by mitosis.')
    server.stored.set('a', done)
    await act(async () => server.posts[0].release(json(200, done)))
    await settle()
    expect(text()).toContain('Cells divide by mitosis.')
    expect(text()).not.toContain('Summarising…')

    // And if he had been away when it came in, the panel reads it when it opens.
    await render('b')
    await settle()
    await render('a')
    await settle()
    expect(text()).toContain('Cells divide by mitosis.')
  })

  test('a summary that finishes while he is in another note is there when he comes back', async () => {
    await render('a')
    await press('Summarise')
    await settle()
    await render('b')
    const done = made('a', 'Finished while away.')
    server.stored.set('a', done)
    await act(async () => server.posts[0].release(json(200, done)))
    await settle()
    expect(text()).not.toContain('Finished while away.')
    await render('a')
    await settle()
    expect(text()).toContain('Finished while away.')
  })

  test('starting while another note is being summarised says so, and sends nothing', async () => {
    await render('a')
    await press('Summarise')
    await settle()
    await render('b')
    await settle()
    await press('Summarise')
    await settle()
    expect(text()).toContain('A summary is already being made.')
    expect(server.posts).toHaveLength(1)
    // It is not a failure of note a's, and goes when the other run ends.
    await act(async () => server.posts[0].release(json(500, { error: 'Nope.' })))
    await settle()
    expect(text()).not.toContain('A summary is already being made.')
    await press('Summarise')
    await settle()
    expect(server.posts).toHaveLength(2)
  })

  test('the request names the note, the hash of the text sent, and the pictures', async () => {
    await render('a')
    await press('Summarise')
    await settle()
    const { query } = server.posts[0]
    expect(query.get('note')).toBe('a')
    expect(query.get('hash')).toMatch(/^[0-9a-f]{8}$/)
    expect([query.get('read'), query.get('total')]).toEqual(['0', '0'])
  })

  test('a failure shows for its own note only and keeps the summary already there', async () => {
    server.stored.set('a', made('a', 'The old one.'))
    await render('a')
    await settle()
    expect(text()).toContain('The old one.')
    await press('Refresh')
    await settle()
    await act(async () => server.posts[0].release(json(502, { error: 'GetFlashed can’t be reached right now.' })))
    await settle()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('GetFlashed can’t be reached')
    expect(text()).toContain('The old one.')
    await render('b')
    await settle()
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  test('with no connection the last summary read is still shown', async () => {
    localStorage.setItem('folio.summary.a', JSON.stringify(made('a', 'Read last week.')))
    server.offline = true
    await render('a')
    await settle()
    expect(text()).toContain('Read last week.')
  })

  test('Out of date shows when the text no longer matches the hash', async () => {
    const mine = notes.a
    server.stored.set('a', { ...made('a', 'About cells.'), textHash: 'deadbeef' })
    await render('a')
    await settle()
    expect(text()).toContain('Out of date')
    const { hashText } = await import('../lib/summary')
    server.stored.set('a', { ...made('a', 'About cells.'), textHash: hashText(mine.text) })
    await render('b')
    await render('a')
    await settle()
    expect(text()).not.toContain('Out of date')
  })

  test('offline with nothing kept says it cannot check, not that there is no summary, and reads again when back online', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    server.offline = true
    await render('a')
    await settle()
    expect(text()).toContain("Can't check for a summary")
    expect(text()).not.toContain('Nothing summarised yet')

    onLine.mockReturnValue(true)
    server.offline = false
    server.stored.set('a', made('a', 'Found once back online.'))
    await act(async () => void window.dispatchEvent(new Event('online')))
    await settle()
    expect(text()).toContain('Found once back online.')
    expect(text()).not.toContain("Can't check")
  })

  test('a note the server has no summary for says so only once the server has answered', async () => {
    await render('a')
    await settle()
    expect(text()).toContain('Nothing summarised yet')
    expect(text()).not.toContain("Can't check")
  })

  test('the summary the run was handed shows when storage refuses and the server cannot be read', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    server.noReads = true
    await render('a')
    await settle()
    await press('Summarise')
    await settle()
    await act(async () => server.posts[0].release(json(200, made('a', 'Straight from the reply.'))))
    await settle()
    expect(text()).toContain('Straight from the reply.')
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  test('a failure message is gone when he returns to the note', async () => {
    await render('a')
    await settle()
    await press('Summarise')
    await settle()
    await act(async () => server.posts[0].release(json(502, { error: 'GetFlashed can’t be reached right now.' })))
    await settle()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('GetFlashed can’t be reached')
    await render('b')
    await settle()
    await render('a')
    await settle()
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })
})
