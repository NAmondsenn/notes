// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, test } from 'vitest'
import { extensions, insertPicture } from './extensions'

let editor: Editor | null = null
afterEach(() => {
  editor?.destroy()
  editor = null
})

const SRC = 'data:image/png;base64,AAAA'

function make(content: string): Editor {
  editor = new Editor({ extensions, content })
  return editor
}

/** The note's blocks in order, e.g. "Hello | image | (empty)". */
function blocks(ed: Editor): string {
  const out: string[] = []
  ed.state.doc.forEach((node) => out.push(node.type.name === 'image' ? 'image' : node.textContent || '(empty)'))
  return out.join(' | ')
}

/** Puts the caret just after the first match of `text`, or in the first empty line. */
function caretAfter(ed: Editor, text: string | null) {
  let at = -1
  ed.state.doc.descendants((node, pos) => {
    if (at >= 0) return false
    if (text == null && node.type.name === 'paragraph' && node.content.size === 0) at = pos + 1
    if (text != null && node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text) + text.length
  })
  ed.commands.setTextSelection(at)
}

describe('insertPicture', () => {
  test('on an empty last line, goes above it and the caret stays on that line', () => {
    const ed = make('<p>Hello</p><p></p>')
    caretAfter(ed, null)
    insertPicture(ed, SRC)
    expect(blocks(ed)).toBe('Hello | image | (empty)')
    ed.commands.insertContent('after')
    expect(blocks(ed)).toBe('Hello | image | after')
  })

  test('on an empty line between two others, the line stays under the picture', () => {
    const ed = make('<p>Hello</p><p></p><p>World</p>')
    caretAfter(ed, null)
    insertPicture(ed, SRC)
    ed.commands.insertContent('after')
    expect(blocks(ed)).toBe('Hello | image | after | World')
  })

  test('several pictures on an empty line keep their order, with the line under them all', () => {
    const ed = make('<p>Hello</p><p></p>')
    caretAfter(ed, null)
    insertPicture(ed, SRC)
    insertPicture(ed, SRC.replace('AAAA', 'BBBB'))
    ed.commands.insertContent('after')
    expect(blocks(ed)).toBe('Hello | image | image | after')
    const srcs: string[] = []
    ed.state.doc.forEach((node) => node.type.name === 'image' && srcs.push(node.attrs.src as string))
    expect(srcs).toEqual([SRC, SRC.replace('AAAA', 'BBBB')])
  })

  test('at the end of the last line, a new line is made under the picture for the caret', () => {
    const ed = make('<p>Hello</p>')
    caretAfter(ed, 'Hello')
    insertPicture(ed, SRC)
    ed.commands.insertContent('after')
    expect(blocks(ed)).toBe('Hello | image | after')
  })

  test('in the middle of a line, the caret goes before the rest of that line', () => {
    const ed = make('<p>Hello</p>')
    caretAfter(ed, 'Hel')
    insertPicture(ed, SRC)
    expect(ed.state.selection).toBeInstanceOf(TextSelection)
    ed.commands.insertContent('after')
    expect(blocks(ed)).toBe('Hel | image | afterlo')
  })

  test('a drop on an empty line puts the caret under the picture, wherever it was before', () => {
    const ed = make('<p>Hello</p><p></p><p>World</p>')
    let blank = -1
    ed.state.doc.forEach((node, pos) => {
      if (node.content.size === 0) blank = pos + 1
    })
    caretAfter(ed, 'World')
    insertPicture(ed, SRC, blank)
    ed.commands.insertContent('after')
    expect(blocks(ed)).toBe('Hello | image | after | World')
  })

  test('a drop between two lines puts the caret at the start of the line under the picture', () => {
    const ed = make('<p>Hello</p><p>World</p>')
    insertPicture(ed, SRC, ed.state.doc.child(0).nodeSize)
    ed.commands.insertContent('after')
    expect(blocks(ed)).toBe('Hello | image | afterWorld')
  })

  test('pictures dropped together between two lines follow one another, with no lines between them', () => {
    const ed = make('<p>Hello</p><p>World</p>')
    // As the drop does it: the first at the drop, the rest at the caret it leaves.
    insertPicture(ed, SRC, ed.state.doc.child(0).nodeSize)
    insertPicture(ed, SRC.replace('AAAA', 'BBBB'))
    expect(blocks(ed)).toBe('Hello | image | image | World')
    const srcs: string[] = []
    ed.state.doc.forEach((node) => node.type.name === 'image' && srcs.push(node.attrs.src as string))
    expect(srcs).toEqual([SRC, SRC.replace('AAAA', 'BBBB')])
  })

  test('pictures dropped together into the middle of a line follow one another', () => {
    const ed = make('<p>Hello</p>')
    let at = -1
    ed.state.doc.descendants((node, pos) => {
      if (node.isText) at = pos + 3
    })
    insertPicture(ed, SRC, at)
    insertPicture(ed, SRC)
    ed.commands.insertContent('after')
    expect(blocks(ed)).toBe('Hel | image | image | afterlo')
  })

  test('on the empty first line of a list item, typing goes under the picture', () => {
    const ed = make('<ul><li><p></p></li></ul>')
    caretAfter(ed, null)
    insertPicture(ed, SRC)
    ed.commands.insertContent('after')
    const order: string[] = []
    ed.state.doc.descendants((node) => {
      if (node.type.name === 'image') order.push('image')
      if (node.isText) order.push(node.text!)
    })
    expect(order).toEqual(['image', 'after'])
  })

  test('the picture is never left selected, so typing cannot replace it', () => {
    for (const html of ['<p></p>', '<p>Hello</p>', '<ul><li><p></p></li></ul>', '<table><tr><td><p></p></td></tr></table>']) {
      const ed = make(html)
      caretAfter(ed, html.includes('Hello') ? 'Hello' : null)
      expect(ed.state.selection.$from.parent.type.name).toBe('paragraph')
      insertPicture(ed, SRC)
      expect(ed.state.selection).not.toBeInstanceOf(NodeSelection)
      let pictures = 0
      ed.commands.insertContent('x')
      ed.state.doc.descendants((node) => {
        if (node.type.name === 'image') pictures++
      })
      expect(pictures).toBe(1)
      ed.destroy()
    }
    editor = null
  })
})
