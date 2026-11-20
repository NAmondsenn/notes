// @vitest-environment jsdom
import { Editor, getSchema } from '@tiptap/core'
import { Node as PMNode } from '@tiptap/pm/model'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, test } from 'vitest'
import { extensions } from './extensions'
import { keyFactText, readKeyFacts } from './keyFacts'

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
    expect(facts[0].kind === 'text' && facts[0].runs.map((r) => [r.text, r.marks])).toEqual([
      ['An ', []],
      ['ALU', ['bold']],
      [' adds.', []],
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
    expect(readKeyFacts(ed.state.doc)).toEqual([{ kind: 'image', pos, src: SRC, heading: null }])
    expect(ed.getHTML()).toContain('data-key-fact')
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, pos)))
    ed.commands.toggleKeyFact()
    expect(readKeyFacts(ed.state.doc)).toEqual([])
  })

  test('a selection over text and a picture marks both', () => {
    const ed = make(`<p>Diagram:</p><img src="${SRC}"><p>The stack grows down.</p>`)
    ed.commands.selectAll()
    ed.commands.toggleKeyFact()
    expect(readKeyFacts(ed.state.doc).map((f) => f.kind)).toEqual(['text', 'image', 'text'])
  })

  test('each fact knows the heading it is under, and survives being saved and read back', () => {
    const ed = make('<h2>Paging</h2><p>A <span data-key-fact="">page table</span> maps pages.</p>')
    const json = ed.getJSON()
    const back = PMNode.fromJSON(getSchema(extensions), json)
    expect(readKeyFacts(back)).toMatchObject([{ kind: 'text', heading: 'Paging' }])
    expect(readKeyFacts(back).map(keyFactText)).toEqual(['page table'])
  })

  test('a fact of only spaces is left out', () => {
    const ed = make('<p>a<span data-key-fact="">   </span>b</p>')
    expect(readKeyFacts(ed.state.doc)).toEqual([])
  })
})
