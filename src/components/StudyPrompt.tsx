import { useEffect, useRef, useState } from 'react'
import { createStudyActivity } from '../lib/studyActivity'
import { isTemplatesFolder } from '../lib/templates'
import type { TidalState, TidalSubject } from '../lib/tidal'
import type { Notebook } from '../lib/types'
import { useLatest } from '../lib/util'

const SNOOZE_MS = 30 * 60_000
const CHECK_MS = 15_000
// Not pointermove: a brush of the mouse is not studying.
const ACTIVITY = ['keydown', 'pointerdown', 'wheel', 'touchstart', 'scroll']

export interface PromptView {
  /** Start the notebook's subject, resume a session paused by hand, or pick a subject. */
  kind: 'start' | 'resume' | 'pick'
  subject: TidalSubject | null
  subjects: TidalSubject[]
}

/**
 * What the card would offer right now, or null when it must not show: Tidal is not there or is
 * older than this app (no `prompt`), not answering right now, the question is off or snoozed, the timer is running or
 * paused for being idle (that one carries on by itself), or the note can't be timed.
 */
export function promptView(
  data: TidalState | null,
  reachable: boolean,
  notebook: Notebook | undefined,
  blocked: boolean,
  now: number,
  hiddenUntil: number,
): PromptView | null {
  const prompt = data?.prompt
  if (!data || !reachable || !prompt || !prompt.enabled || blocked || now < prompt.snoozedUntil || now < hiddenUntil) return null
  const { timer } = data
  const subjects = data.subjects.filter((s) => s.itemId)
  const here = notebook ? subjects.find((s) => s.itemId === notebook.id) : undefined
  if (timer.active) {
    if (!timer.paused || timer.idle) return null
    // Resuming would time the old subject, so a different notebook starts its own instead.
    if (here && timer.subject?.id !== here.id) return { kind: 'start', subject: here, subjects }
    return { kind: 'resume', subject: timer.subject, subjects }
  }
  if (here) return { kind: 'start', subject: here, subjects }
  return subjects.length ? { kind: 'pick', subject: null, subjects } : null
}

/** `notebook` is the note's top-level folder (its subject), not a subfolder. */
export const isTemplates = (notebook?: Notebook) => Boolean(notebook && isTemplatesFolder(notebook))

/**
 * Decides when the card shows: after steady typing, clicking, scrolling or touching while the
 * timer is off (see lib/studyActivity.ts). Once shown it stays until it is answered, the timer
 * starts elsewhere, or the note stops qualifying. It never takes focus.
 */
export function useStudyPrompt(data: TidalState | null, reachable: boolean, notebook: Notebook | undefined, blocked: boolean) {
  const [activity] = useState(createStudyActivity)
  const [shown, setShown] = useState(false)
  const [hiddenUntil, setHiddenUntil] = useState(0)
  const view = promptView(data, reachable, notebook, blocked, Date.now(), hiddenUntil)
  const running = Boolean(data?.timer.active && !data.timer.paused)
  const latest = useLatest({ data, running, evaluate: (now: number) => promptView(data, reachable, notebook, blocked, now, hiddenUntil) })

  useEffect(() => {
    // Work while the timer runs is already being timed, so it doesn't count towards asking.
    const onActivity = () => {
      if (document.visibilityState === 'visible' && !latest.current.running) activity.note(Date.now())
    }
    for (const type of ACTIVITY) document.addEventListener(type, onActivity, { capture: true, passive: true })
    return () => {
      for (const type of ACTIVITY) document.removeEventListener(type, onActivity, { capture: true })
    }
  }, [activity, latest])

  // When the timer stops or is paused, the count starts again from nothing.
  const wasRunning = useRef(false)
  useEffect(() => {
    if (wasRunning.current && !running) activity.reset()
    wasRunning.current = running
  }, [activity, running])

  const check = useRef(() => {})
  check.current = () => {
    if (document.visibilityState !== 'visible') return
    const { data: state, evaluate } = latest.current
    const now = Date.now()
    if (!evaluate(now) || !state?.prompt) setShown(false)
    else if (activity.due(now, state.prompt.afterMins)) setShown(true)
  }
  // On a timer, and on each poll result (data is a new object every time Tidal answers).
  useEffect(() => {
    const id = window.setInterval(() => check.current(), CHECK_MS)
    return () => window.clearInterval(id)
  }, [])
  useEffect(() => check.current(), [data, reachable, notebook?.id, blocked, hiddenUntil])

  return {
    view: shown ? view : null,
    /** After Start, Resume or Not now: start counting again, so the card can't come straight back. */
    forget: () => activity.reset(),
    notNow: () => {
      setHiddenUntil(Date.now() + SNOOZE_MS)
      setShown(false)
      activity.reset()
    },
  }
}

interface Props {
  view: PromptView
  busy: boolean
  error: string
  onStart: (subject: TidalSubject) => void
  onResume: () => void
  onNotNow: () => void
}

/** A small card in the corner. Never a dialog, and nothing in it is focused for you. */
export function StudyPrompt({ view, busy, error, onStart, onResume, onNotNow }: Props) {
  const name = view.subject?.name
  const text =
    view.kind === 'pick'
      ? 'Studying? Pick a subject to start the Tidal timer.'
      : `Studying${name ? ` ${name}` : ''}? ${view.kind === 'resume' ? 'Resume' : 'Start'} the Tidal timer.`
  return (
    <div className="study-prompt" role="status">
      <p className="study-prompt-text">{text}</p>
      {view.kind === 'pick' && (
        // The subjects scroll in their own list; Not now stays below it, always in view.
        <div className="study-prompt-list">
          {view.subjects.map((s) => (
            <button key={s.id} type="button" className="study-prompt-btn is-subject" disabled={busy} onClick={() => onStart(s)}>
              <span className="tidal-dot" style={{ background: s.color }} />
              {s.name}
            </button>
          ))}
        </div>
      )}
      <div className="study-prompt-actions">
        {view.kind !== 'pick' && (
          <button
            type="button"
            className="study-prompt-btn is-primary"
            disabled={busy}
            onClick={() => (view.kind === 'resume' ? onResume() : view.subject && onStart(view.subject))}
          >
            {view.kind === 'resume' ? 'Resume' : 'Start'}
          </button>
        )}
        <button type="button" className="study-prompt-btn" disabled={busy} onClick={onNotNow}>
          Not now
        </button>
      </div>
      {error && (
        <p className="study-prompt-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
