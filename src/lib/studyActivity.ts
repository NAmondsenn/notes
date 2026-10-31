/*
 * Notices steady work, for the "Studying? Start the Tidal timer" card. Each typed key,
 * click, scroll or touch marks the 30-second window it falls in. Steady work is at least
 * `afterMins * 2` different windows inside the last `afterMins + 1` minutes, so one brush
 * of the mouse never counts. GetFlashed keeps its own copy (public/study-activity.js),
 * because the two apps share no code: keep them the same.
 */
const WINDOW_MS = 30_000
const MINUTE_MS = 60_000
// The longest look-back is 10 + 1 minutes; older windows can never matter again.
const KEEP_MS = 11 * MINUTE_MS

export interface StudyActivity {
  note(now: number): void
  due(now: number, afterMins: number): boolean
  reset(): void
}

export function createStudyActivity(): StudyActivity {
  const windows = new Set<number>()
  return {
    note(now) {
      windows.add(Math.floor(now / WINDOW_MS))
      for (const w of windows) if (w * WINDOW_MS <= now - KEEP_MS) windows.delete(w)
    },
    due(now, afterMins) {
      const since = now - (afterMins + 1) * MINUTE_MS
      let seen = 0
      for (const w of windows) if (w * WINDOW_MS > since) seen++
      return seen >= afterMins * 2
    },
    reset() {
      windows.clear()
    },
  }
}
