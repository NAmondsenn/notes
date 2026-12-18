/**
 * A fake Tidal for tests: the server-to-server side of section 13.3 of the accounts design, answering as the real Tidal
 * does (status codes and bodies copied from its `internal()`, `swapCode` and `checkGrant`). Test code only; it never ships.
 * It is for Notes' key: another app's timer or reconcile route is the 403 the real Tidal gives.
 */
import http from 'node:http'
import crypto from 'node:crypto'

export const APP_KEY = 'n'.repeat(40)

const CODE_MS = 60_000
const KEEP_DELETED_MS = 90 * 24 * 60 * 60 * 1000
const REASONS = ['revoked', 'declined', 'deleted']

/** The JSON body of a request, or null when there is none or it is not JSON. */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const bytes = Buffer.concat(chunks)
      req.bodySize = bytes.length
      const text = bytes.toString('utf8')
      if (text === '') return resolve(null)
      try {
        resolve(JSON.parse(text))
      } catch {
        resolve(null)
      }
    })
    req.on('error', reject)
  })
}

/**
 * @param {{ appKey?: string }} [options]
 */
export async function startFakeTidal({ appKey = APP_KEY } = {}) {
  const codes = new Map() // code -> { accountId, challenge, expiresAt }
  const grants = new Map() // grant -> { accountId, revokedReason: string | null }
  let counter = 0

  const fake = {
    url: '',
    accounts: new Map(),
    deleted: [],
    google: false,
    reconcile: () => ({ create: [], update: [], remove: [] }),
    timer: () => ({ timer: { active: false }, subjects: [] }),
    fail: null,
    seen: [],
    // What POST /internal/ai was sent, one entry each: { headers, json (null when over 2 MB), size, accountId, aborted }.
    aiSeen: [],
    // Decides each answer to /internal/ai: (req, res, entry). Null answers 200 { text: 'A summary.' }. A test can set it.
    aiHandler: null,
    // The clock, so a test can run a code out without waiting a minute.
    now: () => Date.now(),

    addAccount({ id = crypto.randomUUID(), username, displayName, status = 'approved', role = 'user' } = {}) {
      counter += 1
      const name = username ?? `user${counter}`
      const account = { id, username: name, displayName: displayName ?? name, status, role }
      fake.accounts.set(id, account)
      return account
    },

    /** What POST /api/connect/approve does: a one-time code for Notes, bound to the account and the challenge. */
    issueCode(accountId, challenge) {
      const code = crypto.randomBytes(32).toString('base64url')
      codes.set(code, { accountId, challenge, expiresAt: fake.now() + CODE_MS })
      return code
    },

    /** Every grant given to the account so far, ended or not, oldest first. */
    grantsOf(accountId) {
      return [...grants].filter(([, row]) => row.accountId === accountId).map(([grant]) => grant)
    },

    /** Ends the account's live grants. A grant that has already ended keeps the reason it ended with. */
    endGrants(accountId, reason) {
      if (!REASONS.includes(reason)) throw new TypeError(`Expected a reason of ${REASONS.join(', ')}, but got ${String(reason)}.`)
      for (const row of grants.values()) if (row.accountId === accountId && row.revokedReason === null) row.revokedReason = reason
      const account = fake.accounts.get(accountId)
      if (reason === 'declined' && account) account.status = 'declined'
      if (reason === 'deleted') {
        fake.accounts.delete(accountId)
        fake.deleted.push({ id: accountId, deletedAt: fake.now() })
      }
    },

    close() {
      server.closeAllConnections()
      return new Promise((resolve) => server.close(resolve))
    },
  }

  const send = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(body))
  }

  const accountOf = (account) => ({ id: account.id, username: account.username, displayName: account.displayName, status: account.status, role: account.role })

  // As Tidal's checkGrant: { account } or the refusal { status, body }.
  function checkGrant(grant, { allowPending = false } = {}) {
    const unknown = { status: 401, body: { error: 'unknown_grant' } }
    if (typeof grant !== 'string' || grant === '') return unknown
    const row = grants.get(grant)
    if (!row) return unknown
    const ended = (reason) => ({ status: 403, body: { error: 'grant_ended', reason } })
    if (row.revokedReason !== null) return ended(row.revokedReason)
    const account = fake.accounts.get(row.accountId)
    if (!account) return ended('deleted')
    if (account.status === 'declined') return ended('declined')
    if (account.status === 'pending' && !allowPending) return ended('pending')
    return { account }
  }

  async function internal(req, res, route, record, body) {
    if (req.headers['cf-connecting-ip'] !== undefined) return send(res, 403, { error: 'Internal routes are not open from outside.' })
    if (req.headers.authorization !== `Bearer ${appKey}`) return send(res, 401, { error: 'Wrong key.' })
    const grant = req.headers['x-tidal-grant']

    if (route === '/connect/token' && req.method === 'POST') {
      // The code is used up whatever is wrong with the attempt, so it is taken before anything is checked.
      const code = typeof body?.code === 'string' ? body.code : ''
      const row = codes.get(code)
      codes.delete(code)
      const verified =
        row && fake.now() < row.expiresAt && typeof body.codeVerifier === 'string' &&
        crypto.createHash('sha256').update(body.codeVerifier).digest('base64url') === row.challenge
      const account = verified ? fake.accounts.get(row.accountId) : null
      if (!account || account.status === 'declined') return send(res, 400, { error: 'invalid_code' })
      const given = crypto.randomBytes(32).toString('base64url')
      grants.set(given, { accountId: account.id, revokedReason: null })
      record.accountId = account.id
      return send(res, 200, { account: accountOf(account), grant: given })
    }
    if (route === '/account' && req.method === 'GET') {
      const checked = checkGrant(grant, { allowPending: true })
      if (!checked.account) return send(res, checked.status, checked.body)
      record.accountId = checked.account.id
      return send(res, 200, { account: accountOf(checked.account) })
    }
    if (route === '/deleted-accounts' && req.method === 'GET') {
      const cutoff = fake.now() - KEEP_DELETED_MS
      return send(res, 200, { accounts: fake.deleted.filter((each) => each.deletedAt >= cutoff) })
    }

    if (route === '/ai' && req.method === 'POST') {
      const checked = checkGrant(grant)
      if (!checked.account) return send(res, checked.status, checked.body)
      record.accountId = checked.account.id
      // The note is as big as 10 MB: it is counted, and kept only when small.
      const entry = { headers: req.headers, json: req.bodySize < 2 * 1024 * 1024 ? body : null, size: req.bodySize, accountId: checked.account.id, aborted: false }
      record.body = null
      fake.aiSeen.push(entry)
      res.on('close', () => {
        if (!res.writableFinished) entry.aborted = true
      })
      return (fake.aiHandler ?? ((_req, out) => send(out, 200, { text: 'A summary.' })))(req, res, entry)
    }

    // Which app a per-account route is for, then the grant, in the order the real Tidal checks them.
    let wanted
    const reconciling = route.match(/^\/reconcile\/(notes|flashcards)$/)
    if (route === '/timer' && req.method === 'GET') wanted = new URL(req.url, 'http://tidal').searchParams.get('app')
    else if (route === '/timer' && req.method === 'POST') wanted = body?.app
    else if (reconciling && req.method === 'POST') wanted = reconciling[1]
    else if (route === '/exams/flashcards' && req.method === 'POST') wanted = 'flashcards'
    else return send(res, 404, { error: 'Not found.' })
    if (wanted !== 'notes' && wanted !== 'flashcards') return send(res, 400, { error: 'Unknown app.' })
    if (wanted !== 'notes') return send(res, 403, { error: 'Not for this app.' })
    const checked = checkGrant(grant)
    if (!checked.account) return send(res, checked.status, checked.body)
    record.accountId = checked.account.id
    if (route === '/timer') return send(res, 200, fake.timer(checked.account.id, 'notes', req.method === 'GET' ? null : body))
    return send(res, 200, { actions: fake.reconcile(checked.account.id, body ?? {}) })
  }

  const server = http.createServer(async (req, res) => {
    const record = { method: req.method, path: req.url, headers: req.headers, body: null, accountId: null }
    fake.seen.push(record)
    try {
      record.body = await readBody(req)
      if (fake.fail === 'network') return req.socket.destroy()
      if (Number.isInteger(fake.fail)) return send(res, fake.fail, {})
      const { pathname } = new URL(req.url, 'http://tidal')
      if (pathname === '/api/auth-options' && req.method === 'GET') return send(res, 200, { google: fake.google })
      if (pathname.startsWith('/internal/')) return await internal(req, res, pathname.slice(9), record, record.body)
      send(res, 404, { error: 'Not found.' })
    } catch (err) {
      console.error(err)
      if (!res.headersSent) send(res, 500, { error: 'Something went wrong on the server.' })
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  fake.url = `http://127.0.0.1:${server.address().port}`
  return fake
}
