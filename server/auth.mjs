/**
 * Signing in through Tidal (section 13.2 of the accounts design), Notes' side.
 *
 * /auth/start makes a random `state` and a PKCE verifier, keeps both in a short-lived signed cookie, and sends the
 * browser to Tidal. /auth/callback gets it back with a one-time code: the state must match the cookie (so a code
 * somebody else started cannot be pushed into this browser), the code is swapped with Tidal over the server link
 * together with the verifier (so a stolen code is no use alone), and only then does a session start, under a token
 * made for the occasion. Every failure lands on /?signin=failed; the reason is logged, never shown, and never holds
 * the code, the state or the grant.
 */
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { SECURITY_HEADERS, addressOf, cookiesOf, setCookie } from './http.mjs'
import { writeAtomic } from './store.mjs'
import { ACCOUNT_ID } from './config.mjs'
import { SESSION_DAYS } from './accounts.mjs'

export const SESSION_COOKIE = 'notes_session'
export const FLOW_COOKIE = 'notes_flow'
const FLOW_MS = 600_000
const SESSION_SECS = SESSION_DAYS * 24 * 60 * 60
const VIAS = new Set(['password', 'google', 'signup'])
const STATUSES = new Set(['pending', 'approved', 'declined'])
const ROLES = new Set(['admin', 'user'])
// state, verifier, challenge, grant and session token are all 32 bytes in base64url.
const B64_32 = /^[A-Za-z0-9_-]{43}$/
// A code from Tidal is 32 bytes too; anything much longer is not one and is not sent on.
const CODE = /^[A-Za-z0-9_-]{1,200}$/
const NAME_MAX = 200

const b64 = (value) => Buffer.from(value).toString('base64url')
const mac = (key, payload) => crypto.createHmac('sha256', key).update(payload).digest()

/** Whether two strings of any length are equal, without the time taken showing how much of them matched. */
function sameText(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest()
  const y = crypto.createHash('sha256').update(String(b)).digest()
  return crypto.timingSafeEqual(x, y)
}

/**
 * The key that signs the flow cookie: 32 random bytes in NOTES_DATA/flow-key, made the first time. If the file is
 * damaged a new key is made, which only costs the sign-ins in flight.
 */
export async function openFlowKey(dataDir) {
  const file = path.join(dataDir, 'flow-key')
  const existing = await fsp.readFile(file).catch((err) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  if (existing?.length === 32) return existing
  const key = crypto.randomBytes(32)
  await writeAtomic(file, key)
  return key
}

/** The flow cookie's value: base64url(JSON {state, verifier, exp}) + '.' + base64url(HMAC-SHA256(key, that first part)). */
export function flowCookie(key) {
  return {
    make({ state, verifier }, now) {
      const payload = b64(JSON.stringify({ state, verifier, exp: now + FLOW_MS }))
      return `${payload}.${b64(mac(key, payload))}`
    },
    /** The state and verifier, or null when the value is not ours, has been altered, or has run out. */
    read(value, now) {
      if (typeof value !== 'string') return null
      const parts = value.split('.')
      if (parts.length !== 2) return null
      const [payload, given] = parts
      const want = mac(key, payload)
      const got = Buffer.from(given, 'base64url')
      if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null
      try {
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
        if (!Number.isFinite(data?.exp) || now >= data.exp) return null
        if (!B64_32.test(data.state) || !B64_32.test(data.verifier)) return null
        return { state: data.state, verifier: data.verifier }
      } catch {
        return null
      }
    },
  }
}

function redirect(res, location, cookies = []) {
  const headers = { Location: location, 'Cache-Control': 'no-store', ...SECURITY_HEADERS }
  if (cookies.length) headers['Set-Cookie'] = cookies
  res.writeHead(302, headers)
  res.end()
}

/** GET /auth/start?via=password|google|signup. ctx: { config, flow, limit, now? } */
export async function authStart(req, res, ctx) {
  const { config, flow, limit } = ctx
  const now = (ctx.now ?? Date.now)()
  const via = new URL(req.url ?? '/', 'http://notes').searchParams.get('via')
  if (!VIAS.has(via) || !config.tidalPublicUrl || !config.appKey) {
    console.log('Sign-in could not start: the sign-in method or the Tidal settings are not usable.')
    return redirect(res, '/?signin=failed')
  }
  if (!limit.take(addressOf(req), now)) {
    console.log(`Sign-in starts refused: too many from ${addressOf(req)}.`)
    return redirect(res, '/?signin=failed&reason=busy')
  }
  const state = crypto.randomBytes(32).toString('base64url')
  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  const to = `${config.tidalPublicUrl}/connect?app=notes&state=${state}&code_challenge=${challenge}&via=${via}`
  redirect(res, to, [setCookie(req, FLOW_COOKIE, flow.make({ state, verifier }, now), { path: '/auth', maxAgeSecs: FLOW_MS / 1000 })])
}

/** The sign-in token in the request's cookie, if it has the shape of one. */
export function sessionToken(req) {
  const token = cookiesOf(req).get(SESSION_COOKIE)
  return typeof token === 'string' && B64_32.test(token) ? token : null
}

/** Who the request's session belongs to: { accountId, slide }, or null. */
export function sessionOf(req, accounts) {
  const token = sessionToken(req)
  return token ? accounts.session(token) : null
}

/** The cookie that holds a session, for `maxAgeSecs` from now (0 removes it). */
export const sessionCookie = (req, token, maxAgeSecs = SESSION_SECS) => setCookie(req, SESSION_COOKIE, token, { path: '/', maxAgeSecs })

/** What a good `account` from Tidal looks like, or null. Anything else is a refusal, so nothing odd is stored or used as a path. */
function checkedAccount(account) {
  if (!account || typeof account !== 'object') return null
  const { id, username, displayName, status, role } = account
  if (typeof id !== 'string' || !ACCOUNT_ID.test(id)) return null
  if (typeof username !== 'string' || typeof displayName !== 'string') return null
  if (username.length > NAME_MAX || displayName.length > NAME_MAX) return null
  if (!STATUSES.has(status) || !ROLES.has(role)) return null
  return { id, username, displayName, status, role }
}

/** GET /auth/callback?code&state. ctx: { config, flow, client, accounts, now? } */
export async function authCallback(req, res, ctx) {
  const { config, flow, client, accounts } = ctx
  const now = (ctx.now ?? Date.now)()
  // The flow cookie is single use whatever happens next.
  const clear = setCookie(req, FLOW_COOKIE, '', { path: '/auth', maxAgeSecs: 0 })
  const fail = (why, suffix = '') => {
    console.log(`Sign-in failed: ${why}`)
    redirect(res, `/?signin=failed${suffix}`, [clear])
  }

  const params = new URL(req.url ?? '/', 'http://notes').searchParams
  const code = params.get('code')
  const state = params.get('state')
  const saved = flow.read(cookiesOf(req).get(FLOW_COOKIE), now)
  if (!saved) return fail('no valid sign-in was in progress in this browser')
  if (typeof state !== 'string' || !sameText(state, saved.state)) return fail('the state did not match')
  if (typeof code !== 'string' || !CODE.test(code)) return fail('the code was missing or malformed')
  if (!config.tidalUrl || !config.appKey) return fail('Tidal is not set up')

  let reply
  try {
    reply = await client.token(code, saved.verifier)
  } catch (err) {
    console.log(`Sign-in failed: Tidal could not be reached (${err?.name ?? 'error'}).`)
    return redirect(res, '/?signin=failed&reason=unreachable', [clear])
  }
  if (reply.status !== 200) return fail(`Tidal answered ${reply.status}`)
  const account = checkedAccount(reply.body?.account)
  if (!account) return fail('Tidal sent an account that is not usable')
  if (account.status === 'declined') return fail('the account was not approved')
  const grant = reply.body.grant
  if (typeof grant !== 'string' || !B64_32.test(grant)) return fail('Tidal sent a grant that is not usable')

  // A session this browser already has ends here, and the new one gets a token of its own: nothing the browser
  // sent decides the new token.
  const old = sessionToken(req)
  let token
  try {
    if (old) await accounts.endSession(old)
    token = await accounts.signedIn({ account, grant })
  } catch (err) {
    console.error(err)
    return fail('the session could not be saved')
  }
  redirect(res, '/', [clear, sessionCookie(req, token)])
}
