import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { Popover } from '../components/Popover'
import { caretAfter, typeset } from './math'

export interface MathTarget {
  pos: number
  tex: string
  block: boolean
  /** Just inserted and still empty: cancelling removes it again. */
  fresh: boolean
}

interface MathEditorProps {
  editor: Editor
  target: MathTarget
  onClose: () => void
}

/** Pieces of formula for people who don't have the commands by heart. `|` is where the caret goes. */
const SNIPPETS: { label: string; hint: string; tex: string }[] = [
  { label: 'a⁄b', hint: 'Fraction', tex: '\\frac{|}{}' },
  { label: 'x²', hint: 'Power', tex: '^{|}' },
  { label: 'xᵢ', hint: 'Subscript', tex: '_{|}' },
  { label: '√', hint: 'Square root', tex: '\\sqrt{|}' },
  { label: '∑', hint: 'Sum', tex: '\\sum_{|}^{}' },
  { label: '∫', hint: 'Integral', tex: '\\int_{|}^{}' },
  { label: '×', hint: 'Times', tex: '\\times ' },
  { label: '÷', hint: 'Divide', tex: '\\div ' },
  { label: '±', hint: 'Plus or minus', tex: '\\pm ' },
  { label: '≤', hint: 'At most', tex: '\\le ' },
  { label: '≥', hint: 'At least', tex: '\\ge ' },
  { label: '≠', hint: 'Not equal', tex: '\\ne ' },
  { label: '≈', hint: 'About equal', tex: '\\approx ' },
  { label: '→', hint: 'Arrow', tex: '\\rightarrow ' },
  { label: '∞', hint: 'Infinity', tex: '\\infty ' },
  { label: 'π', hint: 'Pi', tex: '\\pi ' },
  { label: 'α', hint: 'Alpha', tex: '\\alpha ' },
  { label: 'β', hint: 'Beta', tex: '\\beta ' },
  { label: 'θ', hint: 'Theta', tex: '\\theta ' },
  { label: 'Δ', hint: 'Delta', tex: '\\Delta ' },
  { label: 'λ', hint: 'Lambda', tex: '\\lambda ' },
  { label: 'μ', hint: 'Mu', tex: '\\mu ' },
]

/** The little panel for typing an equation, shown under the equation being edited. */
export function MathEditor({ editor, target, onClose }: MathEditorProps) {
  const [tex, setTex] = useState(target.tex)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const latest = useRef(tex)
  latest.current = tex

  useEffect(() => {
    const el = editor.view.nodeDOM(target.pos)
    setAnchor(el instanceof HTMLElement ? el : null)
  }, [editor, target.pos])

  useEffect(() => {
    if (!anchor) return
    const id = window.setTimeout(() => {
      field.current?.focus()
      field.current?.select()
    }, 0)
    return () => window.clearTimeout(id)
  }, [anchor])

  useEffect(() => {
    if (preview.current) typeset(preview.current, tex, true)
  }, [tex, anchor])

  /** Keep what was typed (an equation left empty is removed) and put the caret after it. */
  const apply = () => {
    const node = editor.state.doc.nodeAt(target.pos)
    const value = latest.current.trim()
    if (node && (node.type.name === 'mathInline' || node.type.name === 'mathBlock')) {
      if (!value) {
        editor.view.dispatch(editor.state.tr.delete(target.pos, target.pos + node.nodeSize))
      } else {
        if (value !== node.attrs.tex) {
          editor.view.dispatch(editor.state.tr.setNodeMarkup(target.pos, null, { ...node.attrs, tex: value }))
        }
        caretAfter(editor, target.pos)
      }
    }
    onClose()
    editor.view.focus()
  }

  const cancel = () => {
    const node = editor.state.doc.nodeAt(target.pos)
    if (target.fresh && node && !String(node.attrs.tex ?? '').trim()) {
      editor.view.dispatch(editor.state.tr.delete(target.pos, target.pos + node.nodeSize))
    } else if (node) {
      caretAfter(editor, target.pos)
    }
    onClose()
    editor.view.focus()
  }

  const insert = (snippet: string) => {
    const el = field.current
    if (!el) return
    const start = el.selectionStart ?? tex.length
    const end = el.selectionEnd ?? tex.length
    const caret = snippet.indexOf('|')
    const clean = snippet.replace('|', '')
    setTex(tex.slice(0, start) + clean + tex.slice(end))
    const at = start + (caret < 0 ? clean.length : caret)
    window.setTimeout(() => {
      el.focus()
      el.setSelectionRange(at, at)
    }, 0)
  }

  return (
    <Popover open={anchor != null} anchor={anchor} onClose={apply} className="math-pop">
      <div className="math-preview" ref={preview} aria-hidden="true" />
      <textarea
        ref={field}
        className="field math-field"
        value={tex}
        rows={target.block ? 3 : 1}
        placeholder="Type a formula, for example x^2 + \\frac{1}{2}"
        aria-label="Formula"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => setTex(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          // Enter finishes a formula in a line of text; a formula on its own line can have several lines.
          if (e.key === 'Enter' && (!target.block || e.metaKey || e.ctrlKey) && !e.shiftKey) {
            e.preventDefault()
            apply()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            cancel()
          }
        }}
      />
      <div className="math-snippets" role="group" aria-label="Insert a symbol">
        {SNIPPETS.map((s) => (
          <button key={s.label} type="button" className="math-snippet" title={s.hint} aria-label={s.hint} onClick={() => insert(s.tex)}>
            {s.label}
          </button>
        ))}
      </div>
      <div className="math-foot">
        <span>{target.block ? 'Formulas use LaTeX. ⌘/Ctrl+Enter when done.' : 'Formulas use LaTeX. Enter when done.'}</span>
        <button type="button" className="btn is-primary" onClick={apply}>
          Done
        </button>
      </div>
    </Popover>
  )
}
