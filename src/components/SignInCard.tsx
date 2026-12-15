import { useEffect } from 'react'
import { fetchMe } from '../lib/account'

// Relative, so the app works from any base like the rest of it. These are full-page navigations, not fetches.
export function SignInCard({ google }: { google: boolean }) {
  return (
    <section className="front-card" aria-label="Sign in">
      <a className="btn is-primary front-btn" href="auth/start?via=password">
        Sign in with Tidal
      </a>
      {google && (
        <a className="btn front-btn" href="auth/start?via=google">
          Continue with Google
        </a>
      )}
      <a className="btn is-quiet front-btn" href="auth/start?via=signup">
        Create a Tidal account
      </a>
      <p className="front-fine">Notes uses your Tidal account.</p>
    </section>
  )
}

const CHECK_EVERY = 30_000

/** Worded as Tidal's own waiting card; checks every 30 seconds and opens the app once the account is approved. */
export function WaitingCard({ name }: { name: string }) {
  useEffect(() => {
    let live = true
    const timer = window.setInterval(async () => {
      const me = await fetchMe()
      if (live && me !== 'offline' && me.account?.status === 'approved') {
        live = false
        window.clearInterval(timer)
        window.location.reload()
      }
    }, CHECK_EVERY)
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [])

  return (
    <section className="front-card" aria-label="Waiting for approval" aria-live="polite">
      <p className="front-wait">
        Thanks for signing up, {name}. New sign-ups require admin approval. You will be signed in automatically once your
        account has been approved. In the meantime, you can view the live preview.
      </p>
    </section>
  )
}
