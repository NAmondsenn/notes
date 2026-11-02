// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, describe, expect, test } from 'vitest'
import { extensions } from './extensions'
import { plainText, selectedWords } from './wordCount'

let editor: Editor | null = null
afterEach(() => {
  editor?.destroy()
  editor = null
})

function make(content: string): Editor {
  editor = new Editor({ extensions, content })
  return editor
}

/** Position just before the first match of `text`, plus `offset`. */
function at(ed: Editor, text: string, offset = 0): number {
  let found = -1
  ed.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isText) return
    const i = node.text!.indexOf(text)
    if (i >= 0) found = pos + i + offset
  })
  if (found < 0) throw new Error(`"${text}" not in the note`)
  return found
}

function pick(ed: Editor, from: number, to: number) {
  ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, from, to)))
}

const count = (ed: Editor) => selectedWords(ed.state.doc, ed.state.selection)

describe('selectedWords', () => {
  test('nothing highlighted is null, so the whole count shows', () => {
    const ed = make('<p>one two three</p>')
    expect(count(ed)).toBeNull()
  })

  test('counts the highlighted words', () => {
    const ed = make('<p>one two three four</p>')
    pick(ed, at(ed, 'two'), at(ed, 'four') - 1)
    expect(count(ed)).toBe(2)
  })

  test('part of a word counts as a word, as in Word', () => {
    const ed = make('<p>revision</p>')
    pick(ed, at(ed, 'revision', 2), at(ed, 'revision', 5))
    expect(count(ed)).toBe(1)
  })

  test('words either side of a paragraph break are not run together', () => {
    const ed = make('<p>end</p><p>start</p>')
    pick(ed, at(ed, 'end'), at(ed, 'start', 5))
    expect(count(ed)).toBe(2)
  })

  test('across bold and links it is still one word each', () => {
    const ed = make('<p>plain <strong>bold</strong> <a href="https://example.com">link</a> end</p>')
    pick(ed, at(ed, 'plain'), at(ed, 'end', 3))
    expect(count(ed)).toBe(4)
  })

  test('only spaces highlighted is null', () => {
    const ed = make('<p>one    two</p>')
    pick(ed, at(ed, 'one', 3), at(ed, 'two'))
    expect(count(ed)).toBeNull()
  })

  test('a selected picture is null', () => {
    const ed = make('<p>words</p><img src="data:image/png;base64,iVBORw0KGgo=">')
    let img = -1
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'image') img = pos
    })
    expect(img).toBeGreaterThanOrEqual(0)
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, img)))
    expect(count(ed)).toBeNull()
  })

  test('select all counts the same as the whole note', () => {
    const ed = make('<h1>Title here</h1><p>one two</p><ul><li><p>three</p></li></ul>')
    ed.commands.selectAll()
    expect(count(ed)).toBe(5)
    expect(count(ed)).toBe(plainText(ed.state.doc).trim().split(/\s+/).length)
  })

  test('cells picked in a table count each cell once', () => {
    const ed = make(
      '<table><tr><td><p>a b</p></td><td><p>c</p></td></tr><tr><td><p>d</p></td><td><p>e f g</p></td></tr></table>',
    )
    const cells: number[] = []
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell') cells.push(pos)
    })
    expect(cells).toHaveLength(4)
    const doc = ed.state.doc
    ed.view.dispatch(ed.state.tr.setSelection(CellSelection.create(doc, cells[0], cells[3])))
    expect(count(ed)).toBe(7)
    ed.view.dispatch(ed.state.tr.setSelection(CellSelection.create(ed.state.doc, cells[1], cells[3])))
    expect(count(ed)).toBe(4)
  })
})
