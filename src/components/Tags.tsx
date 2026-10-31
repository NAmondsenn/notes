import { useEffect, useId, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { withTag } from '../lib/tags'

interface TagsProps {
  tags: string[]
  /** Tags used on other notes, offered while typing. */
  known: string[]
  readOnly: boolean
  onChange: (tags: string[]) => void
}

/** The tags on a note, with a field to add more. */
export function Tags({ tags, known, readOnly, onChange }: TagsProps) {
  const [adding, setAdding] = useState(false)
  const [typed, setTyped] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()

  useEffect(() => {
    if (adding) input.current?.focus()
  }, [adding])

  if (readOnly && !tags.length) return null

  /** Add what has been typed. Several tags can be given at once, separated by commas. */
  const commit = (keepOpen: boolean) => {
    const next = typed.split(',').reduce(withTag, tags)
    if (next !== tags) onChange(next)
    setTyped('')
    if (!keepOpen) setAdding(false)
  }

  const suggestions = known.filter((k) => !tags.some((t) => t.toLowerCase() === k.toLowerCase()))

  return (
    <div className="tag-row" aria-label="Tags">
      {tags.map((tag) => (
        <span key={tag} className="tag">
          #{tag}
          {!readOnly && (
            <button
              type="button"
              className="tag-remove"
              aria-label={`Remove the tag ${tag}`}
              title="Remove"
              onClick={() => onChange(tags.filter((t) => t !== tag))}
            >
              <X size={12} />
            </button>
          )}
        </span>
      ))}
      {!readOnly &&
        (adding ? (
          <>
            <input
              ref={input}
              className="tag-input"
              value={typed}
              list={listId}
              placeholder="Tag name"
              aria-label="New tag"
              maxLength={40}
              autoCapitalize="off"
              autoComplete="off"
              onChange={(e) => setTyped(e.target.value)}
              onBlur={() => commit(false)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault()
                  // An empty Enter means "done".
                  commit(typed.trim() !== '')
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setTyped('')
                  setAdding(false)
                } else if (e.key === 'Backspace' && !typed && tags.length) {
                  onChange(tags.slice(0, -1))
                }
              }}
            />
            <datalist id={listId}>
              {suggestions.map((tag) => (
                <option key={tag} value={tag} />
              ))}
            </datalist>
          </>
        ) : (
          <button type="button" className="tag-add" onClick={() => setAdding(true)}>
            <Plus size={12} /> {tags.length ? 'Tag' : 'Add a tag'}
          </button>
        ))}
    </div>
  )
}
