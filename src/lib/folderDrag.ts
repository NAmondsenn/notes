import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { canMoveFolder } from './folders'
import type { Library } from './library'
import type { Notebook } from './types'
import { NARROW } from './util'

/** What is being carried: a note and the folder it is in, or a subfolder. */
export type Dragged = { kind: 'note'; id: string; from: string } | { kind: 'folder'; id: string }

/** Whether dropping on this folder would change something. A top-level folder is never carried. */
export function dropAllowed(notebooks: Notebook[], dragged: Dragged, targetId: string): boolean {
  if (!notebooks.some((nb) => nb.id === targetId)) return false
  if (dragged.kind === 'note') return targetId !== dragged.from
  const folder = notebooks.find((nb) => nb.id === dragged.id)
  return canMoveFolder(notebooks, dragged.id, targetId) && folder?.parentId !== targetId
}

// A mouse that can hover. On touch screens the menu is the way to move things.
const FINE_POINTER = '(hover: hover) and (pointer: fine)'

function usePointerAndRoom(): boolean {
  const query = () => window.matchMedia(FINE_POINTER).matches && !window.matchMedia(NARROW).matches
  const [ok, setOk] = useState(query)
  useEffect(() => {
    const media = [window.matchMedia(FINE_POINTER), window.matchMedia(NARROW)]
    const onChange = () => setOk(query())
    for (const m of media) m.addEventListener('change', onChange)
    return () => {
      for (const m of media) m.removeEventListener('change', onChange)
    }
  }, [])
  return ok
}

const IN_FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

/**
 * Drag and drop for the sidebar, with HTML5 drag events: note rows and subfolder rows are carried,
 * folder rows take them. Off on touch screens and narrow windows. `moved` gets the folder that
 * received something, so the sidebar can open it.
 */
export function useFolderDrag(lib: Pick<Library, 'notebooks' | 'updateNote' | 'moveNotebook'>, moved: (folderId: string) => void) {
  const enabled = usePointerAndRoom()
  const carried = useRef<Dragged | null>(null)
  const notebooks = useRef(lib.notebooks)
  notebooks.current = lib.notebooks
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropId, setDropId] = useState<string | null>(null)

  const end = useCallback(() => {
    carried.current = null
    setDragging(null)
    setDropId(null)
  }, [])

  const source = (dragged: Dragged) =>
    enabled
      ? {
          draggable: true,
          onDragStart: (event: DragEvent<HTMLElement>) => {
            // Dragging selected text out of a field is not picking up the row.
            if ((event.target as HTMLElement).closest?.(IN_FIELD)) return event.preventDefault()
            event.stopPropagation()
            event.dataTransfer.setData('text/plain', dragged.id)
            event.dataTransfer.effectAllowed = 'move'
            carried.current = dragged
            setDragging(dragged.id)
          },
          onDragEnd: end,
        }
      : {}

  const target = (id: string) => {
    const allowed = () => carried.current != null && dropAllowed(notebooks.current, carried.current, id)
    const over = (event: DragEvent<HTMLElement>) => {
      if (!allowed()) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setDropId(id)
    }
    return enabled
      ? {
          onDragEnter: over,
          onDragOver: over,
          onDragLeave: (event: DragEvent<HTMLElement>) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropId((now) => (now === id ? null : now))
          },
          onDrop: (event: DragEvent<HTMLElement>) => {
            const dragged = carried.current
            if (!dragged || !allowed()) return
            event.preventDefault()
            if (dragged.kind === 'note') lib.updateNote(dragged.id, { notebookId: id })
            else if (!lib.moveNotebook(dragged.id, id)) return end()
            moved(id)
            end()
          },
        }
      : {}
  }

  return {
    enabled,
    /** Id of the note or folder being carried, for styling. */
    dragging,
    /** Id of the folder it would land in. */
    dropId,
    noteSource: (note: { id: string; notebookId: string }) => source({ kind: 'note', id: note.id, from: note.notebookId }),
    folderSource: (folder: Notebook) => source({ kind: 'folder', id: folder.id }),
    folderTarget: (folder: Notebook) => target(folder.id),
  }
}

export type FolderDrag = ReturnType<typeof useFolderDrag>
