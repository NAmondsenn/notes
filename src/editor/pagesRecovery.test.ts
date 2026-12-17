// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { clearPagesTrying, markPagesTrying, recoverPages, takePagesNotice } from './pagesRecovery'

describe('pages view recovery', () => {
  beforeEach(() => {
    localStorage.clear()
    takePagesNotice()
  })

  test('a load after a layout that finished changes nothing', () => {
    localStorage.setItem('folio.pages', 'true')
    markPagesTrying()
    clearPagesTrying()
    recoverPages()
    expect(localStorage.getItem('folio.pages')).toBe('true')
    expect(takePagesNotice()).toBe(false)
  })

  test('a load after one that never finished starts with the view off, and says so once', () => {
    localStorage.setItem('folio.pages', 'true')
    markPagesTrying()
    recoverPages()
    expect(localStorage.getItem('folio.pages')).toBe('false')
    expect(localStorage.getItem('folio.pages.trying')).toBeNull()
    expect(takePagesNotice()).toBe(true)
    expect(takePagesNotice()).toBe(false)
  })

  test('storage that refuses is not a reason to stop', () => {
    const real = Storage.prototype.setItem
    Storage.prototype.setItem = () => {
      throw new Error('full')
    }
    expect(() => markPagesTrying()).not.toThrow()
    Storage.prototype.setItem = real
  })
})

describe('in the signed-out demo', () => {
  test('the layout marker is never put down, so the demo cannot switch the view off for a real load', async () => {
    vi.resetModules()
    localStorage.clear()
    ;(await import('../lib/demoMode')).enterDemo()
    const demo = await import('./pagesRecovery')
    demo.markPagesTrying()
    expect(localStorage.getItem('folio.pages.trying')).toBeNull()
    localStorage.setItem('folio.pages.trying', '1')
    demo.clearPagesTrying()
    // Not the demo's marker to take up either.
    expect(localStorage.getItem('folio.pages.trying')).toBe('1')
  })
})
