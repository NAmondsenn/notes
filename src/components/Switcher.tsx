import { useEffect, useMemo, useRef, useState } from 'react'
import { CornerDownLeft, Pin, Plus, Search } from 'lucide-react'
import { folderPathLabel } from '../lib/folders'
import type { NoteMeta, Notebook } from '../lib/types'
import { cx, shortDate } from '../lib/util'

interface SwitcherProps {
  notes: NoteMeta[]
  notebooks: Notebook[]
  currentId: string | null
  onOpen: (id: string) => void
  /** Start a new note with this title. */
  onCreate: (title: string) => void
  onClose: () => void
}

interface Hit {
  note: NoteMeta
  score: number
  detail: string
}

const LIMIT = 40

/**
 * How well a title answers what was typed, or null if it doesn't. Letters
 * have to appear in order; runs of them, and matches at the start of a word,
 * count for more, so "thermo" and "lec 5" both find "Lecture 5: Thermodynamics".
 */
function fuzzy(query: string, text: string): number | null {
  const q = query.toLowerCase()
  const t = text.toLowerCase()
  const at = t.indexOf(q)
  if (at >= 0) return 1000 - at - (t.length - q.length) * 0.1 + (at === 0 || /\s/.test(t[at - 1]) ? 50 : 0)
  let score = 0
  let ti = 0
  let run = 0
  for (const ch of q) {
    if (ch === ' ') {
      run = 0
      continue
    }
    const found = t.indexOf(ch, ti)
    if (found < 0) return null
    run = found === ti ? run + 1 : 1
    score += run * 2 + (found === 0 || /[\s\-_:.,/]/.test(t[found - 1]) ? 6 : 0) - Math.min(4, (found - ti) * 0.3)
    ti = found + 1
  }
  return score
}

/** Jump to any note by typing part of its name. */
export function Switcher({ notes, notebooks, currentId, onOpen, onCreate, onClose }: SwitcherProps) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const q = query.trim()

  const names = useMemo(() => new Map(notebooks.map((nb) => [nb.id, nb])), [notebooks])

  const hits = useMemo<Hit[]>(() => {
    const live = notes.filter((n) => n.trashedAt == null)
    // Where a note is, as "Maths / Algebra". Worked out once per folder.
    const paths = new Map<string, string>()
    const where = (n: NoteMeta) => {
      let path = paths.get(n.notebookId)
      if (path === undefined) paths.set(n.notebookId, (path = folderPathLabel(notebooks, n.notebookId)))
      return path
    }
    if (!q) {
      // Nothing typed yet: the notes used most recently, leaving out the one already open.
      return live
        .filter((n) => n.id !== currentId)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, LIMIT)
        .map((note) => ({ note, score: 0, detail: where(note) }))
    }
    const lower = q.toLowerCase()
    const out: Hit[] = []
    for (const note of live) {
      const title = fuzzy(q, note.title || 'Untitled')
      const tag = (note.tags ?? []).find((t) => t.toLowerCase().includes(lower.replace(/^#/, '')))
      const inText = note.text.toLowerCase().indexOf(lower)
      let score: number | null = title
      let detail = where(note)
      if (tag && (score == null || score < 400)) {
        score = Math.max(score ?? 0, 400)
        detail += ` · #${tag}`
      }
      if (inText >= 0 && (score == null || score < 200)) {
        score = Math.max(score ?? 0, 200 - Math.min(100, inText / 50))
        const flat = note.text.replace(/\s+/g, ' ')
        const from = Math.max(0, flat.toLowerCase().indexOf(lower) - 24)
        detail += ` · ${from > 0 ? '…' : ''}${flat.slice(from, from + 70)}`
      }
      if (score != null) out.push({ note, score: score + (note.pinned ? 5 : 0), detail })
    }
    return out.sort((a, b) => b.score - a.score || b.note.updatedAt - a.note.updatedAt).slice(0, LIMIT)
  }, [notes, notebooks, q, currentId])

  // The last row offers to start a note with what was typed.
  const rows = hits.length + (q ? 1 : 0)
  const active = Math.min(index, Math.max(0, rows - 1))

  useEffect(() => {
    input.current?.focus()
  }, [])

  useEffect(() => {
    list.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const choose = (i: number) => {
    const hit = hits[i]
    if (hit) onOpen(hit.note.id)
    else if (q) onCreate(q)
    onClose()
  }

  return (
    <div
      className="dialog-backdrop is-top"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="switcher" role="dialog" aria-modal="true" aria-label="Jump to a note">
        <div className="switcher-field">
          <Search size={17} />
          <input
            ref={input}
            value={query}
            placeholder="Jump to a note…"
            aria-label="Jump to a note"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onChange={(e) => {
              setQuery(e.target.value)
              setIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setIndex(rows ? (active + 1) % rows : 0)
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setIndex(rows ? (active - 1 + rows) % rows : 0)
              } else if (e.key === 'Enter') {
                e.preventDefault()
                choose(active)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                onClose()
              }
            }}
          />
        </div>
        <div className="switcher-list" ref={list}>
          {!q && hits.length > 0 && <div className="menu-heading">Recent</div>}
          {hits.map((hit, i) => (
            <button
              key={hit.note.id}
              type="button"
              className={cx('switcher-row', i === active && 'is-active')}
              onMouseMove={() => setIndex(i)}
              onClick={() => choose(i)}
            >
              <span className="dot" style={{ background: names.get(hit.note.notebookId)?.color }} />
              <span className="switcher-text">
                <span className={cx('switcher-title', !hit.note.title.trim() && 'is-empty')}>
                  {hit.note.title.trim() || 'Untitled'}
                  {hit.note.pinned && <Pin size={11} />}
                </span>
                <span className="switcher-detail">{hit.detail}</span>
              </span>
              <span className="switcher-date">{shortDate(hit.note.updatedAt)}</span>
            </button>
          ))}
          {q && (
            <button
              type="button"
              className={cx('switcher-row is-create', hits.length === active && 'is-active')}
              onMouseMove={() => setIndex(hits.length)}
              onClick={() => choose(hits.length)}
            >
              <Plus size={15} />
              <span className="switcher-text">
                <span className="switcher-title">New note “{q}”</span>
              </span>
            </button>
          )}
          {!q && hits.length === 0 && <p className="switcher-empty">No other notes yet.</p>}
        </div>
        <div className="switcher-foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> to choose
          </span>
          <span>
            <kbd>
              <CornerDownLeft size={11} />
            </kbd>{' '}
            to open
          </span>
          <span>
            <kbd>Esc</kbd> to close
          </span>
        </div>
      </div>
    </div>
  )
}
