import type { ReactNode } from 'react'
import { Bookmark, ChevronRight, ExternalLink, Folder, FolderInput, FolderOpen, FolderPlus, Layers, Pencil, Plus, Trash2 } from 'lucide-react'
import type { FolderDrag } from '../lib/folderDrag'
import type { FolderNode } from '../lib/folders'
import { NOTEBOOK_COLORS } from '../lib/library'
import type { NoteMeta, Notebook } from '../lib/types'
import { cx } from '../lib/util'
import { Dropdown, MenuDivider, MenuItem, MoreButton } from './Popover'

/** From this depth down, folders stop stepping right, so deep nesting can't squeeze titles to nothing. */
const INDENT_LEVELS = 5

export interface FolderContext {
  collapsed: string[]
  /** Live notes by folder, in sort order. */
  notes: Map<string, NoteMeta[]>
  /** Notes in a folder and everything below it, Trash left out. */
  counts: Map<string, number>
  /** Where a top-level folder's flashcards are, or null (see flashcardsHref). */
  flashcards: (folderId: string) => string | null
  /** The subject whose Key facts page is open, if one is. */
  keyFactsId: string | null
  onKeyFacts: (folderId: string) => void
  drag: FolderDrag
  renderNote: (note: NoteMeta) => ReactNode
  onToggle: (id: string) => void
  onNewNote: (folderId: string) => void
  onNewSubfolder: (parent: Notebook) => void
  onRename: (folder: Notebook) => void
  onMove: (folder: Notebook) => void
  onDelete: (folder: Notebook) => void
  onColour: (folder: Notebook, color: string) => void
}

/**
 * A folder and what is in it: a Key facts row and a Flashcards row (top-level folders only, the second when Tidal has a deck), its
 * subfolders, then its notes. Recursive. `depth` is how many folders it is inside in the sidebar.
 */
export function FolderRow({ node, depth, ctx }: { node: FolderNode; depth: number; ctx: FolderContext }) {
  const nb = node.notebook
  const { drag } = ctx
  // Only a top-level folder is a subject, so only it can have a deck, and only a subfolder can move.
  const isTop = !nb.parentId
  const open = !ctx.collapsed.includes(nb.id)
  const notes = ctx.notes.get(nb.id) ?? []
  const flashcards = isTop ? ctx.flashcards(nb.id) : null

  return (
    <section className={cx('nb', isTop ? 'is-top' : 'is-sub', depth > 0 && 'is-nested', depth > INDENT_LEVELS && 'is-capped')}>
      <div
        className={cx('row nb-row', drag.dropId === nb.id && 'is-drop', drag.dragging === nb.id && 'is-dragging')}
        {...(isTop ? {} : drag.folderSource(nb))}
        {...drag.folderTarget(nb)}
      >
        <button type="button" className="row-main" aria-expanded={open} onClick={() => ctx.onToggle(nb.id)}>
          <ChevronRight size={14} className={cx('chev', open && 'is-open')} />
          {/* A subject has its colour dot; a subfolder is drawn as a folder, so the two can't be mistaken. */}
          {isTop ? (
            <span className="dot" style={{ background: nb.color }} />
          ) : open ? (
            <FolderOpen size={15} className="sub-icon" style={{ color: nb.color }} />
          ) : (
            <Folder size={15} className="sub-icon" style={{ color: nb.color }} />
          )}
          <span className="row-title" title={nb.name}>
            {nb.name}
          </span>
          <span className="row-count">{ctx.counts.get(nb.id) ?? 0}</span>
        </button>
        <button type="button" className="row-btn" aria-label={`New note in ${nb.name}`} title="New note" onClick={() => ctx.onNewNote(nb.id)}>
          <Plus size={16} />
        </button>
        <Dropdown align="end" button={({ ref, toggle, open }) => <MoreButton ref={ref} label="Folder options" aria-expanded={open} onClick={toggle} />}>
          {(close) => {
            const run = (fn: () => void) => () => {
              close()
              fn()
            }
            return (
              <>
                <MenuItem icon={<FolderPlus size={16} />} label="New subfolder" onSelect={run(() => ctx.onNewSubfolder(nb))} />
                <MenuItem icon={<Pencil size={16} />} label="Rename" onSelect={run(() => ctx.onRename(nb))} />
                {!isTop && <MenuItem icon={<FolderInput size={16} />} label="Move to folder…" onSelect={run(() => ctx.onMove(nb))} />}
                <div className="swatches is-inline">
                  {NOTEBOOK_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={cx('swatch', nb.color === color && 'is-current')}
                      style={{ background: color }}
                      aria-label={`Colour ${color}`}
                      onClick={() => ctx.onColour(nb, color)}
                    />
                  ))}
                </div>
                <MenuDivider />
                <MenuItem icon={<Trash2 size={16} />} label="Delete folder" danger onSelect={run(() => ctx.onDelete(nb))} />
              </>
            )
          }}
        </Dropdown>
      </div>
      {open && (
        <>
          {isTop && (
            <button
              type="button"
              className={cx('row fc-row', ctx.keyFactsId === nb.id && 'is-current')}
              aria-current={ctx.keyFactsId === nb.id ? 'page' : undefined}
              onClick={() => ctx.onKeyFacts(nb.id)}
            >
              <Bookmark size={14} className="trash-icon" />
              <span className="row-title">Key facts</span>
            </button>
          )}
          {flashcards && (
            <a className="row fc-row" href={flashcards} target="_blank" rel="noreferrer">
              <Layers size={14} className="trash-icon" />
              <span className="row-title">Flashcards</span>
              <ExternalLink size={12} className="trash-icon" />
            </a>
          )}
          {node.children.map((child) => (
            <FolderRow key={child.notebook.id} node={child} depth={depth + 1} ctx={ctx} />
          ))}
          {notes.map((note) => ctx.renderNote(note))}
          {/* The Key facts and Flashcards rows are not notes, so they don't count here. */}
          {!notes.length && !node.children.length && (
            <button type="button" className="nb-empty" onClick={() => ctx.onNewNote(nb.id)}>
              No notes yet. Add one
            </button>
          )}
        </>
      )}
    </section>
  )
}
