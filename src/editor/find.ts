import { Extension, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

interface Match {
  from: number
  to: number
}

interface FindState {
  query: string
  matchCase: boolean
  matches: Match[]
  /** Which match is the current one. */
  index: number
}

/** What a transaction can ask of the search. */
interface FindMeta {
  query?: string
  matchCase?: boolean
  index?: number
  /** After a replacement: carry on with the match that follows it. */
  advance?: boolean
}

const EMPTY: FindState = { query: '', matchCase: false, matches: [], index: 0 }
const key = new PluginKey<FindState>('find')

/** Lower-case without changing how long the text is, so positions still line up. */
function fold(text: string): string {
  const lower = text.toLowerCase()
  if (lower.length === text.length) return lower
  return text.replace(/[\s\S]/g, (ch) => {
    const l = ch.toLowerCase()
    return l.length === 1 ? l : ch
  })
}

/** Every place the words appear. A match can run across bold, links and so on, but not from one paragraph into the next. */
function search(doc: PMNode, query: string, matchCase: boolean): Match[] {
  if (!query) return []
  const needle = matchCase ? query : fold(query)
  const out: Match[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    let text = ''
    // Where in the document each character of `text` is.
    const at: number[] = []
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        for (let i = 0; i < child.text.length; i++) at.push(pos + 1 + offset + i)
        text += child.text
      } else {
        // Something that is not text (an equation, a line break) can't be part of a match.
        at.push(pos + 1 + offset)
        text += '￼'
      }
    })
    const hay = matchCase ? text : fold(text)
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) {
      out.push({ from: at[i], to: at[i + needle.length - 1] + 1 })
    }
    return false
  })
  return out
}

/** Finds text in the note and marks every match. The find bar drives it through the functions below. */
export const Find = Extension.create({
  name: 'find',

  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key,
        state: {
          init: () => EMPTY,
          apply(tr, value, _old, state) {
            const meta = tr.getMeta(key) as FindMeta | undefined
            if (!meta && !(tr.docChanged && value.query)) return value
            const query = meta?.query ?? value.query
            const matchCase = meta?.matchCase ?? value.matchCase
            if (!query) return EMPTY
            const matches = search(state.doc, query, matchCase)
            let index = meta?.index ?? 0
            if (meta?.index == null) {
              // Stay with the match we were on, or the next one after it.
              const was = value.matches[value.index]
              const anchor = was ? tr.mapping.map(meta?.advance ? was.to : was.from, meta?.advance ? 1 : -1) : state.selection.from
              const next = matches.findIndex((m) => m.from >= anchor)
              index = next < 0 ? 0 : next
            }
            return { query, matchCase, matches, index: matches.length ? ((index % matches.length) + matches.length) % matches.length : 0 }
          },
        },
        props: {
          decorations(state) {
            const found = key.getState(state)
            if (!found?.matches.length) return null
            return DecorationSet.create(
              state.doc,
              found.matches.map((m, i) =>
                Decoration.inline(m.from, m.to, { class: i === found.index ? 'find-hit is-current' : 'find-hit' }),
              ),
            )
          },
        },
      }),
    ]
  },
})

function send(editor: Editor, meta: FindMeta) {
  editor.view.dispatch(editor.state.tr.setMeta(key, meta).setMeta('addToHistory', false))
}

/** Bring the current match into view without moving the caret. */
function reveal(editor: Editor) {
  editor.view.dom.querySelector('.find-hit.is-current')?.scrollIntoView({ block: 'center', inline: 'nearest' })
}

export function findInfo(editor: Editor): { count: number; index: number } {
  const found = key.getState(editor.state)
  return { count: found?.matches.length ?? 0, index: found?.index ?? 0 }
}

/** Look for these words; the first match after the caret becomes the current one. */
export function setFind(editor: Editor, query: string, matchCase: boolean) {
  send(editor, { query, matchCase })
  reveal(editor)
}

export function clearFind(editor: Editor) {
  if (editor.isDestroyed) return
  send(editor, { query: '' })
}

/** Go to the next match (1) or the one before (-1), wrapping round at the ends. */
export function findStep(editor: Editor, direction: 1 | -1) {
  const found = key.getState(editor.state)
  if (!found?.matches.length) return
  send(editor, { index: found.index + direction })
  reveal(editor)
}

/** Replace the current match, then move to the next. */
export function replaceOne(editor: Editor, text: string) {
  const found = key.getState(editor.state)
  const match = found?.matches[found.index]
  if (!match || !editor.isEditable) return
  const tr = editor.state.tr
  if (text) tr.insertText(text, match.from, match.to)
  else tr.delete(match.from, match.to)
  editor.view.dispatch(tr.setMeta(key, { advance: true }))
  reveal(editor)
}

/** Replace every match in one step, so one undo brings them all back. Returns how many were replaced. */
export function replaceEvery(editor: Editor, text: string): number {
  const found = key.getState(editor.state)
  if (!found?.matches.length || !editor.isEditable) return 0
  const tr = editor.state.tr
  // Last to first, so earlier positions stay valid.
  for (const match of [...found.matches].reverse()) {
    if (text) tr.insertText(text, match.from, match.to)
    else tr.delete(match.from, match.to)
  }
  editor.view.dispatch(tr)
  return found.matches.length
}
