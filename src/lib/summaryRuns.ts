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
  /** How the last run ended, if it failed. It stays until the next run starts. */
  failed: { noteId: string; error: string } | null
  /** Goes up whenever a run ends, so a panel knows to read the stored summary again. */
  finished: number
  /** The summary the last run was given, so a panel has it even if it can't read it back from the server. */
  result: { noteId: string; summary: NoteSummary } | null
}

type Job = (setStep: (step: string) => void, signal: AbortSignal) => Promise<NoteSummary | void>

let state: RunState = { active: null, failed: null, finished: 0, result: null }
let controller: AbortController | null = null
const listeners = new Set<() => void>()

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
  update({ active: { noteId, step: firstStep }, failed: null, result: null })
  const setStep = (step: string) => {
    if (controller === mine) update({ active: { noteId, step } })
  }
  void (async () => {
    let failed: RunState['failed'] = null
    let result: RunState['result'] = null
    try {
      const summary = await job(setStep, mine.signal)
      if (summary) result = { noteId, summary }
    } catch (err) {
      if (!mine.signal.aborted) failed = { noteId, error: err instanceof RunFailure ? err.message : GENERIC }
    }
    controller = null
    update({ active: null, failed, result, finished: state.finished + 1 })
  })()
  return 'started'
}

/** Forgets how a run for this note failed, once the message has been seen or is out of place. */
export function clearFailure(noteId: string) {
  if (state.failed?.noteId === noteId) update({ failed: null })
}

/** Closing the page is the only thing that stops a run. */
export function abortRun() {
  controller?.abort()
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', abortRun)
