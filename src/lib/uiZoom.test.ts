import { describe, expect, test } from 'vitest'
import { fitScale, GROW_SLACK, inZoomUnits } from './uiZoom'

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

  test('a grown page stays grown until the room is clearly short, so a scrollbar cannot make it flicker', () => {
    const room = 794 * 1.2
    // Not yet grown: it needs all the room.
    expect(fitScale(room - 17, false, 1.2, 1)).toBe(1)
    // Grown: losing a scrollbar's width of room changes nothing.
    expect(fitScale(room - 17, false, 1.2, 1.2)).toBe(1.2)
    expect(fitScale(room - GROW_SLACK, true, 1.2, 1.2)).toBe(1.2)
    expect(fitScale(room - GROW_SLACK - 1, false, 1.2, 1.2)).toBe(1)
    // With no slack (scrollbar-gutter keeps the room steady) it gives up as soon as the room is short.
    expect(fitScale(room - 1, false, 1.2, 1.2, 0)).toBe(1)
    expect(fitScale(room, false, 1.2, 1.2, 0)).toBe(1.2)
    // And it does not flip back and forth as the scrollbar comes and goes.
    let scale = 1.2
    for (const width of [room, room - 17, room, room - 17, room - 17]) scale = fitScale(width, false, 1.2, scale)
    expect(scale).toBe(1.2)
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
