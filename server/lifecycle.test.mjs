// What happens to an account after it signs in: its status from Tidal, deleted accounts, summaries for the admin only,
// and closing a store safely. Unit tests of openAccounts and the sweep with the fake Tidal and an injected clock, plus
// a few cases with the real server as a child process.
// Run with: npm run test:server
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startFakeTidal, APP_KEY } from './testing/fake-tidal.mjs'
import { ADMIN_ID, startNotes, signInAs, api } from './testing/rig.mjs'
import { openAccounts } from './accounts.mjs'
import { tidalClient } from './tidal-client.mjs'
import { sweepDeletedAccounts, startDeletedSweep, DELETE_AFTER_MS } from './deleted.mjs'

const DAY = 24 * 60 * 60 * 1000
const MINUTE = 60_000
const T0 = 1_800_000_000_000
const T = 1_700_000_000_000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const tempFolder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'notes-lifecycle-'))

/** A hash of everything under `dir`: every name, size and byte, so any change, addition or removal shows. */
function fingerprint(dir) {
  const hash = crypto.createHash('sha256')
  const walk = (current) => {
    for (const name of fs.readdirSync(current).sort()) {
      const file = path.join(current, name)
      const stat = fs.lstatSync(file)
      hash.update(`${path.relative(dir, file)}\0${stat.isDirectory() ? 'dir' : stat.size}\0`)
      if (stat.isDirectory()) walk(file)
      else hash.update(fs.readFileSync(file))
    }
  }
  walk(dir)
  return hash.digest('hex')
}

/** The fake Tidal, a client for it, a data folder and an `openAccounts` on a clock the test moves. */
async function unit(t, { adminId = ADMIN_ID, wrap = (client) => client } = {}) {
  const tidal = await startFakeTidal()
  t.after(() => tidal.close())
  const dataDir = tempFolder()
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const client = tidalClient({ url: tidal.url, appKey: APP_KEY })
  const clock = { at: T0 }
  const accounts = await openAccounts(dataDir, { adminId, client: wrap(client), now: () => clock.at })
  t.after(() => accounts.closeAll())
  const asked = () => tidal.seen.filter((each) => each.path === '/internal/account').length
  /** Signs `id` in the way the callback does and returns the session token. */
  async function signIn(id) {
    const verifier = crypto.randomBytes(32).toString('base64url')
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    const reply = await client.token(tidal.issueCode(id, challenge), verifier)
    assert.equal(reply.status, 200)
    return accounts.signedIn({ account: reply.body.account, grant: reply.body.grant })
  }
  return { tidal, client, dataDir, clock, accounts, asked, signIn }
}

/* ---------- Status from Tidal ---------- */

test('a check runs at most once a minute', async (t) => {
  const { tidal, clock, accounts, asked, signIn } = await unit(t)
  const user = tidal.addAccount()
  await signIn(user.id)
  const signedAt = clock.at
  await accounts.checkStatus(user.id)
  assert.equal(asked(), 0, 'the sign-in counted as a check')
  clock.at = signedAt + 59_999
  await accounts.checkStatus(user.id)
  assert.equal(asked(), 0)
  clock.at = signedAt + 60_000
  await accounts.checkStatus(user.id)
  assert.equal(asked(), 1)
  clock.at = signedAt + 60_000 + 59_999
  await accounts.checkStatus(user.id)
  assert.equal(asked(), 1, 'a check just made counts for a minute')
  clock.at = signedAt + 120_000
  await accounts.checkStatus(user.id)
  assert.equal(asked(), 2)
})

test('two checks at once make one call, and a failed call also waits a minute', async (t) => {
  const { tidal, clock, accounts, asked, signIn } = await unit(t)
  const user = tidal.addAccount()
  await signIn(user.id)
  clock.at += 2 * MINUTE
  await Promise.all([accounts.checkStatus(user.id), accounts.checkStatus(user.id), accounts.checkStatus(user.id)])
  assert.equal(asked(), 1)

  clock.at += 2 * MINUTE
  tidal.fail = 'network'
  await accounts.checkStatus(user.id)
  await accounts.checkStatus(user.id)
  assert.equal(asked(), 2, 'a network error is not asked again at once')
  clock.at += 30_000
  tidal.fail = null
  await accounts.checkStatus(user.id)
  assert.equal(asked(), 2)
  clock.at += 30_000
  await accounts.checkStatus(user.id)
  assert.equal(asked(), 3)
})

test('a check is skipped for an account that is unknown, has no grant or has ended', async (t) => {
  const { tidal, clock, accounts, asked, signIn } = await unit(t)
  const user = tidal.addAccount()
  await signIn(user.id)
  clock.at += 5 * MINUTE
  await accounts.checkStatus(crypto.randomUUID())
  await accounts.checkStatus('../x')
  await accounts.checkStatus(undefined)
  await accounts.endAccount(user.id, 'revoked')
  await accounts.checkStatus(user.id)
  assert.equal(asked(), 0)
})

test('only revoked, declined and deleted end sessions', async (t) => {
  for (const reason of ['revoked', 'declined', 'deleted']) {
    const { tidal, clock, accounts, signIn } = await unit(t)
    const user = tidal.addAccount()
    const token = await signIn(user.id)
    assert.ok(accounts.session(token), reason)
    const other = tidal.addAccount()
    const otherToken = await signIn(other.id)
    tidal.endGrants(user.id, reason)
    clock.at += 2 * MINUTE
    await accounts.checkStatus(user.id)
    assert.equal(accounts.session(token), null, reason)
    assert.equal(accounts.get(user.id).grant, null, reason)
    assert.equal(accounts.get(user.id).ended.reason, reason)
    assert.ok(accounts.session(otherToken), `${reason}: another account is not touched`)
  }

  // Everything else leaves the session as it was.
  const cases = [
    ['a network error', (tidal) => (tidal.fail = 'network')],
    ['a 500', (tidal) => (tidal.fail = 500)],
    ['a 502', (tidal) => (tidal.fail = 502)],
    ['a 403 with no reason', (tidal) => (tidal.fail = 403)],
    ['a 401', (tidal) => (tidal.fail = 401)],
  ]
  for (const [name, arrange] of cases) {
    const { tidal, clock, accounts, signIn } = await unit(t)
    const user = tidal.addAccount()
    const token = await signIn(user.id)
    arrange(tidal)
    clock.at += 2 * MINUTE
    await accounts.checkStatus(user.id)
    assert.ok(accounts.session(token), name)
    assert.ok(accounts.get(user.id).grant, name)
    assert.equal(accounts.get(user.id).ended, null, name)
  }

  // A grant the fake never made is the real Tidal's 401 unknown_grant.
  {
    const { tidal, clock, accounts } = await unit(t)
    const user = tidal.addAccount()
    const token = await accounts.signedIn({ account: user, grant: crypto.randomBytes(32).toString('base64url') })
    clock.at += 2 * MINUTE
    await accounts.checkStatus(user.id)
    assert.ok(accounts.session(token), 'unknown_grant')
    assert.equal(accounts.get(user.id).ended, null)
  }

  // A waiting account is a 200 and keeps its session.
  {
    const { tidal, clock, accounts, signIn } = await unit(t)
    const user = tidal.addAccount({ status: 'pending' })
    const token = await signIn(user.id)
    clock.at += 2 * MINUTE
    await accounts.checkStatus(user.id)
    assert.ok(accounts.session(token), 'pending')
    assert.equal(accounts.get(user.id).status, 'pending')
  }

  // Replies the fake cannot give: a 403 pending, odd reasons, odd bodies, a client that throws.
  const odd = [
    { status: 403, body: { error: 'grant_ended', reason: 'pending' } },
    { status: 403, body: { error: 'grant_ended', reason: 'expired' } },
    { status: 403, body: { error: 'grant_ended' } },
    { status: 403, body: { error: 'something_else', reason: 'revoked' } },
    { status: 403, body: null },
    { status: 200, body: null },
    { status: 200, body: { account: null } },
    { status: 200, body: { account: { id: 'not-a-uuid', username: 'x', displayName: 'x', status: 'approved', role: 'user' } } },
    { status: 200, body: { account: { id: crypto.randomUUID(), username: 'x', displayName: 'x', status: 'approved', role: 'user' } } },
    { status: 200, body: { account: { id: 'SAME', username: 'x', displayName: 'x', status: 'declined', role: 'user' } } },
    { status: 200, body: { account: { id: 'SAME', username: 'x', displayName: 'x', status: 'banned', role: 'user' } } },
    { status: 204, body: null },
    { status: 429, body: {} },
    new Error('boom'),
  ]
  for (const reply of odd) {
    const dir = tempFolder()
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const id = crypto.randomUUID()
    const client = {
      account: async () => {
        if (reply instanceof Error) throw reply
        const body = reply.body?.account?.id === 'SAME' ? { account: { ...reply.body.account, id } } : reply.body
        return { status: reply.status, body }
      },
    }
    const clock = { at: T0 }
    const accounts = await openAccounts(dir, { adminId: ADMIN_ID, client, now: () => clock.at })
    const token = await accounts.signedIn({ account: { id, username: 'u', displayName: 'U', status: 'approved' }, grant: 'g'.repeat(43) })
    clock.at += 2 * MINUTE
    await accounts.checkStatus(id)
    const label = JSON.stringify(reply instanceof Error ? 'throws' : reply).slice(0, 80)
    assert.ok(accounts.session(token), label)
    assert.equal(accounts.get(id).status, 'approved', label)
    assert.equal(accounts.get(id).username, 'u', label)
    assert.equal(accounts.get(id).ended, null, label)
  }
})

test("Tidal's answer updates the account", async (t) => {
  const { tidal, clock, dataDir, accounts, signIn } = await unit(t)
  const user = tidal.addAccount({ username: 'sam', displayName: 'Sam' })
  const token = await signIn(user.id)
  const grant = accounts.get(user.id).grant
  tidal.accounts.get(user.id).displayName = 'Samantha'
  tidal.accounts.get(user.id).username = 'samantha'
  tidal.accounts.get(user.id).status = 'pending'
  clock.at += 2 * MINUTE
  await accounts.checkStatus(user.id)
  const entry = accounts.get(user.id)
  assert.equal(entry.displayName, 'Samantha')
  assert.equal(entry.username, 'samantha')
  assert.equal(entry.status, 'pending')
  assert.equal(entry.checkedAt, clock.at)
  assert.equal(entry.grant, grant, 'the grant is kept')
  assert.ok(accounts.session(token))
  await accounts.flush()
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts.json'), 'utf8'))
  assert.equal(saved.accounts[user.id].displayName, 'Samantha')
})

test('a reply for a grant the account no longer holds is ignored', async (t) => {
  // A check is in flight; the person signs in again meanwhile (a new grant). The old grant's refusal must not end the new sign-in.
  const slowly = (client) => ({
    account: async (grant) => {
      const reply = await client.account(grant)
      await sleep(150)
      return reply
    },
  })
  const { tidal, clock, accounts, signIn } = await unit(t, { wrap: slowly })
  const user = tidal.addAccount()
  await signIn(user.id)
  tidal.endGrants(user.id, 'revoked')
  clock.at += 2 * MINUTE
  const check = accounts.checkStatus(user.id)
  await sleep(30)
  const token = await signIn(user.id)
  await check
  assert.equal(accounts.get(user.id).ended, null, 'the new sign-in was not ended by the old grant')
  assert.ok(accounts.get(user.id).grant)
  assert.ok(accounts.session(token))
})

/* ---------- Deleted accounts ---------- */

/** An account with some notes in its own folder; returns its id. */
async function accountWithNotes(accounts, id, text = 'hello') {
  const store = await accounts.storeFor(id)
  await store.inTurn(() =>
    store.sync({
      device: 'd',
      since: 0,
      changes: [{ kind: 'note', id: 'n1', updatedAt: T, deleted: false, data: { meta: { id: 'n1', title: text, text }, content: '' } }],
    }),
  )
  return id
}

const folderOf = (dataDir, id) => path.join(dataDir, 'accounts', id)

test('six days after deletion: signed out, notes kept', async (t) => {
  const { tidal, client, dataDir, accounts, signIn } = await unit(t)
  const user = tidal.addAccount()
  const token = await signIn(user.id)
  await accountWithNotes(accounts, user.id)
  tidal.deleted.push({ id: user.id, deletedAt: T0 - 6 * DAY })
  const gone = await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 })
  assert.deepEqual(gone, [])
  assert.equal(accounts.session(token), null)
  assert.equal(accounts.get(user.id).grant, null)
  assert.equal(accounts.get(user.id).ended.reason, 'deleted')
  assert.ok(fs.existsSync(path.join(folderOf(dataDir, user.id), 'records')))
  assert.ok(fs.existsSync(path.join(folderOf(dataDir, user.id), 'index.jsonl')))
  // A second hour of the same list changes nothing.
  const before = fingerprint(dataDir)
  await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 + 3_600_000 })
  assert.equal(fingerprint(dataDir), before)
})

test('seven days after deletion: everything goes', async (t) => {
  const { tidal, client, dataDir, accounts, signIn } = await unit(t)
  const user = tidal.addAccount()
  const token = await signIn(user.id)
  await accountWithNotes(accounts, user.id)
  const other = tidal.addAccount()
  await signIn(other.id)
  await accountWithNotes(accounts, other.id, 'keep me')
  const keep = fingerprint(folderOf(dataDir, other.id))
  assert.equal(DELETE_AFTER_MS, 7 * DAY)
  tidal.deleted.push({ id: user.id, deletedAt: T0 - 7 * DAY })
  const gone = await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 })
  assert.deepEqual(gone, [user.id])
  assert.ok(!fs.existsSync(folderOf(dataDir, user.id)))
  assert.equal(accounts.get(user.id), undefined)
  assert.equal(accounts.session(token), null)
  assert.equal(fingerprint(folderOf(dataDir, other.id)), keep, "another account's folder is untouched")
  await accounts.flush()
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts.json'), 'utf8'))
  assert.equal(saved.accounts[user.id], undefined)
  assert.ok(saved.accounts[other.id])
  // The store opens again from nothing if the id ever came back.
  assert.equal((await accounts.storeFor(user.id)).index.size, 0)
})

test('a millisecond short of seven days keeps the notes; an ISO time counts the same', async (t) => {
  const { tidal, dataDir, accounts, signIn } = await unit(t)
  const a = tidal.addAccount()
  const b = tidal.addAccount()
  for (const user of [a, b]) {
    await signIn(user.id)
    await accountWithNotes(accounts, user.id)
  }
  // The real Tidal sends milliseconds; an ISO string is accepted too, which the fake does not send, so a stub gives the list.
  const listed = [{ id: a.id, deletedAt: T0 - 7 * DAY + 1 }, { id: b.id, deletedAt: new Date(T0 - 7 * DAY).toISOString() }]
  const stub = { deletedAccounts: async () => ({ status: 200, body: { accounts: listed } }) }
  const gone = await sweepDeletedAccounts({ client: stub, accounts, dataDir, adminId: ADMIN_ID, now: T0 })
  assert.deepEqual(gone, [b.id])
  assert.ok(fs.existsSync(folderOf(dataDir, a.id)))
  assert.ok(!fs.existsSync(folderOf(dataDir, b.id)))
})

test("the admin's folder is never deleted", async (t) => {
  const { tidal, client, dataDir, accounts, signIn } = await unit(t)
  tidal.addAccount({ id: ADMIN_ID, username: 'nathaniel', role: 'admin' })
  const token = await signIn(ADMIN_ID)
  await accountWithNotes(accounts, ADMIN_ID, 'the admin')
  await accounts.flush()
  const before = fingerprint(dataDir)
  for (const age of [0, 3 * DAY, 30 * DAY]) {
    tidal.deleted.length = 0
    tidal.deleted.push({ id: ADMIN_ID, deletedAt: T0 - age })
    const gone = await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 })
    assert.deepEqual(gone, [], `${age / DAY} days`)
  }
  await accounts.flush()
  assert.equal(fingerprint(dataDir), before)
  assert.ok(accounts.session(token), 'his session is not ended either')
  assert.equal(accounts.get(ADMIN_ID).ended, null)
  const store = await accounts.storeFor(ADMIN_ID)
  assert.equal((await store.inTurn(async () => store.index.size)), 1, 'his store is still open')
})

test('a non-UUID id in the deleted list touches nothing', async (t) => {
  const { tidal, client, dataDir, accounts, signIn } = await unit(t)
  const user = tidal.addAccount()
  await signIn(user.id)
  await accountWithNotes(accounts, user.id)
  fs.mkdirSync(path.join(dataDir, 'neighbour'))
  fs.writeFileSync(path.join(dataDir, 'neighbour', 'file'), 'precious')
  await accounts.flush()
  const before = fingerprint(dataDir)
  const upper = user.id.toUpperCase()
  const ids = ['..', '../accounts', '', '.', '../neighbour', '../../x', `${user.id}/..`, `${user.id}/../..`, upper, 'a/b', ' ', null, 5, {}, ['x']]
  tidal.deleted.push(...ids.map((id) => ({ id, deletedAt: T0 - 30 * DAY })))
  const gone = await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 })
  assert.deepEqual(gone, [])
  assert.equal(fingerprint(dataDir), before)
  assert.equal(fs.readFileSync(path.join(dataDir, 'neighbour', 'file'), 'utf8'), 'precious')
})

test('an entry with no usable time is skipped', async (t) => {
  const { tidal, client, dataDir, accounts, signIn } = await unit(t)
  const user = tidal.addAccount()
  const token = await signIn(user.id)
  await accountWithNotes(accounts, user.id)
  await accounts.flush()
  const before = fingerprint(dataDir)
  for (const deletedAt of [undefined, null, 'soon', NaN, {}, -1e15, '']) {
    tidal.deleted.length = 0
    tidal.deleted.push({ id: user.id, deletedAt })
    assert.deepEqual(await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 }), [], String(deletedAt))
  }
  assert.equal(fingerprint(dataDir), before)
  assert.ok(accounts.session(token))
})

test('Tidal unreachable: nothing is deleted', async (t) => {
  const { tidal, client, dataDir, accounts, signIn } = await unit(t)
  const user = tidal.addAccount()
  const token = await signIn(user.id)
  await accountWithNotes(accounts, user.id)
  tidal.deleted.push({ id: user.id, deletedAt: T0 - 30 * DAY })
  await accounts.flush()
  const before = fingerprint(dataDir)
  for (const fail of ['network', 500, 502, 401, 403, 404]) {
    tidal.fail = fail
    assert.deepEqual(await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 }), [], String(fail))
  }
  tidal.fail = null
  // Replies that are not the list.
  for (const reply of [{ status: 200, body: null }, { status: 200, body: {} }, { status: 200, body: { accounts: 'all' } }, { status: 500, body: { accounts: [{ id: user.id, deletedAt: 0 }] } }]) {
    const stub = { deletedAccounts: async () => reply }
    assert.deepEqual(await sweepDeletedAccounts({ client: stub, accounts, dataDir, adminId: ADMIN_ID, now: T0 }), [])
  }
  const throwing = { deletedAccounts: async () => { throw new Error('boom') } }
  assert.deepEqual(await sweepDeletedAccounts({ client: throwing, accounts, dataDir, adminId: ADMIN_ID, now: T0 }), [])
  assert.equal(fingerprint(dataDir), before)
  assert.ok(accounts.session(token))
  // And with Tidal back, the same list does delete.
  assert.deepEqual(await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 }), [user.id])
})

test('a folder that cannot be removed stays listed for the next hour', async (t) => {
  // A read-only parent is not enforced for root, so the failure cannot be made.
  if (process.getuid?.() === 0) return t.skip('running as root, which ignores folder modes')
  const { tidal, client, dataDir, accounts, signIn } = await unit(t)
  const a = tidal.addAccount()
  const b = tidal.addAccount()
  for (const user of [a, b]) {
    await signIn(user.id)
    await accountWithNotes(accounts, user.id)
  }
  tidal.deleted.push({ id: a.id, deletedAt: T0 - 8 * DAY }, { id: b.id, deletedAt: T0 - 8 * DAY })
  // A folder that is not removable: its parent is read-only.
  fs.chmodSync(path.join(dataDir, 'accounts'), 0o500)
  try {
    assert.deepEqual(await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 }), [])
  } finally {
    fs.chmodSync(path.join(dataDir, 'accounts'), 0o700)
  }
  assert.ok(accounts.get(a.id), 'still known, so the next hour tries again')
  assert.equal(accounts.get(a.id).ended.reason, 'deleted')
  assert.deepEqual((await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 + 3_600_000 })).sort(), [a.id, b.id].sort())
})

test('an account already removed is listed for 90 days and is neither returned nor logged again', async (t) => {
  const { tidal, client, dataDir, accounts, signIn } = await unit(t)
  const user = tidal.addAccount()
  await signIn(user.id)
  await accountWithNotes(accounts, user.id)
  tidal.deleted.push({ id: user.id, deletedAt: T0 - 8 * DAY })
  const lines = []
  const log = console.log
  console.log = (...args) => lines.push(args.join(' '))
  try {
    assert.deepEqual(await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 }), [user.id])
    assert.equal(lines.filter((line) => line.startsWith('Removed the notes')).length, 1)
    lines.length = 0
    for (let hour = 1; hour <= 5; hour++) {
      assert.deepEqual(await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 + hour * 3_600_000 }), [])
    }
    assert.deepEqual(lines, [], 'nothing logged for an account that is already gone')
  } finally {
    console.log = log
  }
  // A folder left behind with no entry (a sweep cut short) is still removed, once.
  fs.mkdirSync(folderOf(dataDir, user.id), { recursive: true })
  assert.deepEqual(await sweepDeletedAccounts({ client, accounts, dataDir, adminId: ADMIN_ID, now: T0 }), [user.id])
  assert.ok(!fs.existsSync(folderOf(dataDir, user.id)))
})

test("a deleted account's folder is not opened again", async (t) => {
  const { tidal, accounts, dataDir, signIn } = await unit(t)
  const user = tidal.addAccount()
  await signIn(user.id)
  await accountWithNotes(accounts, user.id)
  await accounts.endAccount(user.id, 'deleted')
  await assert.rejects(accounts.storeFor(user.id), (err) => err.status === 401)
  // Also for a request that asks while the old store is being closed.
  const closing = accounts.closeStore(user.id)
  await assert.rejects(accounts.storeFor(user.id), (err) => err.status === 401)
  await closing
  await fsp.rm(folderOf(dataDir, user.id), { recursive: true })
  await assert.rejects(accounts.storeFor(user.id), (err) => err.status === 401)
  assert.ok(!fs.existsSync(folderOf(dataDir, user.id)), 'no folder came back')
  // Other endings keep the folder usable (a revoked account signs in again and its notes are there).
  const other = tidal.addAccount()
  await signIn(other.id)
  await accounts.endAccount(other.id, 'revoked')
  assert.ok(await accounts.storeFor(other.id))
})

test('the sweep starts after 60 seconds, repeats every hour, stops when told, and never keeps the process alive', async (t) => {
  // The timings are options so the test need not wait an hour; the defaults are read from the source's exports.
  let calls = 0
  const client = { deletedAccounts: async () => { calls += 1; return { status: 200, body: { accounts: [] } } } }
  const dir = tempFolder()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const accounts = await openAccounts(dir, { adminId: ADMIN_ID, client })
  const stop = startDeletedSweep({ client, accounts, dataDir: dir, adminId: ADMIN_ID, firstMs: 40, everyMs: 60 })
  assert.equal(calls, 0)
  await sleep(25)
  assert.equal(calls, 0, 'not before the first delay')
  await sleep(300)
  assert.ok(calls >= 3, `ran again and again (${calls})`)
  stop()
  const after = calls
  await sleep(250)
  assert.equal(calls, after, 'stopped')

  // A process with nothing but the sweep exits on its own.
  const here = path.dirname(fileURLToPath(import.meta.url))
  const script = `
    import { startDeletedSweep } from ${JSON.stringify(path.join(here, 'deleted.mjs'))}
    startDeletedSweep({ client: { deletedAccounts: async () => ({ status: 500, body: null }) }, accounts: {}, dataDir: '/nonexistent', adminId: 'x' })
    console.log('started')
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] })
  const code = await Promise.race([new Promise((resolve) => child.on('exit', resolve)), sleep(5000).then(() => 'still running')])
  child.kill('SIGKILL')
  assert.equal(code, 0)
})

/* ---------- closeStore ---------- */

test('closeStore waits for queued turns, and a storeFor meanwhile waits for the close', async (t) => {
  const { accounts } = await unit(t)
  const id = crypto.randomUUID()
  const old = await accounts.storeFor(id)
  let slowDone = false
  const slow = old.inTurn(async () => {
    await sleep(250)
    slowDone = true
  })
  const closing = accounts.closeStore(id)
  const reopened = accounts.storeFor(id)
  let reopenedAt = null
  reopened.then(() => (reopenedAt = slowDone))
  const again = accounts.closeStore(id)
  await slow
  const fresh = await reopened
  await Promise.all([closing, again])
  assert.equal(reopenedAt, true, 'the new store was opened only after the old one had finished its turn and closed')
  assert.notEqual(fresh, old)
  assert.equal(fresh.dir, old.dir)
  assert.equal(await accounts.storeFor(id), fresh, 'and it is kept like any other')
  // Two storeFor calls during one close share one new store.
  const closing2 = accounts.closeStore(id)
  const [x, y] = await Promise.all([accounts.storeFor(id), accounts.storeFor(id)])
  await closing2
  assert.equal(x, y)
  assert.notEqual(x, fresh)
  // The old store's log is closed: a turn on it is refused cleanly, and only that turn.
  await assert.rejects(fresh.inTurn(async () => 'late'), (err) => err.status === 503 && /closed/i.test(err.message))
  assert.equal(await x.inTurn(async () => 'fine'), 'fine')
})

test('a request holding a closed store gets a clean refusal, not a crash', async (t) => {
  const { accounts } = await unit(t)
  const id = crypto.randomUUID()
  const held = await accounts.storeFor(id)
  // A turn queued behind the close would run after the log is shut; it must be refused, not write.
  const slow = held.inTurn(() => sleep(150))
  const closing = accounts.closeStore(id)
  await sleep(20)
  const late = held.inTurn(() => held.sync({ device: 'd', since: 0, changes: [{ kind: 'note', id: 'x', updatedAt: T, deleted: false, data: { meta: { id: 'x' }, content: '' } }] }))
  await slow
  await closing
  await assert.rejects(late, (err) => err.status === 503)
  await assert.rejects(held.inTurn(async () => 1), (err) => err.status === 503)
  // Nothing was written by the refused turns.
  const reopened = await accounts.storeFor(id)
  assert.equal(reopened.index.size, 0)
  assert.equal(reopened.counter, 0)
})

/* ---------- The real server ---------- */

/** Moves every entry's last check back, with the server stopped. */
function ageChecks(dataDir, ms = 2 * MINUTE) {
  const file = path.join(dataDir, 'accounts.json')
  const json = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const entry of Object.values(json.accounts)) entry.checkedAt -= ms
  fs.writeFileSync(file, JSON.stringify(json))
}

/** Stops `notes`, ages the checks and starts it again on the same folder. */
async function restartAged(t, notes, env, tidal, { ageMs } = {}) {
  await notes.stop({ keep: true })
  ageChecks(notes.dataDir, ageMs)
  const next = await startNotes(env, { tidal, dir: notes.dir })
  t.after(() => next.stop())
  return next
}

async function started(t) {
  const tidal = await startFakeTidal()
  t.after(() => tidal.close())
  tidal.addAccount({ id: ADMIN_ID, username: 'nathaniel', displayName: 'Nathaniel', role: 'admin' })
  const notes = await startNotes({}, { tidal })
  t.after(() => notes.stop())
  return { tidal, notes }
}

const accountCalls = (tidal) => tidal.seen.filter((each) => each.path === '/internal/account').length

test("Tidal's answer reaches the server: the account is updated and a waiting account is held", async (t) => {
  const { tidal, notes } = await started(t)
  const user = tidal.addAccount({ username: 'sam', displayName: 'Sam' })
  const cookie = await signInAs(notes, tidal, user.id)
  assert.equal((await api(notes, cookie, 'POST', '/sync', { since: 0, device: 'd', changes: [] })).status, 200)
  tidal.accounts.get(user.id).displayName = 'Samantha'
  tidal.accounts.get(user.id).status = 'pending'
  const next = await restartAged(t, notes, {}, tidal)
  const me = await api(next, cookie, 'GET', '/me')
  assert.equal(me.json.account.status, 'pending')
  assert.equal(me.json.account.displayName, 'Samantha')
  const sync = await api(next, cookie, 'POST', '/sync', { since: 0, device: 'd', changes: [] })
  assert.equal(sync.status, 403)
  assert.equal(accountCalls(tidal), 1)
  // Approved again: the next due check lets it work.
  tidal.accounts.get(user.id).status = 'approved'
  const again = await restartAged(t, next, {}, tidal)
  assert.equal((await api(again, cookie, 'GET', '/me')).json.account.status, 'approved')
  assert.equal((await api(again, cookie, 'POST', '/sync', { since: 0, device: 'd', changes: [] })).status, 200)
})

test('a revoked account is signed out at the next /api/me, and its data routes answer 401', async (t) => {
  const { tidal, notes } = await started(t)
  const user = tidal.addAccount()
  const cookie = await signInAs(notes, tidal, user.id)
  const second = await signInAs(notes, tidal, user.id)
  const admin = await signInAs(notes, tidal, ADMIN_ID)
  tidal.endGrants(user.id, 'revoked')
  // Not due yet: nothing is asked and nothing changes.
  assert.equal((await api(notes, cookie, 'GET', '/me')).json.account.id, user.id)
  assert.equal(accountCalls(tidal), 0)
  const next = await restartAged(t, notes, {}, tidal)
  const me = await api(next, cookie, 'GET', '/me')
  assert.equal(me.status, 200)
  assert.equal(me.json.account, null)
  assert.equal((await api(next, second, 'GET', '/me')).json.account, null, 'every device of the account')
  assert.equal((await api(next, cookie, 'POST', '/sync', { since: 0, device: 'd', changes: [] })).status, 401)
  assert.equal((await api(next, admin, 'GET', '/me')).json.account.id, ADMIN_ID, "another account's session is untouched")
})

test('a data request starts a due check without waiting for it', async (t) => {
  const { tidal, notes } = await started(t)
  const user = tidal.addAccount()
  const cookie = await signInAs(notes, tidal, user.id)
  const next = await restartAged(t, notes, {}, tidal)
  const res = await api(next, cookie, 'GET', '/storage')
  assert.equal(res.status, 200)
  for (let i = 0; i < 50 && accountCalls(tidal) === 0; i++) await sleep(100)
  assert.equal(accountCalls(tidal), 1)
})

test('sessions keep working while Tidal is down', async (t) => {
  const { tidal, notes } = await started(t)
  const user = tidal.addAccount({ displayName: 'Sam' })
  const cookie = await signInAs(notes, tidal, user.id)
  tidal.fail = 'network'
  const next = await restartAged(t, notes, {}, tidal)
  const me = await api(next, cookie, 'GET', '/me')
  assert.equal(me.json.account.id, user.id)
  assert.equal(me.json.account.displayName, 'Sam')
  assert.equal((await api(next, cookie, 'POST', '/sync', { since: 0, device: 'd', changes: [] })).status, 200)
  assert.ok(accountCalls(tidal) >= 1, 'it did ask')
  for (const fail of [500, 502]) {
    tidal.fail = fail
    const again = await restartAged(t, next, {}, tidal)
    assert.equal((await api(again, cookie, 'GET', '/me')).json.account.id, user.id, String(fail))
    assert.equal((await api(again, cookie, 'POST', '/sync', { since: 0, device: 'd', changes: [] })).status, 200, String(fail))
  }
  // The log says so once for the same reason, and never holds the grant.
  const grant = JSON.parse(fs.readFileSync(path.join(next.dataDir, 'accounts.json'), 'utf8')).accounts[user.id].grant
  assert.ok(!next.output().includes(grant))
})

test('/api/me waits at most 5 seconds for a check and then answers from what it has', async (t) => {
  const { tidal, notes } = await started(t)
  const user = tidal.addAccount({ displayName: 'Sam' })
  const cookie = await signInAs(notes, tidal, user.id)
  // A "Tidal" that takes every connection and never answers.
  const hang = http.createServer(() => {})
  await new Promise((resolve) => hang.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    hang.closeAllConnections()
    hang.close()
  })
  await notes.stop({ keep: true })
  ageChecks(notes.dataDir)
  const next = await startNotes({ TIDAL_URL: `http://127.0.0.1:${hang.address().port}` }, { tidal, dir: notes.dir })
  t.after(() => next.stop())
  const began = Date.now()
  const me = await api(next, cookie, 'GET', '/me')
  const took = Date.now() - began
  assert.equal(me.json.account.id, user.id)
  assert.ok(took >= 4_500 && took < 8_000, `waited ${took} ms`)
})

/* ---------- Summaries for the admin only ---------- */

/** A GetFlashed that counts what it is asked. */
async function fakeGetFlashed() {
  const seen = []
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, authorization: req.headers.authorization })
    req.resume()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ text: 'A summary.' }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    seen,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections()
      return new Promise((resolve) => server.close(resolve))
    },
  }
}

test('summaries are for the admin only', async (t) => {
  const gf = await fakeGetFlashed()
  t.after(() => gf.close())
  const tidal = await startFakeTidal()
  t.after(() => tidal.close())
  tidal.addAccount({ id: ADMIN_ID, username: 'nathaniel', role: 'admin' })
  const notes = await startNotes({ FLASHCARDS_URL: gf.url }, { tidal })
  t.after(() => notes.stop())
  const user = tidal.addAccount()
  const other = await signInAs(notes, tidal, user.id)
  const query = '?note=n1&hash=abcd1234&read=0&total=0'
  const refused = { error: 'Summaries are only on the admin account.' }

  const post = await api(notes, other, 'POST', `/summary${query}`, { title: 'Cells', text: 'text', images: [] })
  assert.equal(post.status, 403)
  assert.deepEqual(post.json, refused)
  const get = await api(notes, other, 'GET', '/summary?note=n1')
  assert.equal(get.status, 403)
  assert.deepEqual(get.json, refused)
  // Before the body is read: a body that is not JSON is a 403, not a 415, and a huge stated length is not a 413.
  const odd = await new Promise((resolve, reject) => {
    const req = http.request(
      `${notes.base}/api/summary${query}`,
      { method: 'POST', headers: { Cookie: other, 'Content-Type': 'text/plain', 'Content-Length': String(50 * 1024 * 1024) } },
      (res) => {
        resolve(res.statusCode)
        req.destroy()
      },
    )
    req.on('error', (err) => (err.code === 'ECONNRESET' ? null : reject(err)))
    req.write('x')
  })
  assert.equal(odd, 403)
  assert.equal(gf.seen.length, 0, 'GetFlashed was never asked')

  // The admin's goes through, with the key.
  const admin = await signInAs(notes, tidal, ADMIN_ID)
  const ok = await api(notes, admin, 'POST', `/summary${query}`, { title: 'Cells', text: 'text', images: [] })
  assert.equal(ok.status, 200)
  assert.equal(gf.seen.length, 1)
  assert.equal(gf.seen[0].authorization, `Bearer ${'s'.repeat(40)}`)
  assert.equal(gf.seen[0].url, '/internal/ai/summary')
  assert.ok(fs.existsSync(path.join(notes.dataDir, 'accounts', ADMIN_ID, 'summaries')))
  assert.equal((await api(notes, admin, 'GET', '/summary?note=n1')).status, 200)
  assert.ok(!fs.existsSync(path.join(notes.dataDir, 'accounts', user.id, 'summaries')), 'the other account has no summaries')
})
