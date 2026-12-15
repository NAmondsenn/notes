import { useEffect, useState } from 'react'
import { keptNotice, type Boot } from '../lib/account'
import { fetchAuthOptions, fetchPreview, type Preview } from '../lib/preview'
import { SignInCard, WaitingCard } from './SignInCard'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-12-14" as "14 Dec", read as written so no time zone can move it. */
function dayLabel(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? ''}`.trim() : date
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="preview-stat">
      <dt>{label}</dt>
      <dd>{value.toLocaleString('en-GB')}</dd>
    </div>
  )
}

function PreviewNumbers({ preview }: { preview: Preview }) {
  const { totals, thisWeek, weeks } = preview
  const tallest = Math.max(1, ...weeks.map((w) => w.edited))
  return (
    <>
      <dl className="preview-stats" aria-label="Totals">
        <Stat label="Notes" value={totals.notes} />
        <Stat label="Folders" value={totals.folders} />
        <Stat label="Words" value={totals.words} />
        <Stat label="Pictures" value={totals.pictures} />
        <Stat label="Key facts" value={totals.keyFacts} />
      </dl>
      <h2 className="preview-h">This week</h2>
      <dl className="preview-stats is-two" aria-label="This week">
        <Stat label="Written" value={thisWeek.written} />
        <Stat label="Edited" value={thisWeek.edited} />
      </dl>
      <h2 className="preview-h">Notes edited each week</h2>
      <div className="preview-chart" role="list">
        {weeks.map((w) => (
          <div className="preview-col" role="listitem" key={w.start} aria-label={`Week of ${dayLabel(w.start)}: ${w.edited} edited`}>
            <span className="preview-count">{w.edited}</span>
            <div className="preview-track">
              <div className="preview-bar" style={{ height: `${Math.max(w.edited ? 4 : 1.5, (w.edited / tallest) * 100)}%` }} />
            </div>
            <span className="preview-week">{dayLabel(w.start)}</span>
          </div>
        ))}
      </div>
    </>
  )
}

/** What a visitor sees: the admin's live numbers, with the sign-in card (or the waiting card) where the content would start. */
export function Front({ boot }: { boot: Extract<Boot, { kind: 'front' }> }) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [google, setGoogle] = useState(false)
  const pending = boot.account && boot.account.status === 'pending' ? boot.account : null

  useEffect(() => {
    let live = true
    void fetchPreview().then((p) => live && setPreview(p))
    void fetchAuthOptions().then((o) => live && setGoogle(o.google))
    return () => {
      live = false
    }
  }, [])

  return (
    <main className="front">
      <header className="front-head">
        <h1>Notes</h1>
        <p className="front-sub">Live preview · read only</p>
      </header>
      {boot.notice && (
        <p className="front-notice" role="alert">
          {boot.notice}
        </p>
      )}
      {boot.kept.map((k) => (
        <p className="front-notice" key={k.accountId}>
          {keptNotice(k)}
        </p>
      ))}
      {pending ? <WaitingCard name={pending.displayName} /> : <SignInCard google={google} />}
      {preview && <PreviewNumbers preview={preview} />}
    </main>
  )
}
