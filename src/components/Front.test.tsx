// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Boot } from '../lib/account'
import type { Preview } from '../lib/preview'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const fetchMe = vi.fn()
const fetchPreview = vi.fn()
const fetchAuthOptions = vi.fn()

vi.mock('../lib/account', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/account')>()), fetchMe }))
vi.mock('../lib/preview', () => ({ fetchPreview, fetchAuthOptions }))

const PREVIEW: Preview = {
  totals: { notes: 34, folders: 11, words: 5120, pictures: 204, keyFacts: 17 },
  thisWeek: { written: 3, edited: 9 },
  weeks: Array.from({ length: 8 }, (_, i) => ({ start: `2026-10-${String(26 + i).padStart(2, '0')}`, edited: i * 2 })),
}

type Front = Extract<Boot, { kind: 'front' }>
const out: Front = { kind: 'front', account: null, notice: null, kept: [] }
const waiting = (name = 'Sam'): Front => ({
  ...out,
  account: { id: '22222222-2222-4222-8222-222222222222', username: 'sam', displayName: name, status: 'pending', role: 'user' },
})

const roots: Root[] = []
const reload = vi.fn()
let container: HTMLElement

async function show(boot: Front) {
  const { Front } = await import('./Front')
  container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(createElement(Front, { boot })))
}

const text = () => container.textContent ?? ''
const hrefs = () => [...container.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '')

beforeEach(() => {
  vi.useFakeTimers()
  fetchMe.mockReset()
  fetchPreview.mockReset().mockResolvedValue(PREVIEW)
  fetchAuthOptions.mockReset().mockResolvedValue({ google: true })
  reload.mockReset()
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } })
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  container?.remove()
  vi.useRealTimers()
})

describe('the front page', () => {
  test('the front page says what it is', async () => {
    await show(out)
    expect(text()).toContain('Notes')
    expect(text()).toContain('Live preview · read only')
  })

  test('it shows the numbers', async () => {
    await show(out)
    expect(text()).toContain('34')
    expect(text()).toContain('11')
    expect(text()).toContain('204')
    expect(container.querySelectorAll('.preview-bar').length).toBe(8)
  })

  test('the sign-in card links to Tidal through Notes', async () => {
    await show(out)
    expect(hrefs().length).toBe(3)
    expect(hrefs()[0]).toMatch(/auth\/start\?via=password$/)
    expect(hrefs()[1]).toMatch(/auth\/start\?via=google$/)
    expect(hrefs()[2]).toMatch(/auth\/start\?via=signup$/)
    for (const words of ['Sign in with Tidal', 'Continue with Google', 'Create a Tidal account', 'Notes uses your Tidal account.']) {
      expect(text()).toContain(words)
    }
    // Relative, so it works from any base.
    expect(hrefs().every((h) => !h.startsWith('/'))).toBe(true)
  })

  test("Google is left out when Tidal doesn't offer it", async () => {
    fetchAuthOptions.mockResolvedValue({ google: false })
    await show(out)
    expect(text()).not.toContain('Continue with Google')
    expect(hrefs().length).toBe(2)
    expect(hrefs().some((h) => h.endsWith('via=google'))).toBe(false)
  })

  test('the page still works when the numbers cannot be had', async () => {
    fetchPreview.mockResolvedValue(null)
    await show(out)
    expect(text()).toContain('Sign in with Tidal')
    expect(container.querySelectorAll('.preview-bar').length).toBe(0)
  })

  test('a kept notice is shown above the card', async () => {
    const kept = [{ accountId: '22222222-2222-4222-8222-222222222222', displayName: 'Sam', count: 3 }]
    await show({ ...out, notice: "Signing in didn't finish. Try again.", kept })
    const t = text()
    const notice = "You were signed out. 3 changes on this device haven't reached the server yet; sign in again as Sam to send them."
    expect(t).toContain(notice)
    expect(t).toContain("Signing in didn't finish. Try again.")
    expect(t.indexOf(notice)).toBeLessThan(t.indexOf('Sign in with Tidal'))
    expect(t.indexOf("Signing in didn't finish")).toBeLessThan(t.indexOf('Sign in with Tidal'))
  })
})

describe('the waiting card', () => {
  test("the waiting card is worded as Tidal's", async () => {
    await show(waiting('Sam'))
    expect(text()).toContain(
      'Thanks for signing up, Sam. New sign-ups require admin approval. You will be signed in automatically once your account has been approved. In the meantime, you can view the live preview.',
    )
    expect(text()).not.toContain('Sign in with Tidal')
    // The live preview is still there to look at.
    expect(container.querySelectorAll('.preview-bar').length).toBe(8)
  })

  test('the waiting card checks every 30 seconds and opens the app once approved', async () => {
    fetchMe.mockResolvedValue({ account: waiting().account, tidalUrl: '' })
    await show(waiting())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_999)
    })
    expect(fetchMe).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(fetchMe).toHaveBeenCalledTimes(1)
    expect(reload).not.toHaveBeenCalled()

    fetchMe.mockResolvedValue({ account: { ...waiting().account, status: 'approved' }, tidalUrl: '' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(fetchMe).toHaveBeenCalledTimes(2)
    expect(reload).toHaveBeenCalledTimes(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(fetchMe).toHaveBeenCalledTimes(2)
  })

  test('a failed check changes nothing and the next one tries again', async () => {
    fetchMe.mockResolvedValue('offline')
    await show(waiting())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(fetchMe).toHaveBeenCalledTimes(2)
    expect(reload).not.toHaveBeenCalled()
  })

  test('declined, or signed out, starts the page over too, not only approved', async () => {
    for (const answer of [
      { account: { ...waiting().account, status: 'declined' }, tidalUrl: '' },
      { account: null, tidalUrl: '' },
    ]) {
      reload.mockReset()
      fetchMe.mockReset().mockResolvedValue(answer)
      await show(waiting())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000)
      })
      expect(reload).toHaveBeenCalledTimes(1)
      for (const root of roots.splice(0)) await act(async () => root.unmount())
      container.remove()
    }
  })

  test('a check still running is not stacked on by the next tick', async () => {
    let finish: (v: unknown) => void = () => {}
    fetchMe.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    await show(waiting())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000 * 3)
    })
    expect(fetchMe).toHaveBeenCalledTimes(1)
    await act(async () => finish({ account: waiting().account, tidalUrl: '' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(fetchMe).toHaveBeenCalledTimes(2)
    expect(reload).not.toHaveBeenCalled()
  })

  test('the signed-out card does not poll', async () => {
    await show(out)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000)
    })
    expect(fetchMe).not.toHaveBeenCalled()
  })
})
