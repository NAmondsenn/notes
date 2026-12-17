import { useEffect } from 'react'
import { fetchMe } from '../lib/account'

// Relative, so the app works from any base like the rest of it. These are full-page navigations, not fetches.
export function SignInCard({ google }: { google: boolean }) {
  return (
    <div className="demo-choices">
      <a className="btn is-primary demo-btn" href="auth/start?via=password">
        Sign in with Tidal
      </a>
      {google && (
        <a className="btn demo-btn" href="auth/start?via=google">
          Continue with Google
        </a>
      )}
      <a className="demo-link" href="auth/start?via=signup">
        Create a Tidal account
      </a>
      <p className="demo-fine">Notes uses your Tidal account.</p>
    </div>
  )
}

const CHECK_EVERY = 30_000

/**
 * Worded as Tidal's own waiting card; checks every 30 seconds. The page starts over as soon as the answer is anything
 * but "still waiting": approved opens the app, declined or signed out shows the sign-in buttons.
 */
export function WaitingCard({ name }: { name: string }) {
  useEffect(() => {
    let live = true
    // A slow answer is not stacked on by the next check.
    let asking = false
    const timer = window.setInterval(async () => {
      if (asking) return
      asking = true
      try {
        const me = await fetchMe()
        if (live && me !== 'offline' && me.account?.status !== 'pending') {
          live = false
          window.clearInterval(timer)
          window.location.reload()
        }
      } finally {
        asking = false
      }
    }, CHECK_EVERY)
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [])

  return (
    <p className="demo-wait" aria-live="polite">
      Thanks for signing up, {name}. New sign-ups require admin approval. You will be signed in automatically once your
      account has been approved. In the meantime, you can view the live preview.
    </p>
  )
}
