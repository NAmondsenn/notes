import { describe, expect, test } from 'vitest'
import { fitScale, inZoomUnits } from './uiZoom'

describe('fitScale', () => {
  test('a small screen shrinks a full-size page to fit', () => {
    expect(fitScale(397, true)).toBe(0.5)
    expect(fitScale(10, true)).toBe(0.2)
    expect(fitScale(794, true)).toBe(1)
  })

  test('a plain note is never shrunk or grown without the wide-screen limit', () => {
    expect(fitScale(397, false)).toBe(1)
    expect(fitScale(3000, false)).toBe(1)
    expect(fitScale(3000, true)).toBe(1)
  })

  test('on a wide screen every page grows to 1.2, only once all of it fits', () => {
    expect(fitScale(794 * 1.2, false, 1.2)).toBe(1.2)
    expect(fitScale(2000, false, 1.2)).toBe(1.2)
    expect(fitScale(2000, true, 1.2)).toBe(1.2)
    expect(fitScale(794 * 1.2 - 1, false, 1.2)).toBe(1)
  })

  test('a wide screen with too little room still shrinks a full-size page', () => {
    expect(fitScale(600, true, 1.2)).toBe(0.756)
  })
})

describe('inZoomUnits', () => {
  test('a position on screen is divided by the zoom of the menu it is set on', () => {
    expect(inZoomUnits({ left: 240, top: 120 }, 1.2)).toEqual({ left: 200, top: 100 })
  })

  test('with no zoom the position is untouched', () => {
    const position = { left: 33, top: 44 }
    expect(inZoomUnits(position, 1)).toBe(position)
    expect(inZoomUnits(position, 0)).toBe(position)
  })
})
