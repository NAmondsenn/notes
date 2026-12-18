/**
 * The only module that talks to Tidal: one function for each call Notes makes (section 13.3 of the accounts design).
 * Every call resolves to { status, body } whatever Tidal answered, and rejects only when Tidal could not be reached
 * (a network error or the timeout), so callers can tell "Tidal said no" from "Tidal is down" and act on the first only.
 */

const REASONS = ['revoked', 'declined', 'deleted']

/**
 * @param {{ url: string, appKey: string, timeoutMs?: number, aiTimeoutMs?: number }} options `url` is Tidal over 127.0.0.1
 *   (TIDAL_URL); `aiTimeoutMs` is how long an AI call may take (Tidal gives the provider 90 s; Cloudflare cuts a browser request at about 100 s, so 95 s is the longest worth waiting)
 */
export function tidalClient({ url, appKey, timeoutMs = 10_000, aiTimeoutMs = 95_000 }) {
  const base = String(url).replace(/\/+$/, '')

  async function call(method, path, { grant, body, key = true, timeout = timeoutMs, signal } = {}) {
    const headers = {}
    if (key) headers.Authorization = `Bearer ${appKey}`
    if (grant !== undefined) headers['X-Tidal-Grant'] = grant
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
    })
    // A reply that is not JSON (a proxy's error page) is still a reply: its status counts, its body is null.
    const text = await res.text()
    let parsed = null
    try {
      parsed = JSON.parse(text)
    } catch {
      /* not JSON */
    }
    return { status: res.status, body: parsed }
  }

  return {
    /** Swaps the one-time code for the account and a grant. */
    token: (code, codeVerifier) => call('POST', '/internal/connect/token', { body: { code, codeVerifier } }),
    account: (grant) => call('GET', '/internal/account', { grant }),
    /** The timer's state (no body, a GET) or an action on it (a POST). The app is always Notes: a body never names another. */
    timer: (grant, body) =>
      body == null ? call('GET', '/internal/timer?app=notes', { grant }) : call('POST', '/internal/timer', { grant, body: { ...body, app: 'notes' } }),
    reconcileNotes: (grant, body) => call('POST', '/internal/reconcile/notes', { grant, body }),
    /**
     * One AI call with the account's own key, which only Tidal holds: body { tier, maxTokens, content }. The answer is
     * { text } or an error word; `signal` stops the wait (the person left).
     */
    ai: (grant, body, { signal } = {}) => call('POST', '/internal/ai', { grant, body, timeout: aiTimeoutMs, signal }),
    deletedAccounts: () => call('GET', '/internal/deleted-accounts'),
    /** Whether Tidal offers Google. Public, so it sends no key. */
    authOptions: () => call('GET', '/api/auth-options', { key: false }),
  }
}

/**
 * Why Tidal ended a grant for good: 'revoked', 'declined' or 'deleted', or null. Only a 403 grant_ended with one of
 * those reasons counts. Anything else (a 401 unknown_grant, a 403 pending, a 5xx, an odd reply) must leave sessions alone.
 */
export function refusalOf(reply) {
  if (reply?.status !== 403 || reply.body?.error !== 'grant_ended') return null
  return REASONS.includes(reply.body.reason) ? reply.body.reason : null
}
