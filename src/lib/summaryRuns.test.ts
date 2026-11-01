// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest'

type Runs = typeof import('./summaryRuns')
let runs: Runs

/** A job that ends when the test says so. */
function held() {
  let finish!: () => void
  let fail!: (err: Error) => void
  const done = new Promise<void>((resolve, reject) => {
    finish = resolve
    fail = reject
  })
  let signal!: AbortSignal
  let setStep!: (step: string) => void
  const job = async (set: (step: string) => void, s: AbortSignal) => {
    setStep = set
    signal = s
    await done
  }
  return { job, finish: () => finish(), fail: (err: Error) => fail(err), signal: () => signal, setStep: (step: string) => setStep(step) }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(async () => {
  vi.resetModules()
  runs = await import('./summaryRuns')
})

describe('summaryRuns', () => {
  test('a run is idle, then active with its step, then done', async () => {
    expect(runs.getRunState()).toEqual({ active: null, failed: null, finished: 0, result: null })
    const a = held()
    expect(runs.startRun('a', 'Reading pictures…', a.job)).toBe('started')
    expect(runs.getRunState().active).toEqual({ noteId: 'a', step: 'Reading pictures…' })
    a.setStep('Summarising…')
    expect(runs.getRunState().active).toEqual({ noteId: 'a', step: 'Summarising…' })
    a.finish()
    await settle()
    expect(runs.getRunState()).toEqual({ active: null, failed: null, finished: 1, result: null })
  })

  test('the job starts at once, and subscribers hear about each change', async () => {
    const heard = vi.fn()
    const off = runs.subscribe(heard)
    const a = held()
    runs.startRun('a', 'Go', a.job)
    expect(a.signal()).toBeInstanceOf(AbortSignal)
    expect(heard).toHaveBeenCalledTimes(1)
    a.finish()
    await settle()
    expect(heard).toHaveBeenCalledTimes(2)
    off()
    runs.startRun('a', 'Go', held().job)
    expect(heard).toHaveBeenCalledTimes(2)
  })

  test('only one run at a time: another note is refused, the same note is told it is running', async () => {
    const a = held()
    runs.startRun('a', 'Go', a.job)
    const b = held()
    expect(runs.startRun('b', 'Go', b.job)).toBe('busy')
    expect(runs.startRun('a', 'Go', b.job)).toBe('running')
    expect(runs.getRunState().active?.noteId).toBe('a')
    expect(b.signal()).toBeUndefined() // the refused job never ran
    a.finish()
    await settle()
    expect(runs.startRun('b', 'Go', b.job)).toBe('started')
  })

  test('a failure is kept for its note until the next run starts', async () => {
    const a = held()
    runs.startRun('a', 'Go', a.job)
    a.fail(new runs.RunFailure('GetFlashed is down.'))
    await settle()
    expect(runs.getRunState().failed).toEqual({ noteId: 'a', error: 'GetFlashed is down.' })
    expect(runs.getRunState().active).toBeNull()
    runs.startRun('b', 'Go', held().job)
    expect(runs.getRunState().failed).toBeNull()
  })

  test('an unexpected error shows a plain message, not the error', async () => {
    const a = held()
    runs.startRun('a', 'Go', a.job)
    a.fail(new Error('secret internals'))
    await settle()
    expect(runs.getRunState().failed?.error).toBe('The summary could not be made. Try again.')
  })

  test('only closing the page aborts it', async () => {
    const a = held()
    runs.startRun('a', 'Go', a.job)
    await settle()
    expect(a.signal().aborted).toBe(false) // nothing else touches it
    window.dispatchEvent(new Event('pagehide'))
    expect(a.signal().aborted).toBe(true)
    a.fail(new DOMException('aborted', 'AbortError'))
    await settle()
    expect(runs.getRunState()).toEqual({ active: null, failed: null, finished: 1, result: null })
  })

  test('a step from an earlier run cannot disturb a later one', async () => {
    const a = held()
    runs.startRun('a', 'Go', a.job)
    a.finish()
    await settle()
    const b = held()
    runs.startRun('b', 'Go b', b.job)
    a.setStep('stale')
    expect(runs.getRunState().active).toEqual({ noteId: 'b', step: 'Go b' })
  })

  test('the summary a run was given is kept until the next run starts', async () => {
    const given = { noteId: 'a', text: 'T', textHash: 'abcd1234', at: 1, read: 0, total: 0 }
    runs.startRun('a', 'Go', async () => given)
    await settle()
    expect(runs.getRunState().result).toEqual({ noteId: 'a', summary: given })
    runs.startRun('b', 'Go', held().job)
    expect(runs.getRunState().result).toBeNull()
  })

  test('a failure can be cleared for its own note only', async () => {
    const a = held()
    runs.startRun('a', 'Go', a.job)
    a.fail(new runs.RunFailure('GetFlashed is down.'))
    await settle()
    runs.clearFailure('b')
    expect(runs.getRunState().failed?.noteId).toBe('a')
    runs.clearFailure('a')
    expect(runs.getRunState().failed).toBeNull()
  })
})
