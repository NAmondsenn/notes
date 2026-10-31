import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { Editor } from '@tiptap/core'
import { X } from 'lucide-react'
import type { Library } from '../lib/library'
import { useSyncState } from '../lib/sync'
import { cachedSummary, collectImages, hasPictures, hashText, loadSummary, requestSummary } from '../lib/summary'
import type { NoteSummary } from '../lib/summary'
import { RunFailure, getRunState, startRun, subscribe } from '../lib/summaryRuns'
import type { NoteMeta } from '../lib/types'
import { formatDateTime, useLatest } from '../lib/util'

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

export interface SummaryRun {
  /** What is happening to this note's summary now, or null when idle. */
  step: string | null
  error: string | null
  /** Bumps whenever a run ends, so the panel reads the stored summary again. */
  finished: number
  start: () => void
}

/**
 * Starts and follows this note's summary. The request itself lives in `summaryRuns`, not here, so
 * leaving the note or a remount from another device doesn't cancel it, and coming back finds it.
 */
export function useSummaryRun(noteId: string, editor: Editor | null, flush: () => Promise<void>, lib: Library): SummaryRun {
  const { active, failed, finished } = useSyncExternalStore(subscribe, getRunState)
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
      await requestSummary({ noteId, title: sent.title, text: sent.text, images, read, total }, signal)
    })
    if (outcome === 'busy') setRefused('A summary is already being made.')
  }, [editor, flush, libRef, noteId])

  return {
    step: active?.noteId === noteId ? active.step : null,
    error: refused ?? (failed?.noteId === noteId ? failed.error : null),
    finished,
    start,
  }
}

/** The note's stored summary: what was kept here at once, then what the server has, now and after every run. */
function useStoredSummary(noteId: string, finished: number): NoteSummary | null {
  const [summary, setSummary] = useState(() => cachedSummary(noteId))
  useEffect(() => {
    const controller = new AbortController()
    setSummary(cachedSummary(noteId))
    void loadSummary(noteId, controller.signal).then((found) => {
      if (found !== undefined && !controller.signal.aborted) setSummary(found)
    })
    return () => controller.abort()
  }, [noteId, finished])
  return summary
}

/** Why the button is off, or null when it can be pressed. */
function whyNot(note: NoteMeta, editor: Editor | null, sync: ReturnType<typeof useSyncState>, online: boolean): string | null {
  if (sync === 'off') return 'Summaries need the Notes server, and this app has none.'
  if (sync === 'locked' || sync === 'gate') return 'Sign in to sync to make summaries.'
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
  const summary = useStoredSummary(note.id, run.finished)
  const outOfDate = summary != null && hashText(note.text) !== summary.textHash
  const reason = whyNot(note, editor, sync, online)

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="outline summary" aria-label="Summary">
        <div className="outline-head">
          <span>Summary</span>
          <button type="button" className="icon-btn" aria-label="Close summary" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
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
        ) : (
          <p className="outline-empty">Nothing summarised yet. A summary reads the text, pictures and handwriting in this note.</p>
        )}
        {run.step && (
          <p className="summary-meta" role="status">
            {run.step}
          </p>
        )}
        {run.error && (
          <p className="summary-error" role="alert">
            {run.error}
          </p>
        )}
        {reason && <p className="summary-meta">{reason}</p>}
        <button type="button" className="btn is-primary summary-go" disabled={reason != null || run.step != null} onClick={run.start}>
          {summary ? 'Refresh' : 'Summarise'}
        </button>
      </aside>
    </>
  )
}
