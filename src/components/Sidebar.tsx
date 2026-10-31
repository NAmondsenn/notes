import { useEffect, useMemo, useState, type ComponentProps } from 'react'
import {
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  CloudAlert,
  CloudCheck,
  CloudOff,
  Copy,
  Download,
  Ellipsis,
  FileText,
  FileUp,
  FolderInput,
  FolderPlus,
  Hash,
  Keyboard,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  SquarePen,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { ACCENTS } from '../lib/accent'
import { NOTEBOOK_COLORS, type Library } from '../lib/library'
import { fetchStorage, type StorageInfo, type SyncState } from '../lib/sync'
import { countTags } from '../lib/tags'
import { TEMPLATES, ownTemplates } from '../lib/templates'
import type { NoteMeta, Notebook, SortMode, ThemeMode } from '../lib/types'
import { cx, shortDate } from '../lib/util'
import { ColorPanel } from './ColorPanel'
import { Dropdown, MenuDivider, MenuItem, MenuLabel } from './Popover'

export interface SidebarProps {
  lib: Library
  currentId: string | null
  collapsed: string[]
  sort: SortMode
  theme: ThemeMode
  sync: SyncState
  /** The colour of the app's buttons, selections and highlights. */
  accent: string
  onAccent: (color: string) => void
  onShortcuts: () => void
  onSync: () => void
  onSignOut: () => void
  onToggleNotebook: (id: string) => void
  onSort: (mode: SortMode) => void
  onTheme: (mode: ThemeMode) => void
  onOpen: (id: string) => void
  onNewNote: (notebookId?: string) => void
  /** Start a note from a built-in template (by its id) or from one of the user's own (by the note's id). */
  onNewFromTemplate: (id: string) => void
  /** Open the quick switcher. */
  onJump: () => void
  onNewNotebook: () => void
  onRenameNotebook: (nb: Notebook) => void
  onDeleteNotebook: (nb: Notebook) => void
  onMoveNote: (note: NoteMeta) => void
  onDeleteForever: (note: NoteMeta) => void
  onEmptyTrash: () => void
  onImport: () => void
  onBackup: () => void
  onRestore: () => void
  onClose: () => void
}

const JUMP_KEYS = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘O' : 'Ctrl+O'
const TRASH = '__trash__'
const UNFILED = '__unfiled__'
const PINNED = '__pinned__'
const TAGS = '__tags__'

const SYNC_LABELS: Record<Exclude<SyncState, 'off'>, { label: string; icon: typeof Sun; action?: boolean; spin?: boolean }> = {
  locked: { label: 'Sign in to sync', icon: KeyRound, action: true },
  gate: { label: 'Sign in again to sync', icon: KeyRound, action: true },
  syncing: { label: 'Syncing…', icon: RefreshCw, spin: true },
  synced: { label: 'Synced', icon: CloudCheck },
  offline: { label: 'Offline. Saved on this device', icon: CloudOff },
  error: { label: 'Sync problem. Tap to retry', icon: CloudAlert, action: true },
}

const SORTS: { id: SortMode; label: string }[] = [
  { id: 'created', label: 'Newest first' },
  { id: 'edited', label: 'Last edited' },
  { id: 'title', label: 'Title (A–Z)' },
]

const THEMES: { id: ThemeMode; label: string; icon: typeof Sun }[] = [
  { id: 'system', label: 'Match device', icon: Monitor },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
]

function sortNotes(notes: NoteMeta[], mode: SortMode): NoteMeta[] {
  const sorted = [...notes]
  if (mode === 'title') {
    sorted.sort((a, b) =>
      (a.title || 'Untitled').localeCompare(b.title || 'Untitled', undefined, { numeric: true, sensitivity: 'base' }),
    )
  } else if (mode === 'edited') {
    sorted.sort((a, b) => b.updatedAt - a.updatedAt)
  } else {
    sorted.sort((a, b) => b.createdAt - a.createdAt)
  }
  return sorted
}

function snippet(text: string, query: string): string {
  const flat = text.replace(/\s+/g, ' ')
  const at = flat.toLowerCase().indexOf(query)
  if (at < 0) return flat.slice(0, 80)
  const start = Math.max(0, at - 28)
  return (start > 0 ? '…' : '') + flat.slice(start, start + 90)
}

/** Bytes as a short, friendly size: 4.2 MB, 1.3 GB. */
function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let n = bytes / 1024
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`
}

/** How full the server's notes disk is. Only shown when signed in to a server. */
function StorageRow() {
  const [info, setInfo] = useState<StorageInfo | null>(null)
  useEffect(() => {
    let alive = true
    fetchStorage().then((s) => alive && setInfo(s))
    return () => {
      alive = false
    }
  }, [])
  if (!info || info.total <= 0) return null
  const fraction = Math.min(1, info.used / info.total)
  return (
    <div className="storage" title="Storage is on your server. To add more, resize the container's disk (see the README).">
      <div className="storage-head">
        <span>Storage</span>
        <span className="storage-free">{sizeLabel(info.available)} free</span>
      </div>
      <div className="storage-bar">
        <span className={cx('storage-fill', fraction > 0.9 && 'is-full')} style={{ width: `${Math.max(2, fraction * 100)}%` }} />
      </div>
      <div className="storage-detail">
        {sizeLabel(info.used)} of {sizeLabel(info.total)} used
      </div>
    </div>
  )
}

function MoreButton({ label, ...rest }: { label: string } & ComponentProps<'button'>) {
  return (
    <button type="button" className="row-btn" aria-label={label} title={label} {...rest}>
      <Ellipsis size={16} />
    </button>
  )
}

export function Sidebar(props: SidebarProps) {
  const { lib, currentId, collapsed, sort } = props
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()

  const live = useMemo(() => lib.notes.filter((n) => n.trashedAt == null), [lib.notes])
  const trashed = useMemo(
    () => lib.notes.filter((n) => n.trashedAt != null).sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0)),
    [lib.notes],
  )
  // Notes whose notebook was deleted on another device before they arrived here.
  const unfiled = useMemo(() => {
    const known = new Set(lib.notebooks.map((nb) => nb.id))
    return sortNotes(
      live.filter((n) => !known.has(n.notebookId)),
      sort,
    )
  }, [live, lib.notebooks, sort])
  const byNotebook = useMemo(() => {
    const map = new Map<string, NoteMeta[]>()
    for (const note of live) {
      const list = map.get(note.notebookId)
      if (list) list.push(note)
      else map.set(note.notebookId, [note])
    }
    for (const [id, list] of map) map.set(id, sortNotes(list, sort))
    return map
  }, [live, sort])

  const pinned = useMemo(
    () =>
      sortNotes(
        live.filter((n) => n.pinned),
        sort,
      ),
    [live, sort],
  )
  const tags = useMemo(() => countTags(live), [live])
  const mine = useMemo(() => ownTemplates(lib.notebooks, lib.notes), [lib.notebooks, lib.notes])

  const results = useMemo(() => {
    if (!q) return []
    // "#exam" finds notes by tag; anything else looks in titles, text and tags.
    const tag = q.startsWith('#') ? q.slice(1) : null
    const matches = (n: NoteMeta) =>
      tag != null
        ? (n.tags ?? []).some((t) => t.toLowerCase().startsWith(tag))
        : n.title.toLowerCase().includes(q) ||
          n.text.toLowerCase().includes(q) ||
          (n.tags ?? []).some((t) => t.toLowerCase().includes(q))
    return sortNotes(live.filter(matches), 'edited')
  }, [live, q])

  const notebookOf = (id: string) => lib.notebooks.find((nb) => nb.id === id)

  const noteRow = (note: NoteMeta, detail?: string) => (
    <div key={note.id} className={cx('row note-row', note.id === currentId && 'is-current', detail != null && 'has-detail')}>
      <button type="button" className="row-main" onClick={() => props.onOpen(note.id)}>
        <span className="row-text">
          <span className={cx('row-title', !note.title.trim() && 'is-empty')}>{note.title.trim() || 'Untitled'}</span>
          {detail != null && <span className="row-detail">{detail}</span>}
        </span>
        {note.pinned && note.trashedAt == null && <Pin size={12} className="row-pin" aria-label="Pinned" />}
        {detail == null && <span className="row-date">{shortDate(note.updatedAt)}</span>}
      </button>
      <Dropdown
        align="end"
        button={({ ref, toggle, open }) => (
          <MoreButton ref={ref} label="Note options" aria-expanded={open} onClick={toggle} />
        )}
      >
        {(close) => {
          const run = (fn: () => void) => () => {
            close()
            fn()
          }
          if (note.trashedAt != null) {
            return (
              <>
                <MenuItem icon={<RotateCcw size={16} />} label="Restore" onSelect={run(() => lib.restoreNote(note.id))} />
                <MenuItem
                  icon={<Trash2 size={16} />}
                  label="Delete forever"
                  danger
                  onSelect={run(() => props.onDeleteForever(note))}
                />
              </>
            )
          }
          return (
            <>
              <MenuItem
                icon={note.pinned ? <PinOff size={16} /> : <Pin size={16} />}
                label={note.pinned ? 'Unpin' : 'Pin to the top'}
                onSelect={run(() => lib.updateNote(note.id, { pinned: !note.pinned }))}
              />
              <MenuItem
                icon={<Copy size={16} />}
                label="Duplicate"
                onSelect={run(() => {
                  void lib.duplicateNote(note.id).then((copy) => copy && props.onOpen(copy.id))
                })}
              />
              <MenuItem
                icon={<FolderInput size={16} />}
                label="Move to notebook…"
                onSelect={run(() => props.onMoveNote(note))}
              />
              <MenuItem
                icon={<Trash2 size={16} />}
                label="Move to Trash"
                danger
                onSelect={run(() => lib.trashNote(note.id))}
              />
            </>
          )
        }}
      </Dropdown>
    </div>
  )

  return (
    <aside className="sidebar" aria-label="Notebooks">
      <div className="sb-head">
        <span className="brand">Notes</span>
        <button
          type="button"
          className="icon-btn"
          aria-label="New note"
          title="New note"
          onClick={() => props.onNewNote()}
        >
          <SquarePen size={18} />
        </button>
        <Dropdown
          align="end"
          button={({ ref, toggle, open }) => (
            <button
              ref={ref}
              type="button"
              className="icon-btn is-caret"
              aria-label="New note from a template"
              title="New note from a template"
              aria-expanded={open}
              onClick={toggle}
            >
              <ChevronDown size={15} />
            </button>
          )}
        >
          {(close) => {
            const pick = (id: string) => () => {
              close()
              props.onNewFromTemplate(id)
            }
            return (
              <>
                <MenuItem
                  icon={<SquarePen size={16} />}
                  label="Blank note"
                  onSelect={() => {
                    close()
                    props.onNewNote()
                  }}
                />
                <MenuDivider />
                <MenuLabel>Templates</MenuLabel>
                {TEMPLATES.map((t) => (
                  <MenuItem key={t.id} icon={<FileText size={16} />} label={t.name} hint={t.hint} onSelect={pick(t.id)} />
                ))}
                <MenuDivider />
                <MenuLabel>Your templates</MenuLabel>
                {mine.length ? (
                  mine.map((n) => (
                    <MenuItem
                      key={n.id}
                      icon={<FileText size={16} />}
                      label={n.title.trim() || 'Untitled'}
                      onSelect={pick(n.id)}
                    />
                  ))
                ) : (
                  <p className="menu-note">Open a note’s ••• menu and choose “Save as a template” to add your own.</p>
                )}
              </>
            )
          }}
        </Dropdown>
        <button type="button" className="icon-btn only-narrow" aria-label="Close sidebar" onClick={props.onClose}>
          <X size={18} />
        </button>
      </div>

      <div className="search">
        <Search size={15} className="search-icon" />
        <input
          type="search"
          value={query}
          placeholder="Search all notes"
          aria-label="Search all notes"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Enter opens the best match.
            if (e.key === 'Enter' && results[0]) props.onOpen(results[0].id)
          }}
        />
        {!query && (
          <button type="button" className="search-jump" title="Jump to a note by name" onClick={props.onJump}>
            {JUMP_KEYS}
          </button>
        )}
      </div>

      <div className="sb-list">
        {q ? (
          results.length ? (
            results.map((note) =>
              noteRow(
                note,
                q.startsWith('#')
                  ? `${notebookOf(note.notebookId)?.name ?? 'Unfiled'} · ${(note.tags ?? []).map((t) => `#${t}`).join(' ')}`
                  : `${notebookOf(note.notebookId)?.name ?? 'Unfiled'} · ${snippet(note.text, q)}`,
              ),
            )
          ) : (
            <p className="sb-empty">No notes match “{query.trim()}”.</p>
          )
        ) : (
          <>
            {pinned.length > 0 && (
              <section className="nb">
                <div className="row nb-row">
                  <button
                    type="button"
                    className="row-main"
                    aria-expanded={!collapsed.includes(PINNED)}
                    onClick={() => props.onToggleNotebook(PINNED)}
                  >
                    <ChevronRight size={14} className={cx('chev', !collapsed.includes(PINNED) && 'is-open')} />
                    <Pin size={14} className="trash-icon" />
                    <span className="row-title">Pinned</span>
                    <span className="row-count">{pinned.length}</span>
                  </button>
                </div>
                {!collapsed.includes(PINNED) && pinned.map((note) => noteRow(note))}
              </section>
            )}

            {lib.notebooks.map((nb) => {
              const notes = byNotebook.get(nb.id) ?? []
              const open = !collapsed.includes(nb.id)
              return (
                <section key={nb.id} className="nb">
                  <div className="row nb-row">
                    <button
                      type="button"
                      className="row-main"
                      aria-expanded={open}
                      onClick={() => props.onToggleNotebook(nb.id)}
                    >
                      <ChevronRight size={14} className={cx('chev', open && 'is-open')} />
                      <span className="dot" style={{ background: nb.color }} />
                      <span className="row-title">{nb.name}</span>
                      <span className="row-count">{notes.length}</span>
                    </button>
                    <button
                      type="button"
                      className="row-btn"
                      aria-label={`New note in ${nb.name}`}
                      title="New note"
                      onClick={() => props.onNewNote(nb.id)}
                    >
                      <Plus size={16} />
                    </button>
                    <Dropdown
                      align="end"
                      button={({ ref, toggle, open }) => (
                        <MoreButton ref={ref} label="Notebook options" aria-expanded={open} onClick={toggle} />
                      )}
                    >
                      {(close) => (
                        <>
                          <MenuItem
                            icon={<Pencil size={16} />}
                            label="Rename"
                            onSelect={() => {
                              close()
                              props.onRenameNotebook(nb)
                            }}
                          />
                          <div className="swatches is-inline">
                            {NOTEBOOK_COLORS.map((color) => (
                              <button
                                key={color}
                                type="button"
                                className={cx('swatch', nb.color === color && 'is-current')}
                                style={{ background: color }}
                                aria-label={`Colour ${color}`}
                                onClick={() => lib.updateNotebook(nb.id, { color })}
                              />
                            ))}
                          </div>
                          <MenuDivider />
                          <MenuItem
                            icon={<Trash2 size={16} />}
                            label="Delete notebook"
                            danger
                            onSelect={() => {
                              close()
                              props.onDeleteNotebook(nb)
                            }}
                          />
                        </>
                      )}
                    </Dropdown>
                  </div>
                  {open &&
                    (notes.length ? (
                      notes.map((note) => noteRow(note))
                    ) : (
                      <button type="button" className="nb-empty" onClick={() => props.onNewNote(nb.id)}>
                        No notes yet. Add one
                      </button>
                    ))}
                </section>
              )
            })}

            {unfiled.length > 0 && (
              <section className="nb">
                <div className="row nb-row">
                  <button
                    type="button"
                    className="row-main"
                    aria-expanded={!collapsed.includes(UNFILED)}
                    onClick={() => props.onToggleNotebook(UNFILED)}
                  >
                    <ChevronRight size={14} className={cx('chev', !collapsed.includes(UNFILED) && 'is-open')} />
                    <span className="dot" />
                    <span className="row-title">Unfiled</span>
                    <span className="row-count">{unfiled.length}</span>
                  </button>
                </div>
                {!collapsed.includes(UNFILED) && unfiled.map((note) => noteRow(note))}
              </section>
            )}

            <button type="button" className="add-notebook" onClick={props.onNewNotebook}>
              <FolderPlus size={16} /> New notebook
            </button>

            {tags.length > 0 && (
              <section className="nb">
                <div className="row nb-row">
                  <button
                    type="button"
                    className="row-main"
                    aria-expanded={!collapsed.includes(TAGS)}
                    onClick={() => props.onToggleNotebook(TAGS)}
                  >
                    <ChevronRight size={14} className={cx('chev', !collapsed.includes(TAGS) && 'is-open')} />
                    <Hash size={14} className="trash-icon" />
                    <span className="row-title">Tags</span>
                    <span className="row-count">{tags.length}</span>
                  </button>
                </div>
                {!collapsed.includes(TAGS) && (
                  <div className="tag-cloud">
                    {tags.map(({ tag, count }) => (
                      <button
                        key={tag}
                        type="button"
                        className="tag-chip"
                        title={`${count} ${count === 1 ? 'note' : 'notes'}`}
                        onClick={() => setQuery(`#${tag}`)}
                      >
                        #{tag}
                        <span className="tag-count">{count}</span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}

            {trashed.length > 0 && (
              <section className="nb is-trash">
                <div className="row nb-row">
                  <button
                    type="button"
                    className="row-main"
                    aria-expanded={!collapsed.includes(TRASH)}
                    onClick={() => props.onToggleNotebook(TRASH)}
                  >
                    <ChevronRight size={14} className={cx('chev', !collapsed.includes(TRASH) && 'is-open')} />
                    <Trash2 size={14} className="trash-icon" />
                    <span className="row-title">Trash</span>
                    <span className="row-count">{trashed.length}</span>
                  </button>
                  <Dropdown
                    align="end"
                    button={({ ref, toggle, open }) => (
                      <MoreButton ref={ref} label="Trash options" aria-expanded={open} onClick={toggle} />
                    )}
                  >
                    {(close) => (
                      <MenuItem
                        icon={<Trash2 size={16} />}
                        label="Empty Trash"
                        danger
                        onSelect={() => {
                          close()
                          props.onEmptyTrash()
                        }}
                      />
                    )}
                  </Dropdown>
                </div>
                {!collapsed.includes(TRASH) && trashed.map((note) => noteRow(note))}
              </section>
            )}
          </>
        )}
      </div>

      <div className="sb-foot">
        {props.sync !== 'off' &&
          (() => {
            const info = SYNC_LABELS[props.sync]
            return (
              <button type="button" className={cx('sync-btn', info.action && 'needs-action')} onClick={props.onSync}>
                <info.icon size={16} className={info.spin ? 'spin' : undefined} />
                <span aria-live="polite">{info.label}</span>
              </button>
            )
          })()}
        <Dropdown
          className="color-pop"
          button={({ ref, toggle, open }) => (
            <button ref={ref} type="button" className="foot-btn" aria-expanded={open} onClick={toggle}>
              <Settings size={16} /> Settings
            </button>
          )}
        >
          {(close) => {
            const run = (fn: () => void) => () => {
              close()
              fn()
            }
            return (
              <>
                <MenuItem icon={<FileUp size={16} />} label="Open a Word or PDF file…" onSelect={run(props.onImport)} />
                <MenuDivider />
                <MenuItem icon={<Download size={16} />} label="Back up all notes" onSelect={run(props.onBackup)} />
                <MenuItem icon={<Upload size={16} />} label="Restore from a backup…" onSelect={run(props.onRestore)} />
                {props.sync !== 'off' && props.sync !== 'locked' && <StorageRow />}
                <MenuDivider />
                <MenuLabel>
                  <ArrowUpDown size={13} /> Sort notes
                </MenuLabel>
                {SORTS.map((s) => (
                  <MenuItem key={s.id} label={s.label} checked={sort === s.id} onSelect={() => props.onSort(s.id)} />
                ))}
                <MenuDivider />
                <MenuLabel>Appearance</MenuLabel>
                {THEMES.map((t) => (
                  <MenuItem
                    key={t.id}
                    icon={<t.icon size={16} />}
                    label={t.label}
                    checked={props.theme === t.id}
                    onSelect={() => props.onTheme(t.id)}
                  />
                ))}
                <MenuLabel>Accent colour</MenuLabel>
                <ColorPanel
                  presets={ACCENTS}
                  columns={9}
                  value={props.accent}
                  recentKey="folio.colors.accent"
                  onPick={(color) => color && props.onAccent(color)}
                />
                <MenuDivider />
                <MenuItem
                  icon={<Keyboard size={16} />}
                  label="Keyboard shortcuts"
                  onSelect={run(props.onShortcuts)}
                />
                {props.sync !== 'off' && props.sync !== 'locked' && (
                  <>
                    <MenuDivider />
                    <MenuItem
                      icon={<LogOut size={16} />}
                      label="Stop syncing on this device"
                      onSelect={run(props.onSignOut)}
                    />
                  </>
                )}
              </>
            )
          }}
        </Dropdown>
      </div>
    </aside>
  )
}
