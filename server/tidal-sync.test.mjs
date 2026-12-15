// The Tidal rounds, per account: what Tidal may ask for, what is applied, and the timer. Unit tests of checkActions,
// accountRound and startTidalRounds against the fake Tidal, and the real server as a child process for the folder cases.
// Run with: npm run test:server
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startFakeTidal, APP_KEY } from './testing/fake-tidal.mjs'
import { ADMIN_ID, startNotes, signInAs, api } from './testing/rig.mjs'
import { openStore } from './store.mjs'
import { openAccounts } from './accounts.mjs'
import { tidalClient } from './tidal-client.mjs'
import { checkActions, accountRound, startTidalRounds, ROUND_EVERY_MS, ACTIVE_DAYS, MAX_NAME, MAX_ACTIONS } from './tidal-sync.mjs'

const DAY = 24 * 60 * 60 * 1000
const T = 1_700_000_000_000
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const tempFolder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'notes-tidal-sync-'))

async function until(what, fn, timeout = 25_000) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await sleep(100)
  }
}

const nb = (id, name = id, extra = {}) => ({ kind: 'notebook', id, updatedAt: T, deleted: false, data: { id, name, color: '#2f5bd7', createdAt: T, updatedAt: T, ...extra } })
const good = (id, extra = {}) => ({ id, name: 'Maths', color: '#2f5bd7', updatedAt: T + 5, ...extra })

/** A store in a temporary folder with these notebooks in it. */
async function storeWith(t, ...ids) {
  const dir = tempFolder()
  const store = await openStore(dir)
  t.after(async () => {
    await store.close().catch(() => {})
    fs.rmSync(dir, { recursive: true, force: true })
  })
  if (ids.length) await store.inTurn(() => store.sync({ device: 'd', since: 0, changes: ids.map((id) => nb(id)) }))
  return store
}

test('the numbers are the planned ones', () => {
  assert.equal(ROUND_EVERY_MS, 15_000)
  assert.equal(ACTIVE_DAYS, 30)
  assert.equal(MAX_NAME, 80)
  assert.equal(MAX_ACTIONS, 500)
})

/* ---------- What Tidal may ask for ---------- */

test('unknown kinds are dropped', async (t) => {
  const store = await storeWith(t, 'a')
  const out = checkActions({ rename: [good('a')], create: [good('new')], __proto__x: [], update: 'nope' }, store)
  assert.equal(out.create.length, 1)
  assert.equal(out.update.length, 0)
  assert.equal(out.remove.length, 0)
  assert.equal(out.dropped.length, 3)
  assert.ok(out.dropped.every((reason) => typeof reason === 'string'))
  // Not an object at all.
  for (const raw of [null, undefined, 'x', 5, [good('new')]]) {
    const none = checkActions(raw, store)
    assert.deepEqual([none.create.length, none.update.length, none.remove.length], [0, 0, 0])
  }
})

test('names over 80 characters or blank are dropped', async (t) => {
  const store = await storeWith(t, 'a')
  const ok80 = 'x'.repeat(80)
  const out = checkActions(
    {
      create: [good('c1', { name: ok80 }), good('c2', { name: 'x'.repeat(81) }), good('c3', { name: '   ' }), good('c4', { name: '' }), good('c5', { name: 7 }), good('c6', { name: undefined })],
      update: [good('a', { name: 'y'.repeat(81) })],
    },
    store,
  )
  assert.deepEqual(out.create.map((a) => a.id), ['c1'])
  assert.equal(out.update.length, 0)
  assert.equal(out.dropped.length, 6)
  // Padding does not count, but it is not allowed to be enormous either.
  const padded = checkActions({ create: [good('p1', { name: `  ${ok80}  ` }), good('p2', { name: ' '.repeat(5000) + 'x' })] }, store)
  assert.deepEqual(padded.create.map((a) => a.id), ['p1'])
})

test('colours must be #rrggbb', async (t) => {
  const store = await storeWith(t, 'a')
  const out = checkActions(
    { create: [good('c1', { color: 'red' }), good('c2', { color: '#12345' }), good('c3', { color: '#1234567' }), good('c4', { color: null }), good('c5', { color: '#ABCDEF' }), good('c6', { color: '#abc123' })] },
    store,
  )
  assert.deepEqual(out.create.map((a) => a.id), ['c5', 'c6'])
  assert.equal(out.dropped.length, 4)
})

test('ids and times are checked', async (t) => {
  const store = await storeWith(t, 'a')
  const out = checkActions(
    {
      create: [good(''), good('x'.repeat(201)), good(7), good('t0', { updatedAt: 0 }), good('t1', { updatedAt: -1 }), good('t2', { updatedAt: '5' }), good('t3', { updatedAt: Infinity }), good('t4', { updatedAt: NaN }), good('ok', { updatedAt: 1 }), null, 'a', good('y'.repeat(200))],
      update: [{ id: 'a', name: 'N', color: '#000000' }],
    },
    store,
  )
  assert.deepEqual(out.create.map((a) => a.id), ['ok', 'y'.repeat(200)])
  assert.equal(out.update.length, 0)
  // Only the named fields go on.
  const extra = checkActions({ create: [{ ...good('e1'), parentId: 'a', trashedAt: 1, data: {} }] }, store)
  assert.deepEqual(Object.keys(extra.create[0]).sort(), ['color', 'id', 'name', 'updatedAt'])
})

test("update and remove only for this account's folders", async (t) => {
  const mine = await storeWith(t, 'mine', 'mine-too')
  const other = await storeWith(t, 'theirs')
  await mine.inTurn(() => mine.sync({ device: 'd', since: 0, changes: [{ kind: 'notebook', id: 'gone', updatedAt: T, deleted: true, data: null }, { kind: 'note', id: 'a-note', updatedAt: T, deleted: false, data: { meta: { id: 'a-note' }, content: '' } }] }))
  const out = checkActions(
    {
      update: [good('mine'), good('theirs'), good('gone'), good('a-note'), good('nowhere')],
      remove: [{ id: 'mine-too' }, { id: 'theirs' }, { id: 'gone' }, { id: 'a-note' }, { id: 5 }],
      create: [good('mine'), good('theirs'), good('gone')],
    },
    mine,
  )
  assert.deepEqual(out.update.map((a) => a.id), ['mine'])
  assert.deepEqual(out.remove, [{ id: 'mine-too' }])
  // A create may not overwrite a live folder, but may bring back a deleted id or take one that is new.
  assert.deepEqual(out.create.map((a) => a.id), ['theirs', 'gone'])
  assert.equal(out.dropped.length, 4 + 4 + 1)
  assert.ok(other.index.has('notebook:theirs'))
})

test('over 500 actions of one kind are cut to 500', async (t) => {
  const store = await storeWith(t)
  const create = Array.from({ length: 650 }, (_, n) => good(`c${n}`))
  const out = checkActions({ create }, store)
  assert.equal(out.create.length, 500)
  assert.equal(out.create[499].id, 'c499')
  assert.equal(out.dropped.length, 150)
  const exactly = checkActions({ create: create.slice(0, 500) }, store)
  assert.equal(exactly.create.length, 500)
  assert.equal(exactly.dropped.length, 0)
})

test('a name with markup stays text', async (t) => {
  const store = await storeWith(t)
  const checked = checkActions({ create: [good('html', { name: '<img src=x onerror=alert(1)>' })] }, store)
  assert.equal(checked.create.length, 1, 'markup is not refused, it is only ever text')
  const tidal = await startFakeTidal()
  t.after(() => tidal.close())
  const account = tidal.addAccount()
  const client = tidalClient({ url: tidal.url, appKey: APP_KEY })
  tidal.reconcile = () => ({ create: [good('markup', { name: '<b>Maths</b>' })], update: [], remove: [] })
  const grant = (await client.token(tidal.issueCode(account.id, crypto.createHash('sha256').update('v').digest('base64url')), 'v')).body.grant
  const applied = await accountRound(store, grant, client)
  assert.equal(applied, 1)
  assert.equal((await store.readData('notebook', 'markup')).name, '<b>Maths</b>')
})

/* ---------- A round for one account ---------- */

/** The fake Tidal, a client, and an `openAccounts` on the real clock (or one the test moves). */
async function unit(t, { wrap = (client) => client, now } = {}) {
  const tidal = await startFakeTidal()
  t.after(() => tidal.close())
  const dataDir = tempFolder()
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const real = tidalClient({ url: tidal.url, appKey: APP_KEY, timeoutMs: 3000 })
  const client = wrap(real)
  const accounts = await openAccounts(dataDir, { adminId: ADMIN_ID, client, ...(now ? { now } : {}) })
  t.after(() => accounts.closeAll())
  async function signIn(id) {
    const verifier = crypto.randomBytes(32).toString('base64url')
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    const reply = await real.token(tidal.issueCode(id, challenge), verifier)
    assert.equal(reply.status, 200)
    await accounts.signedIn({ account: reply.body.account, grant: reply.body.grant })
    return reply.body.grant
  }
  const add = async (changes, id) => {
    const store = await accounts.storeFor(id)
    await store.inTurn(() => store.sync({ device: 'd', since: 0, changes }))
    return store
  }
  const rounds = (id) => tidal.seen.filter((each) => each.path === '/internal/reconcile/notes' && (id === undefined || each.accountId === id))
  return { tidal, client, real, accounts, signIn, add, rounds, dataDir }
}

test('a failed call throws with the reason from refusalOf', async (t) => {
  const { tidal, accounts, signIn, client } = await unit(t)
  const user = tidal.addAccount()
  const grant = await signIn(user.id)
  const store = await accounts.storeFor(user.id)
  assert.equal(await accountRound(store, grant, client), 0)
  for (const reason of ['revoked', 'declined', 'deleted']) {
    const second = tidal.addAccount()
    const g = await signIn(second.id)
    tidal.endGrants(second.id, reason)
    await assert.rejects(accountRound(await accounts.storeFor(second.id), g, client), (err) => err.refusal === reason)
  }
  // Anything else is an error without a refusal.
  tidal.fail = 500
  await assert.rejects(accountRound(store, grant, client), (err) => !err.refusal && /500/.test(err.message))
  tidal.fail = 'network'
  await assert.rejects(accountRound(store, grant, client), (err) => !err.refusal)
  tidal.fail = null
  await assert.rejects(accountRound(store, 'not-a-grant', client), (err) => !err.refusal && /401/.test(err.message))
  // A reply with no actions is odd, not zero actions.
  const odd = { ...client, reconcileNotes: async () => ({ status: 200, body: { nothing: true } }) }
  await assert.rejects(accountRound(store, grant, odd), (err) => !err.refusal)
})

test('a round applies only what checkActions lets through, and logs without names', async (t) => {
  const { tidal, accounts, signIn, add, client } = await unit(t)
  const user = tidal.addAccount()
  const grant = await signIn(user.id)
  const store = await add([nb('keep', 'Keep')], user.id)
  tidal.reconcile = () => ({
    create: [good('fresh', { name: 'Fresh' }), good('bad', { color: 'red', name: 'SecretName' })],
    update: [good('keep', { name: 'Kept' }), good('stranger', { name: 'StrangerName' })],
    remove: [{ id: 'stranger' }],
    rename: [{ id: 'keep' }],
  })
  const logged = []
  const warn = console.warn
  console.warn = (...args) => logged.push(args.join(' '))
  let applied
  try {
    applied = await accountRound(store, grant, client)
  } finally {
    console.warn = warn
  }
  assert.equal(applied, 2)
  assert.equal((await store.readData('notebook', 'fresh')).name, 'Fresh')
  assert.equal(await store.readData('notebook', 'bad'), null)
  assert.equal((await store.readData('notebook', 'keep')).name, 'Kept')
  assert.equal(await store.readData('notebook', 'stranger'), null)
  const line = logged.find((each) => /Dropped 4 actions from Tidal for account /.test(each))
  assert.ok(line, `a log line: ${logged.join(' | ')}`)
  assert.ok(line.includes(user.id))
  for (const secret of ['SecretName', 'StrangerName', 'Kept', grant]) assert.ok(!line.includes(secret))
  assert.match(line, /update: unknown folder/)
})

test('only accounts used in the last 30 days are synced', async (t) => {
  const clock = { at: 1_800_000_000_000 }
  const { tidal, accounts, signIn } = await unit(t, { now: () => clock.at })
  const fresh = tidal.addAccount()
  const stale = tidal.addAccount()
  const nogrant = tidal.addAccount()
  const ended = tidal.addAccount()
  const waiting = tidal.addAccount({ status: 'pending' })
  const used = tidal.addAccount()
  for (const each of [fresh, stale, nogrant, ended, waiting, used]) await signIn(each.id)
  await accounts.endAccount(ended.id, 'revoked')
  accounts.get(nogrant.id).grant = null
  clock.at += 31 * DAY
  accounts.touch(fresh.id)
  accounts.touch(waiting.id)
  accounts.touch(nogrant.id)
  accounts.touch(ended.id)
  clock.at += 29 * DAY
  accounts.touch(used.id)
  // fresh was touched 29 days ago and used 0 days ago.
  const ids = accounts.active(clock.at).map((each) => each.id).sort()
  assert.deepEqual(ids, [fresh.id, used.id].sort())
  // 30 days exactly still counts; a millisecond more does not.
  clock.at = accounts.get(used.id).lastUsedAt + 30 * DAY
  assert.ok(accounts.active(clock.at).some((each) => each.id === used.id))
  assert.ok(!accounts.active(clock.at + 1).some((each) => each.id === used.id))
  // An approval seen later brings the waiting account in.
  accounts.get(waiting.id).status = 'approved'
  assert.ok(accounts.active(accounts.get(waiting.id).lastUsedAt).some((each) => each.id === waiting.id))
})

/* ---------- The rounds, one account after another ---------- */

async function waitFor(what, fn) {
  return until(what, fn, 10_000)
}

test('one account failing does not stop the next', async (t) => {
  const { tidal, accounts, signIn, client, rounds } = await unit(t)
  const a = tidal.addAccount()
  const b = tidal.addAccount()
  const c = tidal.addAccount()
  for (const each of [a, b, c]) await signIn(each.id)
  tidal.reconcile = (id) => {
    if (id === a.id) throw new Error('boom')
    return { create: [], update: [], remove: [] }
  }
  const errors = []
  const warn = console.warn
  console.warn = (...args) => errors.push(args.join(' '))
  const stop = startTidalRounds({ accounts, client, every: 150, first: 20 }).stop
  t.after(stop)
  try {
    await waitFor('rounds for B and C', () => rounds(b.id).length >= 2 && rounds(c.id).length >= 2)
  } finally {
    stop()
    console.warn = warn
  }
  assert.ok(rounds(a.id).length >= 2, 'A is still asked')
  assert.equal(errors.filter((line) => line.includes(a.id)).length, 1, 'the same error is logged once for A')
  assert.ok(errors.every((line) => !line.includes(b.id) && !line.includes(c.id)))
})

test('each round carries its own grant and only its own folders', async (t) => {
  const { tidal, accounts, signIn, client, add, rounds } = await unit(t)
  const a = tidal.addAccount()
  const b = tidal.addAccount()
  const grantA = await signIn(a.id)
  const grantB = await signIn(b.id)
  await add([nb('a-one'), nb('a-two')], a.id)
  await add([nb('b-one')], b.id)
  const stop = startTidalRounds({ accounts, client, every: 100, first: 20 }).stop
  t.after(stop)
  await waitFor('a round each', () => rounds(a.id).length && rounds(b.id).length)
  stop()
  for (const round of rounds(a.id)) {
    assert.equal(round.headers['x-tidal-grant'], grantA)
    assert.deepEqual(round.body.items.map((i) => i.id).sort(), ['a-one', 'a-two'])
  }
  for (const round of rounds(b.id)) {
    assert.equal(round.headers['x-tidal-grant'], grantB)
    assert.deepEqual(round.body.items.map((i) => i.id), ['b-one'])
  }
})

test('soon runs one account alone after a moment, merged when already due', async (t) => {
  const { tidal, accounts, signIn, client, rounds } = await unit(t)
  const a = tidal.addAccount()
  const b = tidal.addAccount()
  for (const each of [a, b]) await signIn(each.id)
  const run = startTidalRounds({ accounts, client, every: 60_000, first: 60_000, soonMs: 100 })
  t.after(run.stop)
  run.soon(a.id)
  run.soon(a.id)
  run.soon(a.id)
  await waitFor("A's round", () => rounds(a.id).length > 0)
  await sleep(400)
  assert.equal(rounds(a.id).length, 1, 'three nudges, one round')
  assert.equal(rounds(b.id).length, 0, 'B was not asked')
  // An account that is not active is not asked, and a made-up id does nothing.
  tidal.accounts.get(b.id).status = 'approved'
  accounts.get(b.id).status = 'pending'
  run.soon(b.id)
  run.soon('not-an-account')
  await sleep(400)
  assert.equal(rounds(b.id).length, 0)
  run.stop()
  run.soon(a.id)
  await sleep(300)
  assert.equal(rounds(a.id).length, 1, 'nothing after stop')
})

test('a round that applied actions runs once more', async (t) => {
  const { tidal, accounts, signIn, client, rounds } = await unit(t)
  const a = tidal.addAccount()
  await signIn(a.id)
  let calls = 0
  tidal.reconcile = () => {
    calls += 1
    return { create: calls === 1 ? [good('made')] : [], update: [], remove: [] }
  }
  const run = startTidalRounds({ accounts, client, every: 60_000, first: 60_000, soonMs: 20 })
  t.after(run.stop)
  run.soon(a.id)
  await waitFor('two calls', () => rounds(a.id).length >= 2)
  assert.deepEqual(rounds(a.id)[1].body.items.map((i) => i.id), ['made'], 'the second round tells Tidal how it went')
  await sleep(300)
  assert.equal(rounds(a.id).length, 2)
})

test('only a revoked, declined or deleted grant ends an account in a round', async (t) => {
  // unknown_grant: the round is made with a grant Tidal never gave.
  const wrapped = (client) => ({ ...client, reconcileNotes: (grant, body) => client.reconcileNotes(wrapped.unknown ? 'unknown' : grant, body) })
  wrapped.unknown = false
  const { tidal, accounts, signIn, client } = await unit(t, { wrap: wrapped })
  const ids = {}
  const grants = {}
  for (const name of ['revoked', 'declined', 'deleted', 'unknown', 'pending', 'down', 'error', 'ok']) ids[name] = tidal.addAccount().id
  for (const [name, id] of Object.entries(ids)) grants[name] = await signIn(id)
  grants.unknown = 'unknown'
  // The fake notes the account only for an answer it accepted, so a refused call is found by its grant.
  const calls = (name) => tidal.seen.filter((each) => each.path === '/internal/reconcile/notes' && each.headers['x-tidal-grant'] === grants[name]).length
  const ended = (name) => accounts.get(ids[name]).ended
  const run = startTidalRounds({ accounts, client, every: 60_000, first: 60_000, soonMs: 20 })
  t.after(run.stop)
  const settle = async (name) => {
    const before = calls(name)
    run.soon(ids[name])
    await waitFor(`a round for ${name}`, () => calls(name) > before)
    await sleep(150)
  }

  // Things that change nothing.
  tidal.accounts.get(ids.pending).status = 'pending'
  accounts.get(ids.pending).status = 'approved' // as far as Notes knows, until its own check
  await settle('pending')
  assert.equal(ended('pending'), null, '403 pending')
  wrapped.unknown = true
  await settle('unknown')
  assert.equal(ended('unknown'), null, '401 unknown_grant')
  wrapped.unknown = false
  tidal.fail = 500
  await settle('error')
  assert.equal(ended('error'), null, '500')
  tidal.fail = 'network'
  await settle('down')
  assert.equal(ended('down'), null, 'network error')
  tidal.fail = null
  assert.ok(accounts.get(ids.down).grant, 'the grant is kept')

  // The three that end an account, each only for itself.
  for (const reason of ['revoked', 'declined', 'deleted']) {
    tidal.endGrants(ids[reason], reason)
    await settle(reason)
    assert.equal(ended(reason)?.reason, reason)
    assert.equal(accounts.get(ids[reason]).grant, null)
  }
  assert.equal(ended('ok'), null)
  await settle('ok')
  assert.equal(ended('ok'), null)
  assert.ok(!accounts.active().some((each) => ['revoked', 'declined', 'deleted'].includes(Object.keys(ids).find((k) => ids[k] === each.id))))
})

test('a refusal about an old grant does not end the account that signed in again', async (t) => {
  const { tidal, accounts, signIn, client } = await unit(t)
  const a = tidal.addAccount()
  const old = await signIn(a.id)
  const store = await accounts.storeFor(a.id)
  // The round for the old grant is under way when the account signs in again.
  let release
  const held = new Promise((resolve) => (release = resolve))
  const slow = { ...client, reconcileNotes: async (grant, body) => (await held, client.reconcileNotes(grant, body)) }
  tidal.endGrants(a.id, 'revoked')
  const run = startTidalRounds({ accounts, client: slow, every: 60_000, first: 60_000, soonMs: 10 })
  t.after(run.stop)
  run.soon(a.id)
  await sleep(150)
  const fresh = await signIn(a.id)
  assert.notEqual(fresh, old)
  release()
  await waitFor('the refusal to be seen', () => tidal.seen.some((each) => each.path === '/internal/reconcile/notes' && each.headers['x-tidal-grant'] === old))
  await sleep(200)
  assert.equal(accounts.get(a.id).ended, null)
  assert.equal(accounts.get(a.id).grant, fresh)
  assert.ok(store)
})

/* ---------- The real server ---------- */

let sharedTidal = null
let sharedNotes = null
async function world() {
  if (!sharedTidal) {
    sharedTidal = await startFakeTidal()
    sharedTidal.addAccount({ id: ADMIN_ID, username: 'nathaniel', displayName: 'Nathaniel', role: 'admin' })
    sharedNotes = await startNotes({}, { tidal: sharedTidal })
  }
  return { tidal: sharedTidal, notes: sharedNotes }
}
after(async () => {
  await sharedNotes?.stop()
  await sharedTidal?.close()
})

/** A signed-in account on the shared server, with the calls the folder tests need. */
async function person(t, { admin = false } = {}) {
  const { tidal, notes } = await world()
  const account = admin ? tidal.accounts.get(ADMIN_ID) : tidal.addAccount()
  const cookie = await signInAs(notes, tidal, account.id)
  const DEVICE = 'dev'
  async function sync(changes = [], since = 0, device = DEVICE) {
    const res = await api(notes, cookie, 'POST', '/sync', { since, device, changes })
    assert.equal(res.status, 200, res.text)
    return res.json
  }
  const change = (kind, id, data) => ({ kind, id, updatedAt: data?.updatedAt ?? T, deleted: data == null, data })
  async function records() {
    const out = {}
    for (const c of (await sync()).changes) out[`${c.kind}:${c.id}`] = c.deleted ? null : c.data
    return out
  }
  t.after(() => {
    tidal.reconcile = () => ({ create: [], update: [], remove: [] })
    tidal.timer = () => ({ timer: { active: false }, subjects: [] })
    tidal.fail = null
  })
  return {
    tidal,
    notes,
    account,
    cookie,
    sync,
    records,
    notebook: (id, name, parentId, extra = {}) => change('notebook', id, { id, name, color: '#2f5bd7', createdAt: T, updatedAt: T, ...(parentId === undefined ? {} : { parentId }), ...extra }),
    note: (id, notebookId, extra = {}) => change('note', id, { meta: { id, notebookId, title: id, text: '', createdAt: T, updatedAt: T, trashedAt: null, ...extra }, content: '' }),
    deleted: (kind, id) => change(kind, id, null),
    /** Rounds Tidal saw for this account. */
    rounds: () => tidal.seen.filter((each) => each.path === '/internal/reconcile/notes' && each.accountId === account.id),
    lastRoundWith: (id) => [...tidal.seen].reverse().find((each) => each.path === '/internal/reconcile/notes' && each.accountId === account.id && each.body.items.some((i) => i.id === id)),
  }
}

test('subfolder never becomes a subject', async (t) => {
  const me = await person(t)
  await me.sync([
    me.notebook('sf-maths', 'Maths Sf'),
    me.notebook('sf-algebra', 'Algebra Sf', 'sf-maths'),
    me.notebook('sf-linear', 'Linear Sf', 'sf-algebra'),
    me.notebook('sf-orphan', 'Orphan Sf', 'sf-gone'),
    // Templates is skipped only at the top level: inside a subject it is an ordinary folder.
    me.notebook('sf-templates', 'Templates'),
    me.notebook('sf-inner', 'Templates', 'sf-maths'),
  ])
  const round = await until('a round carrying the folders', () => {
    const r = me.lastRoundWith('sf-linear')
    return r && r.body.items.some((i) => i.id === 'sf-inner') ? r : null
  })
  const flag = (id) => round.body.items.find((i) => i.id === id)?.topLevel
  assert.equal(flag('sf-maths'), true)
  assert.equal(flag('sf-algebra'), false)
  assert.equal(flag('sf-linear'), false)
  assert.equal(flag('sf-orphan'), false, 'a subfolder with a missing parent is still not a subject')
  assert.equal(flag('sf-inner'), false)
  assert.equal(flag('sf-templates'), undefined, 'the top-level Templates notebook is not sent')
})

test('removing a subject trashes notes in its subfolders', async (t) => {
  const me = await person(t)
  let asked = false
  me.tidal.reconcile = (id, body) => {
    if (id !== me.account.id || asked || !body.items.some((i) => i.id === 'rm-maths')) return { create: [], update: [], remove: [] }
    asked = true
    return { create: [], update: [], remove: [{ id: 'rm-maths' }] }
  }
  await me.sync([
    me.notebook('rm-maths', 'Maths Rm'),
    me.notebook('rm-algebra', 'Algebra Rm', 'rm-maths'),
    me.notebook('rm-linear', 'Linear Rm', 'rm-algebra'),
    me.notebook('rm-art', 'Art Rm'),
    // Junk that loops must not hang the walk, and is not touched.
    me.notebook('rm-loop-a', 'Loop A', 'rm-loop-b'),
    me.notebook('rm-loop-b', 'Loop B', 'rm-loop-a'),
    me.note('rm-n1', 'rm-maths'),
    me.note('rm-n2', 'rm-algebra'),
    me.note('rm-n3', 'rm-linear'),
    me.note('rm-n4', 'rm-art'),
    me.note('rm-n5', 'rm-algebra', { trashedAt: T + 7, updatedAt: T + 7 }),
    me.note('rm-n6', 'rm-loop-a'),
  ])
  await until('Maths Rm removed from Notes', async () => (await me.records())['notebook:rm-maths'] === null)
  const records = await me.records()
  assert.equal(records['notebook:rm-algebra'], null, 'subfolder tombstoned')
  assert.equal(records['notebook:rm-linear'], null, 'nested subfolder tombstoned')
  assert.ok(records['notebook:rm-art'], 'another subject is untouched')
  assert.ok(records['notebook:rm-loop-a'] && records['notebook:rm-loop-b'], 'unrelated folders are untouched')
  const trashed = (id) => records[`note:${id}`].meta.trashedAt
  for (const id of ['rm-n1', 'rm-n2', 'rm-n3']) assert.ok(trashed(id) > T + 7, `${id} is in the Trash`)
  assert.equal(trashed('rm-n4'), null)
  assert.equal(trashed('rm-n5'), T + 7, 'a note already in the Trash is left as it was')
  assert.equal(trashed('rm-n6'), null)
})

test('an update keeps parentId', async (t) => {
  const me = await person(t)
  // Tidal renames a subject: the notebook record is rewritten, and nothing else about it or its subfolders changes.
  let asked = false
  me.tidal.reconcile = (id, body) => {
    if (id !== me.account.id || asked || !body.items.some((i) => i.id === 'up-maths')) return { create: [], update: [], remove: [] }
    asked = true
    return { create: [], update: [{ id: 'up-maths', name: 'Mathematics Up', color: '#2f5bd7', updatedAt: T + 100 }], remove: [] }
  }
  await me.sync([me.notebook('up-maths', 'Maths Up', null), me.notebook('up-algebra', 'Algebra Up', 'up-maths'), me.notebook('up-art', 'Art Up')])
  const records = await until('the rename in Notes', async () => {
    const r = await me.records()
    return r['notebook:up-maths']?.name === 'Mathematics Up' ? r : null
  })
  assert.equal(records['notebook:up-maths'].parentId, null, 'the record keeps its parentId')
  assert.equal(records['notebook:up-algebra'].parentId, 'up-maths')
  assert.equal(records['notebook:up-algebra'].name, 'Algebra Up')
})

test('deleting a subfolder never deletes a subject', async (t) => {
  const me = await person(t)
  await me.sync([me.notebook('dl-maths', 'Maths Dl'), me.notebook('dl-algebra', 'Algebra Dl', 'dl-maths'), me.note('dl-n1', 'dl-algebra')])
  await until('a round with the folders', () => me.lastRoundWith('dl-algebra'))
  // The subfolder is deleted on a device. Its tombstone goes to Tidal, which has never linked it.
  await me.sync([me.deleted('notebook', 'dl-algebra')])
  const round = await until('a round with the tombstone', () =>
    me.rounds().find((r) => r.body.deleted.includes('dl-algebra') && r.body.items.some((i) => i.id === 'dl-maths')),
  )
  assert.equal(round.body.items.find((i) => i.id === 'dl-maths').topLevel, true)
  assert.ok((await me.records())['notebook:dl-maths'], 'the subject is still there')
  assert.equal((await me.records())['notebook:dl-algebra'], null)
})

test('two devices: folder moves and subtree deletes cross in any order and no note is lost', async (t) => {
  const me = await person(t)
  const at = (n) => T + n
  const pieces = (r) => Object.fromEntries(r.accepted.map((a) => [`${a.kind}:${a.id}`, a.seq]))
  const book = (id, parentId, updatedAt = T) => me.notebook(id, id, parentId, { updatedAt })
  const tomb = (kind, id, base) => ({ ...me.deleted(kind, id), base, updatedAt: at(50) })
  const based = (change, base) => ({ ...change, base })
  const trashedNote = (id, notebookId, base) => based(me.note(id, notebookId, { trashedAt: at(55), updatedAt: at(55) }), base)
  const sync = me.sync
  const notesAlive = (records, ...ids) => {
    for (const id of ids) assert.ok(records[`note:${id}`], `note ${id} still exists`)
  }

  // 1. Offline, A moves folder x (and note m) into p; before that reaches the server, B deleted p.
  let seq = pieces(await sync([book('td-p'), book('td-q'), book('td-x', 'td-q'), me.note('td-n', 'td-x'), me.note('td-m', 'td-q')], 0, 'A'))
  await sync([tomb('notebook', 'td-p', seq['notebook:td-p'])], 0, 'B')
  await sync([based(book('td-x', 'td-p', at(60)), seq['notebook:td-x']), based(me.note('td-m', 'td-p', { updatedAt: at(60) }), seq['note:td-m'])], 0, 'A')
  let records = await me.records()
  assert.equal(records['notebook:td-p'], null)
  assert.equal(records['notebook:td-x'].parentId, 'td-p', 'the move is kept; the folder shows under Unfiled')
  assert.equal(records['note:td-m'].meta.notebookId, 'td-p', 'the note keeps its folder id and shows under Unfiled')
  notesAlive(records, 'td-n', 'td-m')

  // 2. B deletes d and its subfolder x2 (trashing n2) before A's offline move of x2 to e arrives.
  seq = pieces(await sync([book('td-d'), book('td-e'), book('td-x2', 'td-d'), me.note('td-n2', 'td-x2')], 0, 'A'))
  await sync([tomb('notebook', 'td-d', seq['notebook:td-d']), tomb('notebook', 'td-x2', seq['notebook:td-x2']), trashedNote('td-n2', 'td-x2', seq['note:td-n2'])], 0, 'B')
  const late = await sync([based(book('td-x2', 'td-e', at(60)), seq['notebook:td-x2'])], 0, 'A')
  assert.deepEqual(late.accepted, [], "the move on a deleted folder isn't accepted")
  records = await me.records()
  assert.equal(records['notebook:td-x2'], null)
  assert.ok(records['note:td-n2'].meta.trashedAt, 'the note is in the Trash, where it can be restored')

  // 3. A's move of x3 to g lands first; B's stale delete of f and x3 arrives after.
  seq = pieces(await sync([book('td-f'), book('td-g'), book('td-x3', 'td-f'), me.note('td-n3', 'td-x3')], 0, 'A'))
  await sync([based(book('td-x3', 'td-g', at(60)), seq['notebook:td-x3'])], 0, 'A')
  await sync([tomb('notebook', 'td-f', seq['notebook:td-f']), tomb('notebook', 'td-x3', seq['notebook:td-x3']), trashedNote('td-n3', 'td-x3', seq['note:td-n3'])], 0, 'B')
  records = await me.records()
  assert.equal(records['notebook:td-f'], null)
  assert.equal(records['notebook:td-x3']?.parentId, 'td-g', 'the moved folder survives the stale delete')
  notesAlive(records, 'td-n3')

  // Four notes were made; every one is still there, live or in the Trash, and Tidal's rounds in between lost none.
  await sleep(2500)
  records = await me.records()
  const notes = Object.entries(records).filter(([key]) => key.startsWith('note:'))
  const trashed = notes.filter(([, data]) => data?.meta?.trashedAt != null).length
  const live = notes.filter(([, data]) => data && data.meta.trashedAt == null).length
  assert.equal(notes.length, 4)
  assert.equal(live + trashed, 4)
  assert.equal(trashed, 2, 'the two notes B trashed')
})

test('one account failing does not stop the next, on the real server', async (t) => {
  const a = await person(t)
  const b = await person(t)
  a.tidal.reconcile = (id) => {
    if (id === a.account.id) throw new Error('boom')
    return { create: [], update: [], remove: [] }
  }
  await a.sync([a.notebook('fa-one', 'SecretOne')])
  await b.sync([b.notebook('fb-one', 'SecretOne')])
  await until("A's failing round", () => a.rounds().length)
  await until("B's round", () => b.lastRoundWith('fb-one'), 20_000)
  const output = a.notes.output()
  assert.equal(output.split(`for account ${a.account.id}`).length - 1 >= 1, true, 'A is logged by id')
  assert.ok(!output.includes('SecretOne'), 'no folder names in the log')
})

test('each round carries its own grant and only its own folders, on the real server', async (t) => {
  const a = await person(t)
  const b = await person(t)
  await a.sync([a.notebook('ga-1', 'A one'), a.notebook('ga-2', 'A two')])
  await b.sync([b.notebook('gb-1', 'B one')])
  await until("A's round", () => a.lastRoundWith('ga-2'))
  await until("B's round", () => b.lastRoundWith('gb-1'))
  const grants = (x) => a.tidal.grantsOf(x.account.id)
  for (const round of a.rounds()) {
    assert.ok(grants(a).includes(round.headers['x-tidal-grant']))
    assert.ok(round.body.items.every((i) => i.id.startsWith('ga-')))
  }
  for (const round of b.rounds()) {
    assert.ok(grants(b).includes(round.headers['x-tidal-grant']))
    assert.ok(round.body.items.every((i) => i.id.startsWith('gb-')))
  }
})

test('a revoked grant during a round signs the account out', async (t) => {
  const a = await person(t)
  const b = await person(t)
  await a.sync([a.notebook('ra-1', 'One')])
  await b.sync([b.notebook('rb-1', 'One')])
  await until("A's first round", () => a.lastRoundWith('ra-1'))
  assert.equal((await api(a.notes, a.cookie, 'GET', '/me')).json.account.id, a.account.id)
  a.tidal.endGrants(a.account.id, 'revoked')
  await a.sync([a.notebook('ra-2', 'Two')])
  await until('A signed out', async () => (await api(a.notes, a.cookie, 'GET', '/me')).json.account === null)
  assert.equal((await api(a.notes, a.cookie, 'POST', '/sync', { since: 0, device: 'd', changes: [] })).status, 401)
  assert.equal((await api(b.notes, b.cookie, 'GET', '/me')).json.account.id, b.account.id)
  assert.equal((await api(b.notes, b.cookie, 'POST', '/sync', { since: 0, device: 'd', changes: [] })).status, 200)
})

/* ---------- The timer ---------- */

test('the timer acts for the signed-in account', async (t) => {
  const a = await person(t)
  const b = await person(t)
  const timerCalls = (who) => a.tidal.seen.filter((each) => each.path.startsWith('/internal/timer') && each.accountId === who.account.id)
  a.tidal.timer = (accountId, app, sent) => ({ timer: { active: sent !== null }, subjects: [], who: accountId, sent })
  const got = await api(a.notes, a.cookie, 'GET', '/tidal')
  assert.equal(got.status, 200)
  assert.equal(got.json.who, a.account.id)
  const seen = timerCalls(a).at(-1)
  assert.equal(seen.method, 'GET')
  assert.equal(seen.path, '/internal/timer?app=notes')
  assert.ok(a.tidal.grantsOf(a.account.id).includes(seen.headers['x-tidal-grant']))

  const posted = await api(a.notes, a.cookie, 'POST', '/tidal', { action: 'start', notebookId: 'n1' })
  assert.equal(posted.status, 200)
  const post = timerCalls(a).at(-1)
  assert.equal(post.method, 'POST')
  assert.equal(post.path, '/internal/timer')
  assert.deepEqual(post.body, { app: 'notes', action: 'start', itemId: 'n1' })
  assert.ok(a.tidal.grantsOf(a.account.id).includes(post.headers['x-tidal-grant']))

  // The browser cannot pick the app, the account or the grant; detail is cut to 120 characters.
  await api(a.notes, a.cookie, 'POST', '/tidal', { app: 'flashcards', action: 'note', itemId: 'x', accountId: b.account.id, detail: 'd'.repeat(500) }, { 'X-Tidal-Grant': a.tidal.grantsOf(b.account.id)[0] })
  const odd = timerCalls(a).at(-1)
  assert.equal(odd.body.app, 'notes')
  assert.equal(odd.body.detail.length, 120)
  assert.equal(odd.body.itemId, undefined)
  assert.ok(a.tidal.grantsOf(a.account.id).includes(odd.headers['x-tidal-grant']))
  assert.equal(timerCalls(b).length, 0, "B's account was never touched")

  // Signed out: nothing is sent to Tidal.
  const before = a.tidal.seen.length
  assert.equal((await api(a.notes, null, 'GET', '/tidal')).status, 401)
  assert.equal(a.tidal.seen.length, before)
})

test('the timer: a refusal signs the account out, anything else changes nothing', async (t) => {
  const a = await person(t)
  const b = await person(t)
  const me = async (who) => (await api(a.notes, who.cookie, 'GET', '/me')).json.account
  // Down, or answering oddly: a plain error, and the session is as it was.
  a.tidal.fail = 'network'
  const down = await api(a.notes, a.cookie, 'GET', '/tidal')
  assert.equal(down.status, 502)
  assert.equal(down.json.error, 'Tidal can’t be reached right now.')
  a.tidal.fail = 500
  assert.equal((await api(a.notes, a.cookie, 'GET', '/tidal')).status, 500)
  a.tidal.fail = null
  // 403 pending and 401 unknown_grant are not "signed out" to the page either.
  a.tidal.accounts.get(a.account.id).status = 'pending'
  const waiting = await api(a.notes, a.cookie, 'GET', '/tidal')
  assert.equal(waiting.status, 502)
  a.tidal.accounts.get(a.account.id).status = 'approved'
  assert.equal((await me(a))?.id, a.account.id)

  a.tidal.endGrants(a.account.id, 'revoked')
  const refused = await api(a.notes, a.cookie, 'GET', '/tidal')
  assert.equal(refused.status, 401)
  assert.deepEqual(refused.json, { error: 'Sign in first.' })
  assert.equal(await me(a), null, 'every session of the account ends')
  assert.equal((await api(a.notes, a.cookie, 'POST', '/tidal', { action: 'stop' })).status, 401)
  assert.equal((await me(b))?.id, b.account.id)
  assert.equal((await api(a.notes, b.cookie, 'GET', '/tidal')).status, 200)
})
