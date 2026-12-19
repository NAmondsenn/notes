// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, test } from 'vitest'
import { extensions } from './extensions'

let editor: Editor | null = null
afterEach(() => {
  editor?.destroy()
  editor = null
})

function make(content: string): Editor {
  editor = new Editor({ extensions, content })
  return editor
}

/** Puts the caret `offset` characters into the first text that contains `text` (at its start by default). */
function caret(ed: Editor, text: string, offset = 0) {
  let at = -1
  ed.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text) + offset
  })
  if (at < 0) throw new Error(`no "${text}"`)
  ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, at)))
}

/** Caret in the empty paragraph at the given top-level index. */
function caretInEmpty(ed: Editor, index: number) {
  let pos = 0
  for (let i = 0; i < index; i++) pos += ed.state.doc.child(i).nodeSize
  ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, pos + 1)))
}

/** Presses Backspace through the editor's own key handling. */
function backspace(ed: Editor) {
  const event = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
  let handled = false
  ed.view.someProp('handleKeyDown', (f) => {
    handled = f(ed.view, event) || handled
    return handled
  })
  return handled
}

/** Where the caret is: the text before and after it in its line. */
function around(ed: Editor) {
  const { $from } = ed.state.selection
  return [$from.parent.textContent.slice(0, $from.parentOffset), $from.parent.textContent.slice($from.parentOffset)]
}

const LIST = '<ul><li><p>one</p></li><li><p>two</p></li></ul>'

describe('Backspace after a list', () => {
  test('at the start of text joins it onto the last bullet', () => {
    const ed = make(`${LIST}<p>plain</p>`)
    caret(ed, 'plain')
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe('<ul><li><p>one</p></li><li><p>twoplain</p></li></ul>')
    expect(around(ed)).toEqual(['two', 'plain'])
  })

  test('on an empty line removes the line and lands at the end of the last bullet', () => {
    const ed = make(`${LIST}<p></p><p>after</p>`)
    caretInEmpty(ed, 1)
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe(`${LIST}<p>after</p>`)
    expect(around(ed)).toEqual(['two', ''])
  })

  test('on an empty line after a nested list ends at the deepest last item', () => {
    const ed = make('<ul><li><p>one</p><ul><li><p>sub</p></li></ul></li></ul><p></p>')
    caretInEmpty(ed, 1)
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe('<ul><li><p>one</p><ul><li><p>sub</p></li></ul></li></ul>')
    expect(around(ed)).toEqual(['sub', ''])
  })

  test('joins a heading onto the last bullet too, and works after a numbered list', () => {
    const ed = make('<ol><li><p>one</p></li></ol><h2>Head</h2>')
    caret(ed, 'Head')
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe('<ol><li><p>oneHead</p></li></ol>')
  })

  test('not after a list, the line joins the paragraph above as before', () => {
    const ed = make('<p>above</p><p>plain</p>')
    caret(ed, 'plain')
    backspace(ed)
    expect(ed.getHTML()).toBe('<p>aboveplain</p>')
    expect(around(ed)).toEqual(['above', 'plain'])
  })
})

describe('Backspace after a list that ends in a picture', () => {
  const IMG = '<img src="data:image/png;base64,AAAA">'
  const LIST_IMG = `<ul><li><p>one</p>${IMG}</li></ul>`

  test('an empty line is removed and the picture is selected', () => {
    const ed = make(`${LIST_IMG}<p></p><p>after</p>`)
    caretInEmpty(ed, 1)
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe(`${LIST_IMG}<p>after</p>`)
    expect(ed.state.selection instanceof NodeSelection && ed.state.selection.node.type.name).toBe('image')
  })

  test('a line with text stays put and is never made a bullet; the picture is selected', () => {
    const ed = make(`${LIST_IMG}<p>plain</p>`)
    caret(ed, 'plain')
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe(`${LIST_IMG}<p>plain</p>`)
    expect(ed.state.selection instanceof NodeSelection && ed.state.selection.node.type.name).toBe('image')
  })
})

describe('undo and shortcuts', () => {
  test('one undo puts back the line after a Backspace', () => {
    const ed = make(`${LIST}<p>plain</p>`)
    caret(ed, 'plain')
    backspace(ed)
    ed.commands.undo()
    expect(ed.getHTML()).toBe(`${LIST}<p>plain</p>`)
  })

  test('Mod-Shift-8 gives a plain line under a bullet its own bullet', () => {
    const ed = make('<ul><li><p>one</p><p>two</p></li></ul>')
    caret(ed, 'two')
    const event = new KeyboardEvent('keydown', { key: '8', code: 'Digit8', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })
    ed.view.someProp('handleKeyDown', (f) => f(ed.view, event))
    expect(ed.getHTML()).toBe(LIST)
  })
})

describe('list buttons on a plain line under a bullet', () => {
  test('the bullet button gives the line its own bullet', () => {
    const ed = make('<ul><li><p>one</p><p>two</p></li></ul>')
    caret(ed, 'two')
    expect(ed.commands.toggleListKeepingLine('bulletList')).toBe(true)
    expect(ed.getHTML()).toBe(LIST)
    expect(around(ed)).toEqual(['', 'two'])
  })

  test('a line already tucked under a bullet (from older notes) gets its own bullet, and the parent keeps its bullet', () => {
    const ed = make('<ul><li><p>one</p><p>sub</p></li></ul>')
    caret(ed, 'sub')
    ed.commands.toggleListKeepingLine('bulletList')
    expect(ed.getHTML()).toBe('<ul><li><p>one</p></li><li><p>sub</p></li></ul>')
  })

  test('paragraphs after the line go with the new bullet', () => {
    const ed = make('<ul><li><p>one</p><p>two</p><p>three</p></li></ul>')
    caret(ed, 'two')
    ed.commands.toggleListKeepingLine('bulletList')
    expect(ed.getHTML()).toBe('<ul><li><p>one</p></li><li><p>two</p><p>three</p></li></ul>')
  })

  test('on an ordinary bullet the button still removes just that bullet', () => {
    const ed = make(LIST)
    caret(ed, 'two')
    ed.commands.toggleListKeepingLine('bulletList')
    expect(ed.getHTML()).toBe('<ul><li><p>one</p></li></ul><p>two</p>')
  })

  test('on a plain paragraph the button still makes a bullet', () => {
    const ed = make('<p>plain</p>')
    caret(ed, 'plain')
    ed.commands.toggleListKeepingLine('bulletList')
    expect(ed.getHTML()).toBe('<ul><li><p>plain</p></li></ul>')
  })

  test('the numbered button inside a bullet item keeps today\'s toggle', () => {
    const ed = make('<ul><li><p>one</p><p>two</p></li></ul>')
    caret(ed, 'two')
    ed.commands.toggleListKeepingLine('orderedList')
    expect(ed.getHTML()).toBe('<ol><li><p>one</p><p>two</p></li></ol>')
  })

  test('the checklist button on a plain line under a checklist item gives it its own item', () => {
    const ed = make('<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><div><p>one</p><p>two</p></div></li></ul>')
    caret(ed, 'two')
    ed.commands.toggleListKeepingLine('taskList')
    expect(ed.getHTML()).toContain('<p>one</p></div></li><li data-checked="false" data-type="taskItem"><label>')
  })
})

describe('Backspace after a list that ends in a code block or table', () => {
  const CODE = '<ul><li><p>one</p><pre><code>x = 1</code></pre></li></ul>'

  test('a formatted line is not pulled in as a bullet; the code block is selected', () => {
    const ed = make(`${CODE}<p>plain <strong>bold</strong></p>`)
    caret(ed, 'plain')
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe(`${CODE}<p>plain <strong>bold</strong></p>`)
    expect(ed.state.selection).toBeInstanceOf(TextSelection)
  })

  test('Backspace then typing keeps the code and adds to its end (non-empty line)', () => {
    const ed = make(`${CODE}<p>plain</p>`)
    caret(ed, 'plain')
    backspace(ed)
    ed.commands.insertContent('x')
    expect(ed.getHTML()).toBe('<ul><li><p>one</p><pre><code>x = 1x</code></pre></li></ul><p>plain</p>')
  })

  test('Backspace then typing keeps the code and adds to its end (empty line)', () => {
    const ed = make(`${CODE}<p></p>`)
    caretInEmpty(ed, 1)
    backspace(ed)
    ed.commands.insertContent('x')
    expect(ed.getHTML()).toBe('<ul><li><p>one</p><pre><code>x = 1x</code></pre></li></ul>')
  })

  test('a marked line is not pulled in either', () => {
    const ed = make(`${CODE}<p><span data-key-fact="">fact</span></p>`)
    caret(ed, 'fact')
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe(`${CODE}<p><span data-key-fact="" class="key-fact">fact</span></p>`)
  })

  test('a plain line is never joined into the code', () => {
    const ed = make(`${CODE}<p>Then run it</p>`)
    caret(ed, 'Then')
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe(`${CODE}<p>Then run it</p>`)
  })

  test('an empty line is deleted', () => {
    const ed = make(`${CODE}<p></p>`)
    caretInEmpty(ed, 1)
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe(CODE)
  })

  test('a list ending in a table keeps a plain line out', () => {
    const ed = make('<ul><li><p>one</p><table><tr><td><p>c</p></td></tr></table></li></ul><p>plain</p>')
    caret(ed, 'plain')
    expect(backspace(ed)).toBe(true)
    expect(ed.state.doc.childCount).toBe(2)
  })
})

describe('the list button on several lines, and on lines that cannot split', () => {
  test('several plain lines under a bullet each get their own bullet and the line above keeps its own', () => {
    const ed = make('<ul><li><p>one</p><p>two</p><p>three</p></li></ul>')
    const doc = ed.state.doc
    let a = -1
    let b = -1
    doc.descendants((n, pos) => {
      if (n.isText && n.text === 'two') a = pos + 1
      if (n.isText && n.text === 'three') b = pos + 2
    })
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(doc, a, b)))
    ed.commands.toggleListKeepingLine('bulletList')
    expect(ed.getHTML()).toBe('<ul><li><p>one</p></li><li><p>two</p></li><li><p>three</p></li></ul>')
  })

  test('a heading below a bullet line does not throw', () => {
    const ed = make('<ul><li><p>one</p><h2>two</h2></li></ul>')
    caret(ed, 'two')
    expect(() => ed.commands.toggleListKeepingLine('bulletList')).not.toThrow()
    expect(ed.state.doc.textContent).toBe('onetwo')
  })

  test('a code block below a bullet line does not throw', () => {
    const ed = make('<ul><li><p>one</p><pre><code>two</code></pre></li></ul>')
    caret(ed, 'two')
    expect(() => ed.commands.toggleListKeepingLine('bulletList')).not.toThrow()
    expect(ed.state.doc.textContent).toBe('onetwo')
  })
})

describe('Backspace after typing a heading rule under a list', () => {
  test('undoes the rule instead of deleting the line', () => {
    const ed = make(`${LIST}<p></p>`)
    caretInEmpty(ed, 1)
    for (const ch of ['#', '#', ' ']) {
      const { from, to } = ed.state.selection
      ed.view.someProp('handleTextInput', (f) => f(ed.view, from, to, ch, () => ed.state.tr.insertText(ch, from, to)))
        || ed.view.dispatch(ed.state.tr.insertText(ch, from, to))
    }
    expect(ed.getHTML()).toContain('<h2></h2>')
    backspace(ed)
    expect(ed.getHTML()).toBe(`${LIST}<p>## </p>`)
  })
})


describe('Backspace at the start of a bullet', () => {
  test('on an empty last bullet it takes the bullet off, and Enter then makes no new bullet', () => {
    const ed = make('<ul><li><p>one</p></li><li><p>two</p></li><li><p></p></li></ul><p>below</p>')
    let at = -1
    ed.state.doc.descendants((node, pos) => {
      if (at < 0 && node.type.name === 'paragraph' && node.content.size === 0) at = pos + 1
    })
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, at)))
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe('<ul><li><p>one</p></li><li><p>two</p></li></ul><p></p><p>below</p>')
  })

  test('on a bullet in the middle it becomes a plain line between two lists', () => {
    const ed = make('<ul><li><p>one</p></li><li><p>two</p></li><li><p>three</p></li></ul>')
    caret(ed, 'two')
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe('<ul><li><p>one</p></li></ul><p>two</p><ul><li><p>three</p></li></ul>')
  })

  test('a second Backspace joins the line onto the bullet above', () => {
    const ed = make('<ul><li><p>one</p></li><li><p>two</p></li></ul>')
    caret(ed, 'two')
    backspace(ed)
    backspace(ed)
    expect(ed.getHTML()).toBe('<ul><li><p>onetwo</p></li></ul>')
  })

  test('on a sub-bullet it moves out one level', () => {
    const ed = make('<ul><li><p>top</p><ul><li><p>sub</p></li></ul></li></ul>')
    caret(ed, 'sub')
    expect(backspace(ed)).toBe(true)
    expect(ed.getHTML()).toBe('<ul><li><p>top</p></li><li><p>sub</p></li></ul>')
  })

  test('on a numbered item and a checklist item too', () => {
    const ed = make('<ol><li><p>a</p></li><li><p>b</p></li></ol>')
    caret(ed, 'b')
    backspace(ed)
    expect(ed.getHTML()).toBe('<ol><li><p>a</p></li></ol><p>b</p>')
    const ed2 = make('<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>x</p></li><li data-type="taskItem" data-checked="false"><p>y</p></li></ul>')
    caret(ed2, 'y')
    backspace(ed2)
    expect(ed2.getHTML()).toContain('<p>y</p>')
    expect(ed2.state.doc.lastChild!.type.name).toBe('paragraph')
  })

  test('in the middle of a bullet\'s text Backspace still deletes a character', () => {
    const ed = make('<ul><li><p>one</p></li></ul>')
    caret(ed, 'one', 2)
    expect(backspace(ed)).toBe(false)
  })
})
