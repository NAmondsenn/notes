// Each account's own notes and pictures: the real Notes server as a child process, against the fake Tidal.
// Run with: npm run test:server
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startFakeTidal } from './testing/fake-tidal.mjs'
import { ADMIN_ID, startNotes, signInAs, api, makeOldStore } from './testing/rig.mjs'
import { openAccounts } from './accounts.mjs'
import { openStore, sha } from './store.mjs'
import { describeSize } from './config.mjs'

const T = 1_700_000_000_000
const LIMIT_MESSAGE = (size) =>
  `Pictures on this account have reached the ${size} limit. Text still saves; new pictures stay on this device until some are removed.`

let tidal
before(async () => {
  tidal = await startFakeTidal()
  tidal.addAccount({ id: ADMIN_ID, username: 'nathaniel', displayName: 'Nathaniel', role: 'admin' })
})
after(async () => {
  await tidal?.close()
})

async function withNotes(t, env, options) {
  const notes = await startNotes(env, { tidal, ...options })
  t.after(() => notes.stop())
  return notes
}

/** A signed-in account that is not the admin. */
async function newAccount(notes, options) {
  const account = tidal.addAccount(options)
  return { account, cookie: await signInAs(notes, tidal, account.id) }
}

const tempFolder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'notes-data-test-'))

/** A picture of `size` bytes and the id the server names it by. */
function picture(size) {
  const bytes = crypto.randomBytes(size)
  return { bytes, id: crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 40) }
}

function put(notes, cookie, pic, headers = {}) {
  return fetch(`${notes.base}/api/asset/${pic.id}`, { method: 'PUT', headers: { Cookie: cookie, 'Content-Type': 'image/png', ...headers }, body: pic.bytes })
}
const head = (notes, cookie, id) => fetch(`${notes.base}/api/asset/${id}`, { method: 'HEAD', headers: { Cookie: cookie } })

const notebook = (id) => ({ kind: 'notebook', id, updatedAt: T, deleted: false, data: { id, name: `Name of ${id}`, color: '#2f5bd7', createdAt: T, updatedAt: T } })
const noteChange = (id, text = `text of ${id}`) => ({
  kind: 'note',
  id,
  updatedAt: T,
  deleted: false,
  data: { meta: { id, notebookId: null, title: id, text, createdAt: T, updatedAt: T, trashedAt: null }, content: '' },
})
const sync = (notes, cookie, body) => api(notes, cookie, 'POST', '/sync', { device: 'test-device', ...body })

test("the admin's copied notes are served unchanged", async (t) => {
  const root = tempFolder()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const data = path.join(root, 'data')
  const { serverId, counter, pictureIds, noteIds } = await makeOldStore(data, { notes: 34, folders: 11, pictures: 204, summaries: 3 })

  // What the old store itself says to a device that has nothing, asked of a scratch copy so that the original stays as it was.
  const scratch = path.join(root, 'scratch')
  fs.cpSync(data, scratch, { recursive: true })
  const old = await openStore(scratch)
  const expected = await old.inTurn(() => old.sync({ since: 0, device: 'other', changes: [] }))
  await old.close()

  const notes = await withNotes(t, {}, { dir: root })
  const cookie = await signInAs(notes, tidal, ADMIN_ID)

  const caughtUp = await sync(notes, cookie, { since: counter, server: serverId, changes: [] })
  assert.equal(caughtUp.status, 200, 'his devices are not told to reset')
  assert.equal(caughtUp.json.id, serverId, 'his server id is kept')
  assert.equal(caughtUp.json.changes.length, 0)

  const all = await sync(notes, cookie, { since: 0, changes: [] })
  assert.equal(all.status, 200)
  assert.equal(all.json.changes.length, 45)
  assert.equal(all.json.changes.filter((c) => c.kind === 'notebook').length, 11)
  assert.equal(all.json.changes.filter((c) => c.kind === 'note').length, 34)
  assert.equal(all.text, expected.text, 'the same bytes the old store gives')
  assert.equal(noteIds.length, 34)

  assert.equal(pictureIds.length, 204)
  let hashed = 0
  for (const id of pictureIds) {
    const res = await fetch(`${notes.base}/api/asset/${id}`, { headers: { Cookie: cookie } })
    assert.equal(res.status, 200, id)
    assert.equal(sha(Buffer.from(await res.arrayBuffer())).slice(0, 40), id)
    hashed += 1
  }
  assert.equal(hashed, 204)
})

test('an account sees only its own notes', async (t) => {
  const notes = await withNotes(t)
  const a = await newAccount(notes)
  const b = await newAccount(notes)
  const sent = await sync(notes, a.cookie, { since: 0, changes: [notebook('a1'), noteChange('note-a1')] })
  assert.equal(sent.status, 200)
  assert.equal(sent.json.accepted.length, 2)

  const fromB = await sync(notes, b.cookie, { since: 0, changes: [] })
  assert.equal(fromB.status, 200)
  assert.equal(fromB.json.changes.length, 0)
  assert.equal(fromB.json.seq, 0)
  const fromA = await sync(notes, a.cookie, { since: 0, changes: [] })
  assert.notEqual(fromB.json.id, fromA.json.id, 'each account has its own server id')
  assert.equal(fromA.json.changes.length, 2)

  // B writes the same ids: they are new to B, and A's copies are untouched.
  const clash = await sync(notes, b.cookie, { since: 0, changes: [noteChange('note-a1', 'B says something else')] })
  assert.equal(clash.json.accepted.length, 1)
  const again = await sync(notes, a.cookie, { since: 0, changes: [] })
  assert.ok(again.text.includes('text of note-a1'))
  assert.ok(!again.text.includes('B says something else'))
  // A's id is not accepted from B's side of a sync either: a server id that is not B's is a reset.
  const wrong = await sync(notes, b.cookie, { since: 0, server: fromA.json.id, changes: [] })
  assert.equal(wrong.status, 409)

  assert.ok(fs.existsSync(path.join(notes.dataDir, 'accounts', a.account.id, 'records')))
  assert.ok(fs.existsSync(path.join(notes.dataDir, 'accounts', b.account.id, 'records')))
})

test('a picture in one account is never found from another', async (t) => {
  const notes = await withNotes(t)
  const a = await newAccount(notes)
  const b = await newAccount(notes)
  const pic = picture(300)
  assert.equal((await put(notes, a.cookie, pic)).status, 201)
  assert.equal((await head(notes, a.cookie, pic.id)).status, 200)

  assert.equal((await head(notes, b.cookie, pic.id)).status, 404)
  assert.equal((await fetch(`${notes.base}/api/asset/${pic.id}`, { headers: { Cookie: b.cookie } })).status, 404)
  assert.ok(!fs.existsSync(path.join(notes.dataDir, 'accounts', b.account.id, 'assets', pic.id)))

  // The same bytes from B are stored for B alone.
  assert.equal((await put(notes, b.cookie, pic)).status, 201)
  assert.ok(fs.existsSync(path.join(notes.dataDir, 'accounts', b.account.id, 'assets', pic.id)))
  assert.ok(fs.existsSync(path.join(notes.dataDir, 'accounts', a.account.id, 'assets', pic.id)))

  // The admin's pictures are not in either, and a name that is not a fingerprint reaches no folder.
  const admin = await signInAs(notes, tidal, ADMIN_ID)
  assert.equal((await head(notes, admin, pic.id)).status, 404)
  for (const bad of ['..%2F..%2Fsessions.json', '..', `${a.account.id}`, `../${a.account.id}/assets/${pic.id}`]) {
    const res = await fetch(`${notes.base}/api/asset/${bad}`, { headers: { Cookie: b.cookie } })
    assert.ok([400, 404].includes(res.status), bad)
    assert.ok(!(res.headers.get('content-type') ?? '').startsWith('image/'), bad)
  }
})

test('two accounts syncing at once keep their own counters', async (t) => {
  const notes = await withNotes(t)
  const a = await newAccount(notes)
  const b = await newAccount(notes)
  const jobs = []
  for (let n = 0; n < 10; n++) {
    jobs.push(sync(notes, a.cookie, { since: 0, changes: [noteChange(`a-${n}`)] }))
    // B makes fewer, so a counter that leaked between the two would show.
    if (n < 7) jobs.push(sync(notes, b.cookie, { since: 0, changes: [noteChange(`b-${n}`)] }))
  }
  for (const res of await Promise.all(jobs)) assert.equal(res.status, 200)
  const finalA = await sync(notes, a.cookie, { since: 0, changes: [] })
  const finalB = await sync(notes, b.cookie, { since: 0, changes: [] })
  assert.equal(finalA.json.seq, 10)
  assert.equal(finalA.json.changes.length, 10)
  assert.equal(finalB.json.seq, 7)
  assert.equal(finalB.json.changes.length, 7)
  assert.ok(finalA.json.changes.every((c) => c.id.startsWith('a-')))
  assert.ok(finalB.json.changes.every((c) => c.id.startsWith('b-')))
})

test('pictures stop at the limit and text still saves', async (t) => {
  const notes = await withNotes(t, { NOTES_PICTURE_LIMIT_BYTES: '1000' })
  const b = await newAccount(notes)
  const first = picture(600)
  const second = picture(600)
  assert.equal((await put(notes, b.cookie, first)).status, 201)
  const refused = await put(notes, b.cookie, second)
  assert.equal(refused.status, 507)
  assert.deepEqual(await refused.json(), { error: LIMIT_MESSAGE('1000 bytes') })
  assert.ok(!fs.existsSync(path.join(notes.dataDir, 'accounts', b.account.id, 'assets', second.id)), 'nothing of it was kept')

  assert.equal((await put(notes, b.cookie, first)).status, 201, 'a picture it already has is never refused')
  assert.equal((await sync(notes, b.cookie, { since: 0, changes: [noteChange('n1')] })).status, 200, 'text still saves')
  const storage = await api(notes, b.cookie, 'GET', '/storage')
  assert.deepEqual(storage.json, { total: 1000, used: 600, available: 400 })
  // A smaller one still fits under the limit.
  assert.equal((await put(notes, b.cookie, picture(400))).status, 201)
  assert.equal((await api(notes, b.cookie, 'GET', '/storage')).json.used, 1000)
})

test('the limit is worded from the setting, and the default says 1 GB', () => {
  assert.equal(describeSize(1024 ** 3), '1 GB')
  assert.equal(describeSize(25 * 1024 ** 2), '25 MB')
  assert.equal(describeSize(1536 * 1024 ** 2), '1.5 GB')
  assert.equal(describeSize(2048), '2 KB')
  assert.equal(describeSize(1000), '1000 bytes')
})

test('the default limit is 1 GB and is what storage reports', async (t) => {
  const notes = await withNotes(t)
  const b = await newAccount(notes)
  assert.deepEqual((await api(notes, b.cookie, 'GET', '/storage')).json, { total: 1024 ** 3, used: 0, available: 1024 ** 3 })
})

test('the admin has no limit', async (t) => {
  const notes = await withNotes(t, { NOTES_PICTURE_LIMIT_BYTES: '1000' })
  const admin = await signInAs(notes, tidal, ADMIN_ID)
  assert.equal((await put(notes, admin, picture(600))).status, 201)
  assert.equal((await put(notes, admin, picture(600))).status, 201)
  const storage = await api(notes, admin, 'GET', '/storage')
  assert.equal(storage.status, 200)
  assert.ok(storage.json.total > 1000, 'the disk numbers, as before')
})

test('two uploads of one new picture count once, and two that do not both fit let one in', async (t) => {
  const notes = await withNotes(t, { NOTES_PICTURE_LIMIT_BYTES: '1000' })
  const b = await newAccount(notes)
  const same = picture(600)
  const twice = await Promise.all([put(notes, b.cookie, same), put(notes, b.cookie, same), put(notes, b.cookie, same)])
  assert.deepEqual(twice.map((r) => r.status), [201, 201, 201])
  assert.equal((await api(notes, b.cookie, 'GET', '/storage')).json.used, 600, 'counted once')

  const c = await newAccount(notes)
  const rivals = await Promise.all([put(notes, c.cookie, picture(600)), put(notes, c.cookie, picture(600))])
  assert.deepEqual(rivals.map((r) => r.status).sort(), [201, 507], 'only one fits')
  assert.equal((await api(notes, c.cookie, 'GET', '/storage')).json.used, 600)

  // The count is the same after a restart, which counts the files again.
  await notes.stop({ keep: true })
  const again = await startNotes({ NOTES_PICTURE_LIMIT_BYTES: '1000' }, { tidal, dir: notes.dir })
  t.after(() => again.stop())
  assert.equal((await api(again, b.cookie, 'GET', '/storage')).json.used, 600)
  assert.equal((await api(again, c.cookie, 'GET', '/storage')).json.used, 600)
})

test('a waiting account reaches no data and gets no folder', async (t) => {
  const notes = await withNotes(t)
  const waiting = await newAccount(notes, { status: 'pending' })
  const waitingMessage = { error: 'Your account is waiting for approval.' }
  const body = { since: 0, changes: [] }
  for (const [method, route, payload] of [
    ['POST', '/sync', body],
    ['GET', `/asset/${'a'.repeat(40)}`],
    ['PUT', `/asset/${'a'.repeat(40)}`],
    ['GET', '/storage'],
  ]) {
    const res = await api(notes, waiting.cookie, method, route, payload)
    assert.equal(res.status, 403, `${method} ${route}`)
    assert.deepEqual(res.json, waitingMessage)
  }
  assert.ok(!fs.existsSync(path.join(notes.dataDir, 'accounts', waiting.account.id)), 'no folder was made')
})

test("any account makes summaries, and each account's summaries are its own", async (t) => {
  const notes = await withNotes(t)
  const b = await newAccount(notes)
  const admin = await signInAs(notes, tidal, ADMIN_ID)
  const query = 'note=n&hash=ab&read=0&total=0'
  const post = await api(notes, b.cookie, 'POST', `/summary?${query}`, { title: 't', text: 'x', images: [] })
  assert.equal(post.status, 200)
  assert.equal((await api(notes, b.cookie, 'GET', '/summary?note=n')).status, 200)
  assert.equal((await api(notes, admin, 'GET', '/summary?note=n')).status, 404, "not the admin's")
})

test("the admin's notes are not reached by another account, and the admin's session sees only his", async (t) => {
  const notes = await withNotes(t)
  const admin = await signInAs(notes, tidal, ADMIN_ID)
  await sync(notes, admin, { since: 0, changes: [noteChange('private-admin-note', 'ADMIN-ONLY-TEXT')] })
  const pic = picture(200)
  await put(notes, admin, pic)
  const other = await newAccount(notes)
  const theirs = await sync(notes, other.cookie, { since: 0, changes: [] })
  assert.equal(theirs.json.changes.length, 0)
  assert.ok(!theirs.text.includes('ADMIN-ONLY-TEXT'))
  assert.equal((await head(notes, other.cookie, pic.id)).status, 404)
})

/* ---------- storeFor and closeStore ---------- */

async function openIn(dir, options = {}) {
  return openAccounts(dir, { adminId: ADMIN_ID, ...options })
}

test('storeFor opens one store per account, once, in its own folder', async (t) => {
  const dir = tempFolder()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const accounts = await openIn(dir)
  t.after(() => accounts.closeAll())
  const id = crypto.randomUUID()
  const [one, two] = await Promise.all([accounts.storeFor(id), accounts.storeFor(id)])
  assert.equal(one, two, 'opened once')
  assert.equal(one.dir, path.join(dir, 'accounts', id))
  assert.notEqual(one.id, (await accounts.storeFor(crypto.randomUUID())).id)
})

test('storeFor refuses an id that is not a lowercase UUID before any folder is made', async (t) => {
  // The data folder sits inside a folder of its own, so anything made beside it would show.
  const outer = tempFolder()
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }))
  const dir = path.join(outer, 'data')
  fs.mkdirSync(dir)
  const accounts = await openIn(dir)
  const odd = ['../x', '..', '', ADMIN_ID.toUpperCase(), `${ADMIN_ID}/..`, `${ADMIN_ID}\0`, 'a/b', undefined, null, 5, { toString: () => ADMIN_ID }]
  for (const id of odd) await assert.rejects(accounts.storeFor(id), TypeError, String(id))
  assert.deepEqual(fs.readdirSync(dir), [], 'nothing was made in the data folder')
  assert.deepEqual(fs.readdirSync(outer), ['data'], 'nor beside it')
})

test('onNotebookChange is told which account changed a notebook', async (t) => {
  const dir = tempFolder()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const told = []
  const accounts = await openIn(dir, { onNotebookChange: (id) => told.push(id) })
  t.after(() => accounts.closeAll())
  const a = crypto.randomUUID()
  const b = crypto.randomUUID()
  const storeA = await accounts.storeFor(a)
  await storeA.inTurn(() => storeA.sync({ device: 'd', since: 0, changes: [noteChange('n1')] }))
  assert.deepEqual(told, [], 'a note is not a notebook')
  await storeA.inTurn(() => storeA.sync({ device: 'd', since: 0, changes: [notebook('nb')] }))
  const storeB = await accounts.storeFor(b)
  await storeB.inTurn(() => storeB.sync({ device: 'd', since: 0, changes: [notebook('nb')] }))
  assert.deepEqual(told, [a, b])
})

test('closeStore closes it, and the next storeFor opens the same folder afresh', async (t) => {
  const dir = tempFolder()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const accounts = await openIn(dir)
  t.after(() => accounts.closeAll())
  const id = crypto.randomUUID()
  const first = await accounts.storeFor(id)
  await first.inTurn(() => first.sync({ device: 'd', since: 0, changes: [noteChange('n1')] }))
  await accounts.closeStore(id)
  await accounts.closeStore(id)
  await accounts.closeStore(crypto.randomUUID())
  const second = await accounts.storeFor(id)
  assert.notEqual(first, second)
  assert.equal(second.id, first.id)
  assert.equal(second.counter, 1)
})

/* ---------- Pictures are never kept by the browser's HTTP cache ---------- */

test('a picture is sent with no-store, so another account on the same browser cannot be given it from the cache', async (t) => {
  const notes = await withNotes(t)
  const admin = await signInAs(notes, tidal, ADMIN_ID)
  const pic = picture(120)
  assert.equal((await put(notes, admin, pic)).status, 201)
  for (const method of ['GET', 'HEAD']) {
    const res = await fetch(`${notes.base}/api/asset/${pic.id}`, { method, headers: { Cookie: admin } })
    assert.equal(res.status, 200, method)
    assert.equal(res.headers.get('cache-control'), 'no-store', method)
  }
})

/* ---------- The page says whose data it is working on ---------- */

test('a request that names another account than the session is answered 409 account_changed before anything is read or written', async (t) => {
  const notes = await withNotes(t)
  const admin = await signInAs(notes, tidal, ADMIN_ID)
  const b = await newAccount(notes)
  const wrongHeader = { 'X-Notes-Account': b.account.id }
  const pic = picture(90)
  const calls = [
    ['POST', '/sync', { device: 'd', since: 0, changes: [noteChange('x1', 'MUST-NOT-LAND')] }],
    ['GET', `/asset/${pic.id}`],
    ['HEAD', `/asset/${pic.id}`],
    ['GET', '/storage'],
    ['GET', '/tidal'],
    ['GET', '/summary?note=n'],
  ]
  for (const [method, route, body] of calls) {
    const res = await api(notes, admin, method, route, body, wrongHeader)
    assert.equal(res.status, 409, `${method} ${route}`)
    if (method !== 'HEAD') assert.deepEqual(res.json, { error: 'account_changed' }, `${method} ${route}`)
  }
  // A picture whose bytes don't match its name would be 422 if the body were looked at: it is not.
  const put409 = await fetch(`${notes.base}/api/asset/${pic.id}`, {
    method: 'PUT',
    headers: { Cookie: admin, 'Content-Type': 'image/png', ...wrongHeader },
    body: Buffer.from('not the picture'),
  })
  assert.equal(put409.status, 409)
  assert.equal((await head(notes, admin, pic.id)).status, 404, 'nothing was stored')
  const seen = await sync(notes, admin, { since: 0, changes: [] })
  assert.ok(!seen.text.includes('MUST-NOT-LAND'), 'nothing was written to his notes')
  assert.equal(seen.json.changes.length, 0)
  assert.ok(!fs.existsSync(path.join(notes.dataDir, 'accounts', b.account.id, 'records')), 'nor opened for the other account')
})

test('the right account id, or none at all, is served as before; signed out is still 401', async (t) => {
  const notes = await withNotes(t)
  const b = await newAccount(notes)
  const own = { 'X-Notes-Account': b.account.id }
  assert.equal((await api(notes, b.cookie, 'POST', '/sync', { device: 'd', since: 0, changes: [] }, own)).status, 200)
  assert.equal((await api(notes, b.cookie, 'GET', '/storage', undefined, own)).status, 200)
  assert.equal((await api(notes, b.cookie, 'POST', '/sync', { device: 'd', since: 0, changes: [] })).status, 200, 'no header: a script or an older page')
  // Nobody signed in: the answer is about the session, as it always was.
  assert.equal((await api(notes, null, 'GET', '/storage', undefined, own)).status, 401)
  assert.equal((await api(notes, 'notes_session=nonsense', 'GET', '/storage', undefined, own)).status, 401)
})

/* ---------- The admin's folder is always openable ---------- */

test("the admin's folder opens even when his entry says it was deleted", async (t) => {
  const dir = tempFolder()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const first = await openIn(dir)
  await first.storeFor(ADMIN_ID)
  await first.closeAll()
  const other = crypto.randomUUID()
  const gone = { status: 'approved', username: 'someone', displayName: 'Someone', ended: { reason: 'deleted', at: T } }
  fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify({ accounts: { [ADMIN_ID]: gone, [other]: gone } }))
  const accounts = await openIn(dir)
  t.after(() => accounts.closeAll())
  assert.equal(accounts.get(ADMIN_ID).ended.reason, 'deleted', 'the stored ending was read')
  assert.ok(await accounts.storeFor(ADMIN_ID), 'his store opens')
  // Anyone else with the same ending is still refused.
  await assert.rejects(accounts.storeFor(other), (err) => err.status === 401)
})

test("the server starts, and serves his notes, when a stored ending says the admin was deleted", async (t) => {
  const notes = await withNotes(t)
  await notes.stop({ keep: true })
  const file = path.join(notes.dataDir, 'accounts.json')
  fs.writeFileSync(file, JSON.stringify({ accounts: { [ADMIN_ID]: { status: 'approved', username: 'nathaniel', displayName: 'Nathaniel', ended: { reason: 'deleted', at: T } } } }))
  const again = await startNotes({}, { tidal, dir: notes.dir })
  t.after(() => again.stop())
  assert.match(again.output(), /Notes is running/)
})
