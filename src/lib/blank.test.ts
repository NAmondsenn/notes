import { describe, expect, test } from 'vitest'
import { isBlankDoc, isBlankMeta } from './blank'
import { clampZoom, stepZoom } from './uiZoom'

describe('isBlankDoc', () => {
  test('nothing, an empty string and empty paragraphs are blank', () => {
    expect(isBlankDoc(undefined)).toBe(true)
    expect(isBlankDoc('')).toBe(true)
    expect(isBlankDoc({ type: 'doc', content: [{ type: 'paragraph' }, { type: 'paragraph', content: [{ type: 'text', text: '  ' }] }] })).toBe(true)
    expect(isBlankDoc('<p></p><p>&nbsp;</p>')).toBe(true)
  })

  test('text, a picture, a table or a drawing is not', () => {
    expect(isBlankDoc({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] })).toBe(false)
    expect(isBlankDoc({ type: 'doc', content: [{ type: 'image', attrs: { src: 'x' } }] })).toBe(false)
    expect(isBlankDoc({ type: 'doc', content: [{ type: 'table', content: [] }] })).toBe(false)
    expect(isBlankDoc({ type: 'doc', attrs: { overlay: [{ kind: 'stroke' }] }, content: [{ type: 'paragraph' }] })).toBe(false)
    expect(isBlankDoc('<p><img src="x"></p>')).toBe(false)
  })
})

describe('isBlankMeta', () => {
  test('a title, text, a tag or a pin counts as written in', () => {
    const empty = { title: ' ', text: '', tags: [] as string[], pinned: false }
    expect(isBlankMeta(empty)).toBe(true)
    expect(isBlankMeta({ ...empty, title: 'x' })).toBe(false)
    expect(isBlankMeta({ ...empty, text: 'x' })).toBe(false)
    expect(isBlankMeta({ ...empty, tags: ['exam'] })).toBe(false)
    expect(isBlankMeta({ ...empty, pinned: true })).toBe(false)
  })
})

describe('page zoom', () => {
  test('steps in and out, and stops at the ends', () => {
    expect(stepZoom(1, 1)).toBe(1.1)
    expect(stepZoom(1, -1)).toBe(0.9)
    expect(stepZoom(2, 1)).toBe(2)
    expect(stepZoom(0.5, -1)).toBe(0.5)
    expect(stepZoom(1.2, 1)).toBe(1.25)
  })

  test('an unreadable kept zoom is 100%', () => {
    expect(clampZoom('big')).toBe(1)
    expect(clampZoom(9)).toBe(2)
  })
})
