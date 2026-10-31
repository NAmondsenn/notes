import { describe, expect, test } from 'vitest'
import { createStudyActivity } from './studyActivity'

const SEC = 1000
const MIN = 60 * SEC
const T0 = Date.UTC(2026, 9, 31, 10, 0, 0)

/** Notes activity every `every` ms from T0 for `span` ms, and returns the last time. */
function steady(a: ReturnType<typeof createStudyActivity>, span: number, every: number): number {
  let now = T0
  for (; now <= T0 + span; now += every) a.note(now)
  return now - every
}

describe('study activity', () => {
  test('single click is not due', () => {
    const a = createStudyActivity()
    a.note(T0)
    expect(a.due(T0, 2)).toBe(false)
    expect(a.due(T0 + 5 * SEC, 1)).toBe(false)
  })

  test('2 minutes of steady activity is due at the default', () => {
    const a = createStudyActivity()
    const last = steady(a, 2 * MIN, 10 * SEC)
    expect(a.due(last, 2)).toBe(true)
    // Not before four separate windows have seen activity.
    const b = createStudyActivity()
    steady(b, 80 * SEC, 10 * SEC)
    expect(b.due(T0 + 80 * SEC, 2)).toBe(false)
  })

  test('activity spread over 10 minutes is not due', () => {
    const a = createStudyActivity()
    // One touch a minute, never four windows inside three minutes.
    for (let m = 0; m <= 10; m++) a.note(T0 + m * MIN + 10 * SEC)
    expect(a.due(T0 + 10 * MIN + 10 * SEC, 2)).toBe(false)
  })

  test('reset clears it', () => {
    const a = createStudyActivity()
    const last = steady(a, 2 * MIN, 10 * SEC)
    expect(a.due(last, 2)).toBe(true)
    a.reset()
    expect(a.due(last, 2)).toBe(false)
  })

  test('activity that stopped goes stale', () => {
    const a = createStudyActivity()
    const last = steady(a, 2 * MIN, 10 * SEC)
    expect(a.due(last, 2)).toBe(true)
    expect(a.due(last + 4 * MIN, 2)).toBe(false)
  })

  test('1 and 10 minute thresholds', () => {
    const a = createStudyActivity()
    a.note(T0)
    expect(a.due(T0, 1)).toBe(false)
    a.note(T0 + 30 * SEC)
    expect(a.due(T0 + 30 * SEC, 1)).toBe(true)

    const b = createStudyActivity()
    // 19 windows in 9.5 minutes: one short of 20.
    for (let w = 0; w < 19; w++) b.note(T0 + w * 30 * SEC)
    expect(b.due(T0 + 18 * 30 * SEC, 10)).toBe(false)
    b.note(T0 + 19 * 30 * SEC)
    expect(b.due(T0 + 19 * 30 * SEC, 10)).toBe(true)
  })
})
