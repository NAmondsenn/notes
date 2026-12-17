// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { FrontBoot } from '../lib/account'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const fetchMe = vi.fn()
const fetchAuthOptions = vi.fn()

vi.mock('../lib/account', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/account')>()), fetchMe }))
vi.mock('../lib/authOptions', () => ({ fetchAuthOptions }))

const out: FrontBoot = { kind: 'front', account: null, notice: null, kept: [] }
const waiting = (name = 'Sam'): FrontBoot => ({
  ...out,
  account: { id: '22222222-2222-4222-8222-222222222222', username: 'sam', displayName: name, status: 'pending', role: 'user' },
})

const roots: Root[] = []
const reload = vi.fn()
let container: HTMLElement

async function show(boot: FrontBoot) {
  const { TidalSection } = await import('./DemoSignIn')
  container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(createElement(TidalSection, { boot })))
}

const text = () => container.textContent ?? ''
const hrefs = () => [...container.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '')

beforeEach(() => {
  vi.useFakeTimers()
  fetchMe.mockReset()
  fetchAuthOptions.mockReset().mockResolvedValue({ google: true })
  reload.mockReset()
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } })
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  container?.remove()
  vi.useRealTimers()
})

describe('the Tidal section in the sidebar', () => {
  test('it offers the three choices and says what Notes uses and that nothing is saved', async () => {
    await show(out)
    expect(hrefs().length).toBe(3)
    expect(hrefs()[0]).toMatch(/auth\/start\?via=password$/)
    expect(hrefs()[1]).toMatch(/auth\/start\?via=google$/)
    expect(hrefs()[2]).toMatch(/auth\/start\?via=signup$/)
    for (const words of [
      'Sign in with Tidal',
      'Continue with Google',
      'Create a Tidal account',
      'Notes uses your Tidal account.',
      'Preview: nothing here is saved.',
    ]) {
      expect(text()).toContain(words)
    }
    // Relative, so it works from any base; and links, never requests.
    expect(hrefs().every((h) => !h.startsWith('/'))).toBe(true)
    const primary = container.querySelector('a.is-primary')
    expect(primary?.textContent).toBe('Sign in with Tidal')
  })

  test("Google is left out when Tidal doesn't offer it", async () => {
    fetchAuthOptions.mockResolvedValue({ google: false })
    await show(out)
    expect(text()).not.toContain('Continue with Google')
    expect(hrefs().length).toBe(2)
    expect(hrefs().some((h) => h.endsWith('via=google'))).toBe(false)
  })

  test('a failed sign-in is said here, and a cancelled one shows nothing', async () => {
    await show({ ...out, notice: "Signing in didn't finish. Try again." })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Signing in didn't finish. Try again.")
    for (const root of roots.splice(0)) await act(async () => root.unmount())
    container.remove()

    // A cancelled sign-in has no notice (see boot), so the section has nothing to add.
    await show(out)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(text()).toContain('Sign in with Tidal')
  })

  test('changes kept from an earlier sign-out are told, above the buttons', async () => {
    const kept = [{ accountId: '22222222-2222-4222-8222-222222222222', displayName: 'Sam', count: 3 }]
    await show({ ...out, kept })
    const notice = "You were signed out. 3 changes on this device haven't reached the server yet; sign in again as Sam to send them."
    expect(text()).toContain(notice)
    expect(text().indexOf(notice)).toBeLessThan(text().indexOf('Sign in with Tidal'))
  })

  test('the sign-in section does not poll', async () => {
    await show(out)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000)
    })
    expect(fetchMe).not.toHaveBeenCalled()
  })
})

describe('the waiting card', () => {
  test("a waiting account sees Tidal's own wording instead of the buttons, and the preview line", async () => {
    await show(waiting('Sam'))
    expect(text()).toContain(
      'Thanks for signing up, Sam. New sign-ups require admin approval. You will be signed in automatically once your account has been approved. In the meantime, you can view the live preview.',
    )
    expect(text()).not.toContain('Sign in with Tidal')
    expect(hrefs().length).toBe(0)
    expect(text()).toContain('Preview: nothing here is saved.')
    expect(fetchAuthOptions).not.toHaveBeenCalled()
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
})

describe('the sign-in button in the top bar', () => {
  async function showTop(boot: FrontBoot, openSidebar: () => void) {
    const { DemoContext, DemoTopButton } = await import('./DemoSignIn')
    container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () =>
      root.render(createElement(DemoContext.Provider, { value: { boot, openSidebar } }, createElement(DemoTopButton))),
    )
  }

  test('a signed-out visitor gets a compact Sign in link to Tidal', async () => {
    await showTop(out, () => {})
    const link = container.querySelector('a')
    expect(link?.textContent).toBe('Sign in')
    expect(link?.getAttribute('href')).toBe('auth/start?via=password')
  })

  test('a waiting account gets a button that opens the sidebar, where the waiting card is', async () => {
    const open = vi.fn()
    await showTop(waiting(), open)
    expect(container.querySelector('a')).toBeNull()
    const button = container.querySelector('button')!
    expect(button.textContent).toBe('Waiting')
    await act(async () => button.click())
    expect(open).toHaveBeenCalledTimes(1)
  })

  test('outside the demo it shows nothing', async () => {
    const { DemoTopButton } = await import('./DemoSignIn')
    container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => root.render(createElement(DemoTopButton)))
    expect(container.innerHTML).toBe('')
  })
})
