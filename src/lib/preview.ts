/** What a signed-out visitor sees: the admin's counts and dates, nothing that names or holds a note. */

export interface Preview {
  totals: { notes: number; folders: number; words: number; pictures: number; keyFacts: number }
  thisWeek: { written: number; edited: number }
  weeks: { start: string; edited: number }[]
}

const API = `${import.meta.env.BASE_URL}api`

/** The numbers, or null for anything but a plain answer: the front page simply leaves them out. */
export async function fetchPreview(): Promise<Preview | null> {
  try {
    const res = await fetch(`${API}/preview`, { credentials: 'same-origin' })
    if (!res.ok) return null
    const body = (await res.json()) as Preview | null
    if (!body || !body.totals || !body.thisWeek || !Array.isArray(body.weeks)) return null
    return body
  } catch {
    return null
  }
}

/** Whether Tidal offers Google sign-in. False on any failure, so the button is only shown when it will work. */
export async function fetchAuthOptions(): Promise<{ google: boolean }> {
  try {
    const res = await fetch(`${API}/auth-options`, { credentials: 'same-origin' })
    if (!res.ok) return { google: false }
    const body = (await res.json()) as { google?: unknown } | null
    return { google: body?.google === true }
  } catch {
    return { google: false }
  }
}
