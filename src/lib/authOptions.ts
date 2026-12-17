const API = `${import.meta.env.BASE_URL}api`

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
