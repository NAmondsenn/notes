/**
 * The summary being made, kept outside the note view. A note view is thrown away when he opens
 * another note and when a change from another device replaces it, and the request must not die
 * with it: the panel finds the run here when it comes back. There is at most one run at a time,
 * which is also all the server allows. Only the page closing aborts it.
 */

import type { NoteSummary } from './summary'

/** A failure whose message is fit to show him as it is. */
export class RunFailure extends Error {}

const GENERIC = 'The summary could not be made. Try again.'

export interface RunState {
  /** The run in progress, and what it is doing. */
  active: { noteId: string; step: string } | null
  /**
   * Why each note's last run failed. A failure stays until he dismisses it or starts another run
   * for that note, however much he moves about meanwhile; it is not kept past a reload.
   */
  failed: Record<string, string>
  /** Goes up whenever a run ends, so a panel knows to read the stored summary again. */
  finished: number
  /** The summary the last run was given, so a panel has it even if it can't read it back from the server. */
  result: { noteId: string; summary: NoteSummary } | null
}

type Job = (setStep: (step: string) => void, signal: AbortSignal) => Promise<NoteSummary | void>

let state: RunState = { active: null, failed: {}, finished: 0, result: null }
let controller: AbortController | null = null
const listeners = new Set<() => void>()

function withoutKey(failed: RunState['failed'], noteId: string): RunState['failed'] {
  const { [noteId]: _gone, ...rest } = failed
  return rest
}

function update(next: Partial<RunState>) {
  state = { ...state, ...next }
  listeners.forEach((fn) => fn())
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function getRunState(): RunState {
  return state
}

/**
 * Starts `job` for a note. 'busy' means another note's summary is being made and nothing was started;
 * 'running' means this note's already is. The job is called at once, before this returns.
 */
export function startRun(noteId: string, firstStep: string, job: Job): 'started' | 'running' | 'busy' {
  if (state.active) return state.active.noteId === noteId ? 'running' : 'busy'
  const mine = new AbortController()
  controller = mine
  update({ active: { noteId, step: firstStep }, failed: withoutKey(state.failed, noteId), result: null })
  const setStep = (step: string) => {
    if (controller === mine) update({ active: { noteId, step } })
  }
  void (async () => {
    let failure: string | null = null
    let result: RunState['result'] = null
    try {
      const summary = await job(setStep, mine.signal)
      if (summary) result = { noteId, summary }
    } catch (err) {
      if (!mine.signal.aborted) failure = err instanceof RunFailure ? err.message : GENERIC
    }
    controller = null
    // Read now, not before the job: he may have dismissed another note's failure while it ran.
    update({ active: null, failed: failure ? { ...state.failed, [noteId]: failure } : state.failed, result, finished: state.finished + 1 })
  })()
  return 'started'
}

/** He has read the failure and closed it. */
export function dismissFailure(noteId: string) {
  if (noteId in state.failed) update({ failed: withoutKey(state.failed, noteId) })
}

/** Closing the page is the only thing that stops a run. */
export function abortRun() {
  controller?.abort()
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', abortRun)
