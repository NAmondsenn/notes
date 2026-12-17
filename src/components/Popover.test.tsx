// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { Popover } from './Popover'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const box = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect

let host: HTMLDivElement
let root: Root
let anchor: HTMLButtonElement
const realRect = Element.prototype.getBoundingClientRect

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  anchor = document.createElement('button')
  document.body.append(anchor)
  Object.defineProperty(window, 'innerWidth', { value: 1920, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 1080, configurable: true })
  // The anchor sits at 240, 100 on the screen; the menu is 300 wide and 200 tall on the screen.
  anchor.getBoundingClientRect = () => box(240, 80, 40, 20)
  Element.prototype.getBoundingClientRect = function () {
    return this.classList.contains('popover') ? box(0, 0, 300, 200) : box(0, 0, 0, 0)
  }
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  anchor.remove()
  document.documentElement.style.removeProperty('--ui-zoom')
  Element.prototype.getBoundingClientRect = realRect
})

function show() {
  act(() => root.render(createElement(Popover, { open: true, anchor, onClose: () => {}, children: 'Menu' })))
  return document.querySelector<HTMLElement>('.popover')!
}

describe('Popover position', () => {
  test('with no zoom it opens under its button', () => {
    const panel = show()
    expect(panel.style.left).toBe('240px')
    expect(panel.style.top).toBe('106px')
  })

  test('with the wide-screen zoom the screen position is divided by it, so the menu still opens under its button', () => {
    document.documentElement.style.setProperty('--ui-zoom', '1.2')
    const panel = show()
    expect(parseFloat(panel.style.left)).toBeCloseTo(240 / 1.2)
    expect(parseFloat(panel.style.top)).toBeCloseTo(106 / 1.2)
  })

  test('the menu is kept inside the screen before the zoom is divided out', () => {
    document.documentElement.style.setProperty('--ui-zoom', '1.2')
    anchor.getBoundingClientRect = () => box(1900, 80, 40, 20)
    const panel = show()
    // Screen left is 1920 - 300 - 8 = 1612.
    expect(parseFloat(panel.style.left)).toBeCloseTo(1612 / 1.2)
  })
})
