import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSONContent } from '@tiptap/core'
import { accountKey, openAccountId } from './account'
import { inDemo } from './demoMode'
import { store } from './db'
import { isBlankDoc, isBlankMeta } from './blank'
import { canMoveFolder, subtreeIds } from './folders'
import type { NoteMeta, Notebook } from './types'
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
  /**
   * With `draft`, the note is only on screen until something is written in it: it is stored (and synced) on the
   * first title, text, picture, drawing, tag or pin, and if it is left blank it simply goes.
   */
  createNote(notebookId: string, init?: NewNote, options?: { draft?: boolean }): NoteMeta
  /** True for a new note that has not been written in yet, so is not stored anywhere. */
  isDraft(id: string): boolean
  /**
   * Called when a note is left: a draft goes, and a stored note with nothing in it (no title, text, picture,
   * drawing, tag or pin) is deleted for good, on every device, without passing through the Trash.
   */
  leave(id: string, isOpen?: (id: string) => boolean): Promise<void>
  /**
   * Deletes for good every stored note with nothing in it, the Trash's too, except the open one (`isOpen`, asked again
   * just before each delete) and any touched
   * in the last `minAgeMs` (another device may be about to write in it). Returns how many went.
   */
  sweepBlank(isOpen: (id: string) => boolean, minAgeMs?: number): Promise<number>
  updateNote(id: string, patch: NotePatch): void
  saveContent(id: string, content: JSONContent, text: string): Promise<void>
  /** The note as it is now, which a render may not show yet. */
  getNote(id: string): NoteMeta | undefined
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

/** Each account's database is seeded once; the key says which. */
function seededKey(): string {
  const id = openAccountId()
  return id ? accountKey(SEEDED, id) : SEEDED
}

function alreadySeeded(): boolean {
  // The demo's database is new every page, and a mark kept for it would be one the admin's sign-in could pick up.
  if (inDemo()) return false
  try {
    return localStorage.getItem(seededKey()) != null
  } catch {
    return false
  }
}

function markSeeded() {
  if (inDemo()) return
  try {
    localStorage.setItem(seededKey(), '1')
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
    // New notes not written in yet: on screen only, never stored or synced.
    const drafts = new Set<string>()
    // Saves of a note's body still being written, so a check for blank waits for them.
    const saving = new Map<string, Promise<unknown>>()
    const track = (id: string, p: Promise<unknown>) => {
      const done = p.catch(() => {}).finally(() => {
        if (saving.get(id) === done) saving.delete(id)
      })
      saving.set(id, done)
      return p
    }
    const dropDraft = (id: string) => {
      if (!drafts.delete(id)) return
      commit({ notes: ref.current.notes.filter((n) => n.id !== id) })
    }
    const toTrash = (id: string) => {
      const current = findNote(id)
      if (!current || current.trashedAt != null) return
      const now = Date.now()
      const next = { ...current, trashedAt: now, updatedAt: now }
      setNote(next)
      guard(store.putNote(next))
    }
    /** A stored note with nothing in it, checked against what is stored now. */
    const storedBlank = async (id: string) => {
      await saving.get(id)
      const note = findNote(id)
      if (!note || drafts.has(id) || !isBlankMeta(note)) return false
      const doc = await store.getDoc(id)
      const now = findNote(id)
      // A body that can't be found is not proof of nothing written: keep the note.
      return now != null && doc != null && isBlankMeta(now) && isBlankDoc(doc.content) && !saving.has(id)
    }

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
        // A draft in the folder has nothing to keep: it simply goes, and is never stored.
        for (const n of ref.current.notes) if (gone.has(n.notebookId) && drafts.has(n.id)) dropDraft(n.id)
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

      createNote(notebookId: string, init: NewNote = {}, options: { draft?: boolean } = {}) {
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
        if (options.draft && isBlankMeta(note) && isBlankDoc(init.content)) drafts.add(note.id)
        else guard(store.putNoteWithDoc(note, { id: note.id, content: init.content ?? '' }))
        return note
      },

      isDraft: (id: string) => drafts.has(id),

      async leave(id: string, isOpen = () => false) {
        if (drafts.has(id)) {
          if (!isOpen(id)) dropDraft(id)
          return
        }
        // Gone back to meanwhile: it stays.
        if ((await storedBlank(id)) && !isOpen(id)) self.deleteForever([id])
      },

      async sweepBlank(isOpen: (id: string) => boolean, minAgeMs = 10 * 60_000) {
        const cutoff = Date.now() - minAgeMs
        let count = 0
        for (const { id } of [...ref.current.notes]) {
          const note = findNote(id)
          if (!note || isOpen(id) || note.updatedAt > cutoff || !isBlankMeta(note)) continue
          // Each one is checked and deleted on its own, so one opened or written in meanwhile is never caught up.
          if ((await storedBlank(id)) && !isOpen(id)) {
            self.deleteForever([id])
            count++
          }
        }
        return count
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
        if (drafts.has(id)) {
          // Lined paper or a move is not writing: a draft is stored once it has a title, a tag or a pin.
          if (isBlankMeta(next)) return
          drafts.delete(id)
          guard(track(id, store.putNoteWithDoc(next, { id, content: '' })))
          return
        }
        guard(store.putNote(next))
      },

      async saveContent(id: string, content: JSONContent, text: string) {
        const current = findNote(id)
        if (!current) return
        const next = { ...current, text, updatedAt: Date.now() }
        setNote(next)
        if (drafts.has(id)) {
          if (isBlankDoc(content) && isBlankMeta(next)) return
          drafts.delete(id)
        }
        await track(id, store.putNoteWithDoc(next, { id, content }))
      },

      getNote: findNote,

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
        // A note with nothing in it is not kept in the Trash: it goes for good.
        if (drafts.has(id)) {
          dropDraft(id)
          return
        }
        if (isBlankMeta(current)) {
          void storedBlank(id).then(
            (blank) => (blank ? self.deleteForever([id]) : toTrash(id)),
            () => toTrash(id),
          )
          return
        }
        toTrash(id)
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
        const stored = ids.filter((id) => !drafts.delete(id))
        if (stored.length) guard(store.deleteNotes(stored))
      },

      async reload() {
        // Read again if something was edited while reading, so the edit isn't dropped from view.
        let fresh: State
        let seen: number
        do {
          seen = edits
          fresh = await read()
        } while (seen !== edits)
        // Drafts are not stored, so they are carried over.
        // So are notes whose first save is still being written.
        const kept = ref.current.notes.filter(
          (n) => (drafts.has(n.id) || saving.has(n.id)) && !fresh.notes.some((f) => f.id === n.id),
        )
        commit({ ...fresh, notes: [...fresh.notes, ...kept] }, false)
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
