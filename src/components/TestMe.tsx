import { GraduationCap } from 'lucide-react'
import { topFolderOf } from '../lib/folders'
import { isTemplatesFolder } from '../lib/templates'
import { testMeHref, useTidal } from '../lib/tidal'
import type { NoteMeta, Notebook } from '../lib/types'
import { MenuItem } from './Popover'

const LABEL = 'Test me on this'

/**
 * Where "Test me on this" goes for this note (or one heading of it), or null when the buttons should not show: Tidal
 * gave no address for Blank or is not answering, or the note is one Tidal is not given (in the Trash, in Templates, or
 * in a folder that has no subject).
 */
export function useTestMe(note: NoteMeta, notebooks: Notebook[]): ((heading?: string) => string) | null {
  const { data, reachable } = useTidal()
  if (!testMeHref(data, reachable, note.id) || note.trashedAt != null) return null
  const subject = topFolderOf(notebooks, note.notebookId)
  if (!subject || isTemplatesFolder(subject)) return null
  return (heading) => testMeHref(data, reachable, note.id, heading) ?? ''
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
