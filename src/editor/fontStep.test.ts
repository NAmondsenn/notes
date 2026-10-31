import { describe, expect, test } from 'vitest'
import type { Editor } from '@tiptap/core'
import { DEFAULT_FONT_SIZE, currentFontSize, nextFontSize } from './extensions'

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

/** Just enough of an editor for currentFontSize: a heading level, and the text style on the selection. */
function fakeEditor(opts: { heading?: number, fontSize?: string }): Editor {
  return {
    getAttributes: () => ({ fontSize: opts.fontSize ?? null }),
    isActive: (name: string, attrs?: { level: number }) => name === 'heading' && attrs?.level === opts.heading,
  } as unknown as Editor
}

describe('currentFontSize', () => {
  test('plain text is the default size', () => {
    expect(currentFontSize(fakeEditor({}))).toBe(DEFAULT_FONT_SIZE)
  })

  test('an explicit size wins, even in a heading', () => {
    expect(currentFontSize(fakeEditor({ fontSize: '16pt' }))).toBe(16)
    expect(currentFontSize(fakeEditor({ heading: 1, fontSize: '9.5pt' }))).toBe(9.5)
  })

  test('headings use their own size, which matches styles.css', () => {
    expect(currentFontSize(fakeEditor({ heading: 1 }))).toBe(20)
    expect(currentFontSize(fakeEditor({ heading: 2 }))).toBe(16)
    expect(currentFontSize(fakeEditor({ heading: 3 }))).toBe(13)
  })

  test('H1 steps to 24 and 18, H2 to 18 and 14, H3 to 14 and 12', () => {
    const step = (heading: number, dir: 1 | -1) => nextFontSize(currentFontSize(fakeEditor({ heading })), dir)
    expect([step(1, 1), step(1, -1)]).toEqual([24, 18])
    expect([step(2, 1), step(2, -1)]).toEqual([18, 14])
    expect([step(3, 1), step(3, -1)]).toEqual([14, 12])
  })
})
