import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FileUp, PanelLeft, SquarePen } from 'lucide-react'
import { Dialog, type DialogRequest } from './components/Dialog'
import { DemoContext, DemoTopButton } from './components/DemoSignIn'
import { KeyFactsView } from './components/KeyFactsView'
import { Shortcuts } from './components/Shortcuts'
import { Sidebar } from './components/Sidebar'
import { Switcher } from './components/Switcher'
import { TidalPill } from './components/TidalPill'
import { NoteView } from './editor/NoteView'
import { signedOutElsewhere, signOutHere, watchSignOuts, type Account, type FrontBoot } from './lib/account'
import { applyAccent, DEFAULT_ACCENT } from './lib/accent'
import { readBackup, store } from './lib/db'
import { useLibrary, type NewNote } from './lib/library'
import { useSummaryCleanup } from './lib/summary'
import { onRemoteUpdate, onSignedOut, onSyncNotice, startSync, syncNow, useSyncState } from './lib/sync'
import { canMoveFolder, folderChoices, folderDeleteBody, folderPath, topFolderOf } from './lib/folders'
import { TEMPLATES, TEMPLATES_NOTEBOOK, fromTemplate, templatesNotebook } from './lib/templates'
import type { NoteMeta, Notebook, SortMode, ThemeMode } from './lib/types'
import { cx, isNarrow, pickFiles, saveFile, useEvent, useLatest, useLocalState, useNarrow } from './lib/util'

const TAB_KEY = 'notes.tab-open'

/**
 * True the first time Notes loads in a tab, false when the same tab is reloaded (sessionStorage lasts as long as the
 * tab), null when that can't be told. Read once per page.
 */
let tabFresh: boolean | null | undefined
function freshTab(): boolean | null {
  if (tabFresh !== undefined) return tabFresh
  try {
    tabFresh = sessionStorage.getItem(TAB_KEY) == null
    sessionStorage.setItem(TAB_KEY, '1')
  } catch {
    tabFresh = null
  }
  return tabFresh
}

const TAB_NOTE = 'notes.tab-current'

/**
 * The note this tab had open before it was reloaded, kept for the tab alone so a reload comes back to it. Read once,
 * before this page writes its own.
 */
let tabNoteAtStart: string | null | undefined
function tabNote(): string | null {
  if (tabNoteAtStart === undefined) {
    try {
      tabNoteAtStart = sessionStorage.getItem(TAB_NOTE)
    } catch {
      tabNoteAtStart = null
    }
  }
  return tabNoteAtStart
}

function rememberTabNote(id: string) {
  tabNote()
  try {
    sessionStorage.setItem(TAB_NOTE, id)
  } catch {
    // Without it a reload starts on a new note.
  }
}

interface Toast {
  id: number
  text: string
}

function applyTheme(theme: ThemeMode) {
  const root = document.documentElement
  if (theme === 'system') delete root.dataset.theme
  else root.dataset.theme = theme
  // Match the browser or phone status bar to the app's top bar.
  const bar = getComputedStyle(root).getPropertyValue('--bar').trim()
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bar || '#ffffff')
}

/**
 * Either a signed-in account's app, or the signed-out demo (the same app on a throwaway database, with no server calls
 * and the Tidal sign-in section where the account row is).
 */
export type AppProps =
  | { account: Account; tidalUrl: string | null; demo?: undefined }
  | { demo: FrontBoot; account?: undefined; tidalUrl?: undefined }

export default function App({ account, tidalUrl, demo }: AppProps) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const toastId = useRef(0)
  const notify = useCallback((text: string) => {
    const id = ++toastId.current
    setToasts((list) => [...list.filter((t) => t.text !== text), { id, text }])
    window.setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), 3500)
  }, [])

  const lib = useLibrary(notify)
  // A deleted note's kept summary goes too, whether it was deleted here or on another device.
  useSummaryCleanup(lib.ready, lib.notes)
  const [currentId, setCurrentId] = useLocalState<string | null>('folio.current', null)
  const [collapsed, setCollapsed] = useLocalState<string[]>('folio.collapsed', ['__trash__'])
  const [sort, setSort] = useLocalState<SortMode>('folio.sort', 'created')
  const [theme, setTheme] = useLocalState<ThemeMode>('folio.theme', 'system')
  const [accent, setAccent] = useLocalState('folio.accent', DEFAULT_ACCENT)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(() => !isNarrow())
  const narrow = useNarrow()
  const [dialog, setDialog] = useState<DialogRequest | null>(null)
  const [focusTitleFor, setFocusTitleFor] = useState<string | null>(null)
  // Where Tidal's button goes: a place in the top bar of whatever is open.
  const [tidalSlot, setTidalSlot] = useState<HTMLElement | null>(null)
  // The subject whose Key facts page is showing in place of a note, and a fact to show once its note opens.
  const [keyFactsFor, setKeyFactsFor] = useState<string | null>(null)
  const [revealFact, setRevealFact] = useState<{ noteId: string; index: number } | null>(null)
  // Bumped when the open note has been replaced in storage (a restore, or a
  // change from another device), so that it is loaded again.
  const [epoch, setEpoch] = useState(0)
  const sync = useSyncState()

  const current = lib.notes.find((n) => n.id === currentId) ?? null
  const keyFactsFolder = keyFactsFor ? lib.notebooks.find((nb) => nb.id === keyFactsFor && !nb.parentId) : undefined
  const currentNotebook = current ? lib.notebooks.find((nb) => nb.id === current.notebookId) : undefined
  // The subject of the open note is its top-level folder; a note in an orphan folder or Unfiled has none.
  const currentSubject = current && current.trashedAt == null ? topFolderOf(lib.notebooks, current.notebookId) : undefined

  useEffect(() => {
    applyTheme(theme)
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => applyTheme(theme)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [theme])

  // Sync starts once the notes are loaded. Changes from other devices refresh
  // the lists, and reopen the current note if it was one of them.
  const currentIdRef = useLatest(currentId)
  useEffect(() => {
    if (!lib.ready) return
    const stopListening = onRemoteUpdate(({ ids, conflicts }) => {
      void lib.reload()
      if (currentIdRef.current && ids.includes(currentIdRef.current)) setEpoch((n) => n + 1)
      if (conflicts) {
        notify('A note was changed on two devices. The version from this device was kept as a copy.')
      }
    })
    // The demo has no server and no account: nothing to sync.
    if (!account) return stopListening
    const stopSync = startSync(account)
    return () => {
      stopListening()
      stopSync()
    }
  }, [lib.ready, lib.reload, currentIdRef, notify, account])

  // The server ended this session (or another account signed in here): keep any unsent changes, then show the front page,
  // which says so.
  useEffect(
    () =>
      account
        ? onSignedOut(() => {
            void signedOutElsewhere(account).finally(() => window.location.assign('./'))
          })
        : undefined,
    [account],
  )
  useEffect(() => onSyncNotice(notify), [notify])
  // Another tab signing this account out asks this one to let go of its database first.
  useEffect(() => (account ? watchSignOuts(account.id) : undefined), [account])

  // Signing out asks through the usual dialog; closing it any other way counts as no.
  const answer = useRef<((yes: boolean) => void) | null>(null)
  const asked = useRef<DialogRequest | null>(null)
  const ask = useCallback(
    (question: string) =>
      new Promise<boolean>((resolve) => {
        answer.current = resolve
        const request: DialogRequest = {
          kind: 'confirm',
          title: 'Sign out?',
          body: question,
          confirm: 'Sign out',
          danger: true,
          onConfirm: () => {
            answer.current = null
            resolve(true)
          },
        }
        asked.current = request
        setDialog(request)
      }),
    [],
  )
  // Another dialog taking its place counts as no too, so signing out can be tried again.
  useEffect(() => {
    if (answer.current && dialog !== asked.current) {
      answer.current(false)
      answer.current = null
    }
  }, [dialog])
  const closeDialog = useEvent(() => {
    answer.current?.(false)
    answer.current = null
    setDialog(null)
  })
  const signingOut = useRef(false)
  const signOut = useEvent(async () => {
    if (signingOut.current || !account) return
    signingOut.current = true
    try {
      await signOutHere(account, ask)
    } catch (err) {
      console.error(err)
      notify("Couldn't sign out. Check your connection and try again.")
    } finally {
      signingOut.current = false
    }
  })

  const onSyncClick = useEvent(() => {
    // Signed out: the page starts over, which shows the sign-in card.
    if (sync === 'locked') window.location.reload()
    else void syncNow()
  })

  useEffect(() => {
    applyAccent(accent)
  }, [accent])

  // Crossing between phone and desktop widths: show the sidebar when there is room for it.
  const wasNarrow = useRef(narrow)
  useEffect(() => {
    if (wasNarrow.current === narrow) return
    wasNarrow.current = narrow
    setSidebarOpen(!narrow)
  }, [narrow])


  const openNote = useEvent((id: string) => {
    setKeyFactsFor(null)
    setCurrentId(id)
    setFocusTitleFor(null)
    if (isNarrow()) setSidebarOpen(false)
  })

  const openKeyFacts = useEvent((folderId: string) => {
    setKeyFactsFor(folderId)
    if (isNarrow()) setSidebarOpen(false)
  })

  const openFact = useEvent((noteId: string, index: number) => {
    setRevealFact(index >= 0 ? { noteId, index } : null)
    openNote(noteId)
  })

  const factRevealed = useEvent(() => setRevealFact(null))

  const newNote = useEvent((notebookId?: string, init?: NewNote) => {
    setKeyFactsFor(null)
    const target =
      notebookId ??
      (current && current.trashedAt == null ? currentNotebook?.id : undefined) ??
      lib.notebooks[0]?.id ??
      lib.createNotebook('Notes').id
    // A blank note is a draft until something is written in it (see Library.createNote).
    const note = lib.createNote(target, init, { draft: !init })
    reveal(target)
    setCurrentId(note.id)
    // A note that arrives with a name (from the quick switcher) is ready to be written in.
    setFocusTitleFor(init?.title ? null : note.id)
    if (isNarrow()) setSidebarOpen(false)
  })

  // Opening Notes starts on a fresh note, in the folder of the note open last time; it is only kept once something is
  // written in it. Reloading the same tab stays on the note that was open. The demo opens on its latest note.
  const opened = useRef(false)
  useEffect(() => {
    if (!lib.ready || opened.current) return
    opened.current = true
    const latest = lib.notes.filter((n) => n.trashedAt == null).sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (demo) {
      if (!current && latest) setCurrentId(latest.id)
      return
    }
    // A reloaded tab goes back to its own open note (other tabs share folio.current).
    const reloaded = freshTab() === false
    const mine = reloaded ? tabNote() : null
    const kept = mine ? lib.notes.find((n) => n.id === mine) : undefined
    // Notes left blank before (by older versions, or on a tab that closed) go now, the Trash's too.
    void lib.sweepBlank((id) => id === currentIdRef.current)
    if (kept) {
      setCurrentId(kept.id)
      return
    }
    const last = current ?? latest
    const folder = last && last.trashedAt == null ? last.notebookId : lib.notebooks[0]?.id
    if (folder && lib.notebooks.some((nb) => nb.id === folder)) newNote(folder)
    else if (latest) setCurrentId(latest.id)
    else if (isNarrow()) setSidebarOpen(true)
  }, [lib.ready, lib.notes, lib.notebooks, lib, current, setCurrentId, demo, newNote])

  // A note that is left with nothing in it goes: not kept, not put in the Trash.
  const left = useRef<string | null>(null)
  useEffect(() => {
    const was = left.current
    left.current = currentId
    if (currentId) rememberTabNote(currentId)
    if (demo) return
    if (was && was !== currentId) void lib.leave(was, (id) => id === currentIdRef.current)
  }, [currentId, lib, demo, currentIdRef])

  /** Start a note from a built-in template, or from one of the notes in the Templates notebook. */
  const newFromTemplate = useEvent(async (id: string) => {
    const builtIn = TEMPLATES.find((t) => t.id === id)
    if (builtIn) {
      newNote(undefined, fromTemplate(builtIn))
      return
    }
    const own = lib.notes.find((n) => n.id === id)
    if (!own) return
    try {
      const doc = await store.getDoc(own.id)
      // New notes go beside the one that is open, not into the Templates notebook itself.
      const home = templatesNotebook(lib.notebooks)
      const beside = current && current.trashedAt == null && current.notebookId !== home?.id ? current.notebookId : undefined
      const target = beside ?? lib.notebooks.find((nb) => nb.id !== home?.id)?.id ?? lib.createNotebook('Notes').id
      const note = lib.createNote(target, { content: doc?.content ?? '', text: own.text, paper: own.paper })
      if (own.tags?.length) lib.updateNote(note.id, { tags: own.tags })
      reveal(target)
      setCurrentId(note.id)
      setFocusTitleFor(note.id)
      if (isNarrow()) setSidebarOpen(false)
    } catch (err) {
      console.error(err)
      notify('That template could not be opened.')
    }
  })

  const saveAsTemplate = useEvent(async (note: NoteMeta) => {
    try {
      const doc = await store.getDoc(note.id)
      const home = templatesNotebook(lib.notebooks) ?? lib.createNotebook(TEMPLATES_NOTEBOOK)
      lib.createNote(home.id, {
        title: note.title.trim() || 'Untitled template',
        content: doc?.content ?? '',
        text: note.text,
        paper: note.paper,
      })
      notify('Saved as a template. Find it under the arrow beside “New note”.')
    } catch (err) {
      console.error(err)
      notify('That note could not be saved as a template.')
    }
  })

  const newNotebook = useEvent(() => {
    setDialog({
      kind: 'prompt',
      title: 'New folder',
      label: 'Name, for example a subject',
      confirm: 'Create',
      onSubmit: (name) => {
        const nb = lib.createNotebook(name)
        const note = lib.createNote(nb.id, undefined, { draft: true })
        setCurrentId(note.id)
        setFocusTitleFor(note.id)
        if (isNarrow()) setSidebarOpen(false)
      },
    })
  })

  const newSubfolder = useEvent((parent: Notebook) => {
    setDialog({
      kind: 'prompt',
      title: 'New subfolder',
      label: 'Folder name',
      body: `Inside “${parent.name}”.`,
      confirm: 'Create',
      onSubmit: (name) => {
        lib.createNotebook(name, parent.id)
        reveal(parent.id)
      },
    })
  })

  const renameNotebook = useEvent((nb: Notebook) => {
    setDialog({
      kind: 'prompt',
      title: 'Rename folder',
      label: 'Folder name',
      initial: nb.name,
      confirm: 'Rename',
      onSubmit: (name) => lib.updateNotebook(nb.id, { name }),
    })
  })

  const deleteNotebook = useEvent((nb: Notebook) => {
    setDialog({
      kind: 'confirm',
      title: `Delete “${nb.name}”?`,
      body: folderDeleteBody(lib.notebooks, lib.notes, nb.id),
      confirm: 'Delete folder',
      danger: true,
      onConfirm: () => lib.deleteNotebook(nb.id),
    })
  })

  const moveNote = useEvent((note: NoteMeta) => {
    setDialog({
      kind: 'choose',
      title: 'Move to folder',
      // Any folder will do for a note, the Templates folder included.
      options: folderChoices(lib.notebooks, () => true, note.notebookId),
      onChoose: (notebookId) => {
        lib.updateNote(note.id, { notebookId })
        reveal(notebookId)
      },
    })
  })

  const moveFolder = useEvent((folder: Notebook) => {
    setDialog({
      kind: 'choose',
      title: 'Move to folder',
      // Not itself or anything below it, and a subfolder never goes to the top.
      options: folderChoices(lib.notebooks, (id) => canMoveFolder(lib.notebooks, folder.id, id), folder.parentId),
      onChoose: (parentId) => {
        if (lib.moveNotebook(folder.id, parentId)) reveal(parentId)
      },
    })
  })

  const deleteForever = useEvent((note: NoteMeta) => {
    setDialog({
      kind: 'confirm',
      title: 'Delete this note forever?',
      body: `“${note.title.trim() || 'Untitled'}” will be removed from this device. This can’t be undone.`,
      confirm: 'Delete forever',
      danger: true,
      onConfirm: () => lib.deleteForever([note.id]),
    })
  })

  const emptyTrash = useEvent(() => {
    const ids = lib.notes.filter((n) => n.trashedAt != null).map((n) => n.id)
    setDialog({
      kind: 'confirm',
      title: 'Empty the Trash?',
      body: `${ids.length} ${ids.length === 1 ? 'note' : 'notes'} will be removed from this device. This can’t be undone.`,
      confirm: 'Empty Trash',
      danger: true,
      onConfirm: () => lib.deleteForever(ids),
    })
  })

  const importDocuments = useEvent(async () => {
    const files = await pickFiles('.docx,.pdf,.txt,.md,text/plain,application/pdf', true)
    if (!files.length) return
    const target =
      (current && current.trashedAt == null ? currentNotebook?.id : undefined) ??
      lib.notebooks[0]?.id ??
      lib.createNotebook('Notes').id
    const { readDocument } = await import('./io/import')
    let last: NoteMeta | null = null
    for (const file of files) {
      try {
        if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) notify(`Opening “${file.name}”…`)
        last = lib.createNote(target, await readDocument(file))
      } catch (err) {
        console.error(err)
        notify(err instanceof Error && err.message.startsWith('“') ? err.message : `“${file.name}” could not be opened.`)
      }
    }
    if (last) {
      reveal(target)
      openNote(last.id)
    }
  })

  const backUp = useEvent(async () => {
    try {
      const stamp = new Date().toISOString().slice(0, 10)
      await saveFile(await store.exportBackup(), `notes-backup-${stamp}.json`)
    } catch (err) {
      console.error(err)
      notify('The backup could not be created.')
    }
  })

  const restore = useEvent(async () => {
    const [file] = await pickFiles('.json,application/json')
    if (!file) return
    try {
      const backup = await readBackup(file)
      const added = await store.mergeBackup(backup)
      await lib.reload()
      setEpoch((n) => n + 1)
      notify(
        added.notes === 0
          ? 'Everything in that backup is already here.'
          : `Restored ${added.notes} ${added.notes === 1 ? 'note' : 'notes'}.`,
      )
    } catch (err) {
      console.error(err)
      notify(err instanceof Error ? err.message : 'That backup could not be restored.')
    }
  })

  /** Opens a folder and every folder above it, so what was put in it can be seen. */
  const reveal = useEvent((folderId: string) => {
    const path = folderPath(lib.notebooks, folderId)
    const open = new Set(path.map((nb) => nb.id))
    // Folders whose parent is gone are listed under Unfiled.
    if (path[0]?.parentId) open.add('__unfiled__')
    setCollapsed((list) => list.filter((id) => !open.has(id)))
  })

  const toggleNotebook = useEvent((id: string) => {
    setCollapsed((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]))
  })

  const toggleSidebar = useEvent(() => setSidebarOpen((open) => !open))
  const openSidebar = useEvent(() => setSidebarOpen(true))
  const demoContext = useMemo(() => (demo ? { boot: demo, openSidebar } : null), [demo, openSidebar])

  // Shortcuts that work anywhere in the app. (Formatting shortcuts belong to the editor.)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // AltGr is how many keyboards type ordinary letters, so it never counts as a shortcut.
      if (!(event.metaKey || event.ctrlKey) || event.getModifierState?.('AltGraph')) return
      if (!event.altKey && !event.shiftKey && /^[biu]$/i.test(event.key)) {
        // Bold, italic and underline belong to the note. Anywhere else the browser would take them:
        // Firefox opens its bookmarks sidebar on Ctrl+B, which jolts the page sideways.
        event.preventDefault()
      } else if (event.key === '/' && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        setShortcutsOpen((open) => !open)
      } else if (event.altKey && !event.shiftKey && event.code === 'KeyN') {
        event.preventDefault()
        newNote()
      } else if (event.altKey && !event.shiftKey && event.code === 'KeyS') {
        event.preventDefault()
        toggleSidebar()
      } else if (event.shiftKey && !event.altKey && event.code === 'KeyF') {
        event.preventDefault()
        setSidebarOpen(true)
        window.setTimeout(() => document.querySelector<HTMLInputElement>('.search input')?.focus(), 80)
      } else if (!event.shiftKey && !event.altKey && event.code === 'KeyO') {
        // Instead of the browser's "open a file".
        event.preventDefault()
        setSwitcherOpen((open) => !open)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [newNote, toggleSidebar])

  return (
    <DemoContext.Provider value={demoContext}>
      <div className={cx('app', sidebarOpen && 'sidebar-open')}>
        <Sidebar
          lib={lib}
          account={account ?? null}
          tidalUrl={tidalUrl ?? null}
          demo={demo ?? null}
          currentId={keyFactsFolder ? null : (current?.id ?? null)}
          keyFactsId={keyFactsFolder?.id ?? null}
          onKeyFacts={openKeyFacts}
          collapsed={collapsed}
          sort={sort}
          theme={theme}
          sync={sync}
          accent={accent}
          // Keep the colour as actually used (darkened if it was too pale to read),
          // so the next launch can apply it before the app has loaded.
          onAccent={(color) => setAccent(applyAccent(color))}
          onShortcuts={() => setShortcutsOpen(true)}
          onSync={onSyncClick}
          onSignOut={signOut}
          onToggleNotebook={toggleNotebook}
          onSort={setSort}
          onTheme={setTheme}
          onOpen={openNote}
          onNewNote={newNote}
          onNewFromTemplate={newFromTemplate}
          onJump={() => setSwitcherOpen(true)}
          onNewNotebook={newNotebook}
          onNewSubfolder={newSubfolder}
          onRenameNotebook={renameNotebook}
          onDeleteNotebook={deleteNotebook}
          onMoveNote={moveNote}
          onMoveNotebook={moveFolder}
          onDeleteForever={deleteForever}
          onEmptyTrash={emptyTrash}
          onImport={importDocuments}
          onBackup={backUp}
          onRestore={restore}
          onClose={() => setSidebarOpen(false)}
        />
        {sidebarOpen && <div className="scrim" onClick={() => setSidebarOpen(false)} />}

        {keyFactsFolder ? (
          <KeyFactsView folder={keyFactsFolder} lib={lib} tidalSlot={setTidalSlot} onToggleSidebar={toggleSidebar} onOpenFact={openFact} />
        ) : current ? (
          <NoteView
            key={`${current.id}:${epoch}`}
            note={current}
            notebook={currentNotebook}
            lib={lib}
            focusTitle={focusTitleFor === current.id}
            onToggleSidebar={toggleSidebar}
            onMove={moveNote}
            onDeleteForever={deleteForever}
            onOpen={openNote}
            onSaveAsTemplate={saveAsTemplate}
            notify={notify}
            revealFact={revealFact?.noteId === current.id ? revealFact.index : null}
            onRevealed={factRevealed}
            tidalSlot={setTidalSlot}
          />
        ) : (
          <div className="main">
            <header className="topbar">
              <button type="button" className="icon-btn" aria-label="Show or hide sidebar" onClick={toggleSidebar}>
                <PanelLeft size={18} />
              </button>
              <span className="topbar-gap" />
              <DemoTopButton />
              <div className="topbar-tidal" ref={setTidalSlot} />
            </header>
            {lib.ready && (
              <div className="empty">
                <h1>No note open</h1>
                <p>Start a new note, or open a Word document or PDF you already have.</p>
                <div className="empty-actions">
                  <button type="button" className="btn is-primary" onClick={() => newNote()}>
                    <SquarePen size={16} /> New note
                  </button>
                  <button type="button" className="btn" onClick={importDocuments}>
                    <FileUp size={16} /> Open a file
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tidal's timer is the signed-in student's own: the demo has none. */}
        {!demo && (
          <TidalPill
            slot={tidalSlot}
            notebook={currentSubject}
            detail={current?.title.trim() || undefined}
            trashed={current != null && current.trashedAt != null}
          />
        )}
        <Dialog request={dialog} onClose={closeDialog} />
        {shortcutsOpen && <Shortcuts onClose={() => setShortcutsOpen(false)} />}
        {switcherOpen && (
          <Switcher
            notes={lib.notes}
            notebooks={lib.notebooks}
            currentId={current?.id ?? null}
            onOpen={openNote}
            onCreate={(title) => newNote(undefined, { title })}
            onClose={() => setSwitcherOpen(false)}
          />
        )}

        <div className="toasts" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className="toast">
              {t.text}
            </div>
          ))}
        </div>
      </div>
    </DemoContext.Provider>
  )
}
