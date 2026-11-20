import { Mark, mergeAttributes, type Editor } from '@tiptap/core'
import type { Node as PMNode, MarkType } from '@tiptap/pm/model'
import { NodeSelection, type EditorState, type Transaction } from '@tiptap/pm/state'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    keyFact: {
      /** Marks the selected text and pictures as key facts, or unmarks them if they all are already. */
      toggleKeyFact: () => ReturnType
    }
  }
}

/** The marks a key fact keeps when it is shown on the Key facts page. */
const SHOWN_MARKS = new Set(['bold', 'italic', 'underline', 'strike', 'code', 'subscript', 'superscript'])

export interface KeyFactRun {
  text: string
  marks: string[]
}

export type KeyFactItem =
  | { kind: 'text'; from: number; to: number; runs: KeyFactRun[]; heading: string | null }
  | { kind: 'image'; pos: number; src: string; heading: string | null }

/**
 * Key terms and facts picked out for revision. Text carries this mark; a picture has the
 * `keyFact` attribute instead (see NoteImage), because a mark can't sit on a picture.
 */
export const KeyFact = Mark.create({
  name: 'keyFact',
  // Typing on from the end of a key fact doesn't make the new words part of it.
  inclusive: false,
  // Outside the other marks, so one fact stays one stretch across bold, links and colour.
  priority: 1100,

  parseHTML() {
    return [{ tag: 'span[data-key-fact]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-key-fact': '', class: 'key-fact' }), 0]
  },

  addCommands() {
    return {
      toggleKeyFact:
        () =>
        ({ state, tr, dispatch }) =>
          toggleKeyFact(state, tr, this.type, dispatch != null),
    }
  },

  addKeyboardShortcuts() {
    return { 'Mod-Shift-k': () => this.editor.commands.toggleKeyFact() }
  },
})

function toggleKeyFact(state: EditorState, tr: Transaction, type: MarkType, apply: boolean): boolean {
  const { selection, doc } = state
  // A picture on its own.
  if (selection instanceof NodeSelection) {
    const node = selection.node
    if (node.type.name !== 'image') return false
    if (apply) tr.setNodeMarkup(selection.from, null, { ...node.attrs, keyFact: node.attrs.keyFact ? null : true })
    return true
  }
  // The caret in a key fact: the whole fact stops being one.
  if (selection.empty) {
    const { $from } = selection
    const range = markRange(doc, $from.pos, type)
    if (!range) return false
    if (apply) tr.removeMark(range.from, range.to, type)
    return true
  }
  const ranges = selection.ranges.map((r) => ({ from: r.$from.pos, to: r.$to.pos }))
  if (!ranges.some((r) => hasTarget(doc, r.from, r.to, type))) return false
  if (!apply) return true
  const on = !ranges.every((r) => allKeyFacts(doc, r.from, r.to, type))
  for (const { from, to } of ranges) {
    if (on) tr.addMark(from, to, type.create())
    else tr.removeMark(from, to, type)
    doc.nodesBetween(from, to, (node, pos) => {
      if (node.type.name === 'image' && !!node.attrs.keyFact !== on) {
        tr.setNodeMarkup(pos, null, { ...node.attrs, keyFact: on ? true : null })
      }
    })
  }
  return true
}

/** Whether there is text that can take the mark, or a picture, between two positions. */
function hasTarget(doc: PMNode, from: number, to: number, type: MarkType): boolean {
  let found = false
  doc.nodesBetween(from, to, (node, _pos, parent) => {
    if (found) return false
    if (node.type.name === 'image' || (node.isInline && parent?.type.allowsMarkType(type))) found = true
    return !found
  })
  return found
}

function allKeyFacts(doc: PMNode, from: number, to: number, type: MarkType): boolean {
  let all = true
  doc.nodesBetween(from, to, (node, _pos, parent) => {
    if (!all) return false
    if (node.type.name === 'image') all = !!node.attrs.keyFact
    else if (node.isInline && parent?.type.allowsMarkType(type)) all = type.isInSet(node.marks) != null
    return all
  })
  return all
}

/** The stretch of a mark that a position is in or beside, within its paragraph. */
function markRange(doc: PMNode, pos: number, type: MarkType): { from: number; to: number } | null {
  const $pos = doc.resolve(pos)
  let at = $pos.start()
  let run: { from: number; to: number } | null = null
  let found: { from: number; to: number } | null = null
  $pos.parent.forEach((child) => {
    const childFrom = at
    at += child.nodeSize
    if (!type.isInSet(child.marks)) {
      run = null
      return
    }
    if (run) run.to = at
    else run = { from: childFrom, to: at }
    // The same object, so it keeps growing to the end of the run.
    if (!found && pos >= run.from && pos <= run.to) found = run
  })
  return found
}

/**
 * Every key fact in a note, in order. Runs of marked text next to each other are one fact,
 * and a fact never runs from one paragraph into the next. Each notes the heading it is under.
 */
export function readKeyFacts(doc: PMNode): KeyFactItem[] {
  const items: KeyFactItem[] = []
  let heading: string | null = null
  doc.descendants((node, pos) => {
    if (node.type.name === 'image') {
      if (node.attrs.keyFact && node.attrs.src) items.push({ kind: 'image', pos, src: node.attrs.src as string, heading })
      return false
    }
    if (!node.isTextblock) return true
    if (node.type.name === 'heading') heading = node.textContent.trim() || heading
    let current: Extract<KeyFactItem, { kind: 'text' }> | null = null
    node.forEach((child, offset) => {
      const at = pos + 1 + offset
      if (!child.marks.some((m) => m.type.name === 'keyFact')) {
        current = null
        return
      }
      if (!current) {
        current = { kind: 'text', from: at, to: at, runs: [], heading }
        items.push(current)
      }
      current.to = at + child.nodeSize
      const text = child.isText
        ? (child.text ?? '')
        : child.type.name === 'hardBreak'
          ? '\n'
          : typeof child.attrs.tex === 'string'
            ? child.attrs.tex
            : ''
      current.runs.push({ text, marks: child.marks.map((m) => m.type.name).filter((name) => SHOWN_MARKS.has(name)) })
    })
    return false
  })
  // A fact of nothing but spaces is a slip, not a fact.
  return items.filter((item) => item.kind === 'image' || item.runs.some((r) => r.text.trim()))
}

/** The fact as plain text, for a tooltip or a label. */
export function keyFactText(item: KeyFactItem): string {
  return item.kind === 'image' ? 'Picture' : item.runs.map((r) => r.text).join('').replace(/\s+/g, ' ').trim()
}

/** Selects a key fact in the note: its text, or its picture. */
export function selectKeyFact(editor: Editor, item: KeyFactItem, focus: boolean) {
  const chain = editor.chain()
  if (focus) chain.focus(undefined, { scrollIntoView: false })
  if (item.kind === 'image') chain.setNodeSelection(item.pos)
  else chain.setTextSelection({ from: item.from, to: item.to })
  chain.run()
}
