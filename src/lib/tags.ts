import type { NoteMeta } from './types'

/** Every tag in use with how many notes carry it, most used first. */
export function countTags(notes: NoteMeta[]): { tag: string; count: number }[] {
  const counts = new Map<string, { tag: string; count: number }>()
  for (const note of notes) {
    for (const tag of note.tags ?? []) {
      const key = tag.toLowerCase()
      const entry = counts.get(key)
      if (entry) entry.count++
      else counts.set(key, { tag, count: 1 })
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}

/** Tidy what was typed into a tag: no "#", no commas, single spaces, a sensible length. */
export function cleanTag(raw: string): string {
  return raw
    .replace(/[#,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32)
}

/** Add a tag unless the note already has it (ignoring capitals). */
export function withTag(tags: string[], raw: string): string[] {
  const tag = cleanTag(raw)
  if (!tag || tags.some((t) => t.toLowerCase() === tag.toLowerCase())) return tags
  return [...tags, tag]
}
