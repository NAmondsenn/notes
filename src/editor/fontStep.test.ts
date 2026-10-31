import { describe, expect, test } from 'vitest'
import { nextFontSize } from './extensions'

describe('nextFontSize', () => {
  test('12 steps to 14 and 11', () => {
    expect(nextFontSize(12, 1)).toBe(14)
    expect(nextFontSize(12, -1)).toBe(11)
  })

  test('8 has no smaller', () => {
    expect(nextFontSize(8, -1)).toBeNull()
    expect(nextFontSize(8, 1)).toBe(9)
  })

  test('72 has no larger', () => {
    expect(nextFontSize(72, 1)).toBeNull()
    expect(nextFontSize(72, -1)).toBe(48)
  })

  test('13 steps to 14 and 12', () => {
    expect(nextFontSize(13, 1)).toBe(14)
    expect(nextFontSize(13, -1)).toBe(12)
  })

  test('a typed size outside the list still steps to the list', () => {
    expect(nextFontSize(7, 1)).toBe(8)
    expect(nextFontSize(7, -1)).toBeNull()
    expect(nextFontSize(100, -1)).toBe(72)
    expect(nextFontSize(100, 1)).toBeNull()
  })
})
