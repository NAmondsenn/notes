// Tests for the Tidal client, run against the fake Tidal.
// Run with: npm run test:server
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import { startFakeTidal, APP_KEY } from './testing/fake-tidal.mjs'
import { tidalClient, refusalOf } from './tidal-client.mjs'

const fakes = []
const servers = []
after(async () => {
  for (const fake of fakes) await fake.close()
  for (const server of servers) server.close()
})

const sha = (verifier) => crypto.createHash('sha256').update(verifier).digest('base64url')
const GRANT = /^[A-Za-z0-9_-]{43}$/

async function setup(account = {}) {
  const fake = await startFakeTidal()
  fakes.push(fake)
  const added = fake.addAccount(account)
  const client = tidalClient({ url: fake.url, appKey: APP_KEY })
  return { fake, added, client }
}

// Signs the account in the way the app does: a verifier, its challenge, a code, then the swap.
async function signIn({ fake, added, client }) {
  const verifier = crypto.randomBytes(32).toString('base64url')
  const code = fake.issueCode(added.id, sha(verifier))
  return client.token(code, verifier)
}

test('a code swaps once for the account and a grant', async () => {
  const rig = await setup({ username: 'ada', displayName: 'Ada' })
  const verifier = crypto.randomBytes(32).toString('base64url')
  const code = rig.fake.issueCode(rig.added.id, sha(verifier))
  assert.match(code, /^[A-Za-z0-9_-]{43}$/)

  const first = await rig.client.token(code, verifier)
  assert.equal(first.status, 200)
  assert.equal(first.body.account.id, rig.added.id)
  assert.equal(first.body.account.username, 'ada')
  assert.deepEqual(Object.keys(first.body.account).sort(), ['displayName', 'id', 'role', 'status', 'username'])
  assert.match(first.body.grant, GRANT)
  assert.deepEqual(rig.fake.grantsOf(rig.added.id), [first.body.grant])

  const again = await rig.client.token(code, verifier)
  assert.equal(again.status, 400)
  assert.deepEqual(again.body, { error: 'invalid_code' })
})

test('a wrong verifier uses the code up', async () => {
  const rig = await setup()
  const verifier = crypto.randomBytes(32).toString('base64url')
  const code = rig.fake.issueCode(rig.added.id, sha(verifier))
  const wrong = await rig.client.token(code, crypto.randomBytes(32).toString('base64url'))
  assert.equal(wrong.status, 400)
  const right = await rig.client.token(code, verifier)
  assert.equal(right.status, 400)
  assert.deepEqual(right.body, { error: 'invalid_code' })
  assert.equal((await rig.client.token('made-up', verifier)).status, 400)
})

test('a code runs out after 60 seconds', async () => {
  const rig = await setup()
  const verifier = crypto.randomBytes(32).toString('base64url')
  const code = rig.fake.issueCode(rig.added.id, sha(verifier))
  rig.fake.now = () => Date.now() + 61_000
  assert.equal((await rig.client.token(code, verifier)).status, 400)
})

test('a grant alone or a key alone does nothing', async () => {
  const rig = await setup()
  const signed = await signIn(rig)
  const grant = signed.body.grant

  const wrongKey = tidalClient({ url: rig.fake.url, appKey: 'x'.repeat(40) })
  const refused = await wrongKey.account(grant)
  assert.equal(refused.status, 401)
  assert.deepEqual(refused.body, { error: 'Wrong key.' })
  assert.equal((await wrongKey.deletedAccounts()).status, 401)

  const made = await rig.client.account(crypto.randomBytes(32).toString('base64url'))
  assert.equal(made.status, 401)
  assert.deepEqual(made.body, { error: 'unknown_grant' })

  const ok = await rig.client.account(grant)
  assert.equal(ok.status, 200)
  assert.equal(ok.body.account.id, rig.added.id)
})

test('every grant route needs the grant, and a pending account only gets /internal/account', async () => {
  const rig = await setup({ status: 'pending' })
  const { body } = await signIn(rig)
  assert.equal((await rig.client.account(body.grant)).body.account.status, 'pending')
  for (const call of [() => rig.client.timer(body.grant, null), () => rig.client.timer(body.grant, { app: 'notes', action: 'start' }), () => rig.client.reconcileNotes(body.grant, { subjects: [] })]) {
    const reply = await call()
    assert.equal(reply.status, 403)
    assert.deepEqual(reply.body, { error: 'grant_ended', reason: 'pending' })
  }
  assert.equal((await rig.client.timer('', null)).status, 401)
})

test('the timer and reconcile answers come from the fake and are seen', async () => {
  const rig = await setup()
  const { body } = await signIn(rig)
  const idle = await rig.client.timer(body.grant, null)
  assert.equal(idle.status, 200)
  assert.deepEqual(idle.body, { timer: { active: false }, subjects: [] })

  rig.fake.timer = (accountId, app, sent) => ({ timer: { active: true }, subjects: [], who: accountId, app, sent })
  const started = await rig.client.timer(body.grant, { app: 'notes', action: 'start', subjectId: 's1' })
  assert.equal(started.body.who, rig.added.id)
  assert.equal(started.body.app, 'notes')
  assert.equal(started.body.sent.action, 'start')

  rig.fake.reconcile = (accountId, sent) => ({ create: [{ id: 'n1', name: String(sent.subjects.length) }], update: [], remove: [] })
  const round = await rig.client.reconcileNotes(body.grant, { subjects: [{}, {}] })
  assert.equal(round.status, 200)
  assert.equal(round.body.actions.create[0].name, '2')

  const last = rig.fake.seen.at(-1)
  assert.equal(last.method, 'POST')
  assert.equal(last.path, '/internal/reconcile/notes')
  assert.equal(last.accountId, rig.added.id)
  assert.equal(last.headers['x-tidal-grant'], body.grant)
  assert.equal(last.headers.authorization, `Bearer ${APP_KEY}`)
  assert.equal(rig.fake.seen.some((each) => each.method === 'GET' && each.path === '/internal/timer?app=notes'), true)
})

test("a timer action always goes as Notes' own, whatever the caller put in the body", async () => {
  const rig = await setup()
  const { body } = await signIn(rig)
  // Another app's name in the body is overwritten, not passed on (the fake would answer 403 to it).
  const sent = await rig.client.timer(body.grant, { app: 'flashcards', action: 'start', itemId: 'n1' })
  assert.equal(sent.status, 200)
  assert.deepEqual(rig.fake.seen.at(-1).body, { app: 'notes', action: 'start', itemId: 'n1' })
  // No app at all gets it too, and the caller's own object is not changed.
  const mine = { action: 'stop' }
  assert.equal((await rig.client.timer(body.grant, mine)).status, 200)
  assert.deepEqual(rig.fake.seen.at(-1).body, { app: 'notes', action: 'stop' })
  assert.deepEqual(mine, { action: 'stop' })
})

test('refusalOf names only the three reasons', async () => {
  for (const reason of ['revoked', 'declined', 'deleted']) {
    const rig = await setup()
    const { body } = await signIn(rig)
    rig.fake.endGrants(rig.added.id, reason)
    const reply = await rig.client.account(body.grant)
    assert.equal(reply.status, 403)
    assert.deepEqual(reply.body, { error: 'grant_ended', reason })
    assert.equal(refusalOf(reply), reason)
  }

  const waiting = await setup({ status: 'pending' })
  const pending = await waiting.client.timer((await signIn(waiting)).body.grant, null)
  assert.equal(pending.status, 403)
  assert.equal(refusalOf(pending), null)
  assert.equal(refusalOf({ status: 401, body: { error: 'unknown_grant' } }), null)
  assert.equal(refusalOf({ status: 500, body: {} }), null)
  assert.equal(refusalOf({ status: 200, body: { account: {} } }), null)
  assert.equal(refusalOf({ status: 403, body: { error: 'grant_ended', reason: 'other' } }), null)
  assert.equal(refusalOf({ status: 403, body: { error: 'Not for this app.' } }), null)
  assert.equal(refusalOf({ status: 403, body: null }), null)
})

test('a request through the tunnel is refused', async () => {
  const rig = await setup()
  const { body } = await signIn(rig)
  const reply = await fetch(`${rig.fake.url}/internal/account`, {
    headers: { authorization: `Bearer ${APP_KEY}`, 'x-tidal-grant': body.grant, 'cf-connecting-ip': '203.0.113.9' },
  })
  assert.equal(reply.status, 403)
  assert.deepEqual(await reply.json(), { error: 'Internal routes are not open from outside.' })
})

test('deletedAccounts needs only the key', async () => {
  const rig = await setup()
  assert.deepEqual((await rig.client.deletedAccounts()).body, { accounts: [] })
  await signIn(rig)
  rig.fake.endGrants(rig.added.id, 'deleted')
  const reply = await rig.client.deletedAccounts()
  assert.equal(reply.status, 200)
  assert.equal(reply.body.accounts.length, 1)
  assert.equal(reply.body.accounts[0].id, rig.added.id)
  assert.equal(typeof reply.body.accounts[0].deletedAt, 'number')
  assert.equal(rig.fake.accounts.has(rig.added.id), false)
  assert.equal(rig.fake.deleted.length, 1)
})

test('the sign-in options are public', async () => {
  const rig = await setup()
  assert.deepEqual((await rig.client.authOptions()).body, { google: false })
  rig.fake.google = true
  assert.deepEqual((await rig.client.authOptions()).body, { google: true })
  assert.equal(rig.fake.seen.at(-1).headers.authorization, undefined)
})

test('a network failure rejects, and a status failure is passed on', async () => {
  const rig = await setup()
  const { body } = await signIn(rig)
  rig.fake.fail = 'network'
  await assert.rejects(rig.client.account(body.grant))
  rig.fake.fail = 500
  const reply = await rig.client.account(body.grant)
  assert.equal(reply.status, 500)
  assert.deepEqual(reply.body, {})
  assert.equal(refusalOf(reply), null)
  rig.fake.fail = null
  assert.equal((await rig.client.account(body.grant)).status, 200)
})

test('a Tidal that does not answer rejects at the timeout', async () => {
  const silent = http.createServer(() => {})
  servers.push(silent)
  await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve))
  const client = tidalClient({ url: `http://127.0.0.1:${silent.address().port}`, appKey: APP_KEY, timeoutMs: 150 })
  await assert.rejects(client.authOptions())
  silent.closeAllConnections()
})

test('ai posts the content with the key and the grant, and passes any answer on', async () => {
  const rig = await setup()
  const { body: signed } = await signIn(rig)
  const sent = { tier: 'strong', maxTokens: 4096, content: [{ type: 'text', text: 'hello' }] }
  const ok = await rig.client.ai(signed.grant, sent)
  assert.deepEqual([ok.status, ok.body], [200, { text: 'A summary.' }])
  const seen = rig.fake.aiSeen.at(-1)
  assert.equal(seen.headers.authorization, `Bearer ${APP_KEY}`)
  assert.equal(seen.headers['x-tidal-grant'], signed.grant)
  assert.deepEqual(seen.json, sent)

  rig.fake.aiHandler = (req, res) => {
    res.writeHead(409, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'no_key' }))
  }
  const none = await rig.client.ai(signed.grant, sent)
  assert.deepEqual([none.status, none.body], [409, { error: 'no_key' }])

  const wrong = await rig.client.ai('not-a-grant', sent)
  assert.deepEqual([wrong.status, wrong.body], [401, { error: 'unknown_grant' }])
  rig.fake.endGrants(rig.added.id, 'revoked')
  assert.equal(refusalOf(await rig.client.ai(signed.grant, sent)), 'revoked')
})

test('ai waits 150 seconds by default, a stop signal ends it, and no answer rejects', async () => {
  const silent = http.createServer(() => {})
  servers.push(silent)
  await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${silent.address().port}`
  const body = { tier: 'strong', maxTokens: 10, content: [{ type: 'text', text: 'x' }] }

  const timed = tidalClient({ url, appKey: APP_KEY, aiTimeoutMs: 150 })
  await assert.rejects(timed.ai('g', body), (err) => err.name === 'TimeoutError')

  // A stop signal ends the wait, whatever the timeout.
  const stop = new AbortController()
  const waiting = tidalClient({ url, appKey: APP_KEY, timeoutMs: 100 }).ai('g', body, { signal: stop.signal })
  setTimeout(() => stop.abort(), 400)
  await assert.rejects(waiting, (err) => err.name === 'AbortError')
  silent.closeAllConnections()

  const original = AbortSignal.timeout
  const asked = []
  AbortSignal.timeout = (ms) => (asked.push(ms), original.call(AbortSignal, 60_000))
  try {
    const fake = await startFakeTidal()
    fakes.push(fake)
    fake.addAccount()
    await tidalClient({ url: fake.url, appKey: APP_KEY }).ai('g', body)
  } finally {
    AbortSignal.timeout = original
  }
  assert.deepEqual(asked, [150_000])
})
