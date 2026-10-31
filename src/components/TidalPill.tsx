import { useCallback, useEffect, useRef, useState } from 'react'
import { ExternalLink, Pause, Play, Repeat, Square, Timer } from 'lucide-react'
import { serverFetch } from '../lib/sync'
import type { Notebook } from '../lib/types'
import { cx, useLatest } from '../lib/util'
import { StudyPrompt, isTemplates, useStudyPrompt } from './StudyPrompt'

export interface TidalSubject {
  id: string
  name: string
  color: string
  /** The notebook this subject is in Notes. */
  itemId: string | null
}

interface TidalSession {
  id: string
  name: string
  color: string
  endTime: number
  duration: number
  source: string | null
  detail: string | null
}

export interface TidalState {
  timer: {
    active: boolean
    paused: boolean
    /** Paused by Tidal because nothing happened for a while; carries on at the next activity. */
    idle: boolean
    elapsedMs: number
    source: string | null
    detail: string | null
    subject: TidalSubject | null
  }
  goalSecs: number
  /** The "Studying?" card's settings. Missing when Tidal is older than this app. */
  prompt?: { enabled: boolean; afterMins: number; snoozedUntil: number }
  subjects: TidalSubject[]
  sessions: TidalSession[]
  url: string | null
}

const SOURCES: Record<string, string> = { notes: 'Notes', flashcards: 'GetFlashed' }

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  return h ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`
}

function short(secs: number): string {
  const s = Math.max(0, Math.floor(secs))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h) return m ? `${h}h ${m}m` : `${h}h`
  return m ? `${m}m` : s ? `${s}s` : '0m'
}

/**
 * Tidal's study timer, for the notebook that is open. Each notebook is a subject in Tidal,
 * so "Start Tidal" times that subject; the panel shows today's total and recent sessions.
 * Hidden when Notes has no Tidal set up, or when there is nothing to time from this note.
 * Also asks "Studying?" (StudyPrompt) after steady work with the timer off, which can show
 * even when there is no pill; `trashed` says the open note is in the Trash.
 */
export function TidalPill({ notebook, detail, trashed }: { notebook?: Notebook; detail?: string; trashed?: boolean }) {
  const [data, setData] = useState<TidalState | null>(null)
  // Whether the last ask got an answer. The pill keeps showing old data through a hiccup; the card must not.
  const [reachable, setReachable] = useState(false)
  const [syncedAt, setSyncedAt] = useState(0)
  const [, setTick] = useState(0)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const root = useRef<HTMLDivElement>(null)

  const apply = useCallback((next: TidalState) => {
    setData(next)
    setReachable(true)
    setSyncedAt(Date.now())
  }, [])

  const load = useCallback(async () => {
    try {
      const res = await serverFetch('/tidal')
      if (!res) return setData(null)
      if (res.ok) apply(await res.json())
      else {
        setReachable(false)
        if (res.status === 401 || res.status === 404) setData(null)
      }
    } catch {
      // Offline: keep showing what we had.
      setReachable(false)
    }
  }, [apply])

  useEffect(() => {
    void load()
    const poll = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, 10_000)
    const onWake = () => {
      if (document.visibilityState === 'visible') void load()
    }
    window.addEventListener('focus', onWake)
    document.addEventListener('visibilitychange', onWake)
    return () => {
      window.clearInterval(poll)
      window.removeEventListener('focus', onWake)
      document.removeEventListener('visibilitychange', onWake)
    }
  }, [load])

  // Typing, clicking or scrolling tells Tidal you're here (at most every 30 s), so a session
  // doesn't pause while you work, and one that paused for being idle carries on.
  const latest = useLatest(data)
  const sentAt = useRef(0)
  useEffect(() => {
    const onActivity = () => {
      const t = latest.current?.timer
      if (!t?.active || (t.paused && !t.idle) || Date.now() - sentAt.current < 30_000) return
      sentAt.current = Date.now()
      serverFetch('/tidal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'activity' }) })
        .then(async (res) => {
          if (res?.ok) apply(await res.json())
        })
        .catch(() => {})
    }
    const types = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart', 'scroll']
    for (const type of types) document.addEventListener(type, onActivity, { capture: true, passive: true })
    return () => {
      for (const type of types) document.removeEventListener(type, onActivity, { capture: true })
    }
  }, [apply, latest])

  const running = Boolean(data?.timer.active && !data.timer.paused)
  useEffect(() => {
    if (!running) return
    const id = window.setInterval(() => setTick((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [running])

  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // True when Tidal took it. A quiet call leaves failures unreported.
  const act = async (action: string, extra: Record<string, unknown> = {}, quiet = false): Promise<boolean> => {
    setBusy(true)
    setError('')
    try {
      const res = await serverFetch('/tidal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      })
      if (!res) return false
      const body = await res.json().catch(() => ({}))
      if (res.ok) apply(body)
      else if (!quiet) setError(body.error ?? 'Tidal didn’t answer.')
      return res.ok
    } catch {
      if (!quiet) setError('Tidal can’t be reached right now.')
      return false
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!error) return
    const id = window.setTimeout(() => setError(''), 4000)
    return () => window.clearTimeout(id)
  }, [error])

  const { view: promptView, forget, notNow } = useStudyPrompt(data, reachable, notebook, Boolean(trashed) || isTemplates(notebook))
  const askStart = async (subject: TidalSubject) => {
    const mine = subject.itemId === notebook?.id
    await act('start', { notebookId: subject.itemId, detail: (mine && detail?.trim()) || undefined })
    forget()
  }
  const askResume = async () => {
    await act('resume')
    forget()
  }
  const askNotNow = () => {
    notNow()
    void act('snooze', {}, true)
  }
  const promptCard = promptView && (
    <StudyPrompt view={promptView} busy={busy} error={error} onStart={askStart} onResume={askResume} onNotNow={askNotNow} />
  )

  if (!data) return null
  const { timer } = data
  const here = notebook ? data.subjects.find((s) => s.itemId === notebook.id) : undefined
  if (!timer.active && !here) return promptCard ? <div className="tidal">{promptCard}</div> : null

  const elapsed = timer.elapsedMs + (running ? Date.now() - syncedAt : 0)
  const today =
    data.sessions.filter((s) => new Date(s.endTime).toDateString() === new Date().toDateString()).reduce((sum, s) => sum + s.duration, 0) +
    (timer.active ? elapsed / 1000 : 0)
  const recent = [...data.sessions].reverse().slice(0, 5)
  const start = () => {
    if (here && notebook) void act('start', { notebookId: notebook.id, detail: detail?.trim() || undefined })
  }
  const switchable = timer.active && here && timer.subject?.id !== here.id

  return (
    <div className="tidal" ref={root}>
      {promptCard}
      {open && (
        <div className="tidal-panel" role="dialog" aria-label="Today in Tidal">
          <div className="tidal-today">
            <span>Today</span>
            <strong>{short(today)}</strong>
            <span className="tidal-muted">of {short(data.goalSecs)}</span>
          </div>
          <div className="tidal-bar">
            <i style={{ width: `${Math.min(100, (today / data.goalSecs) * 100)}%` }} />
          </div>
          {recent.length > 0 && (
            <ul className="tidal-recent">
              {recent.map((s) => (
                <li key={s.id}>
                  <span className="tidal-dot" style={{ background: s.color }} />
                  <span className="tidal-what">
                    <span>{s.name}</span>
                    <small>{[SOURCES[s.source ?? ''] ?? 'Tidal', s.detail].filter(Boolean).join(' · ')}</small>
                  </span>
                  <span className="tidal-muted">{short(s.duration)}</span>
                </li>
              ))}
            </ul>
          )}
          {data.url && (
            <a className="tidal-open" href={data.url} target="_blank" rel="noreferrer">
              Open Tidal <ExternalLink size={13} />
            </a>
          )}
        </div>
      )}

      <div className={cx('tidal-pill', running && 'is-running', timer.paused && 'is-paused')}>
        {timer.active ? (
          <>
            <button
              type="button"
              className="tidal-main"
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
              title={timer.idle ? 'Paused because nothing happened for a while. It carries on when you’re back.' : 'Today’s study time'}
            >
              <span className="tidal-dot" style={{ background: timer.subject?.color }} />
              <span className="tidal-time">{clock(elapsed)}</span>
              <span className="tidal-name">
                {timer.subject?.name}
                {timer.idle ? ' · idle' : ''}
              </span>
            </button>
            {switchable && (
              <button type="button" className="tidal-icon" disabled={busy} onClick={start} title={`Switch to ${here.name}`} aria-label={`Switch to ${here.name}`}>
                <Repeat size={15} />
              </button>
            )}
            {timer.paused ? (
              <button type="button" className="tidal-icon" disabled={busy} onClick={() => void act('resume')} title="Resume" aria-label="Resume">
                <Play size={15} />
              </button>
            ) : (
              <button type="button" className="tidal-icon" disabled={busy} onClick={() => void act('pause')} title="Pause" aria-label="Pause">
                <Pause size={15} />
              </button>
            )}
            <button type="button" className="tidal-icon" disabled={busy} onClick={() => void act('stop')} title="End session" aria-label="End session">
              <Square size={13} />
            </button>
          </>
        ) : (
          <>
            <button type="button" className="tidal-start" disabled={busy} onClick={start} title={`Time ${here?.name} in Tidal`}>
              <Timer size={16} /> Start Tidal
            </button>
            <button type="button" className="tidal-main tidal-sub" onClick={() => setOpen((o) => !o)} aria-expanded={open} title="Today’s study time">
              {short(today)} today
            </button>
          </>
        )}
      </div>
      {error && !promptCard && (
        <div className="tidal-error" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}
