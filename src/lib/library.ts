import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSONContent } from '@tiptap/core'
import { store } from './db'
import { canMoveFolder, subtreeIds } from './folders'
import type { NoteMeta, NoteSummary, Notebook } from './types'
import { htmlToText, uid } from './util'
import { WELCOME_HTML, WELCOME_TITLE } from './welcome'

export const NOTEBOOK_COLORS = [
  '#2f5bd7',
  '#1f8f6b',
  '#d9730d',
  '#c93a30',
  '#7c4ddb',
  '#cf3f8f',
  '#0e8aa8',
  '#6b6a65',
]

interface State {
  ready: boolean
  notebooks: Notebook[]
  notes: NoteMeta[]
}

export interface NewNote {
  title?: string
  content?: JSONContent | string
  text?: string
  paper?: NoteMeta['paper']
}

/** What can be changed about a note apart from its text. */
export type NotePatch = Partial<Pick<NoteMeta, 'title' | 'titleAlign' | 'notebookId' | 'pinned' | 'tags' | 'paper'>>

export interface Library extends State {
  /** With a parent it is a subfolder, which is never a subject. */
  createNotebook(name: string, parentId?: string): Notebook
  updateNotebook(id: string, patch: Partial<Pick<Notebook, 'name' | 'color'>>): void
  /** Moves a subfolder under another folder. False, and nothing changes, if `canMoveFolder` says no. */
  moveNotebook(id: string, parentId: string): boolean
  /** Removes the folder and its subfolders, and moves every note in them to the Trash. */
  deleteNotebook(id: string): void
  createNote(notebookId: string, init?: NewNote): NoteMeta
  updateNote(id: string, patch: NotePatch): void
  saveContent(id: string, content: JSONContent, text: string): Promise<void>
  /** The note as it is now, which a render may not show yet. */
  getNote(id: string): NoteMeta | undefined
  /** Keeps or (with null) removes a note's summary. It is not an edit, so `updatedAt` stays. */
  setSummary(id: string, summary: NoteSummary | null): void
  duplicateNote(id: string): Promise<NoteMeta | null>
  trashNote(id: string): void
  restoreNote(id: string): void
  deleteForever(ids: string[]): void
  reload(): Promise<void>
}

function makeNotebook(name: string, index: number): Notebook {
  const now = Date.now()
  return {
    id: uid(),
    name,
    color: NOTEBOOK_COLORS[index % NOTEBOOK_COLORS.length],
    createdAt: now,
    updatedAt: now,
  }
}

async function read(): Promise<State> {
  const { notebooks, notes } = await store.loadAll()
  notebooks.sort((a, b) => a.createdAt - b.createdAt)
  return { ready: true, notebooks, notes }
}

let boot: Promise<State> | null = null

// The starter notebook and note have the same ids on every device, so that
// with sync they are one note everywhere instead of one per device.
const WELCOME_NOTEBOOK_ID = 'welcome-notebook'
const WELCOME_NOTE_ID = 'welcome-note'
const SEEDED = 'folio.seeded'

function alreadySeeded(): boolean {
  try {
    return localStorage.getItem(SEEDED) != null
  } catch {
    return false
  }
}

function markSeeded() {
  try {
    localStorage.setItem(SEEDED, '1')
  } catch {
    // Without storage the welcome note may simply come back on an empty device.
  }
}

/** First load, shared so React's double-mount in development can't seed twice. */
function loadOnce(): Promise<State> {
  return (boot ??= (async () => {
    const state = await read()
    if (state.notebooks.length || state.notes.length || alreadySeeded()) {
      markSeeded()
      return state
    }
    const nb = { ...makeNotebook('Getting started', 0), id: WELCOME_NOTEBOOK_ID }
    const note: NoteMeta = {
      id: WELCOME_NOTE_ID,
      notebookId: nb.id,
      title: WELCOME_TITLE,
      text: htmlToText(WELCOME_HTML),
      createdAt: nb.createdAt,
      updatedAt: nb.createdAt,
      trashedAt: null,
    }
    await store.seed(nb, note, { id: note.id, content: WELCOME_HTML })
    markSeeded()
    return { ready: true, notebooks: [nb], notes: [note] }
  })())
}

export function useLibrary(onError: (message: string) => void): Library {
  const [state, setState] = useState<State>({ ready: false, notebooks: [], notes: [] })
  const ref = useRef(state)
  const errorRef = useRef(onError)
  errorRef.current = onError

  const api = useMemo(() => {
    // Counts changes made here, so a reload can tell if it raced with one.
    let edits = 0
    const commit = (patch: Partial<State>, local = true) => {
      if (local) edits++
      ref.current = { ...ref.current, ...patch }
      setState(ref.current)
    }
    const guard = (p: Promise<unknown>, undo?: () => void) => {
      p.catch((err) => {
        console.error(err)
        undo?.()
        errorRef.current('Could not save. Your device may be out of storage.')
      })
    }
    const setNote = (next: NoteMeta) => {
      commit({ notes: ref.current.notes.map((n) => (n.id === next.id ? next : n)) })
    }
    const findNote = (id: string) => ref.current.notes.find((n) => n.id === id)

    const self: Omit<Library, keyof State> = {
      createNotebook(name: string, parentId?: string) {
        const nb = makeNotebook(name, ref.current.notebooks.length)
        // A parent deleted on another device meanwhile leaves this one Unfiled, not a new subject.
        if (parentId) nb.parentId = parentId
        commit({ notebooks: [...ref.current.notebooks, nb] })
        guard(store.putNotebook(nb))
        return nb
      },

      updateNotebook(id: string, patch: Partial<Pick<Notebook, 'name' | 'color'>>) {
        const current = ref.current.notebooks.find((n) => n.id === id)
        if (!current) return
        // Only these two: moving goes through moveNotebook, which checks the rules.
        const next = { ...current, updatedAt: Date.now() }
        if (patch.name !== undefined) next.name = patch.name
        if (patch.color !== undefined) next.color = patch.color
        commit({ notebooks: ref.current.notebooks.map((n) => (n.id === id ? next : n)) })
        guard(store.putNotebook(next))
      },

      moveNotebook(id: string, parentId: string) {
        if (!canMoveFolder(ref.current.notebooks, id, parentId)) return false
        const current = ref.current.notebooks.find((n) => n.id === id)
        if (!current) return false
        if (current.parentId === parentId) return true
        const next = { ...current, parentId, updatedAt: Date.now() }
        commit({ notebooks: ref.current.notebooks.map((n) => (n.id === id ? next : n)) })
        guard(store.putNotebook(next))
        return true
      },

      deleteNotebook(id: string) {
        const now = Date.now()
        const gone = new Set(subtreeIds(ref.current.notebooks, id))
        if (!gone.size) return
        const moved: NoteMeta[] = []
        const notes = ref.current.notes.map((n) => {
          if (!gone.has(n.notebookId) || n.trashedAt != null) return n
          const next = { ...n, trashedAt: now, updatedAt: now }
          moved.push(next)
          return next
        })
        const removed = ref.current.notebooks.filter((n) => gone.has(n.id))
        const before = new Map(ref.current.notes.map((n) => [n.id, n]))
        commit({ notes, notebooks: ref.current.notebooks.filter((n) => !gone.has(n.id)) })
        // Stored in one go; if that fails nothing was stored, so bring everything back on screen.
        guard(store.deleteFolders(moved, [...gone]), () => {
          const sent = new Set(moved.map((n) => n.id))
          commit({
            notebooks: [...ref.current.notebooks, ...removed].sort((a, b) => a.createdAt - b.createdAt),
            // Only notes still as this call left them; one edited since keeps its newer state.
            notes: ref.current.notes.map((n) => {
              const was = before.get(n.id)
              return was && sent.has(n.id) && n.trashedAt === now && n.updatedAt === now ? was : n
            }),
          })
        })
      },

      createNote(notebookId: string, init: NewNote = {}) {
        const now = Date.now()
        const note: NoteMeta = {
          id: uid(),
          notebookId,
          title: init.title ?? '',
          text: init.text ?? '',
          createdAt: now,
          updatedAt: now,
          trashedAt: null,
        }
        if (init.paper) note.paper = init.paper
        commit({ notes: [...ref.current.notes, note] })
        guard(store.putNoteWithDoc(note, { id: note.id, content: init.content ?? '' }))
        return note
      },

      updateNote(id: string, patch: NotePatch) {
        const current = findNote(id)
        if (!current) return
        const next = { ...current, ...patch, updatedAt: Date.now() }
        // Leave nothing behind for a setting that has been switched off again.
        if (!next.pinned) delete next.pinned
        if (!next.tags?.length) delete next.tags
        if (!next.paper) delete next.paper
        setNote(next)
        guard(store.putNote(next))
      },

      async saveContent(id: string, content: JSONContent, text: string) {
        const current = findNote(id)
        if (!current) return
        const next = { ...current, text, updatedAt: Date.now() }
        setNote(next)
        await store.putNoteWithDoc(next, { id, content })
      },

      getNote: findNote,

      setSummary(id: string, summary: NoteSummary | null) {
        const current = findNote(id)
        if (!current) return
        const next = { ...current }
        if (summary) next.summary = summary
        else delete next.summary
        setNote(next)
        guard(store.putNote(next))
      },

      async duplicateNote(id: string) {
        const current = findNote(id)
        if (!current) return null
        const doc = await store.getDoc(id)
        return self.createNote(current.notebookId, {
          title: current.title ? `${current.title} (copy)` : '',
          text: current.text,
          content: doc?.content ?? '',
          paper: current.paper,
        })
      },

      trashNote(id: string) {
        const current = findNote(id)
        if (!current) return
        const now = Date.now()
        const next = { ...current, trashedAt: now, updatedAt: now }
        setNote(next)
        guard(store.putNote(next))
      },

      restoreNote(id: string) {
        const current = findNote(id)
        if (!current) return
        // If its folder was deleted since, the note keeps the id and shows under Unfiled.
        const next = { ...current, trashedAt: null, updatedAt: Date.now() }
        setNote(next)
        guard(store.putNote(next))
      },

      deleteForever(ids: string[]) {
        const gone = new Set(ids)
        commit({ notes: ref.current.notes.filter((n) => !gone.has(n.id)) })
        guard(store.deleteNotes(ids))
      },

      async reload() {
        // Read again if something was edited while reading, so the edit isn't dropped from view.
        let fresh: State
        let seen: number
        do {
          seen = edits
          fresh = await read()
        } while (seen !== edits)
        commit(fresh, false)
      },
    }
    return self
  }, [])

  useEffect(() => {
    let alive = true
    loadOnce().then(
      (loaded) => {
        if (!alive) return
        ref.current = loaded
        setState(loaded)
      },
      (err) => {
        console.error(err)
        errorRef.current('Could not open your notes. Storage may be blocked in this browser.')
      },
    )
    return () => {
      alive = false
    }
  }, [])

  return useMemo(() => ({ ...state, ...api }), [state, api])
}
