import { describe, expect, test } from 'vitest'
import type { Editor } from '@tiptap/core'
import { Schema, type Node as PMNode } from '@tiptap/pm/model'
import { DEFAULT_FONT_SIZE, currentFontSize, fontSteps, nextFontSize, parseFontPt } from './extensions'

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

// A small schema with the pieces the stepping looks at: headings, code, and the text-style mark.
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    heading: { group: 'block', content: 'text*', attrs: { level: { default: 1 } } },
    codeBlock: { group: 'block', content: 'text*' },
    text: { group: 'inline' },
  },
  marks: {
    textStyle: { attrs: { fontSize: { default: null }, color: { default: null } } },
    code: {},
  },
})
const p = (text: string, ...marks: ReturnType<typeof schema.mark>[]) => schema.nodes.paragraph.create(null, schema.text(text, marks))
const h = (level: number, text: string) => schema.nodes.heading.create({ level }, schema.text(text))
const size = (fontSize: string, color: string | null = null) => schema.mark('textStyle', { fontSize, color })
const whole = (doc: PMNode) => [{ $from: doc.resolve(0), $to: doc.resolve(doc.content.size) }]
/** What each text run steps to, as "text:size". */
const stepped = (doc: PMNode, dir: 1 | -1) =>
  fontSteps(doc, whole(doc), dir).map((s) => `${doc.textBetween(s.from, s.to)}:${s.attrs.fontSize}`)
const doc = (...blocks: PMNode[]) => schema.nodes.doc.create(null, blocks)

describe('fontSteps', () => {
  test('each run steps from its own size, so plus never shrinks an H1 next to body text', () => {
    expect(stepped(doc(h(1, 'H'), p('b')), 1)).toEqual(['H:24pt', 'b:14pt'])
    expect(stepped(doc(p('b'), h(1, 'H')), 1)).toEqual(['b:14pt', 'H:24pt'])
  })

  test('minus never grows anything', () => {
    expect(stepped(doc(h(1, 'H'), p('b')), -1)).toEqual(['H:18pt', 'b:11pt'])
  })

  test('H2 and H3 step from their own sizes', () => {
    expect(stepped(doc(h(2, 'H'), h(3, 'T')), 1)).toEqual(['H:18pt', 'T:14pt'])
    expect(stepped(doc(h(2, 'H'), h(3, 'T')), -1)).toEqual(['H:14pt', 'T:12pt'])
  })

  test('a run at the end of the list stays, and the others still step', () => {
    const d = doc(p('big', size('72pt')), p('small'))
    expect(stepped(d, 1)).toEqual(['small:14pt'])
    expect(stepped(d, -1)).toEqual(['big:48pt', 'small:11pt'])
  })

  test('nothing can step when every run is at the end', () => {
    expect(stepped(doc(p('a', size('72pt'))), 1)).toEqual([])
    expect(stepped(doc(p('a', size('8pt'))), -1)).toEqual([])
  })

  test('a coloured run keeps its colour', () => {
    const d = doc(p('red', size('12pt', '#d9342b')))
    expect(fontSteps(d, whole(d), 1)[0].attrs).toEqual({ fontSize: '14pt', color: '#d9342b' })
  })

  test('code blocks and inline code are left alone', () => {
    const d = doc(schema.nodes.codeBlock.create(null, schema.text('let x')), p('inline', schema.mark('code')), p('plain'))
    expect(stepped(d, 1)).toEqual(['plain:14pt'])
  })

  test('only the selected part of a run steps', () => {
    const d = doc(p('abcdef'))
    expect(fontSteps(d, [{ $from: d.resolve(2), $to: d.resolve(4) }], 1).map((s) => [s.from, s.to])).toEqual([[2, 4]])
  })
})

describe('parseFontPt', () => {
  test('pt as given, px at 0.75 to one decimal place', () => {
    expect(parseFontPt('14pt')).toBe(14)
    expect(parseFontPt('13.5pt')).toBe(13.5)
    expect(parseFontPt('48px')).toBe(36)
    expect(parseFontPt('10px')).toBe(7.5)
    expect(parseFontPt('11px')).toBe(8.3)
  })

  test('em, rem, percentages, keywords and junk are not understood', () => {
    for (const value of ['2em', '1.5rem', '120%', 'large', 'smaller', '14', '', null, undefined, 12]) {
      expect(parseFontPt(value), String(value)).toBeNull()
    }
  })
})

describe('fontSteps with pasted units', () => {
  test('48px is 36pt, so plus goes to 48pt and minus to 32pt', () => {
    const d = doc(p('x', size('48px')))
    expect(stepped(d, 1)).toEqual(['x:48pt'])
    expect(stepped(d, -1)).toEqual(['x:32pt'])
  })

  test('10px is 7.5pt: minus stays, plus goes to 8pt', () => {
    const d = doc(p('x', size('10px')))
    expect(stepped(d, -1)).toEqual([])
    expect(stepped(d, 1)).toEqual(['x:8pt'])
  })

  test('a 2em run stays on both plus and minus, even in an H1, while others step', () => {
    const d = doc(schema.nodes.heading.create({ level: 1 }, schema.text('H', [size('2em')])), p('b'))
    expect(stepped(d, 1)).toEqual(['b:14pt'])
    expect(stepped(d, -1)).toEqual(['b:11pt'])
    const only = doc(p('x', size('2em')))
    expect(stepped(only, 1)).toEqual([])
    expect(stepped(only, -1)).toEqual([])
  })
})
