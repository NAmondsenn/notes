// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { setDatabases } from './account'

const sync = vi.hoisted(() => ({ serverFetch: vi.fn(), syncNow: vi.fn() }))
vi.mock('./sync', () => sync)
// The picture helpers are stood in for, so the order and the limits can be seen without a real canvas.
const pictures = vi.hoisted(() => ({ ink: [] as { src: string }[], loaded: [] as string[] }))
vi.mock('../ink/export', () => ({ overlayPictures: () => pictures.ink }))
vi.mock('../ink/extension', () => ({ overlayOf: () => pictures.ink }))
vi.mock('../editor/images', () => ({
  loadImage: async (src: string) => {
    pictures.loaded.push(src)
    return { naturalWidth: 3000, naturalHeight: 1000, src }
  },
}))

import {
  MAX_PICTURES,
  MAX_REQUEST_CHARS,
  cachedSummary,
  collectImages,
  hashText,
  loadSummary,
  pruneSummaries,
  readPictures,
  requestSummary,
  summaryMessage,
  ADD_KEY_MESSAGE,
} from './summary'
import type { NoteSummary } from './summary'
import { RunFailure } from './summaryRuns'

const stored = (extra: Partial<NoteSummary> = {}): NoteSummary => ({ noteId: 'n1', text: 'Cells divide.', textHash: 'abcd1234', at: 5, read: 1, total: 2, ...extra })
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, type: 'basic', json: async () => body }) as Response

beforeEach(() => {
  localStorage.clear()
  setDatabases({ notes: 'folio:acc1', assets: 'folio-assets:acc1' }, 'acc1')
  sync.serverFetch.mockReset()
  sync.syncNow.mockReset()
  pictures.ink = []
  pictures.loaded = []
})
afterEach(() => vi.restoreAllMocks())

describe('hashText', () => {
  test('hash changes with text', () => {
    expect(hashText('Cells divide.')).toBe(hashText('Cells divide.'))
    expect(hashText('Cells divide.')).not.toBe(hashText('Cells divide!'))
    expect(hashText('')).not.toBe(hashText(' '))
    expect(hashText('ab')).not.toBe(hashText('ba'))
  })

  test('is FNV-1a as eight hex digits', () => {
    // The published FNV-1a 32-bit test values.
    expect(hashText('')).toBe('811c9dc5')
    expect(hashText('a')).toBe('e40c292c')
    expect(hashText('foobar')).toBe('bf9cf968')
  })

  test('reads every character, not just ASCII', () => {
    expect(hashText('café')).not.toBe(hashText('cafe'))
    expect(hashText('日本')).not.toBe(hashText('日本語'))
  })
})

describe('readPictures', () => {
  const sources = (n: number) => Array.from({ length: n }, (_v, i) => `pic-${i}`)

  test('reads in order and counts every picture in total', async () => {
    const out = await readPictures(sources(3), async (src) => `data-${src}`)
    expect(out.images.map((i) => i.base64)).toEqual(['data-pic-0', 'data-pic-1', 'data-pic-2'])
    expect(out.images.every((i) => i.mime === 'image/jpeg')).toBe(true)
    expect(out).toMatchObject({ read: 3, total: 3 })
  })

  test('stops at 20 pictures and counts the rest only in total', async () => {
    const asked: string[] = []
    const out = await readPictures(sources(64), async (src) => (asked.push(src), 'x'))
    expect(MAX_PICTURES).toBe(20)
    expect(out.read).toBe(20)
    expect(out.total).toBe(64)
    expect(asked).toHaveLength(20) // nothing is drawn that would be thrown away
  })

  test('a picture that cannot be read counts only in total and does not use a place', async () => {
    const out = await readPictures(sources(25), async (src) => (src === 'pic-1' || src === 'pic-2' ? null : 'x'))
    expect(out.read).toBe(20)
    expect(out.total).toBe(25)
    expect(out.images).toHaveLength(20)
    expect(out.images.some((i) => i.base64 === 'x')).toBe(true)
  })

  test('stops before the request would pass 9.5 MB of base64', async () => {
    const big = 'A'.repeat(4_000_000)
    const out = await readPictures(sources(6), async () => big)
    expect(out.read).toBe(2) // 8 MB fits, a third would make 12 MB
    expect(out.total).toBe(6)
  })

  test('a picture that exactly fills the budget is kept', async () => {
    const out = await readPictures(sources(3), async () => 'A'.repeat(MAX_REQUEST_CHARS / 2))
    expect(out.read).toBe(2)
  })

  test('yields between pictures so typing stays smooth', async () => {
    let ticks = 0
    const timer = setInterval(() => ticks++, 0)
    await readPictures(sources(5), async () => 'x')
    clearInterval(timer)
    expect(ticks).toBeGreaterThan(0)
  })

  test('stops as soon as it is cancelled', async () => {
    const controller = new AbortController()
    let drawn = 0
    const run = readPictures(
      sources(10),
      async () => {
        if (++drawn === 2) controller.abort()
        return 'x'
      },
      controller.signal,
    )
    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    expect(drawn).toBe(2)
  })
})

describe('summaryMessage', () => {
  test('401 is a sign-in problem', () => {
    expect(summaryMessage(401, 'whatever')).toMatch(/sign in/i)
  })
  test('409 with the server asking for the AI key says so', () => {
    expect(ADD_KEY_MESSAGE).toBe('Add your AI key in Tidal.')
    expect(summaryMessage(409, ADD_KEY_MESSAGE)).toBe(ADD_KEY_MESSAGE)
    expect(summaryMessage(409, undefined)).not.toBe(ADD_KEY_MESSAGE)
  })
  test('524 (Cloudflare gave up waiting) says it took too long', () => {
    expect(summaryMessage(524, undefined)).toBe('The AI provider took too long to make the summary. Try again, or with fewer pages.')
    expect(summaryMessage(524, 'whatever')).toMatch(/too long/)
  })
  test('404 says summaries are not set up', () => {
    expect(summaryMessage(404, 'ignored')).toBe("Summaries aren't set up on this server.")
  })
  test('413, 429, 502 and 504 show the server message', () => {
    for (const status of [413, 429, 502, 504]) expect(summaryMessage(status, 'Server words.')).toBe('Server words.')
  })
  test('another 400 shows its message', () => {
    expect(summaryMessage(400, 'Nothing to summarise.')).toBe('Nothing to summarise.')
  })
  test('413 with no JSON body from a proxy still says the note is too big', () => {
    expect(summaryMessage(413, undefined)).toBe('That note is too big to summarise.')
    expect(summaryMessage(413, '  ')).toBe('That note is too big to summarise.')
  })
  test('a reply with no message still says something', () => {
    expect(summaryMessage(502, '')).toMatch(/\S/)
    expect(summaryMessage(500, undefined)).toMatch(/\S/)
  })
})

describe('collectImages', () => {
  /** A note with these picture sources in it, and a canvas that records which picture was drawn last. */
  function setup(noteSources: string[]) {
    let drawn = ''
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
      fillRect() {},
      drawImage(img: { src: string }) {
        drawn = img.src
      },
    })) as never)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => `data:image/jpeg;base64,${drawn}`)
    const editor = {
      state: {
        doc: {
          descendants(visit: (node: { type: { name: string }; attrs: { src: string } }) => boolean | void) {
            for (const src of noteSources) visit({ type: { name: 'image' }, attrs: { src } })
          },
        },
      },
    }
    return editor as never
  }

  test('handwriting comes before the note pictures, so a limit cuts pictures first', async () => {
    pictures.ink = [{ src: 'data:ink-1' }, { src: 'data:ink-2' }]
    const editor = setup(Array.from({ length: 30 }, (_v, i) => `data:page-${i}`))
    const out = await collectImages(editor, 'n1')
    expect(out.images.map((i) => i.base64).slice(0, 4)).toEqual(['data:ink-1', 'data:ink-2', 'data:page-0', 'data:page-1'])
    expect(out.read).toBe(MAX_PICTURES)
    expect(out.total).toBe(32)
    expect(pictures.loaded).toHaveLength(MAX_PICTURES)
  })

  test('a picture from another website is not fetched, and counts as unread', async () => {
    const editor = setup(['https://example.test/a.png', 'data:page-0'])
    const out = await collectImages(editor, 'n1')
    expect(out.images.map((i) => i.base64)).toEqual(['data:page-0'])
    expect(out).toMatchObject({ read: 1, total: 2 })
    expect(pictures.loaded).toEqual(['data:page-0'])
  })

  test('lists the pictures at once, so the editor can go away while it draws', async () => {
    const editor = setup(['data:page-0', 'data:page-1']) as { state: unknown }
    const run = collectImages(editor as never, 'n1')
    ;(editor as { state: unknown }).state = null
    expect((await run).read).toBe(2)
  })
})

describe('the stored summary', () => {
  test('requestSummary asks for a hash of the text it sends, keeps and returns what the server stored', async () => {
    sync.serverFetch.mockResolvedValue(reply(200, stored()))
    const got = await requestSummary({ noteId: 'n1', title: 'Cells', text: 'Cells divide.', images: [], read: 1, total: 2 }, new AbortController().signal)
    expect(got).toEqual(stored())
    const [path, init] = sync.serverFetch.mock.calls[0]
    const url = new URL(path, 'http://x')
    expect(url.pathname).toBe('/summary')
    expect(Object.fromEntries(url.searchParams)).toEqual({ note: 'n1', hash: hashText('Cells divide.'), read: '1', total: '2' })
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ title: 'Cells', text: 'Cells divide.', images: [] })
    expect(cachedSummary('n1')).toEqual(stored())
  })

  test('a failed request throws words for him and keeps the older summary', async () => {
    localStorage.setItem('folio.summary.acc1.n1', JSON.stringify(stored({ text: 'Older.' })))
    const ask = () => requestSummary({ noteId: 'n1', title: 't', text: 'x', images: [], read: 0, total: 0 }, new AbortController().signal)
    sync.serverFetch.mockResolvedValue(reply(502, { error: 'Could not reach the AI provider. Try again.' }))
    await expect(ask()).rejects.toThrow(new RunFailure('Could not reach the AI provider. Try again.'))
    sync.serverFetch.mockResolvedValue(reply(401, { error: 'Sign in first.' }))
    await expect(ask()).rejects.toThrow(/sign-in/)
    expect(sync.syncNow).toHaveBeenCalledTimes(1)
    sync.serverFetch.mockResolvedValue({ ok: false, status: 413, type: 'basic', json: async () => Promise.reject(new Error('html')) })
    await expect(ask()).rejects.toThrow('That note is too big to summarise.')
    sync.serverFetch.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(ask()).rejects.toThrow(/Couldn't reach the server/)
    sync.serverFetch.mockResolvedValue(null)
    await expect(ask()).rejects.toThrow(/Sign in to sync/)
    expect(cachedSummary('n1')?.text).toBe('Older.')
  })

  test('loadSummary keeps what the server has for offline viewing, and forgets what it says is gone', async () => {
    sync.serverFetch.mockResolvedValue(reply(200, stored()))
    expect(await loadSummary('n1')).toEqual(stored())
    expect(cachedSummary('n1')).toEqual(stored())
    expect(sync.serverFetch.mock.calls[0][0]).toBe('/summary?note=n1')

    // Offline, signed out or an error: undefined, and the kept copy stays.
    sync.serverFetch.mockRejectedValue(new TypeError('Failed to fetch'))
    expect(await loadSummary('n1')).toBeUndefined()
    sync.serverFetch.mockResolvedValue(null)
    expect(await loadSummary('n1')).toBeUndefined()
    sync.serverFetch.mockResolvedValue(reply(401, { error: 'Sign in first.' }))
    expect(await loadSummary('n1')).toBeUndefined()
    sync.serverFetch.mockResolvedValue(reply(200, { nonsense: true }))
    expect(await loadSummary('n1')).toBeUndefined()
    expect(cachedSummary('n1')).toEqual(stored())

    sync.serverFetch.mockResolvedValue(reply(404, { error: 'No summary for this note.' }))
    expect(await loadSummary('n1')).toBeNull()
    expect(cachedSummary('n1')).toBeNull()
  })

  test('unreadable or refusing storage is fine', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(cachedSummary('n1')).toBeNull()
    sync.serverFetch.mockResolvedValue(reply(200, stored()))
    expect(await loadSummary('n1')).toEqual(stored())
  })

  test('a kept copy for another note, or a damaged one, is ignored', () => {
    localStorage.setItem('folio.summary.acc1.n1', JSON.stringify(stored({ noteId: 'n2' })))
    expect(cachedSummary('n1')).toBeNull()
    localStorage.setItem('folio.summary.acc1.n1', '{not json')
    expect(cachedSummary('n1')).toBeNull()
  })
})

describe('pruneSummaries', () => {
  test('drops the kept summary of notes that are gone, and nothing else', () => {
    localStorage.setItem('folio.summary.acc1.n1', JSON.stringify(stored()))
    localStorage.setItem('folio.summary.acc1.n2', JSON.stringify(stored({ noteId: 'n2' })))
    localStorage.setItem('folio.summary', 'true') // the panel's open state, not a summary
    localStorage.setItem('folio.sync', '{}')
    pruneSummaries(['n1'])
    expect(localStorage.getItem('folio.summary.acc1.n1')).not.toBeNull()
    expect(localStorage.getItem('folio.summary.acc1.n2')).toBeNull()
    expect(localStorage.getItem('folio.summary')).toBe('true')
    expect(localStorage.getItem('folio.sync')).toBe('{}')
  })

  test('a run or a read that ends after the note was pruned does not bring its key back', async () => {
    pruneSummaries([])
    sync.serverFetch.mockResolvedValue(reply(200, stored()))
    await requestSummary({ noteId: 'n1', title: 'T', text: 'x', images: [], read: 0, total: 0 }, new AbortController().signal)
    await loadSummary('n1')
    expect(localStorage.getItem('folio.summary.acc1.n1')).toBeNull()
    pruneSummaries(['n1']) // a note that exists is kept again
    await loadSummary('n1')
    expect(localStorage.getItem('folio.summary.acc1.n1')).not.toBeNull()
  })

  test("another account's kept summaries are not touched, and nothing is read or written with no account open", async () => {
    localStorage.setItem('folio.summary.acc2.n9', JSON.stringify(stored({ noteId: 'n9' })))
    localStorage.setItem('folio.summary.acc1.n2', JSON.stringify(stored({ noteId: 'n2' })))
    pruneSummaries(['n1'])
    expect(localStorage.getItem('folio.summary.acc2.n9')).not.toBeNull()
    expect(localStorage.getItem('folio.summary.acc1.n2')).toBeNull()
    // Account 2 sees nothing of account 1's, and the other way round.
    expect(cachedSummary('n9')).toBeNull()
    expect(localStorage.getItem('folio.summary.acc1.n1')).toBeNull()
    setDatabases({ notes: 'folio:acc2', assets: 'folio-assets:acc2' }, 'acc2')
    expect(cachedSummary('n9')).not.toBeNull()
    localStorage.setItem('folio.summary.acc2.n8', JSON.stringify(stored({ noteId: 'n8' })))
    pruneSummaries(['n9'])
    expect(localStorage.getItem('folio.summary.acc2.n8')).toBeNull()
    expect(localStorage.getItem('folio.summary.acc2.n9')).not.toBeNull()
  })

  test('survives storage that throws', () => {
    vi.spyOn(Storage.prototype, 'key').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => pruneSummaries(['n1'])).not.toThrow()
  })
})
