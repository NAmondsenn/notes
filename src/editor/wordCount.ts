import type { Node as PMNode } from '@tiptap/pm/model'
import type { Selection } from '@tiptap/pm/state'
import { countWords } from '../lib/util'
import { isMath } from './math'

// Equations count as their formula, so they can be searched for.
const leafText = (leaf: PMNode) => (isMath(leaf.type.name) ? String(leaf.attrs.tex) : ' ')

export function plainText(doc: PMNode): string {
  return doc.textBetween(0, doc.content.size, '\n', leafText)
}

/** Words in the highlighted text, or null when no words are highlighted. Each picked table cell counts once. */
export function selectedWords(doc: PMNode, selection: Selection): number | null {
  if (selection.empty) return null
  let words = 0
  for (const { $from, $to } of selection.ranges) words += countWords(doc.textBetween($from.pos, $to.pos, '\n', leafText))
  return words || null
}
