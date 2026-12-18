import { useEffect, useState } from 'react'
import { GraduationCap } from 'lucide-react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { store } from '../lib/db'
import { topFolderOf } from '../lib/folders'
import type { Library } from '../lib/library'
import { useSyncState } from '../lib/sync'
import { isTemplatesFolder } from '../lib/templates'
import { testMeHref, useTidal } from '../lib/tidal'
import type { NoteMeta } from '../lib/types'
import { MenuItem } from './Popover'

const LABEL = 'Test me on this'

/**
 * Where "Test me on this" goes for this note (or one heading of it), or null when the buttons should not show: Tidal
 * gave no address for Blank or is not answering, the note is one Tidal is not given (in the Trash, in Templates, or in
 * a folder that has no subject), or the server does not have the note yet (a new note not yet written in, or not yet
 * synced). The last is asked of this device's database again after each sync.
 */
export function useTestMe(note: NoteMeta, lib: Pick<Library, 'notebooks' | 'isDraft'>): ((heading?: string) => string) | null {
  const { data, reachable } = useTidal()
  const sync = useSyncState()
  const subject = topFolderOf(lib.notebooks, note.notebookId)
  const eligible =
    testMeHref(data, reachable, note.id) !== null && note.trashedAt == null && !!subject && !isTemplatesFolder(subject) && !lib.isDraft(note.id)
  const [onServer, setOnServer] = useState<{ id: string; yes: boolean } | null>(null)
  useEffect(() => {
    if (!eligible) return
    let live = true
    store
      .onServer('note', note.id)
      .then((yes) => live && setOnServer({ id: note.id, yes }))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [eligible, note.id, sync])
  if (!eligible || onServer?.id !== note.id || !onServer.yes) return null
  return (heading) => testMeHref(data, reachable, note.id, heading) ?? ''
}

/** Headings inside these are part of a bullet or a table row in the copy Tidal is given, not headings of their own. */
const IN_A_LINE = new Set(['bulletList', 'orderedList', 'taskList', 'listItem', 'taskItem', 'table', 'tableRow', 'tableCell', 'tableHeader'])
const MAX_TEXT = 4000

function wordsOf(node: PMNode): string {
  let text = ''
  node.forEach((child) => {
    if (child.isText) text += child.text ?? ''
    else if (child.type.name === 'hardBreak') text += '\n'
    else if (child.type.name === 'mathInline') text += typeof child.attrs.tex === 'string' ? child.attrs.tex : ''
    else text += wordsOf(child)
  })
  return text
}

/**
 * The heading at `pos` as the copy Tidal is given names it (plain words, equations as their formula, spaces closed up,
 * at most 4000 characters), or null when that copy has no such heading: it sits in a list or a table, or has no words.
 */
export function sentHeading(doc: PMNode, heading: PMNode, pos: number): string | null {
  const $pos = doc.resolve(pos)
  for (let depth = 1; depth <= $pos.depth; depth++) if (IN_A_LINE.has($pos.node(depth).type.name)) return null
  let text = wordsOf(heading).replace(/\s+/g, ' ').trim()
  if (text.length > MAX_TEXT) text = text.slice(0, /[\uD800-\uDBFF]/.test(text[MAX_TEXT - 1]) ? MAX_TEXT - 1 : MAX_TEXT)
  return text || null
}

/** "Test me on this" in the Note options menu: the whole note, in a new tab. */
export function TestMeMenuItem({ href, onSelect }: { href: string; onSelect: () => void }) {
  return <MenuItem icon={<GraduationCap size={16} />} label={LABEL} href={href} onSelect={onSelect} />
}

/** The small button beside a heading in the outline: that heading, in a new tab. */
export function TestMeHeading({ href, heading }: { href: string; heading: string }) {
  const label = `${LABEL}: ${heading}`
  return (
    <a className="outline-test" href={href} target="_blank" rel="noopener noreferrer" aria-label={label} title={label}>
      <GraduationCap size={14} />
    </a>
  )
}
