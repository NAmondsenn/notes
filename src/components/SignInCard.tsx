import { useEffect } from 'react'
import { fetchMe } from '../lib/account'

/** Google's own mark, as on Tidal's sign-in card. */
function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285f4" d="M23 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.2a5.3 5.3 0 0 1-2.3 3.5v2.9h3.7c2.2-2 3.4-5 3.4-8.5z" />
      <path fill="#34a853" d="M12 23.5c3.1 0 5.7-1 7.6-2.8l-3.7-2.9c-1 .7-2.3 1.1-3.9 1.1-3 0-5.5-2-6.4-4.7H1.8v3A11.5 11.5 0 0 0 12 23.5z" />
      <path fill="#fbbc05" d="M5.6 14.2a6.9 6.9 0 0 1 0-4.4v-3H1.8a11.5 11.5 0 0 0 0 10.4l3.8-3z" />
      <path fill="#ea4335" d="M12 4.6c1.7 0 3.2.6 4.4 1.7l3.3-3.3A11.5 11.5 0 0 0 1.8 6.8l3.8 3c.9-2.8 3.4-5.2 6.4-5.2z" />
    </svg>
  )
}

/**
 * The buttons of the card, in Tidal's order: Google (when offered) and "or", then the primary button, then the way to
 * make an account. There are no username or password boxes: passwords are only ever typed on Tidal's own page. Relative
 * links, so the app works from any base; these are full-page navigations, not fetches.
 */
export function SignInCard({ google }: { google: boolean }) {
  return (
    <div className="demo-choices">
      {google && (
        <>
          <a className="demo-google" href="auth/start?via=google">
            <GoogleMark />
            Continue with Google
          </a>
          <div className="demo-or" aria-hidden="true">
            <span />
            or
            <span />
          </div>
        </>
      )}
      <a className="btn is-primary demo-btn" href="auth/start?via=password">
        Sign in with Tidal
      </a>
      <p className="demo-switch">
        New here? <a href="auth/start?via=signup">Create an account</a>
      </p>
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
