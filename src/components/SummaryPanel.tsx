import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from '@tiptap/core'
import { X } from 'lucide-react'
import type { Library } from '../lib/library'
import { serverFetch, syncNow, useSyncState } from '../lib/sync'
import { collectImages, hasPictures, hashText, summaryMessage } from '../lib/summary'
import type { NoteMeta } from '../lib/types'
import { formatDateTime, useLatest } from '../lib/util'

const UNREACHABLE = "Couldn't reach the server. Check your connection, or try a smaller note."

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
  /** What is happening now, or null when idle. */
  step: string | null
  error: string | null
  start: () => void
}

/**
 * Makes a note's summary: one request at a time, cancelled (and nothing saved) when the note is left.
 * It lives with the note rather than the panel, so closing the panel doesn't lose a reply on its way.
 */
export function useSummaryRun(noteId: string, editor: Editor | null, flush: () => Promise<void>, lib: Library): SummaryRun {
  const [step, setStep] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const running = useRef<AbortController | null>(null)
  const libRef = useLatest(lib)

  useEffect(() => () => running.current?.abort(), [])

  const start = useCallback(async () => {
    if (running.current || !editor || editor.isDestroyed) return
    const controller = new AbortController()
    running.current = controller
    setError(null)
    setStep('Reading pictures…')
    try {
      // What is sent has to be what is saved, or the hash would mark a fresh summary Out of date.
      await flush()
      const sent = libRef.current.getNote(noteId)
      if (!sent) return
      const { images, read, total } = await collectImages(editor, noteId, controller.signal)
      setStep('Summarising…')
      const res = await serverFetch('/summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: sent.title, text: sent.text, images }),
        signal: controller.signal,
      })
      if (!res) {
        setError('Sign in to sync to make summaries.')
        return
      }
      const data = (await res.json().catch(() => null)) as { text?: unknown; error?: string } | null
      // A redirect to some other sign-in page (kept manual by serverFetch) is also a sign-in problem.
      const status = res.type === 'opaqueredirect' ? 401 : res.status
      if (status === 401) void syncNow()
      if (!res.ok || status === 401) {
        setError(summaryMessage(status, data?.error))
        return
      }
      const text = typeof data?.text === 'string' ? data.text.trim() : ''
      if (!text) {
        setError('The summary came back empty. Try again.')
        return
      }
      // Saved even if the note has changed meanwhile: the hash is of the text that was sent, so it shows Out of date.
      libRef.current.setSummary(noteId, { text, textHash: hashText(sent.text), at: Date.now(), read, total })
    } catch {
      if (!controller.signal.aborted) setError(UNREACHABLE)
    } finally {
      if (running.current === controller) running.current = null
      if (!controller.signal.aborted) setStep(null)
    }
  }, [editor, flush, libRef, noteId])

  return { step, error, start: () => void start() }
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
  const { summary } = note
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
