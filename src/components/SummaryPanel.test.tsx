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
  // What the sign-in state is, and who wants to hear when it changes.
  sync: 'synced' as string,
  listeners: new Set<() => void>(),
  reads: 0,
}))
const json = (status: number, body: unknown) => ({ ok: status < 400, status, type: 'basic', json: async () => body }) as Response
vi.mock('../lib/sync', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useSyncState: () =>
      useSyncExternalStore(
        (fn) => {
          server.listeners.add(fn)
          return () => server.listeners.delete(fn)
        },
        () => server.sync,
      ),
    syncNow: vi.fn(),
    serverFetch: (path: string, init?: RequestInit) => {
    if (server.sync !== 'synced' && server.sync !== 'syncing') return Promise.resolve(null)
    if (init?.method !== 'POST') server.reads++
    if (server.offline || (server.noReads && init?.method !== 'POST')) return Promise.reject(new TypeError('Failed to fetch'))
    const url = new URL(path, 'http://x')
    const noteId = url.searchParams.get('note') ?? ''
    if (init?.method === 'POST') return new Promise<Response>((release) => server.posts.push({ query: url.searchParams, release }))
    return Promise.resolve(server.stored.has(noteId) ? json(200, server.stored.get(noteId)) : json(404, { error: 'none' }))
    },
  }
})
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
function Open({ id, epoch, shown }: { id: string; epoch: number; shown: boolean }) {
  function Inner() {
    // The run hook lives in the note view and stays; only the panel can be closed.
    const run = mod.useSummaryRun(id, editor, flush, lib)
    return shown ? createElement(mod.SummaryPanel, { note: notes[id], editor, run, onClose: () => {} }) : null
  }
  return createElement(Inner, { key: `${id}/${epoch}` })
}

/** `epoch` changes make the same note's view be built again, as a change from another device does. */
const render = (id: string, epoch = 0, shown = true) => act(async () => root.render(createElement(Open, { id, epoch, shown })))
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
  server.sync = 'synced'
  server.reads = 0
  ;(await import('../lib/account')).setDatabases({ notes: 'folio:acc1', assets: 'folio-assets:acc1' }, 'acc1')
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
    await act(async () => server.posts[0].release(json(502, { error: 'Could not reach the AI provider. Try again.' })))
    await settle()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not reach the AI provider')
    expect(text()).toContain('The old one.')
    await render('b')
    await settle()
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  test('with no connection the last summary read is still shown', async () => {
    localStorage.setItem('folio.summary.acc1.a', JSON.stringify(made('a', 'Read last week.')))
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

  /** Runs a summary for the open note and has the server refuse it. */
  async function fail(message = 'Could not reach the AI provider. Try again.') {
    await press('Summarise')
    await settle()
    await act(async () => server.posts[server.posts.length - 1].release(json(502, { error: message })))
    await settle()
  }
  const alertText = () => host.querySelector('[role="alert"]')?.textContent ?? null

  test('a failure that ends while he is in another note is shown, and stays, when he returns', async () => {
    await render('a')
    await settle()
    await press('Summarise')
    await settle()
    await render('b')
    await settle()
    await act(async () => server.posts[0].release(json(502, { error: 'Could not reach the AI provider. Try again.' })))
    await settle()
    expect(alertText()).toBeNull() // not note b's
    await render('a')
    await settle()
    expect(alertText()).toContain('Could not reach the AI provider')
    // Neither a read, nor leaving again, nor a rebuilt view clears it.
    await render('b')
    await render('a')
    await settle()
    expect(alertText()).toContain('Could not reach the AI provider')
  })

  test('a failure that ends while the panel is closed is there when it opens', async () => {
    await render('a')
    await settle()
    await press('Summarise')
    await settle()
    await render('a', 0, false)
    await act(async () => server.posts[0].release(json(502, { error: 'Could not reach the AI provider. Try again.' })))
    await settle()
    await render('a', 0, true)
    await settle()
    expect(alertText()).toContain('Could not reach the AI provider')
  })

  test('a failure survives the note view being rebuilt by a change from another device', async () => {
    await render('a')
    await settle()
    await fail()
    expect(alertText()).toContain('Could not reach the AI provider')
    await render('a', 1)
    await settle()
    expect(alertText()).toContain('Could not reach the AI provider')
  })

  test('dismissing a failure clears it, and it stays cleared', async () => {
    await render('a')
    await settle()
    await fail()
    await act(async () => void (host.querySelector('[aria-label="Dismiss message"]') as HTMLElement).click())
    expect(alertText()).toBeNull()
    await render('b')
    await render('a')
    await settle()
    expect(alertText()).toBeNull()
  })

  test('a new run for the note clears its failure', async () => {
    await render('a')
    await settle()
    await fail()
    expect(alertText()).not.toBeNull()
    await press('Summarise')
    await settle()
    expect(alertText()).toBeNull()
    expect(text()).toContain('Summarising…')
  })

  test('the summary a run was handed is shown over an older one kept, when storage refuses the new one', async () => {
    server.noReads = true
    localStorage.setItem('folio.summary.acc1.a', JSON.stringify({ ...made('a', 'Kept, older.'), at: 1 }))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    await render('a')
    await settle()
    expect(text()).toContain('Kept, older.')
    await press('Refresh')
    await settle()
    await act(async () => server.posts[0].release(json(200, { ...made('a', 'Returned, newer.'), at: 9 })))
    await settle()
    expect(text()).toContain('Returned, newer.')
    expect(text()).not.toContain('Kept, older.')
  })

  test('when the server cannot be asked and he is online, it says why in general terms, and reads again when he signs in', async () => {
    server.sync = 'locked'
    server.stored.set('a', made('a', 'Found after signing in.'))
    await render('a')
    await settle()
    expect(text()).toContain("Can't check for a summary from the server")
    expect(text()).not.toContain("you're offline")
    expect(text()).not.toContain('Nothing summarised yet')
    server.sync = 'synced'
    await act(async () => server.listeners.forEach((fn) => fn()))
    await settle()
    expect(text()).toContain('Found after signing in.')
    expect(text()).not.toContain("Can't check")
  })

  test('a sync round does not read the summary again, but signing in does', async () => {
    const changeSync = (to: string) =>
      act(async () => {
        server.sync = to
        server.listeners.forEach((fn) => fn())
      })
    await render('a')
    await settle()
    expect(server.reads).toBe(1)
    await changeSync('syncing')
    await changeSync('synced')
    await changeSync('syncing')
    await settle()
    expect(server.reads).toBe(1)
    // Locked, then signed in: one more read.
    await changeSync('locked')
    await settle()
    const before = server.reads
    await changeSync('synced')
    await settle()
    expect(server.reads).toBe(before + 1)
  })

  test('the summary on screen stays while the next read is made, even if storage keeps nothing', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    server.stored.set('a', made('a', 'Read from the server.'))
    await render('a')
    await settle()
    expect(text()).toContain('Read from the server.')
    // Signed out: the next read gets no answer, and what was shown is not taken away.
    await act(async () => {
      server.sync = 'locked'
      server.listeners.forEach((fn) => fn())
    })
    await settle()
    expect(text()).toContain('Read from the server.')
  })

  test('after dismissing a failure the focus goes to the Refresh or Summarise button', async () => {
    await render('a')
    await settle()
    await fail()
    const close = host.querySelector('[aria-label="Dismiss message"]') as HTMLButtonElement
    close.focus()
    expect(document.activeElement).toBe(close)
    await act(async () => void close.click())
    expect(alertText()).toBeNull()
    expect(document.activeElement).toBe([...host.querySelectorAll('button')].find((b) => b.textContent === 'Summarise'))
  })

  test('the failure message comes before the summary text', async () => {
    server.stored.set('a', made('a', 'The old one.'))
    await render('a')
    await settle()
    await press('Refresh')
    await settle()
    await act(async () => server.posts[0].release(json(502, { error: 'Could not reach the AI provider. Try again.' })))
    await settle()
    const aside = host.querySelector('aside')!
    const alert = aside.querySelector('[role="alert"]')!
    const body = aside.querySelector('.summary-body')!
    expect(alert.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('SummaryPanel with no AI key in Tidal', () => {
  const askWith = async (tidalUrl: string) => {
    const { TidalUrlContext } = await import('../lib/account')
    await act(async () =>
      root.render(
        createElement(
          TidalUrlContext.Provider,
          { value: tidalUrl },
          createElement(Open, { id: 'a', epoch: 0, shown: true }),
        ),
      ),
    )
    await settle()
    await press('Summarise')
    await settle()
    await act(async () => server.posts[0].release(json(409, { error: 'Add your AI key in Tidal.' })))
    await settle()
  }

  test('a 409 shows the words and a link to Tidal settings', async () => {
    await askWith('https://tidal.example')
    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('Add your AI key in Tidal.')
    const link = alert.querySelector('a')!
    expect(link.getAttribute('href')).toBe('https://tidal.example/settings')
    expect(link.getAttribute('target')).toBe('_blank')
  })

  test('with no Tidal address the words show and there is no link', async () => {
    await askWith('')
    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('Add your AI key in Tidal.')
    expect(alert.querySelector('a')).toBeNull()
  })

  test('another failure has no link', async () => {
    const { TidalUrlContext } = await import('../lib/account')
    await act(async () =>
      root.render(createElement(TidalUrlContext.Provider, { value: 'https://tidal.example' }, createElement(Open, { id: 'a', epoch: 0, shown: true }))),
    )
    await settle()
    await press('Summarise')
    await settle()
    await act(async () => server.posts[0].release(json(429, { error: 'Anthropic is busy. Try again in a minute.' })))
    await settle()
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Anthropic is busy')
    expect(host.querySelector('[role="alert"] a')).toBeNull()
  })
})

describe('SummaryToggle', () => {
  const who = (role: 'admin' | 'user') => ({ id: 'acc1', username: 'u', displayName: 'U', status: 'approved' as const, role })
  const showToggle = async (role: 'admin' | 'user' | null) => {
    const { AccountContext } = await import('../lib/account')
    await act(async () =>
      root.render(
        createElement(AccountContext.Provider, { value: role ? who(role) : null }, createElement(mod.SummaryToggle, { open: false, onClick: () => {} })),
      ),
    )
  }

  test('the Summary button shows for every signed-in account, and not for the demo', async () => {
    await showToggle('user')
    expect(host.querySelectorAll('[aria-label="Summary"]')).toHaveLength(1)
    await showToggle('admin')
    expect(host.querySelectorAll('[aria-label="Summary"]')).toHaveLength(1)
    await showToggle(null)
    expect(host.querySelectorAll('[aria-label="Summary"]')).toHaveLength(0)
  })

  test('it reports being open and passes the press on', async () => {
    const { AccountContext } = await import('../lib/account')
    const onClick = vi.fn()
    await act(async () =>
      root.render(createElement(AccountContext.Provider, { value: who('admin') }, createElement(mod.SummaryToggle, { open: true, onClick }))),
    )
    const button = host.querySelector<HTMLButtonElement>('[aria-label="Summary"]')!
    expect(button.getAttribute('aria-pressed')).toBe('true')
    await act(async () => button.click())
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})
