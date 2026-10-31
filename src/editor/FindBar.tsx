import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { CaseSensitive, ChevronDown, ChevronUp, Replace, X } from 'lucide-react'
import { cx } from '../lib/util'
import { clearFind, findInfo, findStep, replaceEvery, replaceOne, setFind } from './find'
import { useEditorTick } from './Toolbar'

interface FindBarProps {
  editor: Editor
  /** Start with the replace row open. */
  replacing: boolean
  /** Changes each time the shortcut is pressed again, to put the caret back in the field. */
  focusToken: number
  readOnly: boolean
  onClose: () => void
  notify: (message: string) => void
}

/** What is selected in the note, if it is short enough to be worth looking for. */
function selectedWords(editor: Editor): string {
  const { from, to, empty } = editor.state.selection
  if (empty || to - from > 80) return ''
  const text = editor.state.doc.textBetween(from, to, '\n')
  return text.includes('\n') ? '' : text
}

/** Find text in the open note, and optionally replace it. */
export function FindBar({ editor, replacing, focusToken, readOnly, onClose, notify }: FindBarProps) {
  useEditorTick(editor)
  const [query, setQuery] = useState(() => selectedWords(editor))
  const [replacement, setReplacement] = useState('')
  const [matchCase, setMatchCase] = useState(false)
  const [showReplace, setShowReplace] = useState(replacing && !readOnly)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setFind(editor, query, matchCase)
  }, [editor, query, matchCase])

  useEffect(() => () => clearFind(editor), [editor])

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
    if (replacing && !readOnly) setShowReplace(true)
  }, [focusToken, replacing, readOnly])

  const { count, index } = findInfo(editor)
  const close = () => {
    onClose()
    editor.commands.focus()
  }

  const onKey = (e: React.KeyboardEvent, enter: () => void) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      enter()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  }

  return (
    <div className="find-bar" role="search" aria-label="Find in this note">
      <div className="find-row">
        <input
          ref={input}
          className="field"
          value={query}
          placeholder="Find in this note"
          aria-label="Find"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => onKey(e, () => findStep(editor, e.shiftKey ? -1 : 1))}
        />
        <span className={cx('find-count', query && !count && 'is-none')} aria-live="polite">
          {query ? (count ? `${index + 1} of ${count}` : 'None') : ''}
        </span>
        <button
          type="button"
          className={cx('icon-btn', matchCase && 'is-active')}
          aria-label="Match capital letters"
          title="Match capital letters"
          aria-pressed={matchCase}
          onClick={() => setMatchCase((on) => !on)}
        >
          <CaseSensitive size={18} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Previous match"
          title="Previous (Shift+Enter)"
          disabled={!count}
          onClick={() => findStep(editor, -1)}
        >
          <ChevronUp size={18} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Next match"
          title="Next (Enter)"
          disabled={!count}
          onClick={() => findStep(editor, 1)}
        >
          <ChevronDown size={18} />
        </button>
        {!readOnly && (
          <button
            type="button"
            className={cx('icon-btn', showReplace && 'is-active')}
            aria-label="Replace"
            title="Replace"
            aria-expanded={showReplace}
            onClick={() => setShowReplace((on) => !on)}
          >
            <Replace size={17} />
          </button>
        )}
        <button type="button" className="icon-btn" aria-label="Close find" title="Close (Esc)" onClick={close}>
          <X size={17} />
        </button>
      </div>
      {showReplace && !readOnly && (
        <div className="find-row">
          <input
            className="field"
            value={replacement}
            placeholder="Replace with"
            aria-label="Replace with"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onChange={(e) => setReplacement(e.target.value)}
            onKeyDown={(e) => onKey(e, () => replaceOne(editor, replacement))}
          />
          <button type="button" className="btn" disabled={!count} onClick={() => replaceOne(editor, replacement)}>
            Replace
          </button>
          <button
            type="button"
            className="btn"
            disabled={!count}
            onClick={() => {
              const done = replaceEvery(editor, replacement)
              if (done) notify(`Replaced ${done} ${done === 1 ? 'match' : 'matches'}.`)
            }}
          >
            All
          </button>
        </div>
      )}
    </div>
  )
}
