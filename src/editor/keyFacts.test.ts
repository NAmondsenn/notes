// @vitest-environment jsdom
import { Editor, getSchema } from '@tiptap/core'
import { Node as PMNode } from '@tiptap/pm/model'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { extensions } from './extensions'
import { keyFactText, readKeyFacts, selectKeyFact } from './keyFacts'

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

/** Selects the first match of `text`. */
function select(ed: Editor, text: string) {
  let at = -1
  ed.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text)
  })
  if (at < 0) throw new Error(`no "${text}"`)
  ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, at, at + text.length)))
}

const texts = (ed: Editor) => readKeyFacts(ed.state.doc).map(keyFactText)

describe('key facts', () => {
  test('selected text becomes a key fact, and again stops being one', () => {
    const ed = make('<p>The CPU fetches, decodes and executes.</p>')
    select(ed, 'fetches, decodes and executes')
    expect(ed.commands.toggleKeyFact()).toBe(true)
    expect(texts(ed)).toEqual(['fetches, decodes and executes'])
    expect(ed.getHTML()).toContain('<span data-key-fact="" class="key-fact">fetches, decodes and executes</span>')
    ed.commands.toggleKeyFact()
    expect(texts(ed)).toEqual([])
  })

  test('one fact stays one across bold, and two apart are two', () => {
    const ed = make('<p>An <strong>ALU</strong> adds. A register holds.</p>')
    // From the start of the line, across the bold word.
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 1, 1 + 'An ALU adds.'.length)))
    ed.commands.toggleKeyFact()
    select(ed, 'holds')
    ed.commands.toggleKeyFact()
    const facts = readKeyFacts(ed.state.doc)
    expect(facts.map(keyFactText)).toEqual(['An ALU adds.', 'holds'])
    expect(facts[0].content).toEqual([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'An ' },
          { type: 'text', text: 'ALU', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' adds.' },
        ],
      },
    ])
  })

  test('typing straight after a fact does not join it', () => {
    const ed = make('<p>Cache</p>')
    select(ed, 'Cache')
    ed.commands.toggleKeyFact()
    ed.commands.setTextSelection(ed.state.doc.content.size - 1)
    ed.commands.insertContent(' memory')
    expect(texts(ed)).toEqual(['Cache'])
  })

  test('the caret in a fact unmarks the whole fact', () => {
    const ed = make('<p>Keep <span data-key-fact="">virtual memory</span> here.</p>')
    expect(texts(ed)).toEqual(['virtual memory'])
    select(ed, 'virtual')
    ed.commands.setTextSelection(ed.state.selection.from + 3)
    expect(ed.commands.toggleKeyFact()).toBe(true)
    expect(texts(ed)).toEqual([])
  })

  test('a caret outside any fact does nothing', () => {
    const ed = make('<p>Nothing marked</p>')
    ed.commands.setTextSelection(3)
    expect(ed.commands.toggleKeyFact()).toBe(false)
  })

  test('a selected picture becomes a key fact', () => {
    const ed = make(`<p>Before</p><img src="${SRC}"><p>After</p>`)
    let pos = -1
    ed.state.doc.descendants((node, p) => {
      if (node.type.name === 'image') pos = p
    })
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, pos)))
    ed.commands.toggleKeyFact()
    expect(readKeyFacts(ed.state.doc)).toEqual([
      { from: pos, to: pos + 1, heading: null, picture: true, content: [{ type: 'image', attrs: { src: SRC } }] },
    ])
    expect(ed.getHTML()).toContain('data-key-fact')
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, pos)))
    ed.commands.toggleKeyFact()
    expect(readKeyFacts(ed.state.doc)).toEqual([])
  })

  test('a selection over text and a picture marks both', () => {
    const ed = make(`<p>Diagram:</p><img src="${SRC}"><p>The stack grows down.</p>`)
    ed.commands.selectAll()
    ed.commands.toggleKeyFact()
    const facts = readKeyFacts(ed.state.doc)
    expect(facts).toHaveLength(1)
    expect(facts[0].content.map((n) => n.type)).toEqual(['paragraph', 'image', 'paragraph'])
  })

  test('each fact knows the heading it is under, and survives being saved and read back', () => {
    const ed = make('<h2>Paging</h2><p>A <span data-key-fact="">page table</span> maps pages.</p>')
    const json = ed.getJSON()
    const back = PMNode.fromJSON(getSchema(extensions), json)
    expect(readKeyFacts(back)).toMatchObject([{ heading: 'Paging' }])
    expect(readKeyFacts(back).map(keyFactText)).toEqual(['page table'])
  })

  test('a fact of only spaces is left out', () => {
    const ed = make('<p>a<span data-key-fact="">   </span>b</p>')
    expect(readKeyFacts(ed.state.doc)).toEqual([])
  })

  test('a selection across a sentence and its bullets is one fact that keeps the list', () => {
    const ed = make(
      '<p>The efficiency of an algorithm is defined by:</p><ul><li><p>Time</p></li><li><p>Space</p></li></ul><p>Unmarked after.</p>',
    )
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 1, ed.state.doc.content.size - 'Unmarked after.'.length - 2)))
    ed.commands.toggleKeyFact()
    const facts = readKeyFacts(ed.state.doc)
    expect(facts).toHaveLength(1)
    const [p, list] = facts[0].content
    expect(p.type).toBe('paragraph')
    expect(list.type).toBe('bulletList')
    expect(list.content).toHaveLength(2)
    expect(keyFactText(facts[0])).toBe('The efficiency of an algorithm is defined by: Time Space')
  })

  test('nested list depth is kept inside the parent item', () => {
    const ed = make('<ul><li><p>Parent</p><ul><li><p>Child</p></li></ul></li></ul>')
    ed.commands.selectAll()
    ed.commands.toggleKeyFact()
    const facts = readKeyFacts(ed.state.doc)
    expect(facts).toHaveLength(1)
    // One bullet with its sub-bullet: the single outer bullet shows as its content, the sub-bullet stays nested.
    expect(facts[0].content.map((n) => n.type)).toEqual(['paragraph', 'bulletList'])
    expect(facts[0].content[1].content![0].content![0].content![0].text).toBe('Child')
  })

  test('marked text, a marked picture and marked text in three blocks is one fact with the picture between', () => {
    const ed = make(`<p>One</p><img src="${SRC}"><p>Three</p>`)
    ed.commands.selectAll()
    ed.commands.toggleKeyFact()
    const facts = readKeyFacts(ed.state.doc)
    expect(facts).toHaveLength(1)
    expect(facts[0].content.map((n) => n.type)).toEqual(['paragraph', 'image', 'paragraph'])
    expect(keyFactText(facts[0])).toBe('One Three')
  })

  test('an unmarked picture between two marked lines makes two facts', () => {
    const ed = make(`<p>Top</p><img src="${SRC}"><p>Bottom</p>`)
    select(ed, 'Top')
    ed.commands.toggleKeyFact()
    select(ed, 'Bottom')
    ed.commands.toggleKeyFact()
    expect(texts(ed)).toEqual(['Top', 'Bottom'])
  })

  test('two marked phrases in one sentence with unmarked words between are two facts', () => {
    const ed = make('<p>Alpha beta gamma delta</p>')
    select(ed, 'Alpha')
    ed.commands.toggleKeyFact()
    select(ed, 'delta')
    ed.commands.toggleKeyFact()
    expect(texts(ed)).toEqual(['Alpha', 'delta'])
  })

  test('empty paragraphs between marked lines do not split the fact or appear in it', () => {
    const ed = make('<p>First</p><p></p><p></p><p>Second</p>')
    ed.commands.selectAll()
    ed.commands.toggleKeyFact()
    const facts = readKeyFacts(ed.state.doc)
    expect(facts).toHaveLength(1)
    expect(facts[0].content.map((n) => n.type)).toEqual(['paragraph', 'paragraph'])
  })

  test('a table is a break', () => {
    const ed = make('<p>Before</p><table><tr><td><p>Cell</p></td></tr></table><p>After</p>')
    ed.commands.selectAll()
    ed.commands.toggleKeyFact()
    expect(texts(ed)).toEqual(['Before', 'Cell', 'After'])
  })

  test('keyFactText of a lone picture is Picture', () => {
    const ed = make(`<img src="${SRC}">`)
    ed.commands.selectAll()
    ed.commands.toggleKeyFact()
    expect(texts(ed)).toEqual(['Picture'])
  })

  test('selectKeyFact selects from to to, and a lone picture is a node selection', () => {
    const ed = make(`<p>One</p><p>Two</p><p>Gap</p><img src="${SRC}">`)
    select(ed, 'One')
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 1, 1 + 'One'.length + 2 + 'Two'.length)))
    ed.commands.toggleKeyFact()
    let pos = -1
    ed.state.doc.descendants((node, p) => {
      if (node.type.name === 'image') pos = p
    })
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, pos)))
    ed.commands.toggleKeyFact()
    const facts = readKeyFacts(ed.state.doc)
    expect(facts).toHaveLength(2)
    selectKeyFact(ed, facts[0], false)
    expect(ed.state.selection.from).toBe(facts[0].from)
    expect(ed.state.selection.to).toBe(facts[0].to)
    selectKeyFact(ed, facts[1], false)
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    expect((ed.state.selection as NodeSelection).node.type.name).toBe('image')
  })

  /** Marks everything, selects the nth fact and returns the warnings ProseMirror logged. */
  function selectNth(ed: Editor, n: number) {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const facts = readKeyFacts(ed.state.doc)
    selectKeyFact(ed, facts[n], false)
    const warnings = warn.mock.calls.slice()
    warn.mockRestore()
    return { facts, warnings }
  }

  function markImages(ed: Editor) {
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'image') {
        ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, pos)))
        ed.commands.toggleKeyFact()
      }
    })
  }

  test('a lone picture inside a bullet is a node selection', () => {
    const ed = make(`<ul><li><p>Text</p><img src="${SRC}"></li></ul>`)
    markImages(ed)
    const { facts, warnings } = selectNth(ed, 0)
    expect(facts).toHaveLength(1)
    expect(facts[0].picture).toBe(true)
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    expect(warnings).toEqual([])
  })

  test('a fact of only pictures shows every picture as selected', () => {
    const ed = make(`<p>Before</p><img src="${SRC}"><img src="${SRC}"><p>After</p>`)
    markImages(ed)
    const { facts, warnings } = selectNth(ed, 0)
    expect(facts).toHaveLength(1)
    expect(facts[0].picture).toBe(false)
    // The caret is not left in the text beside the pictures.
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    expect(ed.state.selection.from).toBe(facts[0].from)
    const picked = ed.view.dom.querySelectorAll('img.kf-picked')
    expect(picked).toHaveLength(2)
    expect(warnings).toEqual([])
    // Moving on clears the look from both.
    ed.commands.setTextSelection(1)
    expect(ed.view.dom.querySelectorAll('img.kf-picked')).toHaveLength(0)
  })

  test('a lone picture inside a quote is a node selection', () => {
    const ed = make(`<blockquote><p>Said</p><img src="${SRC}"></blockquote>`)
    markImages(ed)
    const { warnings } = selectNth(ed, 0)
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    expect(warnings).toEqual([])
  })

  test('a fact of text then a picture, and of a picture then text, select as text without warnings', () => {
    const ed = make(`<p>Defined by:</p><img src="${SRC}"><p>Unmarked</p><img src="${SRC}"><p>After picture</p>`)
    // Mark "Defined by:" and the first picture, then the second picture and "After picture".
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 1, 12)))
    ed.commands.toggleKeyFact()
    const doc = ed.state.doc
    const images: number[] = []
    doc.descendants((n, p) => {
      if (n.type.name === 'image') images.push(p)
    })
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, images[0])))
    ed.commands.toggleKeyFact()
    select(ed, 'After picture')
    ed.commands.toggleKeyFact()
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, images[1])))
    ed.commands.toggleKeyFact()
    for (const n of [0, 1]) {
      const { facts, warnings } = selectNth(ed, n)
      expect(facts).toHaveLength(2)
      expect(facts[n].picture).toBe(false)
      expect(ed.state.selection).toBeInstanceOf(TextSelection)
      expect(ed.state.selection.$from.parent.inlineContent).toBe(true)
      expect(ed.state.selection.$to.parent.inlineContent).toBe(true)
      expect(warnings).toEqual([])
    }
  })

  test('inline code inside a marked chunk stays in one fact and shows in it', () => {
    const ed = make('<p>The call <code>foo()</code> returns x.</p><p>Next line</p>')
    ed.commands.selectAll()
    ed.commands.toggleKeyFact()
    const facts = readKeyFacts(ed.state.doc)
    expect(facts).toHaveLength(1)
    expect(keyFactText(facts[0])).toBe('The call foo() returns x. Next line')
    expect(facts[0].content[0].content).toContainEqual({ type: 'text', text: 'foo()', marks: [{ type: 'code' }] })
  })

  test('inline code alone never starts or ends a fact', () => {
    const ed = make('<p><code>foo()</code> and plain</p>')
    expect(texts(ed)).toEqual([])
    select(ed, 'and')
    ed.commands.toggleKeyFact()
    expect(texts(ed)).toEqual(['and'])
  })

  test('a code block inside a marked chunk stays in the fact and shows in it', () => {
    const ed = make('<p>The loop:</p><pre><code>for (;;) {}</code></pre><p>runs n times.</p>')
    ed.commands.selectAll()
    ed.commands.toggleKeyFact()
    const facts = readKeyFacts(ed.state.doc)
    expect(facts).toHaveLength(1)
    expect(facts[0].content.map((n) => n.type)).toEqual(['paragraph', 'codeBlock', 'paragraph'])
    expect(keyFactText(facts[0])).toBe('The loop: for (;;) {} runs n times.')
  })

  test('a display formula inside a marked chunk stays in the fact', () => {
    const ed = make('<p>Area:</p><div data-math-block="x^2"></div><p>for a square.</p>')
    ed.commands.selectAll()
    ed.commands.toggleKeyFact()
    const facts = readKeyFacts(ed.state.doc)
    expect(facts).toHaveLength(1)
    expect(facts[0].content.map((n) => n.type)).toEqual(['paragraph', 'mathBlock', 'paragraph'])
  })

  test('a code block alone never starts a fact', () => {
    const ed = make('<pre><code>x</code></pre><p>plain</p>')
    select(ed, 'plain')
    ed.commands.toggleKeyFact()
    const facts = readKeyFacts(ed.state.doc)
    expect(facts).toHaveLength(1)
    expect(facts[0].content.map((n) => n.type)).toEqual(['paragraph'])
  })

  test('a phrase marked in a bullet or a sub-bullet is shown as its own line, without wrapper bullets', () => {
    const ed = make('<ul><li><p>Top</p><ul><li><p>a deep word here</p></li></ul></li></ul>')
    select(ed, 'deep')
    ed.commands.toggleKeyFact()
    expect(readKeyFacts(ed.state.doc)[0].content).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'deep' }] }])
    const top = make('<ul><li><p>Top word</p></li></ul>')
    select(top, 'Top')
    top.commands.toggleKeyFact()
    expect(readKeyFacts(top.state.doc)[0].content.map((n) => n.type)).toEqual(['paragraph'])
  })

  test('a chunk across several bullets keeps its bullets', () => {
    const ed = make('<ul><li><p>one</p></li><li><p>two</p></li></ul>')
    ed.commands.selectAll()
    ed.commands.toggleKeyFact()
    const [list] = readKeyFacts(ed.state.doc)[0].content
    expect(list.type).toBe('bulletList')
    expect(list.content).toHaveLength(2)
  })

  test('a fact that starts partway down a numbered list keeps its real numbers', () => {
    const ed = make('<ol><li><p>one</p></li><li><p>two</p></li><li><p>three</p></li><li><p>four</p></li></ol>')
    let a = -1
    let b = -1
    ed.state.doc.descendants((n, pos) => {
      if (n.isText && n.text === 'three') a = pos
      if (n.isText && n.text === 'four') b = pos + 4
    })
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, a, b)))
    ed.commands.toggleKeyFact()
    const [list] = readKeyFacts(ed.state.doc)[0].content
    expect(list.type).toBe('orderedList')
    expect(list.attrs?.start).toBe(3)
    expect(list.content).toHaveLength(2)
  })

  test('colour, highlight and links pass through, but font size and the link address do not', () => {
    const ed = make(
      '<p><span style="color: #d00000; font-size: 20pt">red</span> <mark data-color="#fff3a0" style="background-color: #fff3a0">hi</mark> <a href="https://example.com">site</a> <span style="color: url(x)">bad</span></p><blockquote><p>q</p></blockquote>',
    )
    ed.commands.selectAll()
    ed.commands.toggleKeyFact()
    const [fact] = readKeyFacts(ed.state.doc)
    const [p, quote] = fact.content
    const text = (t: string) => p.content!.find((n) => n.text === t)!
    expect(text('red').marks).toEqual([{ type: 'textStyle', attrs: { color: '#d00000' } }])
    expect(text('hi').marks).toEqual([{ type: 'highlight', attrs: { color: '#fff3a0' } }])
    expect(text('site').marks).toEqual([{ type: 'link' }])
    expect(text('bad').marks).toBeUndefined()
    expect(quote.type).toBe('blockquote')
  })
})
