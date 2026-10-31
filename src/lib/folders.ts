import type { NoteMeta, Notebook } from './types'

/*
 * Notebooks are folders: one with no parentId is top level (a subject in Tidal), the rest
 * are subfolders. The data comes from several devices, so a parent may be missing or the
 * parents may loop; every walk here stops at a repeat instead of trusting the chain.
 */

export interface FolderNode {
  notebook: Notebook
  children: FolderNode[]
}

export interface FolderTree {
  /** Top-level folders. */
  roots: FolderNode[]
  /**
   * Subfolders whose chain of parents doesn't reach a top-level folder: the parent is gone,
   * or the parents loop (broken at the oldest folder in the loop). They show under Unfiled.
   */
  orphans: FolderNode[]
}

const byCreated = (a: Notebook, b: Notebook) => a.createdAt - b.createdAt

function indexOf(notebooks: Notebook[]): Map<string, Notebook> {
  return new Map(notebooks.map((nb) => [nb.id, nb]))
}

/** Folders by parent id, oldest first. Top-level folders are under null. */
function childrenOf(notebooks: Notebook[]): Map<string | null, Notebook[]> {
  const map = new Map<string | null, Notebook[]>()
  for (const nb of [...notebooks].sort(byCreated)) {
    const key = nb.parentId || null
    const list = map.get(key)
    if (list) list.push(nb)
    else map.set(key, [nb])
  }
  return map
}

export function folderTree(notebooks: Notebook[]): FolderTree {
  const ids = indexOf(notebooks)
  const kids = childrenOf(notebooks)
  const seen = new Set<string>()
  const build = (nb: Notebook): FolderNode => {
    seen.add(nb.id)
    const children: FolderNode[] = []
    for (const child of kids.get(nb.id) ?? []) if (!seen.has(child.id)) children.push(build(child))
    return { notebook: nb, children }
  }

  const roots = (kids.get(null) ?? []).map(build)
  const orphans: FolderNode[] = []
  // Parent named but not there.
  for (const nb of [...notebooks].sort(byCreated)) {
    if (nb.parentId && !ids.has(nb.parentId) && !seen.has(nb.id)) orphans.push(build(nb))
  }
  // What is left sits in a loop, out of reach of every top-level folder.
  for (const nb of [...notebooks].sort(byCreated)) {
    if (!seen.has(nb.id)) orphans.push(build(nb))
  }
  return { roots, orphans }
}

/** From the top of the chain down to the folder itself; ends early at a missing parent or a repeat. */
export function folderPath(notebooks: Notebook[], id: string): Notebook[] {
  const ids = indexOf(notebooks)
  const path: Notebook[] = []
  const seen = new Set<string>()
  for (let nb = ids.get(id); nb && !seen.has(nb.id); nb = nb.parentId ? ids.get(nb.parentId) : undefined) {
    seen.add(nb.id)
    path.unshift(nb)
  }
  return path
}

/** The folder and everything below it; empty for an unknown folder. */
export function subtreeIds(notebooks: Notebook[], id: string): string[] {
  if (!notebooks.some((nb) => nb.id === id)) return []
  const kids = childrenOf(notebooks)
  const found = [id]
  const seen = new Set(found)
  for (let i = 0; i < found.length; i++) {
    for (const child of kids.get(found[i]) ?? []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      found.push(child.id)
    }
  }
  return found
}

/**
 * The top-level folder a folder belongs to, which is its subject. None for an unknown
 * folder, or when the chain ends at a missing parent or loops, as those are Unfiled.
 */
export function topFolderOf(notebooks: Notebook[], id: string): Notebook | undefined {
  const top = folderPath(notebooks, id)[0]
  return top && !top.parentId ? top : undefined
}

/**
 * Only a subfolder moves, and only under a real folder that isn't itself or below it. A
 * top-level folder can't move inside another, and a subfolder can't go to the top, because
 * either would quietly add or remove a subject.
 */
export function canMoveFolder(notebooks: Notebook[], id: string, parentId: string | null): boolean {
  const folder = notebooks.find((nb) => nb.id === id)
  if (!folder || !folder.parentId) return false
  if (!parentId || !notebooks.some((nb) => nb.id === parentId)) return false
  return !subtreeIds(notebooks, id).includes(parentId)
}

/** What the delete confirmation says: deleting a folder takes its subfolders and all their notes with it. */
export function folderDeleteBody(notebooks: Notebook[], notes: NoteMeta[], id: string): string {
  const ids = new Set(subtreeIds(notebooks, id))
  const subfolders = Math.max(0, ids.size - 1)
  const count = notes.filter((n) => ids.has(n.notebookId) && n.trashedAt == null).length
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  if (!count && !subfolders) return 'This folder is empty.'
  const parts: string[] = []
  if (count) {
    parts.push(`Its ${plural(count, 'note', 'notes')}${subfolders ? ', including those in its subfolders,' : ''} will move to the Trash, where you can restore them.`)
  }
  if (subfolders) parts.push(`Its ${plural(subfolders, 'subfolder', 'subfolders')} will be deleted too.`)
  return parts.join(' ')
}
