import { InputRule, Node, type Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    math: {
      /** Insert an equation at the caret and open it for typing. Selected text becomes its starting formula. */
      insertMath: (block?: boolean) => ReturnType
    }
  }
  interface Storage {
    mathInline: MathStorage
  }
}

/** What the note view registers so that an equation can ask to be edited. */
export interface MathStorage {
  open: ((pos: number, fresh: boolean) => void) | null
}

type Katex = (typeof import('katex'))['default']

let loading: Promise<Katex> | null = null

/** The typesetting library is only fetched once a note actually has an equation in it. */
export function loadKatex(): Promise<Katex> {
  return (loading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([m]) => m.default))
}

/** Typeset `tex` into `el`. Until the library has loaded (and if the formula is wrong) the formula itself is shown. */
export function typeset(el: HTMLElement, tex: string, block: boolean) {
  el.dataset.tex = tex
  el.classList.toggle('is-empty', !tex.trim())
  el.textContent = tex.trim() ? tex : block ? 'Empty equation' : '…'
  if (!tex.trim()) return
  void loadKatex().then((katex) => {
    // The formula may have been edited again while the library was loading.
    if (el.dataset.tex !== tex) return
    try {
      katex.render(tex, el, { displayMode: block, throwOnError: false, strict: 'ignore' })
    } catch {
      el.textContent = tex
    }
  })
}

export const isMath = (name: string) => name === 'mathInline' || name === 'mathBlock'

export function mathStorage(editor: Editor): MathStorage {
  return editor.storage.mathInline
}

function mathNode(name: 'mathInline' | 'mathBlock') {
  const block = name === 'mathBlock'
  const tag = block ? 'div' : 'span'
  const mark = block ? 'data-math-block' : 'data-math'

  return Node.create({
    name,
    group: block ? 'block' : 'inline',
    inline: !block,
    atom: true,
    selectable: true,
    draggable: block,

    addAttributes() {
      return {
        tex: {
          default: '',
          parseHTML: (el) => el.getAttribute(mark) ?? el.textContent ?? '',
          renderHTML: (attrs) => ({ [mark]: attrs.tex as string }),
        },
      }
    },

    parseHTML() {
      return [{ tag: `${tag}[${mark}]` }]
    },

    // Copied out of the app, an equation travels as its formula.
    renderHTML({ node, HTMLAttributes }) {
      return [tag, HTMLAttributes, node.attrs.tex as string]
    },

    renderText({ node }) {
      return node.attrs.tex as string
    },

    addNodeView() {
      return ({ node, getPos, editor }) => {
        const dom = document.createElement(tag)
        dom.className = block ? 'math-block' : 'math-inline'
        typeset(dom, node.attrs.tex as string, block)
        dom.addEventListener('click', () => {
          const pos = typeof getPos === 'function' ? getPos() : undefined
          if (pos != null && editor.isEditable) mathStorage(editor).open?.(pos, false)
        })
        return {
          dom,
          update(next) {
            if (next.type.name !== name) return false
            if (next.attrs.tex !== dom.dataset.tex) typeset(dom, next.attrs.tex as string, block)
            return true
          },
          ignoreMutation: () => true,
        }
      }
    },
  })
}

function openSoon(editor: Editor, pos: number) {
  // After the change that created it has been drawn.
  window.setTimeout(() => mathStorage(editor).open?.(pos, true), 0)
}

/** Equations inside a line of text. Typing $x^2$ makes one. */
export const MathInline = mathNode('mathInline').extend({
  addStorage(): MathStorage {
    return { open: null }
  },

  addCommands() {
    return {
      insertMath:
        (block) =>
        ({ state, tr, dispatch, editor }) => {
          const { from, to, $from } = state.selection
          const tex = state.doc.textBetween(from, to, ' ')
          // On an empty line an equation gets the line to itself, unless told otherwise.
          const alone = block ?? ($from.parent.isTextblock && $from.parent.content.size === 0 && $from.depth === 1)
          const type = state.schema.nodes[alone ? 'mathBlock' : 'mathInline']
          if (!type) return false
          if (dispatch) {
            let pos = from
            if (alone && $from.parent.isTextblock && $from.parent.content.size === 0) {
              pos = $from.before()
              tr.replaceRangeWith(pos, $from.after(), type.create({ tex }))
            } else {
              tr.replaceRangeWith(from, to, type.create({ tex }))
              pos = tr.mapping.map(from, -1)
            }
            // Find where it landed (a block may have had to split the paragraph).
            let at = -1
            tr.doc.nodesBetween(Math.max(0, pos - 1), Math.min(tr.doc.content.size, pos + 3), (node, nodePos) => {
              if (at < 0 && node.type === type) at = nodePos
            })
            if (at >= 0) {
              tr.setSelection(NodeSelection.create(tr.doc, at))
              openSoon(editor, at)
            }
          }
          return true
        },
    }
  },

  addInputRules() {
    return [
      new InputRule({
        // $…$ with no space just inside the dollars, so "$5 and $6" stays as it is.
        find: /(^|[\s(])\$([^\s$](?:[^$]*[^\s$])?)\$$/,
        handler: ({ state, range, match }) => {
          const from = range.from + match[1].length
          state.tr.replaceWith(from, range.to, this.type.create({ tex: match[2] }))
        },
      }),
    ]
  },

  addKeyboardShortcuts() {
    return {
      // Enter on a selected equation opens it.
      Enter: () => {
        const { selection } = this.editor.state
        if (!(selection instanceof NodeSelection) || !isMath(selection.node.type.name)) return false
        mathStorage(this.editor).open?.(selection.from, false)
        return true
      },
      'Mod-Shift-m': () => this.editor.commands.insertMath(),
    }
  },
})

/** An equation on a line of its own. Typing $$ and a space on an empty line starts one. */
export const MathBlock = mathNode('mathBlock').extend({
  addInputRules() {
    return [
      new InputRule({
        find: /^\$\$\s$/,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from)
          if ($from.depth !== 1 || $from.parent.type.name !== 'paragraph') return null
          const at = $from.before()
          state.tr.replaceRangeWith(at, $from.after(), this.type.create({ tex: '' }))
          state.tr.setSelection(NodeSelection.create(state.tr.doc, at))
          openSoon(this.editor, at)
        },
      }),
    ]
  },
})

/** Put the caret straight after the node at `pos`. */
export function caretAfter(editor: Editor, pos: number) {
  const node = editor.state.doc.nodeAt(pos)
  if (!node) return
  const after = Math.min(pos + node.nodeSize, editor.state.doc.content.size)
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(after), 1)))
}
