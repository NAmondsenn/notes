// Signing in through Tidal: the real Notes server as a child process, against the fake Tidal (and, for replies the fake
// would never give, a stub). Run with: npm run test:server
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startFakeTidal } from './testing/fake-tidal.mjs'
import { ADMIN_ID, startNotes, signInAs, api, cookiesSet } from './testing/rig.mjs'
import { flowCookie } from './auth.mjs'
import { sha } from './store.mjs'

const DAY = 24 * 60 * 60 * 1000
const B64_43 = /^[A-Za-z0-9_-]{43}$/

/** Waits (up to 5 seconds) for a check to pass; the saves the server makes after a reply take a moment. */
async function until(check) {
  for (let i = 0; i < 50; i++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.ok(check(), 'the file did not change in time')
}

let tidal
before(async () => {
  tidal = await startFakeTidal()
})
after(async () => {
  await tidal?.close()
})

/** Notes for one test, stopped when the test is over. */
async function withNotes(t, env, options) {
  const notes = await startNotes(env, { tidal, ...options })
  t.after(() => notes.stop())
  return notes
}

const start = (notes, query = 'via=password', headers = {}) => fetch(`${notes.base}/auth/start?${query}`, { redirect: 'manual', headers })

/** /auth/start as a browser would, then the pieces a callback needs. */
async function begin(notes, headers) {
  const res = await start(notes, 'via=password', headers)
  const to = new URL(res.headers.get('location'))
  return {
    state: to.searchParams.get('state'),
    challenge: to.searchParams.get('code_challenge'),
    flow: `notes_flow=${cookiesSet(res).notes_flow}`,
  }
}

const callback = (notes, { code, state, cookie, headers = {} }) =>
  fetch(`${notes.base}/auth/callback?code=${code}&state=${state}`, { redirect: 'manual', headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } })

const setCookies = (res) => res.headers.getSetCookie()
const clearsFlow = (res) => setCookies(res).some((c) => /^notes_flow=;.*Path=\/auth;.*Max-Age=0/.test(c))
const givesSession = (res) => setCookies(res).some((c) => c.startsWith('notes_session=') && !/Max-Age=0/.test(c))

/** The session token inside 'notes_session=<token>'. */
const tokenOf = (cookie) => cookie.split('=')[1]

test('start sets a signed flow cookie and goes to Tidal', async (t) => {
  const notes = await withNotes(t)
  const res = await start(notes)
  assert.equal(res.status, 302)
  const to = res.headers.get('location')
  assert.ok(to.startsWith('http://tidal.test/connect?app=notes&state='), to)
  const url = new URL(to)
  assert.match(url.searchParams.get('state'), B64_43)
  assert.match(url.searchParams.get('code_challenge'), B64_43)
  assert.equal(url.searchParams.get('via'), 'password')
  const [cookie] = setCookies(res)
  assert.ok(cookie.startsWith('notes_flow='))
  for (const part of ['Path=/auth', 'HttpOnly', 'SameSite=Lax', 'Max-Age=600']) assert.ok(cookie.includes(part), `${part} in ${cookie}`)
  assert.doesNotMatch(cookie, /Domain=/i)
  assert.doesNotMatch(cookie, /Secure/)
  const secure = await start(notes, 'via=google', { 'X-Forwarded-Proto': 'https' })
  assert.match(setCookies(secure)[0], /; Secure$/)
  assert.equal(new URL(secure.headers.get('location')).searchParams.get('via'), 'google')
  assert.equal(res.headers.get('cache-control'), 'no-store')
})

test('the state and the challenge are different every time and the challenge is the hash of the verifier in the cookie', async (t) => {
  const notes = await withNotes(t)
  const a = await begin(notes)
  const b = await begin(notes)
  assert.notEqual(a.state, b.state)
  assert.notEqual(a.challenge, b.challenge)
  // The verifier is in the signed cookie, readable by Notes only; what Tidal gets is its hash.
  const payload = JSON.parse(Buffer.from(a.flow.split('=')[1].split('.')[0], 'base64url').toString())
  assert.equal(payload.state, a.state)
  assert.equal(crypto.createHash('sha256').update(payload.verifier).digest('base64url'), a.challenge)
  assert.notEqual(payload.verifier, a.challenge)
})

test('an unknown via fails', async (t) => {
  const notes = await withNotes(t)
  for (const query of ['via=sms', 'via=', '', 'via=PASSWORD', 'via=password%20', 'via[]=password']) {
    const res = await start(notes, query)
    assert.equal(res.status, 302, query)
    assert.equal(res.headers.get('location'), '/?signin=failed', query)
    assert.equal(setCookies(res).length, 0, 'no flow cookie for a start that goes nowhere')
  }
})

test('start without the Tidal settings fails', async (t) => {
  for (const env of [{ TIDAL_PUBLIC_URL: '' }, { TIDAL_APP_KEY: '' }]) {
    const notes = await withNotes(t, env)
    assert.equal((await start(notes)).headers.get('location'), '/?signin=failed')
  }
})

test('the 31st start in 15 minutes is refused', async (t) => {
  const notes = await withNotes(t)
  for (let i = 1; i <= 30; i++) {
    const res = await start(notes)
    assert.ok(res.headers.get('location').startsWith('http://tidal.test/connect'), `start ${i}`)
  }
  const res = await start(notes)
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), '/?signin=failed&reason=busy')
  assert.equal(setCookies(res).length, 0)
})

test('the limit is for each visitor through the tunnel, and the header means nothing from elsewhere', async (t) => {
  const notes = await withNotes(t)
  for (let i = 0; i < 30; i++) await start(notes, 'via=password', { 'cf-connecting-ip': '198.51.100.1' })
  const busy = await start(notes, 'via=password', { 'cf-connecting-ip': '198.51.100.1' })
  assert.equal(busy.headers.get('location'), '/?signin=failed&reason=busy')
  const other = await start(notes, 'via=password', { 'cf-connecting-ip': '198.51.100.2' })
  assert.ok(other.headers.get('location').startsWith('http://tidal.test/connect'), 'another visitor is not limited')
})

/** One /auth/start from a chosen local address, claiming to be `as` through the tunnel's header. Resolves to the Location. */
function startFrom(base, { from, as } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${base}/auth/start?via=password`, { localAddress: from, headers: as ? { 'cf-connecting-ip': as } : {} }, async (res) => {
      for await (const chunk of res) void chunk
      resolve(res.headers.location)
    })
    req.on('error', reject)
    req.end()
  })
}
const BUSY = '/?signin=failed&reason=busy'

test('a connection from elsewhere cannot name a new visitor each try to dodge the start limit', async (t) => {
  const notes = await withNotes(t)
  // 127.0.0.2 stands in for someone on the LAN: it is not the tunnel's address (127.0.0.1) or the server's own.
  const places = []
  try {
    for (let i = 1; i <= 31; i++) places.push(await startFrom(notes.base, { from: '127.0.0.2', as: `198.51.100.${i}` }))
  } catch (err) {
    if (err.code === 'EADDRNOTAVAIL') return t.skip('this machine cannot connect from 127.0.0.2')
    throw err
  }
  assert.equal(places.filter((p) => p.startsWith('http://tidal.test/connect')).length, 30, 'the header is ignored, so thirty starts use the limit up')
  assert.equal(places[30], BUSY)
})

test('through the tunnel each visitor has a limit of their own', async (t) => {
  const notes = await withNotes(t)
  for (let i = 0; i < 30; i++) await startFrom(notes.base, { as: '198.51.100.1' })
  assert.equal(await startFrom(notes.base, { as: '198.51.100.1' }), BUSY)
  assert.ok((await startFrom(notes.base, { as: '198.51.100.2' })).startsWith('http://tidal.test/connect'))
})

test("a tunnel that reaches the server by this machine's LAN address is believed too", async (t) => {
  const lan = Object.values(os.networkInterfaces())
    .flat()
    .find((a) => a && a.family === 'IPv4' && !a.internal)?.address
  if (!lan) return t.skip('this machine has no address besides loopback')
  // A tunnel on the server's own machine pointed at http://<this machine's address>:<port>.
  const notes = await withNotes(t, { HOST: '0.0.0.0' })
  const base = notes.base.replace('127.0.0.1', lan)
  for (let i = 0; i < 30; i++) await startFrom(base, { as: '198.51.100.1' })
  assert.equal(await startFrom(base, { as: '198.51.100.1' }), BUSY)
  assert.ok((await startFrom(base, { as: '198.51.100.2' })).startsWith('http://tidal.test/connect'), 'another visitor is not limited')
})

test('a full sign-in sets notes_session and /api/me names the account', async (t) => {
  const notes = await withNotes(t)
  const account = tidal.addAccount({ username: 'maya', displayName: 'Maya' })
  const start1 = await begin(notes)
  const code = tidal.issueCode(account.id, start1.challenge)
  const res = await callback(notes, { code, state: start1.state, cookie: start1.flow })
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), '/')
  assert.ok(clearsFlow(res), 'the flow cookie is cleared')
  const line = setCookies(res).find((c) => c.startsWith('notes_session='))
  for (const part of ['Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=7776000']) assert.ok(line.includes(part), `${part} in ${line}`)
  assert.doesNotMatch(line, /Domain=/i)
  assert.doesNotMatch(line, /Secure/)
  assert.match(tokenOf(line.split(';')[0]), B64_43)

  // Tidal was sent the code and the verifier whose hash is the challenge, with the app's key.
  const sent = tidal.seen.findLast((r) => r.path === '/internal/connect/token')
  assert.equal(sent.body.code, code)
  assert.equal(crypto.createHash('sha256').update(sent.body.codeVerifier).digest('base64url'), start1.challenge)

  const cookie = line.split(';')[0]
  const me = await api(notes, cookie, 'GET', '/me')
  assert.equal(me.status, 200)
  assert.equal(me.json.account.username, 'maya')
  assert.equal(me.json.account.displayName, 'Maya')
  assert.equal(me.json.account.status, 'approved')
  assert.equal(me.json.account.role, 'user')
  assert.equal(me.json.account.id, account.id)
  assert.equal(me.json.tidalUrl, 'http://tidal.test')
  assert.deepEqual(Object.keys(me.json.account).sort(), ['displayName', 'id', 'role', 'status', 'username'], 'no grant, no key')
  assert.equal(me.headers.get('cache-control'), 'no-store')
})

test('over HTTPS the session cookie is Secure', async (t) => {
  const notes = await withNotes(t)
  const account = tidal.addAccount()
  const headers = { 'X-Forwarded-Proto': 'https' }
  const s = await begin(notes, headers)
  const res = await callback(notes, { code: tidal.issueCode(account.id, s.challenge), state: s.state, cookie: s.flow, headers })
  const line = setCookies(res).find((c) => c.startsWith('notes_session='))
  assert.match(line, /; Secure$/)
  assert.match(setCookies(res).find((c) => c.startsWith('notes_flow=')), /Max-Age=0; Secure$/)
})

test("the admin's role is admin", async (t) => {
  const notes = await withNotes(t)
  tidal.addAccount({ id: ADMIN_ID, username: 'nathaniel', role: 'admin' })
  const cookie = await signInAs(notes, tidal, ADMIN_ID)
  assert.equal((await api(notes, cookie, 'GET', '/me')).json.account.role, 'admin')
})

test("Tidal's word for the role does not make an account the admin here", async (t) => {
  const notes = await withNotes(t)
  const other = tidal.addAccount({ role: 'admin' })
  const cookie = await signInAs(notes, tidal, other.id)
  assert.equal((await api(notes, cookie, 'GET', '/me')).json.account.role, 'user')
})

test('only a hash of the session is stored, in files only the owner can read', async (t) => {
  const notes = await withNotes(t)
  const account = tidal.addAccount()
  const cookie = await signInAs(notes, tidal, account.id)
  const token = tokenOf(cookie)
  const sessions = fs.readFileSync(path.join(notes.dataDir, 'sessions.json'), 'utf8')
  assert.ok(!sessions.includes(token), 'the token itself is not stored')
  assert.ok(sessions.includes(sha(token)), 'its hash is')
  const listed = JSON.parse(sessions).sessions
  assert.equal(listed.length, 1)
  assert.deepEqual(Object.keys(listed[0]).sort(), ['accountId', 'created', 'hash', 'lastSeen'])
  for (const name of ['sessions.json', 'accounts.json', 'flow-key']) {
    assert.equal(fs.statSync(path.join(notes.dataDir, name)).mode & 0o777, 0o600, name)
  }
  assert.equal(fs.statSync(path.join(notes.dataDir, 'flow-key')).size, 32)
  const kept = JSON.parse(fs.readFileSync(path.join(notes.dataDir, 'accounts.json'), 'utf8')).accounts[account.id]
  assert.equal(kept.grant, tidal.grantsOf(account.id)[0], 'the grant is kept beside the account for Tidal calls')
  assert.equal(kept.ended, null)
})

test('a wrong state, a missing flow cookie or a reused code fails', async (t) => {
  const notes = await withNotes(t)
  const account = tidal.addAccount()
  const failed = (res, why) => {
    assert.equal(res.status, 302, why)
    assert.equal(res.headers.get('location'), '/?signin=failed', why)
    assert.ok(!givesSession(res), `${why}: no session`)
    assert.ok(clearsFlow(res), `${why}: the flow cookie is cleared`)
  }

  const a = await begin(notes)
  const wrong = crypto.randomBytes(32).toString('base64url')
  failed(await callback(notes, { code: tidal.issueCode(account.id, a.challenge), state: wrong, cookie: a.flow }), 'a wrong state')

  const b = await begin(notes)
  failed(await callback(notes, { code: tidal.issueCode(account.id, b.challenge), state: b.state }), 'no flow cookie')

  const c = await begin(notes)
  const code = tidal.issueCode(account.id, c.challenge)
  const first = await callback(notes, { code, state: c.state, cookie: c.flow })
  assert.ok(givesSession(first))
  failed(await callback(notes, { code, state: c.state, cookie: c.flow }), 'a reused code')

  // A tampered, truncated or foreign cookie, and a state or code left out altogether.
  const d = await begin(notes)
  const dCode = tidal.issueCode(account.id, d.challenge)
  const [payload, mac] = d.flow.split('=')[1].split('.')
  failed(await callback(notes, { code: dCode, state: d.state, cookie: `notes_flow=${payload}.${mac.slice(1)}A` }), 'a signature changed')
  failed(await callback(notes, { code: dCode, state: d.state, cookie: `notes_flow=${payload}` }), 'no signature')
  failed(await fetch(`${notes.base}/auth/callback`, { redirect: 'manual', headers: { Cookie: d.flow } }), 'no code or state')
  failed(await callback(notes, { code: '', state: d.state, cookie: d.flow }), 'an empty code')
  failed(await callback(notes, { code: 'x'.repeat(500), state: d.state, cookie: d.flow }), 'a code that is too long')
})

test('a code started in one browser cannot be pushed into another', async (t) => {
  const notes = await withNotes(t)
  const attacker = tidal.addAccount({ username: 'attacker' })
  const theirs = await begin(notes)
  const code = tidal.issueCode(attacker.id, theirs.challenge)
  // The victim's browser has its own flow (or none); the attacker's state and code do not fit it.
  const victim = await begin(notes)
  const res = await callback(notes, { code, state: theirs.state, cookie: victim.flow })
  assert.equal(res.headers.get('location'), '/?signin=failed')
  assert.ok(!givesSession(res))
  // And with the victim's own flow but the attacker's verifier unknown, the code is no use to anyone else.
  const stolen = tidal.issueCode(attacker.id, theirs.challenge)
  const res2 = await callback(notes, { code: stolen, state: victim.state, cookie: victim.flow })
  assert.equal(res2.headers.get('location'), '/?signin=failed', 'Tidal refuses a verifier that does not fit the challenge')
  assert.ok(!givesSession(res2))
})

test('a flow cookie that has run out is refused', async (t) => {
  const notes = await withNotes(t)
  const account = tidal.addAccount()
  const s = await begin(notes)
  // Made by the real key (read back from disk) but already past its time: only the expiry is wrong.
  const key = fs.readFileSync(path.join(notes.dataDir, 'flow-key'))
  const payload = JSON.parse(Buffer.from(s.flow.split('=')[1].split('.')[0], 'base64url').toString())
  const old = flowCookie(key).make({ state: payload.state, verifier: payload.verifier }, Date.now() - 601_000)
  const res = await callback(notes, { code: tidal.issueCode(account.id, s.challenge), state: s.state, cookie: `notes_flow=${old}` })
  assert.equal(res.headers.get('location'), '/?signin=failed')
  assert.ok(!givesSession(res))
  // The same cookie made now is accepted, which shows the expiry was the only fault.
  const fresh = flowCookie(key).make({ state: payload.state, verifier: payload.verifier }, Date.now())
  const ok = await callback(notes, { code: tidal.issueCode(account.id, s.challenge), state: s.state, cookie: `notes_flow=${fresh}` })
  assert.ok(givesSession(ok))
})

test('Tidal unreachable at the callback', async (t) => {
  const notes = await withNotes(t)
  const account = tidal.addAccount()
  const s = await begin(notes)
  tidal.fail = 'network'
  try {
    const res = await callback(notes, { code: tidal.issueCode(account.id, s.challenge), state: s.state, cookie: s.flow })
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/?signin=failed&reason=unreachable')
    assert.ok(clearsFlow(res))
    assert.ok(!givesSession(res))
  } finally {
    tidal.fail = null
  }
  // A 500 is Tidal answering, not Tidal being down.
  tidal.fail = 500
  try {
    const s2 = await begin(notes)
    const res = await callback(notes, { code: tidal.issueCode(account.id, s2.challenge), state: s2.state, cookie: s2.flow })
    assert.equal(res.headers.get('location'), '/?signin=failed')
  } finally {
    tidal.fail = null
  }
})

test('an account id that is not a lowercase UUID is refused', async (t) => {
  const notes = await withNotes(t)
  const before = () => (fs.existsSync(path.join(notes.dataDir, 'accounts')) ? fs.readdirSync(path.join(notes.dataDir, 'accounts')).sort() : [])
  const listed = before()
  for (const id of ['../../x', ADMIN_ID.toUpperCase(), '', 'a/b', `${ADMIN_ID}/..`, ADMIN_ID.slice(1)]) {
    const odd = tidal.addAccount({ id })
    const s = await begin(notes)
    const res = await callback(notes, { code: tidal.issueCode(odd.id, s.challenge), state: s.state, cookie: s.flow })
    assert.equal(res.headers.get('location'), '/?signin=failed', JSON.stringify(id))
    assert.ok(!givesSession(res), JSON.stringify(id))
    assert.deepEqual(before(), listed, 'nothing new under accounts/')
  }
  assert.equal(fs.existsSync(path.join(notes.dir, 'x')), false)
  assert.equal(fs.existsSync(path.join(notes.dataDir, 'accounts.json')), false, 'no account was kept')
})

/** A stand-in for Tidal that gives whatever reply a test sets, for answers the real one never gives. */
async function startStub() {
  const stub = {
    reply: { status: 200, body: null },
    url: '',
    close: () => new Promise((resolve) => server.close(resolve)),
  }
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(stub.reply.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(stub.reply.body))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  stub.url = `http://127.0.0.1:${server.address().port}`
  return stub
}

test('an odd reply from Tidal never starts a session', async (t) => {
  const stub = await startStub()
  t.after(() => stub.close())
  const notes = await startNotes({ TIDAL_URL: stub.url }, { tidal })
  t.after(() => notes.stop())
  const good = { id: crypto.randomUUID(), username: 'u', displayName: 'U', status: 'approved', role: 'user' }
  const grant = crypto.randomBytes(32).toString('base64url')
  const cases = {
    'a declined account that Tidal let through': { status: 200, body: { account: { ...good, status: 'declined' }, grant } },
    'an unknown status': { status: 200, body: { account: { ...good, status: 'banned' }, grant } },
    'an unknown role': { status: 200, body: { account: { ...good, role: 'root' }, grant } },
    'no role': { status: 200, body: { account: { ...good, role: undefined }, grant } },
    'a grant that is too short': { status: 200, body: { account: good, grant: 'abc' } },
    'a grant with odd characters': { status: 200, body: { account: good, grant: `${grant.slice(1)}/` } },
    'a grant that is not a string': { status: 200, body: { account: good, grant: 7 } },
    'no grant': { status: 200, body: { account: good } },
    'no account': { status: 200, body: { grant } },
    'an account that is not an object': { status: 200, body: { account: 'x', grant } },
    'a name that is not text': { status: 200, body: { account: { ...good, username: { a: 1 } }, grant } },
    'a name far too long': { status: 200, body: { account: { ...good, displayName: 'n'.repeat(5000) }, grant } },
    'a body that is not JSON': { status: 200, body: null },
    'invalid_code': { status: 400, body: { error: 'invalid_code' } },
    'a 201': { status: 201, body: { account: good, grant } },
    'a 500': { status: 500, body: {} },
  }
  for (const [name, reply] of Object.entries(cases)) {
    stub.reply = reply
    const s = await begin(notes)
    const res = await callback(notes, { code: crypto.randomBytes(32).toString('base64url'), state: s.state, cookie: s.flow })
    assert.equal(res.headers.get('location'), '/?signin=failed', name)
    assert.ok(!givesSession(res), name)
    assert.ok(clearsFlow(res), name)
  }
  // The same account, said properly, does get in: the cases above failed for their own faults.
  stub.reply = { status: 200, body: { account: good, grant } }
  const s = await begin(notes)
  const res = await callback(notes, { code: crypto.randomBytes(32).toString('base64url'), state: s.state, cookie: s.flow })
  assert.ok(givesSession(res))
})

test('nothing the log says holds the code, the state, the verifier, the grant or the session', async (t) => {
  const notes = await withNotes(t)
  const account = tidal.addAccount()
  const s = await begin(notes)
  const code = tidal.issueCode(account.id, s.challenge)
  const done = await callback(notes, { code, state: s.state, cookie: s.flow })
  const token = tokenOf(setCookies(done).find((c) => c.startsWith('notes_session=')).split(';')[0].replace('notes_session', 'x'))
  const bad = await begin(notes)
  await callback(notes, { code: 'abc', state: bad.state, cookie: bad.flow })
  const verifier = JSON.parse(Buffer.from(s.flow.split('=')[1].split('.')[0], 'base64url').toString()).verifier
  const out = notes.output()
  for (const secret of [code, s.state, verifier, tidal.grantsOf(account.id)[0], token, bad.state]) assert.ok(!out.includes(secret), 'a secret is in the log')
  assert.match(out, /Sign-in failed/)
})

test('a waiting account gets /api/me and nothing else', async (t) => {
  const notes = await withNotes(t)
  const account = tidal.addAccount({ status: 'pending', username: 'wanda' })
  const cookie = await signInAs(notes, tidal, account.id)
  const me = await api(notes, cookie, 'GET', '/me')
  assert.equal(me.status, 200)
  assert.equal(me.json.account.status, 'pending')
  assert.equal(me.json.account.username, 'wanda')
  const body = { since: 0, device: 'd', changes: [] }
  const waiting = { error: 'Your account is waiting for approval.' }
  for (const [method, route, payload] of [
    ['POST', '/sync', body],
    ['GET', '/storage'],
    ['GET', `/asset/${'a'.repeat(40)}`],
    ['GET', '/summary?note=n'],
    ['POST', '/summary?note=n&hash=ab&read=0&total=0', {}],
  ]) {
    const res = await api(notes, cookie, method, route, payload)
    assert.equal(res.status, 403, `${method} ${route}`)
    assert.deepEqual(res.json, waiting, `${method} ${route}`)
  }
  // It can still sign out.
  assert.equal((await api(notes, cookie, 'POST', '/logout')).status, 200)
  assert.equal((await api(notes, cookie, 'GET', '/me')).json.account, null)
})

test('signed out, every data route says to sign in, and the password route is gone', async (t) => {
  const notes = await withNotes(t)
  for (const [method, route, payload] of [
    ['POST', '/sync', { since: 0, changes: [] }],
    ['GET', '/storage'],
    ['GET', `/asset/${'a'.repeat(40)}`],
    ['PUT', `/asset/${'a'.repeat(40)}`],
    ['GET', '/summary?note=n'],
  ]) {
    const res = await api(notes, null, method, route, payload)
    assert.equal(res.status, 401, `${method} ${route}`)
    assert.deepEqual(res.json, { error: 'Sign in first.' })
  }
  const status = await api(notes, null, 'GET', '/status')
  assert.deepEqual(status.json, { folio: 2 }, 'no server id: ids belong to accounts now')
  const me = await api(notes, null, 'GET', '/me')
  assert.deepEqual(me.json, { account: null, tidalUrl: 'http://tidal.test' })
})

test('the admin reaches the notes, and Authorization headers mean nothing', async (t) => {
  const notes = await withNotes(t)
  tidal.addAccount({ id: ADMIN_ID, username: 'nathaniel' })
  const cookie = await signInAs(notes, tidal, ADMIN_ID)
  const res = await api(notes, cookie, 'POST', '/sync', { since: 0, device: 'd', changes: [] })
  assert.equal(res.status, 200)
  assert.equal((await api(notes, cookie, 'GET', '/storage')).status, 200)
  // A bearer token alone, the old way in, gets nowhere, and does not add to a cookie either.
  assert.equal((await api(notes, null, 'POST', '/sync', { since: 0, changes: [] }, { Authorization: `Bearer ${'x'.repeat(43)}` })).status, 401)
  assert.equal((await api(notes, null, 'POST', '/sync', { since: 0, changes: [] }, { Authorization: `Bearer ${tokenOf(cookie)}` })).status, 401, 'a session token is a cookie, not a bearer token')
  assert.equal((await api(notes, 'notes_session=' + 'x'.repeat(43), 'GET', '/me')).json.account, null, 'a made-up cookie')
  assert.equal((await api(notes, 'notes_session=' + sha(tokenOf(cookie)), 'GET', '/me')).json.account, null, 'the stored hash is not a token')
})

test('logout ends this device only', async (t) => {
  const notes = await withNotes(t)
  const account = tidal.addAccount({ username: 'lee' })
  const first = await signInAs(notes, tidal, account.id)
  const second = await signInAs(notes, tidal, account.id)
  assert.notEqual(first, second)
  assert.equal((await api(notes, first, 'GET', '/me')).json.account.username, 'lee')
  const out = await api(notes, first, 'POST', '/logout')
  assert.equal(out.status, 200)
  assert.deepEqual(out.json, { ok: true })
  const cleared = out.headers.getSetCookie().find((c) => c.startsWith('notes_session='))
  assert.match(cleared, /^notes_session=;/)
  assert.match(cleared, /Path=\/;/)
  assert.match(cleared, /Max-Age=0/)
  assert.equal((await api(notes, first, 'GET', '/me')).json.account, null)
  assert.equal((await api(notes, second, 'GET', '/me')).json.account.username, 'lee')
  assert.ok(!fs.readFileSync(path.join(notes.dataDir, 'sessions.json'), 'utf8').includes(sha(tokenOf(first))))
  // Signed out already, or never signed in: still 200, still clears the cookie.
  const again = await api(notes, first, 'POST', '/logout')
  assert.equal(again.status, 200)
  assert.ok(again.headers.getSetCookie().some((c) => /^notes_session=;.*Max-Age=0/.test(c)))
  assert.equal((await api(notes, null, 'POST', '/logout')).status, 200)
})

test('signing in again ends the session the browser had, and a planted token is never the new one', async (t) => {
  const notes = await withNotes(t)
  const account = tidal.addAccount()
  const old = await signInAs(notes, tidal, account.id)
  const s = await begin(notes)
  const res = await callback(notes, { code: tidal.issueCode(account.id, s.challenge), state: s.state, cookie: `${s.flow}; ${old}` })
  const fresh = setCookies(res).find((c) => c.startsWith('notes_session=')).split(';')[0]
  assert.notEqual(fresh, old)
  assert.equal((await api(notes, old, 'GET', '/me')).json.account, null, 'the earlier session of this browser ended')
  assert.ok((await api(notes, fresh, 'GET', '/me')).json.account)
  // Someone else's planted value (here one nobody ever issued) is not adopted.
  const planted = `notes_session=${crypto.randomBytes(32).toString('base64url')}`
  const s2 = await begin(notes)
  const res2 = await callback(notes, { code: tidal.issueCode(account.id, s2.challenge), state: s2.state, cookie: `${s2.flow}; ${planted}` })
  const fresh2 = setCookies(res2).find((c) => c.startsWith('notes_session=')).split(';')[0]
  assert.notEqual(fresh2, planted)
  assert.equal((await api(notes, planted, 'GET', '/me')).json.account, null)
  assert.ok((await api(notes, fresh2, 'GET', '/me')).json.account)
})

test('another account signing in on the same browser replaces the first', async (t) => {
  const notes = await withNotes(t)
  const a = tidal.addAccount({ username: 'ada' })
  const b = tidal.addAccount({ username: 'bo' })
  const first = await signInAs(notes, tidal, a.id)
  const s = await begin(notes)
  const res = await callback(notes, { code: tidal.issueCode(b.id, s.challenge), state: s.state, cookie: `${s.flow}; ${first}` })
  const second = setCookies(res).find((c) => c.startsWith('notes_session=')).split(';')[0]
  assert.equal((await api(notes, second, 'GET', '/me')).json.account.username, 'bo')
  assert.equal((await api(notes, first, 'GET', '/me')).json.account, null)
})

test('a session slides and expires at 90 days, and survives a restart', async (t) => {
  const first = await startNotes({}, { tidal })
  let notes = first
  t.after(() => notes.stop())
  const account = tidal.addAccount({ username: 'sam' })
  const cookie = await signInAs(first, tidal, account.id)
  const flowKey = fs.readFileSync(path.join(first.dataDir, 'flow-key'))
  const file = path.join(first.dataDir, 'sessions.json')
  const rewrite = (age) => {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const s of data.sessions) s.lastSeen = Date.now() - age
    fs.writeFileSync(file, JSON.stringify(data))
  }

  // A session seen a moment ago does not slide: no new cookie.
  assert.equal((await api(first, cookie, 'GET', '/me')).headers.getSetCookie().length, 0)

  await first.stop({ keep: true })
  rewrite(89 * DAY)
  notes = await startNotes({}, { tidal, dir: first.dir })
  assert.equal(fs.readFileSync(path.join(notes.dataDir, 'flow-key')).equals(flowKey), true, 'the key is kept across a restart')
  const slid = await api(notes, cookie, 'GET', '/me')
  assert.equal(slid.json.account.username, 'sam')
  const renewed = slid.headers.getSetCookie().find((c) => c.startsWith('notes_session='))
  assert.ok(renewed.startsWith(cookie + ';'), 'the same token is given a new 90 days')
  assert.match(renewed, /Max-Age=7776000/)
  await until(() => Date.now() - JSON.parse(fs.readFileSync(file, 'utf8')).sessions[0].lastSeen < 60_000) // saved just after the reply
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).sessions[0]
  assert.ok(Date.now() - saved.lastSeen < 60_000, 'lastSeen moved forward')
  assert.equal((await api(notes, cookie, 'GET', '/me')).headers.getSetCookie().length, 0, 'once a day at most')

  await notes.stop({ keep: true })
  rewrite(91 * DAY)
  notes = await startNotes({}, { tidal, dir: first.dir })
  assert.equal((await api(notes, cookie, 'GET', '/me')).json.account, null)
  await until(() => JSON.parse(fs.readFileSync(file, 'utf8')).sessions.length === 0) // dropped just after the reply
})

test('a flow started before a restart can still be finished', async (t) => {
  const first = await startNotes({}, { tidal })
  let notes = first
  t.after(() => notes.stop())
  const account = tidal.addAccount()
  const s = await begin(first)
  await first.stop({ keep: true })
  notes = await startNotes({}, { tidal, dir: first.dir })
  const res = await callback(notes, { code: tidal.issueCode(account.id, s.challenge), state: s.state, cookie: s.flow })
  assert.ok(givesSession(res))
})

test('a cross-site post is refused', async (t) => {
  const notes = await withNotes(t)
  const account = tidal.addAccount()
  const cookie = await signInAs(notes, tidal, account.id)
  const evil = await api(notes, cookie, 'POST', '/logout', undefined, { Origin: 'https://evil.test' })
  assert.equal(evil.status, 403)
  assert.deepEqual(evil.json, { error: 'Cross-site request refused.' })
  assert.ok((await api(notes, cookie, 'GET', '/me')).json.account, 'the session is still there')
  const host = new URL(notes.base).host
  assert.equal((await api(notes, cookie, 'POST', '/logout', undefined, { Origin: `http://${host}` })).status, 200)
})

test('every post, put, patch and delete under /api is checked, and reads are not', async (t) => {
  const notes = await withNotes(t)
  tidal.addAccount({ id: ADMIN_ID, username: 'nathaniel' })
  const cookie = await signInAs(notes, tidal, ADMIN_ID)
  const evil = { Origin: 'https://evil.test' }
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const route of ['/logout', '/sync', `/asset/${'a'.repeat(40)}`, '/summary?note=n', '/nothing-here', '/login']) {
      for (const headers of [evil, { Origin: 'null' }, { Origin: `https://${new URL(notes.base).host}` }]) {
        const res = await api(notes, cookie, method, route, {}, headers)
        assert.equal(res.status, 403, `${method} ${route} ${headers.Origin}`)
        assert.deepEqual(res.json, { error: 'Cross-site request refused.' })
      }
    }
  }
  // A read with a foreign Origin is not a state change; SameSite=Lax and the 'no-store' replies are what guard it.
  assert.equal((await api(notes, cookie, 'GET', '/me', undefined, evil)).status, 200)
  // No Origin at all (a script, not a page) passes this check and meets the rest.
  assert.equal((await api(notes, cookie, 'POST', '/sync', { since: 0, device: 'd', changes: [] })).status, 200)
})

/** One request with a Host header of our choosing (fetch will not take one). */
function rawPost(notes, route, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${notes.base}${route}`, { method: 'POST', headers }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    })
    req.on('error', reject)
    req.end()
  })
}

test('the origin must match in scheme and host: http against https, and a sibling subdomain, fail', async (t) => {
  const notes = await withNotes(t)
  const https = { Host: 'notes.example', 'X-Forwarded-Proto': 'https' }
  assert.equal(await rawPost(notes, '/api/logout', { ...https, Origin: 'https://notes.example' }), 200)
  assert.equal(await rawPost(notes, '/api/logout', { ...https, Origin: 'http://notes.example' }), 403, 'http page, https site')
  assert.equal(await rawPost(notes, '/api/logout', { ...https, Origin: 'https://evil.notes.example' }), 403, 'a sibling subdomain')
  assert.equal(await rawPost(notes, '/api/logout', { Host: 'notes.example', Origin: 'https://notes.example' }), 403, 'https page, plain-http request')
  assert.equal(await rawPost(notes, '/api/logout', { Host: 'notes.example', Origin: 'http://notes.example' }), 200)
})

test('the password is gone', async (t) => {
  const notes = await withNotes(t)
  const login = await api(notes, null, 'POST', '/login', { password: 'test-password-1' })
  assert.equal(login.status, 404)
  assert.equal((await api(notes, null, 'POST', '/sync', { since: 0, changes: [] }, { Authorization: 'Bearer abc' })).status, 401)
  assert.ok(!notes.output().includes('no longer used'), 'no warning when nothing old is set')

  const old = await startNotes({ NOTES_PASSWORD: 'test-password-1', TIDAL_SYNC_KEY: 'k'.repeat(40) }, { tidal })
  t.after(() => old.stop())
  const lines = old.output().split('\n')
  assert.equal(lines.filter((l) => l.includes('NOTES_PASSWORD is no longer used: Notes signs in through Tidal.')).length, 1)
  assert.equal(lines.filter((l) => l.includes('TIDAL_SYNC_KEY is no longer used')).length, 1)
  // Still no way in with it.
  assert.equal((await api(old, null, 'POST', '/login', { password: 'test-password-1' })).status, 404)
})

test('the server does not need a password to start, and does not call Tidal until someone signs in', async (t) => {
  const before = tidal.seen.length
  const notes = await withNotes(t)
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(tidal.seen.length, before)
  assert.equal(notes.output().includes('Notes is running'), true)
})

test('routes under /auth that are not the two sign-in steps are not found, and the steps are GET only', async (t) => {
  const notes = await withNotes(t)
  assert.equal((await fetch(`${notes.base}/auth/other`, { redirect: 'manual' })).status, 404)
  for (const route of ['/auth/start?via=password', '/auth/callback?code=a&state=b']) {
    const res = await fetch(notes.base + route, { method: 'POST', redirect: 'manual' })
    assert.equal(res.status, 405, route)
    assert.equal(setCookies(res).length, 0)
  }
})
