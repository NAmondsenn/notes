import type { JSONContent } from '@tiptap/core'

export interface Notebook {
  id: string
  name: string
  color: string
  /**
   * The folder this one sits in. Not set for a top-level folder, which is a subject.
   * Only subfolders have one, so a subject can't quietly stop being one.
   */
  parentId?: string | null
  createdAt: number
  updatedAt: number
}

/** An AI summary of a note, kept with the note and synced with it. */
export interface NoteSummary {
  text: string
  /** `hashText` of the note's text when the summary was made; a different hash now means it is out of date. */
  textHash: string
  at: number
  /** Pictures the summary looked at, out of `total` in the note. */
  read: number
  total: number
}

/** Everything about a note except its body, so the sidebar can load fast. */
export interface NoteMeta {
  id: string
  notebookId: string
  title: string
  /** How the title is lined up on the page. Left when not set. */
  titleAlign?: TitleAlign
  /** Kept at the top of the sidebar. */
  pinned?: boolean
  /** Labels for finding related notes across notebooks, without the "#". */
  tags?: string[]
  /** Ruling printed on the page, for handwriting. Plain when not set. */
  paper?: Paper
  /** Never printed or exported. Saving it does not change `updatedAt`. */
  summary?: NoteSummary
  /** Plain-text copy of the body, used for search and word counts. */
  text: string
  createdAt: number
  updatedAt: number
  trashedAt: number | null
}

export interface NoteDoc {
  id: string
  /** Editor JSON, or an HTML string for freshly imported documents. */
  content: JSONContent | string
}

export interface Backup {
  /** Kept as 'folio', the app's first name, so that every backup ever made can be restored. */
  app: 'folio'
  version: 1
  exportedAt: number
  notebooks: Notebook[]
  notes: NoteMeta[]
  docs: NoteDoc[]
}

export type TitleAlign = 'left' | 'center' | 'right'
export type Paper = 'lined' | 'grid' | 'dots'

export type SortMode = 'created' | 'edited' | 'title'
export type ThemeMode = 'system' | 'light' | 'dark'
