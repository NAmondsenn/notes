import { createContext, useContext, useEffect, useState } from 'react'
import { keptNotice, type FrontBoot } from '../lib/account'
import { fetchAuthOptions } from '../lib/authOptions'
import { SignInCard, WaitingCard } from './SignInCard'

/**
 * What the signed-out demo shows in place of an account: the sign-in choices (or the waiting card) with the sign-in
 * message, at the bottom of the sidebar where the account row is when signed in.
 */
export function TidalSection({ boot }: { boot: FrontBoot }) {
  const pending = boot.account && boot.account.status === 'pending' ? boot.account : null
  const [google, setGoogle] = useState(false)

  useEffect(() => {
    // A waiting account is not offered the buttons, so there is nothing to ask.
    if (pending) return
    let live = true
    void fetchAuthOptions().then((o) => live && setGoogle(o.google))
    return () => {
      live = false
    }
  }, [pending])

  return (
    <section className="demo-tidal" aria-label="Sign in with Tidal">
      {boot.notice && (
        <p className="demo-notice" role="alert">
          {boot.notice}
        </p>
      )}
      {boot.kept.map((k) => (
        <p className="demo-notice" key={k.accountId}>
          {keptNotice(k)}
        </p>
      ))}
      {pending ? <WaitingCard name={pending.displayName} /> : <SignInCard google={google} />}
      <p className="demo-fine demo-preview">Preview: nothing here is saved.</p>
    </section>
  )
}

/** Set by the app only in the demo: what the top bar's button needs. */
export const DemoContext = createContext<{ boot: FrontBoot; openSidebar: () => void } | null>(null)

/**
 * A compact way in for when the sidebar is closed (the phone, or a collapsed sidebar). Shown by the stylesheet only
 * while the sidebar is not, so it never doubles the section it stands in for.
 */
export function DemoTopButton() {
  const demo = useContext(DemoContext)
  if (!demo) return null
  if (demo.boot.account?.status === 'pending') {
    return (
      <button type="button" className="btn demo-top" onClick={demo.openSidebar}>
        Waiting
      </button>
    )
  }
  return (
    <a className="btn is-primary demo-top" href="auth/start?via=password">
      Sign in
    </a>
  )
}
