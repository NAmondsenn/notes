import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from '@tiptap/core'
import { Sparkles, X } from 'lucide-react'
import { useAccount, useTidalUrl } from '../lib/account'
import type { Library } from '../lib/library'
import { useSyncState } from '../lib/sync'
import { ADD_KEY_MESSAGE, cachedSummary, collectImages, hasPictures, hashText, loadSummary, requestSummary } from '../lib/summary'
import type { NoteSummary } from '../lib/summary'
import { RunFailure, dismissFailure, getRunState, startRun, subscribe } from '../lib/summaryRuns'
import type { NoteMeta } from '../lib/types'
import { cx, formatDateTime, useLatest } from '../lib/util'

function useOnline(): boolean {
  return useSyncExternalStore(
    (fn) => {
      window.addEventListener('online', fn)
      window.addEventListener('offline', fn)
      return () => {
        window.removeEventListener('online', fn)
        window.removeEventListener('offline', fn)
      }
    },
    () => navigator.onLine,
  )
}

/** The button that opens the panel: every signed-in account has summaries (with its own AI key in Tidal); the demo has none. */
export function SummaryToggle({ open, onClick }: { open: boolean; onClick: () => void }) {
  if (!useAccount()) return null
  return (
    <button type="button" className={cx('icon-btn', open && 'is-active')} aria-label="Summary" aria-pressed={open} title="Summary" onClick={onClick}>
      <Sparkles size={18} />
    </button>
  )
}

export interface SummaryRun {
  /** What is happening to this note's summary now, or null when idle. */
  step: string | null
  error: string | null
  /** Closes the failure message (a refusal too). */
  dismiss: () => void
  /** Bumps whenever a run ends, so the panel reads the stored summary again. */
  finished: number
  /** The summary this note's last run was given, if that is the latest run. */
  made: NoteSummary | null
  start: () => void
}

/**
 * Starts and follows this note's summary. The request itself lives in `summaryRuns`, not here, so
 * leaving the note or a remount from another device doesn't cancel it, and coming back finds it.
 */
export function useSummaryRun(noteId: string, editor: Editor | null, flush: () => Promise<void>, lib: Library): SummaryRun {
  const { active, failed, finished, result } = useSyncExternalStore(subscribe, getRunState)
  const [refused, setRefused] = useState<string | null>(null)
  const libRef = useLatest(lib)

  // The refusal is about whatever was running; once that ends, it no longer applies.
  useEffect(() => setRefused(null), [finished])

  const start = useCallback(() => {
    if (!editor || editor.isDestroyed) return
    setRefused(null)
    const outcome = startRun(noteId, 'Reading pictures…', async (setStep, signal) => {
      // The pictures are listed now, while the editor is certainly alive.
      const collecting = collectImages(editor, noteId, signal)
      collecting.catch(() => {})
      // What is sent has to be what is saved, or the hash would mark a fresh summary Out of date.
      await flush()
      const sent = libRef.current.getNote(noteId)
      if (!sent) throw new RunFailure('This note is no longer here.')
      const { images, read, total } = await collecting
      setStep('Summarising…')
      return requestSummary({ noteId, title: sent.title, text: sent.text, images, read, total }, signal)
    })
    if (outcome === 'busy') setRefused('A summary is already being made.')
  }, [editor, flush, libRef, noteId])

  return {
    step: active?.noteId === noteId ? active.step : null,
    error: refused ?? failed[noteId] ?? null,
    dismiss: () => {
      setRefused(null)
      dismissFailure(noteId)
    },
    finished,
    made: result?.noteId === noteId ? result.summary : null,
    start,
  }
}

/** What is known about the note's stored summary: still asking, the server has none, or it could not be asked. */
type Stored = { noteId: string; summary: NoteSummary | null; status: 'loading' | 'known' | 'unknown' }

/** The later of two summaries; either may be missing. */
function newer(a: NoteSummary | null, b: NoteSummary | null): NoteSummary | null {
  return a && b ? (b.at > a.at ? b : a) : (a ?? b)
}

/**
 * The note's stored summary: what was kept here at once, then what the server has, now, after every
 * run, when the connection comes back, and when he signs in or the server is reachable again
 * (`canAsk`; the raw sync state would also read on every sync round). The summary a run was handed
 * stands in when the server can't be asked, unless a later one is kept. A summary on screen stays
 * there while the next read is in flight, even when storage keeps nothing.
 */
function useStoredSummary(noteId: string, finished: number, online: boolean, canAsk: boolean, made: NoteSummary | null): Stored {
  const [stored, setStored] = useState<Stored>(() => ({ noteId, summary: cachedSummary(noteId), status: 'loading' }))
  const madeRef = useLatest(made)
  useEffect(() => {
    const controller = new AbortController()
    const kept = newer(cachedSummary(noteId), madeRef.current)
    // For the same note, whatever is shown stays until the answer comes.
    setStored((was) => (was.noteId === noteId ? { ...was, summary: newer(was.summary, kept) } : { noteId, summary: kept, status: 'loading' }))
    void loadSummary(noteId, controller.signal).then((found) => {
      if (controller.signal.aborted) return
      setStored((was) => ({
        noteId,
        summary: found === undefined ? newer(was.noteId === noteId ? was.summary : null, kept) : found,
        status: found === undefined ? 'unknown' : 'known',
      }))
    })
    return () => controller.abort()
  }, [noteId, finished, online, canAsk, madeRef])
  return stored.noteId === noteId ? stored : { noteId, summary: cachedSummary(noteId), status: 'loading' }
}

/** Why the button is off, or null when it can be pressed. */
function whyNot(note: NoteMeta, editor: Editor | null, sync: ReturnType<typeof useSyncState>, online: boolean): string | null {
  if (sync === 'off') return 'Summaries need the Notes server, and this app has none.'
  if (sync === 'locked') return 'Sign in to sync to make summaries.'
  if (!online) return "You're offline. Summaries need a connection."
  if (!note.text.trim() && !(editor && !editor.isDestroyed && hasPictures(editor))) return 'Nothing to summarise yet.'
  return null
}

export function SummaryPanel({
  note,
  editor,
  run,
  onClose,
}: {
  note: NoteMeta
  editor: Editor | null
  run: SummaryRun
  onClose: () => void
}) {
  const sync = useSyncState()
  const online = useOnline()
  const tidalUrl = useTidalUrl()
  const { summary, status } = useStoredSummary(note.id, run.finished, online, sync === 'syncing' || sync === 'synced', run.made)
  const outOfDate = summary != null && hashText(note.text) !== summary.textHash
  const reason = whyNot(note, editor, sync, online)
  const goRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  // A failure is above the summary; he pressed the button at the bottom, so bring the panel back to the top.
  useEffect(() => {
    if (run.error) panelRef.current?.scrollTo?.({ top: 0 })
  }, [run.error])
  // The message he closed was the focus; put it on the button that tries again (or the panel, if that is off).
  const dismiss = () => {
    run.dismiss()
    const go = goRef.current
    if (go && !go.disabled) go.focus()
    else panelRef.current?.focus()
  }

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="outline summary" aria-label="Summary" tabIndex={-1} ref={panelRef}>
        <div className="outline-head">
          <span>Summary</span>
          <button type="button" className="icon-btn" aria-label="Close summary" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        {run.error && (
          <div className="summary-error" role="alert">
            <p>
              {run.error}
              {run.error === ADD_KEY_MESSAGE && tidalUrl && (
                <>
                  {' '}
                  <a href={`${tidalUrl.replace(/\/+$/, '')}/settings`} target="_blank" rel="noreferrer">
                    Open Tidal settings
                  </a>
                </>
              )}
            </p>
            <button type="button" className="icon-btn" aria-label="Dismiss message" onClick={dismiss}>
              <X size={14} />
            </button>
          </div>
        )}
        {summary ? (
          <div className="summary-body">
            {outOfDate && <p className="summary-stale">Out of date</p>}
            {/* A React text node: whatever the model wrote is shown as it is, never as markup. */}
            <p className="summary-text">{summary.text}</p>
            {summary.read < summary.total && (
              <p className="summary-meta">
                Read {summary.read} of {summary.total} pictures
              </p>
            )}
            <p className="summary-meta">{formatDateTime(summary.at)}</p>
          </div>
        ) : status === 'known' ? (
          <p className="outline-empty">Nothing summarised yet. A summary reads the text, pictures and handwriting in this note.</p>
        ) : status === 'unknown' ? (
          <p className="outline-empty">
            {online
              ? "Can't check for a summary from the server right now (not signed in, or it can't be reached). It is checked again when that changes."
              : "Can't check for a summary while you're offline. It is checked again when you're back online."}
          </p>
        ) : null}
        {run.step && (
          <p className="summary-meta" role="status">
            {run.step}
          </p>
        )}
        {reason && <p className="summary-meta">{reason}</p>}
        <button ref={goRef} type="button" className="btn is-primary summary-go" disabled={reason != null || run.step != null} onClick={run.start}>
          {summary ? 'Refresh' : 'Summarise'}
        </button>
      </aside>
    </>
  )
}
