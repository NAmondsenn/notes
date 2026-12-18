import type { JSONContent } from '@tiptap/core'
import type { NoteMeta } from './types'

/** Blocks that count as nothing written when they hold no text. */
const EMPTY_KINDS = new Set(['doc', 'paragraph', 'heading', 'text', 'hardBreak'])

/**
 * True when a note's body holds nothing: no text, no pictures, no drawings, no tables or
 * anything else but empty paragraphs.
 */
export function isBlankDoc(content: JSONContent | string | null | undefined): boolean {
  if (content == null || content === '') return true
  if (typeof content === 'string') {
    if (/<(img|svg|table|hr|iframe|video|audio|embed|object|canvas|math)\b/i.test(content)) return false
    return content.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim() === ''
  }
  const walk = (node: JSONContent): boolean => {
    if (node.type && !EMPTY_KINDS.has(node.type)) return false
    if (node.type === 'text' && (node.text ?? '').trim() !== '') return false
    return (node.content ?? []).every(walk)
  }
  const overlay = content.attrs?.overlay as unknown
  if (Array.isArray(overlay) && overlay.length) return false
  return walk(content)
}

/** True when nothing about a note but its body says it was worked on: no title, text, tags or pin. */
export function isBlankMeta(note: Pick<NoteMeta, 'title' | 'text' | 'tags' | 'pinned'>): boolean {
  return !note.title.trim() && !note.text.trim() && !note.tags?.length && !note.pinned
}
