// @vitest-environment jsdom
import JSZip from 'jszip'
import { describe, expect, test } from 'vitest'
import { exportDocx } from './docx'

describe('exportDocx', () => {
  test('docx uses A4 and 1440 twip margins', async () => {
    const blob = await exportDocx('Title', { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Words.' }] }] }, [], 'left')
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const xml = await zip.file('word/document.xml')!.async('string')
    expect(xml).toMatch(/<w:pgSz[^>]*w:w="11906"[^>]*w:h="16838"/)
    for (const side of ['top', 'right', 'bottom', 'left']) expect(xml).toMatch(new RegExp(`<w:pgMar[^>]*w:${side}="1440"`))
  })
})
