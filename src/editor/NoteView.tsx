import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { flushSync } from 'react-dom'
import { EditorContent, useEditor, type Editor, type JSONContent } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Selection } from '@tiptap/pm/state'
import {
  ChevronRight,
  Copy,
  Ellipsis,
  FileDown,
  FilePlus2,
  Files,
  FolderInput,
  ListTree,
  Minus,
  PanelLeft,
  Pin,
  PinOff,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Dropdown, MenuDivider, MenuItem, MenuLabel } from '../components/Popover'
import { SummaryPanel, SummaryToggle, useSummaryRun } from '../components/SummaryPanel'
import { Tags } from '../components/Tags'
import { sentHeading, TestMeHeading, TestMeMenuItem, useTestMe } from '../components/TestMe'
import { useAccount } from '../lib/account'
import { DemoTopButton } from '../components/DemoSignIn'
import { inDemo } from '../lib/demoMode'
import { ASSET_PREFIX, assets } from '../lib/assets'
import { store } from '../lib/db'
import { clearReplaced, needAssets, onAssets, registerEditorFlush, wasReplaced } from '../lib/sync'
import type { Library } from '../lib/library'
import { countTags } from '../lib/tags'
import type { NoteMeta, Notebook, Paper, TitleAlign } from '../lib/types'
import { countWords, cx, formatDateTime, pickFiles, safeFilename, saveFile, useLatest, useLocalState, useNarrow } from '../lib/util'
import { extensions, insertPicture } from './extensions'
import { findStep } from './find'
import { FindBar } from './FindBar'
import { readKeyFacts, selectKeyFact } from './keyFacts'
import { KeyFactMarks } from './KeyFactMarks'
import { isMath, mathStorage } from './math'
import { MathEditor, type MathTarget } from './MathEditor'
import { imageFileToDataUrl, imageFiles } from './images'
import { gapFree } from './paginationLayout'
import { paginationStorage } from './paginationPlugin'
import { takePagesNotice } from './pagesRecovery'
import { Toolbar } from './Toolbar'
import { plainText, selectedWords } from './wordCount'
import { DrawBar } from '../ink/DrawBar'
import { overlayPictures } from '../ink/export'
import { overlayOf } from '../ink/extension'
import { InkLayer, type EditRequest, type InkState } from '../ink/InkLayer'
import { clampZoom, fitScale, growSlack, isWideScreen, stepZoom, WIDE_QUERY, WIDE_ZOOM, ZOOM_STEPS } from '../lib/uiZoom'
import { DEFAULT_DRAW, PAGE_WIDTH, type DrawSettings } from '../ink/model'

const ImageEditor = lazy(() => import('../ink/ImageEditor'))
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform)
const FORMAT_KEYS: Record<string, true> = { b: true, i: true, u: true }

interface OutlineItem {
  level: number
  text: string
  pos: number
  /** The heading as "Test me on this" names it, or null when it gets no button there (see sentHeading). */
  sent: string | null
}

function readOutline(doc: PMNode): OutlineItem[] {
  const items: OutlineItem[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      const text = node.textContent.trim()
      if (text) items.push({ level: node.attrs.level as number, text, pos, sent: sentHeading(doc, node, pos) })
    }
    return !node.isTextblock
  })
  return items
}

export interface NoteViewProps {
  note: NoteMeta
  notebook: Notebook | undefined
  lib: Library
  focusTitle: boolean
  onToggleSidebar: () => void
  onMove: (note: NoteMeta) => void
  onDeleteForever: (note: NoteMeta) => void
  onOpen: (id: string) => void
  onSaveAsTemplate: (note: NoteMeta) => void
  notify: (message: string) => void
  /** A key fact to show once the note is open, by its place in the note (from the Key facts page). */
  revealFact?: number | null
  onRevealed?: () => void
  /** Takes the place in the top bar for Tidal's button. */
  tidalSlot?: (el: HTMLElement | null) => void
}

const PAPERS: { id: Paper | null; label: string }[] = [
  { id: null, label: 'Plain' },
  { id: 'lined', label: 'Lined' },
  { id: 'grid', label: 'Squared' },
  { id: 'dots', label: 'Dotted' },
]

/** Loads a note's body, then shows the editor for it. Mount with key={note.id}. */
export function NoteView(props: NoteViewProps) {
  const { note } = props
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  // The body as last loaded or saved. The editor always starts from this, so if
  // it is ever rebuilt it picks up the newest text rather than what was first opened.
  const body = useRef<JSONContent | string>('')

  useEffect(() => {
    let alive = true
    store.getDoc(note.id).then(
      (doc) => {
        if (!alive) return
        body.current = doc?.content ?? ''
        // Pictures made on another device may still be on their way here.
        if (doc?.missing.length) needAssets(doc.missing)
        setState('ready')
      },
      (err) => {
        console.error(err)
        // Never open an empty editor in place of a note that failed to load:
        // typing into it would replace the real note.
        if (alive) setState('failed')
      },
    )
    return () => {
      alive = false
    }
  }, [note.id])

  if (state !== 'ready') {
    return (
      <div className="main">
        <header className="topbar">
          <button type="button" className="icon-btn" aria-label="Show or hide sidebar" onClick={props.onToggleSidebar}>
            <PanelLeft size={18} />
          </button>
          <span className="topbar-gap" />
          <DemoTopButton />
          <div className="topbar-tidal" ref={props.tidalSlot} />
        </header>
        <div className="workspace">
          {state === 'failed' ? (
            <div className="empty">
              <h1>This note could not be opened</h1>
              <p>Nothing has been changed. Reloading usually fixes it.</p>
              <button type="button" className="btn is-primary" onClick={() => window.location.reload()}>
                Reload
              </button>
            </div>
          ) : (
            <div className="canvas" />
          )}
        </div>
      </div>
    )
  }
  return <NoteEditor {...props} body={body} />
}

function NoteEditor({
  note,
  notebook,
  lib,
  body,
  focusTitle,
  onToggleSidebar,
  onMove,
  onDeleteForever,
  onOpen,
  onSaveAsTemplate,
  notify,
  revealFact,
  onRevealed,
  tidalSlot,
}: NoteViewProps & { body: { current: JSONContent | string } }) {
  const trashed = note.trashedAt != null
  const [saving, setSaving] = useState(false)
  // On wide screens the outline stays where you left it. On phones it covers
  // the page, so it always starts closed.
  const narrow = useNarrow()
  const [outlinePinned, setOutlinePinned] = useLocalState('folio.outline', false)
  const [outlineSheet, setOutlineSheet] = useState(false)
  const outlineOpen = narrow ? outlineSheet : outlinePinned
  const setOutlineOpen = narrow ? setOutlineSheet : setOutlinePinned
  // The summary panel works the same way, and only one of the two is open at a time.
  const [summaryPinned, setSummaryPinned] = useLocalState('folio.summary', false)
  const [summarySheet, setSummarySheet] = useState(false)
  // Every signed-in account has summaries (Tidal makes them with its own AI key); the demo has no account, so its panel is never open.
  const signedIn = useAccount() != null
  // "Test me on this" opens Blank on this note; null hides it (see TestMe.tsx).
  const testMe = useTestMe(note, lib)
  const summaryOpen = signedIn && !trashed && (narrow ? summarySheet : summaryPinned)
  const setSummaryOpen = narrow ? setSummarySheet : setSummaryPinned
  const toggleOutline = useCallback(() => {
    setSummaryOpen(false)
    setOutlineOpen((open) => !open)
  }, [setOutlineOpen, setSummaryOpen])
  const toggleSummary = () => {
    setOutlineOpen(false)
    setSummaryOpen((open) => !open)
  }

  const docRef = useRef<PMNode | null>(null)
  const dirtyRef = useRef(false)
  const timerRef = useRef(0)
  const editorRef = useRef<Editor | null>(null)
  const titleRef = useRef<HTMLTextAreaElement>(null)

  // Drawing: the pen, highlighter, eraser and lasso, and pictures being edited.
  const [drawing, setDrawing] = useState(false)
  const [draw, setDraw] = useLocalState<DrawSettings>('folio.draw', DEFAULT_DRAW)
  const [ink, setInk] = useState<InkState>({ has: false, bottom: 0 })
  const [editing, setEditing] = useState<EditRequest | null>(null)
  const [titleFocused, setTitleFocused] = useState(false)
  // The find bar: closed, finding, or finding and replacing. `token` moves the caret back into it.
  const [finding, setFinding] = useState<{ replace: boolean; token: number } | null>(null)
  const [math, setMath] = useState<MathTarget | null>(null)
  const [canvasEl, setCanvasEl] = useState<HTMLElement | null>(null)
  const [pageEl, setPageEl] = useState<HTMLElement | null>(null)
  const [docWrapEl, setDocWrapEl] = useState<HTMLElement | null>(null)
  const [canvasWrapEl, setCanvasWrapEl] = useState<HTMLElement | null>(null)
  const [pageHeight, setPageHeight] = useState(0)
  // Pages view is remembered per device. Drawing takes it off, because ink is only ever placed
  // on the continuous page, and a note it couldn't lay out stays off until asked again.
  const [pagesWanted, setPagesWanted] = useLocalState('folio.pages', false)
  const [pagesFailed, setPagesFailed] = useState(false)
  const pagesOn = pagesWanted && !drawing && !pagesFailed
  const [sheets, setSheets] = useState({ pages: 1, current: 1 })
  /** Whether the page on screen is laid out as sheets, which lags `pagesOn` until the commit. */
  const pagesShown = useRef(pagesOn)
  /** The text to hold still while the view changes. */
  const place = useRef<Place | null>(null)
  /** Where a pen touched, which is the text to hold still when it starts a drawing. */
  const penY = useRef<number | null>(null)
  const libRef = useLatest(lib)
  const notifyRef = useLatest(notify)

  /** Refresh the word count and outline, and write any unsaved changes. */
  const flush = useCallback(async (): Promise<void> => {
    window.clearTimeout(timerRef.current)
    const doc = docRef.current
    if (!doc) return
    const text = plainText(doc)
    setWords(countWords(text))
    setOutline(readOutline(doc))
    if (!dirtyRef.current) return
    dirtyRef.current = false
    const json = doc.toJSON() as JSONContent
    body.current = json
    await libRef.current.saveContent(note.id, json, text).then(
      () => {
        if (!dirtyRef.current) setSaving(false)
        // Ask the browser not to clear these notes when the device runs low on space.
        void navigator.storage?.persist?.()
      },
      (err) => {
        console.error(err)
        dirtyRef.current = true
        notifyRef.current('Could not save. Your device may be out of storage.')
      },
    )
  }, [note.id, body, libRef, notifyRef])

  const insertImages = useCallback(
    async (files: File[], pos?: number) => {
      let at = pos
      for (const file of files) {
        try {
          const src = await imageFileToDataUrl(file)
          const editor = editorRef.current
          if (!editor || editor.isDestroyed) return
          // The caret ends up under each picture, so the next one follows it there.
          if (insertPicture(editor, src, at)) at = undefined
        } catch {
          notifyRef.current('That image could not be added.')
        }
      }
    },
    [notifyRef],
  )

  /** Put every page of a PDF into the note as a picture, each with a line under it for typed notes. */
  const insertPdf = useCallback(
    async (file: File, pos?: number) => {
      try {
        notifyRef.current(`Opening “${file.name}”…`)
        const { pdfPages } = await import('../io/pdf')
        const pages = await pdfPages(file, (done, total) => {
          // Long documents take a while; say how far along it is now and then.
          if (done % 25 === 0 && done < total) notifyRef.current(`Page ${done} of ${total}…`)
        })
        const editor = editorRef.current
        if (!editor || editor.isDestroyed || !pages.length) return
        const content = pages.flatMap((src) => [{ type: 'image', attrs: { src, width: '100%' } }, { type: 'paragraph' }])
        const at = pos ?? editor.state.selection.to
        editor.chain().focus().insertContentAt(at, content).run()
        notifyRef.current(`Added ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}. Use Draw to write on them.`)
      } catch (err) {
        console.error(err)
        notifyRef.current(err instanceof Error && err.message.startsWith('That') ? err.message : 'That PDF could not be opened.')
      }
    },
    [notifyRef],
  )

  const editor = useEditor({
    extensions,
    content: body.current,
    editable: !trashed,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: 'doc', 'aria-label': 'Note' },
      handlePaste(_view, event) {
        const files = imageFiles(event.clipboardData?.files)
        if (!files.length) return false
        // Copying from Word or a web page often includes both a picture and
        // real text. Only take the picture when there is no text to keep.
        const html = event.clipboardData?.getData('text/html')
        if (html) {
          const text = new DOMParser().parseFromString(html, 'text/html').body.textContent ?? ''
          if (text.trim()) return false
        }
        void insertImages(files)
        return true
      },
      handleDrop(view, event, _slice, moved) {
        if (moved) return false
        const dropped = Array.from(event.dataTransfer?.files ?? [])
        const pdf = dropped.find((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name))
        const files = imageFiles(event.dataTransfer?.files)
        if (!files.length && !pdf) return false
        event.preventDefault()
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
        if (pdf) void insertPdf(pdf, at?.pos)
        else void insertImages(files, at?.pos)
        return true
      },
      handleDOMEvents: {
        drop() {
          // A picture stays selected after being dragged, which would put its size
          // and delete buttons right under the pointer. Keep them out of the way
          // until the next click.
          document.body.classList.add('picture-just-dropped')
          return false
        },
      },
      handleClick(view, _pos, event) {
        const link = (event.target as HTMLElement).closest('a')
        if (link && view.editable && (event.metaKey || event.ctrlKey)) {
          window.open(link.href, '_blank', 'noopener')
          return true
        }
        return false
      },
    },
    onUpdate({ editor, transaction }) {
      docRef.current = editor.state.doc
      // A picture arriving from another device fills a gap; it is not an edit to save or sync.
      if (transaction.getMeta('assets')) return
      dirtyRef.current = true
      setSaving(true)
      window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(flush, 500)
    },
  })
  editorRef.current = editor
  if (editor && !docRef.current) docRef.current = editor.state.doc

  // A note with handwriting or free pictures keeps the layout of a full page,
  // shrunk to fit small screens, so that everything stays lined up with the text.
  const hasInk = ink.has || (editor != null && overlayOf(editor.state).length > 0)
  const fixed = hasInk || drawing || pagesOn
  // Handwriting and free pictures are stored against where the text sits with no gaps in it,
  // so a note with any is only a preview while the view is on.
  const preview = pagesOn && hasInk && !trashed
  const readOnly = trashed || preview
  const fit = useFitScale(canvasEl, fixed)
  // On a small screen the page can be switched between fitting the width and full size.
  const [fullSize, setFullSize] = useState(false)
  // The page's own zoom, kept per device; phones have pinch-zoom instead.
  const [savedZoom, setZoom] = useLocalState<number>('notes.zoom', 1)
  const zoom = narrow ? 1 : clampZoom(savedZoom)
  const scale = Math.round((fullSize ? 1 : fit) * zoom * 1000) / 1000
  const scaled = scale !== 1

  useLayoutEffect(() => {
    if (!pageEl || !scaled) return
    const update = () => setPageHeight(pageEl.offsetHeight)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(pageEl)
    return () => observer.disconnect()
  }, [pageEl, scaled])

  useLayoutEffect(() => {
    if (!editor) return
    const storage = paginationStorage(editor)
    storage.onChange = () => setSheets({ pages: storage.pages, current: storage.current })
    storage.onGiveUp = () => {
      setPagesFailed(true)
      notifyRef.current('Pages view turned off: this note could not be laid out on pages.')
    }
    return () => {
      storage.onChange = null
      storage.onGiveUp = null
    }
  }, [editor, notifyRef])

  // Taken during render, because this is the last moment the page is still laid out the old way.
  if (editor && canvasEl && pagesOn !== pagesShown.current && !place.current) {
    place.current = placeAt(editor, penY.current ?? canvasEl.getBoundingClientRect().top)
  }

  useLayoutEffect(() => {
    editor?.commands.setPagesView(pagesOn)
    pagesShown.current = pagesOn
    penY.current = null
  }, [editor, pagesOn])

  // Every commit until the frame ends: the scale and the sheet count follow in commits of their own.
  useLayoutEffect(() => {
    if (!editor || !canvasEl || !place.current) return
    canvasEl.scrollTop += editor.view.coordsAtPos(place.current.pos).top - place.current.top
    const frame = requestAnimationFrame(() => {
      place.current = null
    })
    return () => cancelAnimationFrame(frame)
  })

  // Printing moves everything just before the browser lays the page out, with no frame between,
  // so the ink layer has to catch up there and then. It follows every transaction.
  useEffect(() => {
    if (!editor) return
    const dom = editor.view.dom
    const layoutNow = () => flushSync(() => editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false)))
    dom.addEventListener('pages-layout', layoutNow)
    return () => dom.removeEventListener('pages-layout', layoutNow)
  }, [editor])

  useEffect(() => {
    if (takePagesNotice()) notifyRef.current('Pages view is off: it stopped a note from opening last time.')
  }, [notifyRef])

  const togglePages = () => {
    setPagesFailed(false)
    setPagesWanted(!pagesOn)
  }

  const onInkState = useCallback((next: InkState) => {
    setInk((previous) => (previous.has === next.has && previous.bottom === next.bottom ? previous : next))
  }, [])

  const onPen = useCallback(() => {
    setDrawing(true)
    setDraw((current) => (current.finger ? { ...current, finger: false } : current))
  }, [setDraw])

  // The view has to be gone before the ink layer places the first point, and this runs ahead of it.
  const penDown = (event: ReactPointerEvent) => {
    if (event.pointerType !== 'pen' || !pagesOn || trashed) return
    if ((event.target as Element).closest?.('[data-ink-ui]')) return
    penY.current = event.clientY
    flushSync(() => {
      setDrawing(true)
      setDraw((current) => {
        const settings = { ...DEFAULT_DRAW, ...current }
        return { ...settings, finger: false, tool: settings.tool === 'select' ? 'pen' : settings.tool }
      })
    })
  }

  const startDrawing = () => {
    // Take the caret out of the text straight away, so keys pressed while drawing
    // pick tools instead of typing into the note.
    ;(editor?.view.dom as HTMLElement | undefined)?.blur()
    setDrawing(true)
  }
  const [outline, setOutline] = useState<OutlineItem[]>(() => (editor ? readOutline(editor.state.doc) : []))
  const summaryRun = useSummaryRun(note.id, editor, flush, lib)
  const [words, setWords] = useState(() => countWords(editor ? plainText(editor.state.doc) : note.text))
  // Words in the highlighted text, shown as "12 of 340 words" the way Word does.
  const [picked, setPicked] = useState<number | null>(null)
  useEffect(() => {
    if (!editor) return
    // The total otherwise waits for the save, 500 ms after typing, which would show "11 of 7 words" for a moment.
    let counted: PMNode | null = null
    // Moving into the title or another box, such as Find, hides the highlight, so it isn't counted until the note has focus again.
    let elsewhere = false
    const read = () => {
      const { doc, selection } = editor.state
      const count = elsewhere ? null : selectedWords(doc, selection)
      setPicked(count)
      if (count != null && doc !== counted) {
        counted = doc
        setWords(countWords(plainText(doc)))
      }
    }
    const onBlur = ({ event }: { event: FocusEvent }) => {
      if (!(event.relatedTarget as HTMLElement | null)?.matches('input, textarea, [contenteditable="true"]')) return
      elsewhere = true
      read()
    }
    const onFocus = () => {
      elsewhere = false
      read()
    }
    read()
    editor.on('transaction', read)
    editor.on('blur', onBlur)
    editor.on('focus', onFocus)
    return () => {
      editor.off('transaction', read)
      editor.off('blur', onBlur)
      editor.off('focus', onFocus)
    }
  }, [editor])

  // On every commit, as a deps array here once missed Ctrl+Z bringing ink back, leaving the preview editable.
  useLayoutEffect(() => {
    if (editor && editor.isEditable === readOnly) editor.setEditable(!readOnly, false)
  })

  // Pictures that had not reached this device when the note was opened are put in as they arrive.
  useEffect(() => {
    if (!editor) return
    return onAssets(async (ids) => {
      const urls = new Map<string, string>()
      for (const id of ids) {
        const url = await assets.resolve(note.id, id)
        if (url) urls.set(ASSET_PREFIX + id, url)
      }
      if (!urls.size || editor.isDestroyed) return
      const tr = editor.state.tr
      editor.state.doc.descendants((node, pos) => {
        const url = node.type.name === 'image' ? urls.get(node.attrs.src as string) : undefined
        if (url) tr.setNodeMarkup(pos, null, { ...node.attrs, src: url })
      })
      const overlay = overlayOf(editor.state)
      if (overlay.some((o) => o.t === 'i' && urls.has(o.src))) {
        tr.setDocAttribute(
          'overlay',
          overlay.map((o) => (o.t === 'i' && urls.has(o.src) ? { ...o, src: urls.get(o.src)! } : o)),
        )
      }
      if (tr.steps.length) editor.view.dispatch(tr.setMeta('addToHistory', false).setMeta('assets', true))
    })
  }, [editor, note.id])

  // Equations ask to be opened for editing when they are clicked or just inserted.
  useEffect(() => {
    if (!editor) return
    const storage = mathStorage(editor)
    storage.open = (pos, fresh) => {
      const node = editor.state.doc.nodeAt(pos)
      if (!node || !isMath(node.type.name)) return
      setMath({ pos, tex: node.attrs.tex as string, block: node.type.name === 'mathBlock', fresh })
    }
    return () => {
      storage.open = null
    }
  }, [editor])

  // Save when the app goes to the background, the tab closes, or the note is left.
  // A sync also asks for what is being typed, so it compares against the latest text.
  useEffect(() => {
    clearReplaced(note.id)
    const onHide = () => {
      if (document.visibilityState === 'hidden') void flush()
    }
    const onLeave = () => void flush()
    const unregister = registerEditorFlush(flush)
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', onLeave)
    return () => {
      unregister()
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', onLeave)
      // If a sync has just replaced this note, what the editor holds is the old
      // version (already kept as a copy if it differed); don't write it back.
      if (!wasReplaced(note.id)) void flush()
    }
  }, [flush, note.id])

  useEffect(() => {
    const settle = () => document.body.classList.remove('picture-just-dropped')
    document.addEventListener('pointerdown', settle, true)
    return () => {
      document.removeEventListener('pointerdown', settle, true)
      settle()
    }
  }, [])

  // Shortcuts for the open note: save now, drawing on and off, the outline,
  // and single keys for the drawing tools while drawing.
  const drawingRef = useLatest(drawing)
  const findingRef = useLatest(finding)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (e.getModifierState?.('AltGraph')) return
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        // Save straight away instead of opening the browser's own save dialog.
        e.preventDefault()
        void flush()
      } else if (mod && e.shiftKey && !e.altKey && e.code === 'KeyD' && !trashed) {
        e.preventDefault()
        ;(editorRef.current?.view.dom as HTMLElement | undefined)?.blur()
        setDrawing((on) => !on)
      } else if (mod && e.altKey && !e.shiftKey && e.code === 'KeyO') {
        e.preventDefault()
        toggleOutline()
      } else if (mod && !e.shiftKey && e.code === 'KeyF') {
        // Find in this note, rather than the browser's own find (which can't see into every part of the app).
        e.preventDefault()
        setFinding((now) => ({ replace: e.altKey || (now?.replace ?? false), token: (now?.token ?? 0) + 1 }))
      } else if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === 'KeyH' && !IS_MAC) {
        e.preventDefault()
        setFinding((now) => ({ replace: true, token: (now?.token ?? 0) + 1 }))
      } else if (mod && !e.altKey && e.code === 'KeyG' && findingRef.current && editorRef.current) {
        e.preventDefault()
        findStep(editorRef.current, e.shiftKey ? -1 : 1)
      } else if (mod && !e.altKey && !e.shiftKey && FORMAT_KEYS[e.key.toLowerCase()] && editorRef.current) {
        // With the caret on a toolbar button or the page around the text, the browser would take
        // these (Firefox opens its bookmarks sidebar on Ctrl+B), so they go to the note instead.
        const ed = editorRef.current
        const target = e.target as HTMLElement | null
        if (target && ed.view.dom.contains(target)) return
        e.preventDefault()
        if (drawingRef.current || !ed.isEditable || target?.closest('input, textarea, select, [contenteditable="true"]')) return
        const chain = ed.chain().focus()
        const key = e.key.toLowerCase()
        ;(key === 'b' ? chain.toggleBold() : key === 'i' ? chain.toggleItalic() : chain.toggleUnderline()).run()
      } else if (drawingRef.current && !mod && !e.altKey && !e.defaultPrevented) {
        const target = e.target as HTMLElement | null
        if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? '')) return
        const tool = ({ p: 'pen', h: 'marker', e: 'eraser', l: 'select' } as const)[e.key.toLowerCase()]
        if (tool) setDraw((current) => ({ ...DEFAULT_DRAW, ...current, tool }))
        else if (e.key === 'Escape') setDrawing(false)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [flush, trashed, drawingRef, setDraw, toggleOutline])

  useEffect(() => {
    document.title = note.title.trim() || 'Untitled'
    return () => {
      document.title = 'Notes'
    }
  }, [note.title])

  // The title grows to fit as it wraps.
  useLayoutEffect(() => {
    const el = titleRef.current
    if (!el) return
    const fit = () => {
      el.style.height = 'auto'
      el.style.height = `${el.scrollHeight}px`
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [note.title, outlineOpen, summaryOpen])

  useEffect(() => {
    if (focusTitle) titleRef.current?.focus()
  }, [focusTitle])

  const currentDoc = () => (docRef.current?.toJSON() as JSONContent | undefined) ?? { type: 'doc', content: [] }

  const downloadWord = async () => {
    void flush()
    notify('Preparing your Word document…')
    try {
      // Handwriting and free pictures have to be read off the page as it is laid out now, without the gaps.
      const extras = editor ? gapFree(editor.view.dom, () => overlayPictures(editor)) : []
      const { exportDocx } = await import('../io/docx')
      const title = note.title.trim() || 'Untitled'
      const blob = await exportDocx(title, currentDoc(), extras, note.titleAlign)
      await saveFile(blob, `${safeFilename(title)}.docx`)
    } catch (err) {
      console.error(err)
      notify('Sorry, that note could not be exported.')
    }
  }

  const print = () => {
    void flush()
    window.print()
  }

  const pickImage = async () => {
    const files = await pickFiles('image/*', true)
    if (files.length) void insertImages(files)
  }

  const pickPdf = async () => {
    const [file] = await pickFiles('.pdf,application/pdf')
    if (file) void insertPdf(file)
  }

  const duplicate = async () => {
    await flush()
    const copy = await lib.duplicateNote(note.id)
    if (copy) onOpen(copy.id)
  }

  const jumpTo = (item: OutlineItem) => {
    if (!editor) return
    const el = editor.view.nodeDOM(item.pos)
    if (el instanceof HTMLElement) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    if (narrow) setOutlineSheet(false)
    else editor.commands.setTextSelection(item.pos + 1)
  }

  // Opened from the Key facts page: show that fact, a third of the way down, once the page is laid out.
  useEffect(() => {
    if (revealFact == null || !editor || !canvasEl) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        onRevealed?.()
        const item = readKeyFacts(editor.state.doc, { pages: false })[revealFact]
        if (!item) return
        selectKeyFact(editor, item, !narrow)
        const box =
          editor.state.doc.nodeAt(item.from)?.type.name === 'image'
            ? (editor.view.nodeDOM(item.from) as HTMLElement | null)?.getBoundingClientRect()
            : editor.view.coordsAtPos(item.from)
        if (box) canvasEl.scrollTop += box.top - canvasEl.getBoundingClientRect().top - canvasEl.clientHeight / 3
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [revealFact, editor, canvasEl, narrow, onRevealed])

  const title = note.title.trim() || 'Untitled'
  const titleAlign: TitleAlign = note.titleAlign ?? 'left'
  const alignTitle = (align: TitleAlign) => lib.updateNote(note.id, { titleAlign: align })
  // Tags already in use elsewhere, offered when adding one here.
  const knownTags = useMemo(
    () => countTags(lib.notes.filter((n) => n.trashedAt == null)).map((t) => t.tag),
    [lib.notes],
  )

  return (
    <div className="main">
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="Show or hide sidebar" onClick={onToggleSidebar}>
          <PanelLeft size={18} />
        </button>
        <div className="crumbs">
          {trashed ? (
            <span className="crumb-nb">Trash</span>
          ) : (
            <>
              <span className="dot" style={{ background: notebook?.color }} />
              <span className="crumb-nb">{notebook?.name ?? 'Unfiled'}</span>
            </>
          )}
          <ChevronRight size={14} className="crumb-sep" />
          <span className="crumb-title">{title}</span>
        </div>
        <DemoTopButton />
        <span className="status" aria-live="polite">
          <span className="status-words">
            {/* Kept out of the live region: a screen reader would read "1 of", "2 of" on every key, and it reads the selection anyway. */}
            {picked != null && <span aria-hidden="true">{picked.toLocaleString()} of </span>}
            {words.toLocaleString()} {words === 1 ? 'word' : 'words'}
          </span>
          {pagesOn && (
            <span className="status-pages">
              <span className="status-pages-word">Page </span>
              {sheets.current}
              <span className="status-pages-of"> of </span>
              {sheets.pages}
            </span>
          )}
          {!trashed && (
            <span className={cx('status-save', saving && 'is-saving')}>
              {inDemo() ? 'Preview' : lib.isDraft(note.id) ? 'New' : saving ? 'Saving…' : 'Saved'}
            </span>
          )}
        </span>
        <div className="topbar-tidal" ref={tidalSlot} />
        {!narrow && (
          <div className="zoom" role="group" aria-label="Page zoom">
            <button
              type="button"
              className="zoom-btn"
              aria-label="Zoom out"
              title="Zoom out"
              disabled={zoom <= ZOOM_STEPS[0]}
              onClick={() => setZoom(stepZoom(zoom, -1))}
            >
              <Minus size={15} />
            </button>
            <button
              type="button"
              className="zoom-level"
              title="Back to 100%"
              aria-label={`Zoom ${Math.round(zoom * 100)}%, back to 100%`}
              onClick={() => setZoom(1)}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              className="zoom-btn"
              aria-label="Zoom in"
              title="Zoom in"
              disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
              onClick={() => setZoom(stepZoom(zoom, 1))}
            >
              <Plus size={15} />
            </button>
          </div>
        )}
        {fixed && fit < 1 && (
          <button
            type="button"
            className={cx('icon-btn', fullSize && 'is-active')}
            aria-label={fullSize ? 'Fit the page to the screen' : 'Show the page at full size'}
            title={fullSize ? 'Fit the page to the screen' : 'Show the page at full size'}
            aria-pressed={fullSize}
            onClick={() => setFullSize((on) => !on)}
          >
            {fullSize ? <ZoomOut size={18} /> : <ZoomIn size={18} />}
          </button>
        )}
        <button
          type="button"
          className={cx('icon-btn', pagesOn && 'is-active')}
          aria-label="Pages view"
          aria-pressed={pagesOn}
          title="Pages view"
          disabled={drawing}
          onClick={togglePages}
        >
          <Files size={18} />
        </button>
        <button
          type="button"
          className={cx('icon-btn', outlineOpen && 'is-active')}
          aria-label="Outline"
          aria-pressed={outlineOpen}
          title="Outline"
          onClick={toggleOutline}
        >
          <ListTree size={18} />
        </button>
        {!trashed && <SummaryToggle open={summaryOpen} onClick={toggleSummary} />}
        <Dropdown
          align="end"
          button={({ ref, open, toggle }) => (
            <button
              ref={ref}
              type="button"
              className={cx('icon-btn', open && 'is-active')}
              aria-label="Note options"
              title="Note options"
              aria-expanded={open}
              onClick={toggle}
            >
              <Ellipsis size={18} />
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
                {/* Find was keyboard-only (Ctrl+F), so phones couldn't reach it. */}
                <MenuItem
                  icon={<Search size={16} />}
                  label="Find in note"
                  hint={IS_MAC ? '⌘F' : 'Ctrl+F'}
                  onSelect={run(() => setFinding((now) => ({ replace: false, token: (now?.token ?? 0) + 1 })))}
                />
                <MenuDivider />
                <MenuItem icon={<FileDown size={16} />} label="Download as Word (.docx)" onSelect={run(downloadWord)} />
                <MenuItem icon={<Printer size={16} />} label="Print or save as PDF" onSelect={run(print)} />
                {testMe && <TestMeMenuItem href={testMe()} onSelect={close} />}
                <MenuDivider />
                {trashed ? (
                  <>
                    <MenuItem
                      icon={<RotateCcw size={16} />}
                      label="Restore"
                      onSelect={run(() => lib.restoreNote(note.id))}
                    />
                    <MenuItem
                      icon={<Trash2 size={16} />}
                      label="Delete forever"
                      danger
                      onSelect={run(() => onDeleteForever(note))}
                    />
                  </>
                ) : (
                  <>
                    <MenuItem
                      icon={note.pinned ? <PinOff size={16} /> : <Pin size={16} />}
                      label={note.pinned ? 'Unpin' : 'Pin to the top'}
                      onSelect={run(() => lib.updateNote(note.id, { pinned: !note.pinned }))}
                    />
                    <MenuItem icon={<Copy size={16} />} label="Duplicate" onSelect={run(duplicate)} />
                    <MenuItem
                      icon={<FilePlus2 size={16} />}
                      label="Save as a template"
                      onSelect={run(() => {
                        void flush().then(() => onSaveAsTemplate(note))
                      })}
                    />
                    <MenuItem
                      icon={<FolderInput size={16} />}
                      label="Move to folder…"
                      onSelect={run(() => onMove(note))}
                    />
                    <MenuItem
                      icon={<Trash2 size={16} />}
                      label="Move to Trash"
                      danger
                      onSelect={run(() => {
                        void flush().then(() => lib.trashNote(note.id))
                      })}
                    />
                    <MenuDivider />
                    <MenuLabel>Paper</MenuLabel>
                    <div className="menu-choice" role="group" aria-label="Paper">
                      {PAPERS.map((paper) => (
                        <button
                          key={paper.label}
                          type="button"
                          className={cx('menu-chip', (note.paper ?? null) === paper.id && 'is-active')}
                          aria-pressed={(note.paper ?? null) === paper.id}
                          onClick={() => lib.updateNote(note.id, { paper: paper.id ?? undefined })}
                        >
                          {paper.label}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </>
            )
          }}
        </Dropdown>
      </header>

      {editor &&
        !trashed &&
        (drawing ? (
          <DrawBar
            editor={editor}
            settings={{ ...DEFAULT_DRAW, ...draw }}
            onChange={(patch) => setDraw((current) => ({ ...DEFAULT_DRAW, ...current, ...patch }))}
            onDone={() => setDrawing(false)}
          />
        ) : preview ? (
          <div className="banner">
            <span>This note has drawings, so Pages view is a preview. Turn it off to edit.</span>
            <button type="button" className="btn is-quiet" onClick={startDrawing}>
              Draw
            </button>
          </div>
        ) : (
          <Toolbar
            editor={editor}
            onInsertImage={pickImage}
            onInsertPdf={pickPdf}
            onDraw={startDrawing}
            titleAlign={titleFocused ? titleAlign : undefined}
            onAlignTitle={alignTitle}
          />
        ))}

      {trashed && (
        <div className="banner">
          <span>This note is in the Trash.</span>
          <button type="button" className="btn is-quiet" onClick={() => lib.restoreNote(note.id)}>
            Restore
          </button>
        </div>
      )}

      <div className="workspace">
        <div className="canvas-wrap" ref={setCanvasWrapEl}>
          {finding && editor && (
            <FindBar
              editor={editor}
              replacing={finding.replace}
              focusToken={finding.token}
              readOnly={readOnly}
              onClose={() => setFinding(null)}
              notify={notify}
            />
          )}
        <div className={cx('canvas', fixed && 'is-fixed', zoom !== 1 && 'is-zoomed')} ref={setCanvasEl}>
          <div
            className="page-fit"
            style={scaled ? { width: PAGE_WIDTH * scale, height: pageHeight * scale } : undefined}
          >
          <article
            ref={setPageEl}
            data-paper={note.paper}
            onPointerDownCapture={penDown}
            className={cx(
              'page',
              fixed && 'is-fixed',
              scaled && 'is-scaled',
              pagesOn && 'is-pages',
              hasInk && 'has-ink',
              drawing && 'is-drawing',
              drawing && draw.finger && 'finger-draws',
              drawing && `tool-${draw.tool}`,
            )}
            style={
              {
                ...(scaled && { transform: `scale(${scale})`, '--inv': Math.max(1, 1 / scale) }),
                ...(pagesOn && { '--sheets': sheets.pages }),
              } as CSSProperties
            }
          >
            <textarea
              ref={titleRef}
              className="title-input"
              rows={1}
              value={note.title}
              placeholder="Untitled"
              aria-label="Title"
              readOnly={trashed}
              style={{ textAlign: titleAlign }}
              onFocus={() => setTitleFocused(true)}
              onBlur={() => setTitleFocused(false)}
              onChange={(e) => lib.updateNote(note.id, { title: e.target.value.replace(/\s*\n\s*/g, ' ') })}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter' || (e.key === 'ArrowDown' && !e.shiftKey)) {
                  e.preventDefault()
                  // Straight away, not on the next frame as focus('start') does: keys typed quickly after Enter
                  // would otherwise land in the title or be lost.
                  if (editor && !editor.isDestroyed) {
                    const { view } = editor
                    view.dispatch(view.state.tr.setSelection(Selection.atStart(view.state.doc)).scrollIntoView())
                    view.focus()
                  }
                } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && !trashed) {
                  // The same alignment shortcuts as in the text below.
                  const next = ({ KeyL: 'left', KeyE: 'center', KeyR: 'right' } as const)[e.code as 'KeyL']
                  if (next) {
                    e.preventDefault()
                    alignTitle(next)
                  }
                }
              }}
            />
            <h1 className="print-title" style={{ textAlign: titleAlign }}>
              {title}
            </h1>
            <p className="note-meta" style={{ textAlign: titleAlign }}>
              Edited {formatDateTime(note.updatedAt)}
            </p>
            <div className={`tag-holder is-${titleAlign}`}>
              <Tags
                tags={note.tags ?? []}
                known={knownTags}
                readOnly={trashed}
                onChange={(tags) => lib.updateNote(note.id, { tags })}
              />
            </div>
            <div
              ref={setDocWrapEl}
              className="doc-wrap"
              style={fixed ? { minHeight: ink.bottom + (drawing ? 640 : pagesOn ? 0 : 120) } : undefined}
            >
              {/* The floats that make the gaps between sheets. They come before the note, outside it. */}
              <div className="page-gaps" aria-hidden="true" />
              <EditorContent className="doc-host" editor={editor} />
              {editor && (
                <KeyFactMarks
                  editor={editor}
                  wrap={docWrapEl}
                  canvas={canvasEl}
                  rail={canvasWrapEl}
                  scale={scaled ? scale : 1}
                  focus={!narrow}
                />
              )}
              {editor && (
                <InkLayer
                  editor={editor}
                  page={pageEl}
                  drawing={drawing && !trashed}
                  settings={{ ...DEFAULT_DRAW, ...draw }}
                  readOnly={readOnly}
                  onPen={onPen}
                  onState={onInkState}
                  onEditPicture={setEditing}
                />
              )}
            </div>
          </article>
          </div>
        </div>
        </div>

        {outlineOpen && (
          <>
            <div className="scrim" onClick={() => setOutlineOpen(false)} />
            <aside className="outline" aria-label="Outline">
              <div className="outline-head">
                <span>Outline</span>
                <button type="button" className="icon-btn" aria-label="Close outline" onClick={() => setOutlineOpen(false)}>
                  <X size={16} />
                </button>
              </div>
              {outline.length === 0 ? (
                <p className="outline-empty">Headings in this note will appear here, so you can jump between sections.</p>
              ) : (
                <nav className="outline-list">
                  {outline.map((item) => (
                    <div key={item.pos} className="outline-row">
                      <button type="button" className={`outline-item is-l${item.level}`} onClick={() => jumpTo(item)}>
                        {item.text}
                      </button>
                      {testMe && item.sent && <TestMeHeading href={testMe(item.sent)} heading={item.text} />}
                    </div>
                  ))}
                </nav>
              )}
            </aside>
          </>
        )}

        {summaryOpen && <SummaryPanel note={note} editor={editor} run={summaryRun} onClose={() => setSummaryOpen(false)} />}
      </div>

      {math && editor && <MathEditor key={math.pos} editor={editor} target={math} onClose={() => setMath(null)} />}

      {editing && (
        <Suspense fallback={null}>
          <ImageEditor
            src={editing.src}
            onCancel={() => setEditing(null)}
            onSave={(src, size) => {
              editing.apply(src, size)
              setEditing(null)
            }}
          />
        </Suspense>
      )}
    </div>
  )
}

/** A place in the text and where it is on the screen. */
interface Place {
  pos: number
  top: number
}

/**
 * The block at a height on the screen, and the line in it if the browser can say, because a
 * gap inside a paragraph goes with the view. While drawing the text doesn't take pointer
 * events, so what the browser says may be nowhere near, and then the block has to do.
 */
function placeAt(editor: Editor, y: number): Place | null {
  const { view } = editor
  const column = view.dom.getBoundingClientRect()
  if (y < column.top || y > column.bottom) return null
  const block = Array.from(view.dom.children).find((el) => el.getBoundingClientRect().bottom > y)
  if (!block) return null
  const from = view.posAtDOM(block, 0)
  const $from = view.state.doc.resolve(from)
  const to = $from.depth ? $from.end(1) : from + (view.state.doc.nodeAt(from)?.nodeSize ?? 0)
  const found = view.posAtCoords({ left: column.left + column.width / 2, top: y })?.pos
  const pos = found != null && found >= from && found <= to ? found : from
  return { pos, top: view.coordsAtPos(pos).top }
}

/** How much the page is scaled to suit the space it is shown in (see fitScale). */
function useFitScale(canvas: HTMLElement | null, shrink: boolean): number {
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    if (!canvas) {
      setScale(1)
      return
    }
    const measure = () => {
      const style = getComputedStyle(canvas)
      const room = canvas.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      setScale((now) => fitScale(room, shrink, isWideScreen() ? WIDE_ZOOM : 1, now, growSlack()))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(canvas)
    const wide = window.matchMedia(WIDE_QUERY)
    wide.addEventListener('change', measure)
    return () => {
      observer.disconnect()
      wide.removeEventListener('change', measure)
    }
  }, [canvas, shrink])
  return scale
}
