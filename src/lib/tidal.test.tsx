// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { TidalState } from './tidal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const state = (extra: Partial<TidalState> = {}): TidalState => ({
  timer: { active: false, paused: false, idle: false, elapsedMs: 0, source: null, detail: null, subject: null },
  goalSecs: 3600,
  subjects: [
    { id: 's1', name: 'Maths', color: '#000', itemId: 'maths', deckId: 'deck-1' },
    { id: 's2', name: 'Art', color: '#000', itemId: 'art', deckId: null },
  ],
  sessions: [],
  url: null,
  flashcardsUrl: 'https://flashcards.example.test',
  ...extra,
})

const fetchMock = vi.fn()
let mod: typeof import('./tidal')
const roots: Root[] = []

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  fetchMock.mockReset()
  vi.doMock('./sync', () => ({ serverFetch: fetchMock }))
  mod = await import('./tidal')
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  vi.useRealTimers()
  vi.doUnmock('./sync')
})

// Plain objects, so the answer arrives in microtasks and fake timers are enough.
const answer = (body: TidalState) => ({ ok: true, status: 200, json: async () => body }) as Response
const failure = (status: number) => ({ ok: false, status, json: async () => ({}) }) as Response

async function mount(seen: { current: ReturnType<typeof mod.useTidal> | null }) {
  function Probe() {
    seen.current = mod.useTidal()
    return null
  }
  const root = createRoot(document.createElement('div'))
  roots.push(root)
  await act(async () => root.render(createElement(Probe)))
  return root
}

describe('useTidal', () => {
  test('many users share one poll', async () => {
    fetchMock.mockResolvedValue(answer(state()))
    const a = { current: null as ReturnType<typeof mod.useTidal> | null }
    const b = { current: null as ReturnType<typeof mod.useTidal> | null }
    const c = { current: null as ReturnType<typeof mod.useTidal> | null }
    await mount(a)
    await mount(b)
    await mount(c)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)))
    expect(fetchMock).toHaveBeenCalledTimes(4)
    // All three see the same answer.
    expect(a.current?.data).toBe(b.current?.data)
    expect(c.current?.reachable).toBe(true)
  })

  test('stops asking when nothing uses it, and starts again for the next user', async () => {
    fetchMock.mockResolvedValue(answer(state()))
    const seen = { current: null as ReturnType<typeof mod.useTidal> | null }
    const root = await mount(seen)
    await act(async () => root.unmount())
    roots.length = 0
    fetchMock.mockClear()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock).not.toHaveBeenCalled()
    await mount(seen)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('asks again when the tab gets focus or becomes visible', async () => {
    fetchMock.mockResolvedValue(answer(state()))
    await mount({ current: null })
    fetchMock.mockClear()
    await act(async () => void window.dispatchEvent(new Event('focus')))
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  test('keeps old data but is not reachable when a poll fails, and drops it on 401 or 404', async () => {
    fetchMock.mockResolvedValueOnce(answer(state()))
    const seen = { current: null as ReturnType<typeof mod.useTidal> | null }
    await mount(seen)
    expect(seen.current?.reachable).toBe(true)
    expect(seen.current?.data).not.toBeNull()

    fetchMock.mockResolvedValueOnce(failure(502))
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
    expect(seen.current?.reachable).toBe(false)
    expect(seen.current?.data).not.toBeNull()

    fetchMock.mockRejectedValueOnce(new Error('offline'))
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
    expect(seen.current?.reachable).toBe(false)
    expect(seen.current?.data).not.toBeNull()

    fetchMock.mockResolvedValueOnce(failure(404))
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
    expect(seen.current?.data).toBeNull()
  })

  test('apply publishes an answer from a timer action to every user', async () => {
    fetchMock.mockResolvedValue(failure(502))
    const a = { current: null as ReturnType<typeof mod.useTidal> | null }
    const b = { current: null as ReturnType<typeof mod.useTidal> | null }
    await mount(a)
    await mount(b)
    expect(b.current?.reachable).toBe(false)
    const next = state()
    await act(async () => a.current!.apply(next))
    expect(b.current?.data).toBe(next)
    expect(b.current?.reachable).toBe(true)
  })
})

describe('answers that arrive out of order', () => {
  const paused = (idle: boolean) => state({ timer: { active: true, paused: true, idle, elapsedMs: 90_000, source: 'notes', detail: null, subject: null } })
  const later = () => {
    let settle!: (res: Response) => void
    let fail!: (error: Error) => void
    const promise = new Promise<Response>((resolve, reject) => { settle = resolve; fail = reject })
    return { promise, settle, fail }
  }
  const poll = async () => act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))

  test('an older poll answering after a newer one changes nothing', async () => {
    const seen = { current: null as ReturnType<typeof mod.useTidal> | null }
    fetchMock.mockResolvedValueOnce(answer(paused(true)))
    await mount(seen)
    const slow = later()
    fetchMock.mockReturnValueOnce(slow.promise)   // the poll sent just before a Pause
    await poll()
    fetchMock.mockResolvedValueOnce(answer(paused(false)))   // the poll after it
    await poll()
    expect(seen.current?.data?.timer.idle).toBe(false)
    await act(async () => slow.settle(answer(paused(true))))
    expect(seen.current?.data?.timer.idle).toBe(false)
    expect(seen.current?.reachable).toBe(true)
  })

  test('an older failure after a newer answer leaves it reachable, and a newest failure does not', async () => {
    const seen = { current: null as ReturnType<typeof mod.useTidal> | null }
    fetchMock.mockResolvedValueOnce(answer(paused(true)))
    await mount(seen)
    const slow = later()
    fetchMock.mockReturnValueOnce(slow.promise)
    await poll()
    fetchMock.mockResolvedValueOnce(answer(paused(false)))
    await poll()
    await act(async () => slow.fail(new Error('reset')))
    expect(seen.current?.reachable).toBe(true)
    expect(seen.current?.data?.timer.idle).toBe(false)

    // The other way round: the newer poll fails, the older one answers late.
    const slower = later()
    fetchMock.mockReturnValueOnce(slower.promise)
    await poll()
    fetchMock.mockResolvedValueOnce(failure(502))
    await poll()
    expect(seen.current?.reachable).toBe(false)
    await act(async () => slower.settle(answer(paused(true))))
    expect(seen.current?.reachable).toBe(false)
    expect(seen.current?.data?.timer.idle).toBe(false)
  })

  test('an action answered after a newer poll still lands; a ticketed older answer is dropped', async () => {
    const seen = { current: null as ReturnType<typeof mod.useTidal> | null }
    fetchMock.mockResolvedValueOnce(answer(paused(true)))
    await mount(seen)
    // An action goes out, a poll sent after it is answered first with the state from before the action ...
    fetchMock.mockResolvedValueOnce(answer(paused(true)))
    await poll()
    // ... then the action's reply arrives (no ticket: it counts as the newest word on the timer).
    const reply = paused(false)
    await act(async () => seen.current!.apply(reply))
    expect(seen.current?.data).toBe(reply)

    // An answer ticketed when it was sent (the activity ping) is dropped if a newer one has landed.
    const ticket = mod.tidalTicket()
    fetchMock.mockResolvedValueOnce(answer(paused(true)))
    await poll()
    await act(async () => seen.current!.apply(paused(false), ticket))
    expect(seen.current?.data?.timer.idle).toBe(true)
  })
})

describe('flashcardsHref', () => {
  test('is the deck link for a subject with a deck, once Tidal answers', () => {
    expect(mod.flashcardsHref(state(), true, 'maths')).toBe('https://flashcards.example.test/#/deck/deck-1')
  })

  test('is null without a deck, without a public address, for an unknown folder or when Tidal is down', () => {
    expect(mod.flashcardsHref(state(), true, 'art')).toBeNull()
    expect(mod.flashcardsHref(state(), true, 'algebra')).toBeNull()
    expect(mod.flashcardsHref(state({ flashcardsUrl: null }), true, 'maths')).toBeNull()
    expect(mod.flashcardsHref(state({ flashcardsUrl: undefined }), true, 'maths')).toBeNull()
    expect(mod.flashcardsHref(state(), false, 'maths')).toBeNull()
    expect(mod.flashcardsHref(null, true, 'maths')).toBeNull()
  })

  test('only links to a web address', () => {
    expect(mod.flashcardsHref(state({ flashcardsUrl: 'javascript:alert(1)//' }), true, 'maths')).toBeNull()
  })
})
