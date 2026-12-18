// Tidal reading an account's notes (tidal-inbound.mjs): the real Notes server as a child process, against the fake Tidal.
// Run with: npm run test:server
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { startFakeTidal, APP_KEY } from './testing/fake-tidal.mjs'
import { ADMIN_ID, startNotes, signInAs, api } from './testing/rig.mjs'
import { sha } from './store.mjs'
import { tidalInbound, fromThisMachine } from './tidal-inbound.mjs'

const T = 1_700_000_000_000

let tidal
let notes
before(async () => {
  tidal = await startFakeTidal()
  tidal.addAccount({ id: ADMIN_ID, username: 'nathaniel', displayName: 'Nathaniel', role: 'admin' })
  notes = await startNotes({}, { tidal })
})
after(async () => {
  await notes?.stop()
  await tidal?.close()
})

/** A signed-in account that is not the admin. */
async function newAccount() {
  const account = tidal.addAccount()
  return { id: account.id, cookie: await signInAs(notes, tidal, account.id) }
}

const sync = (cookie, changes) => api(notes, cookie, 'POST', '/sync', { device: 'test-device', since: 0, changes })

const folder = (id, name, extra = {}) => ({
  kind: 'notebook',
  id,
  updatedAt: T,
  deleted: false,
  data: { id, name, color: '#2f5bd7', createdAt: T, updatedAt: T, ...extra },
})
const binnedFolder = (id) => ({ kind: 'notebook', id, updatedAt: T, deleted: true, data: null })
const note = (id, notebookId, content, { title = `Title of ${id}`, updatedAt = T, trashedAt = null } = {}) => ({
  kind: 'note',
  id,
  updatedAt,
  deleted: false,
  data: { meta: { id, notebookId, title, text: '', createdAt: T, updatedAt, trashedAt }, content },
})
const doc = (...content) => ({ type: 'doc', content })
const h = (level, t) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text: t }] })
const p = (t, ...marks) => ({ type: 'paragraph', content: [{ type: 'text', text: t, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) }] })

/** One call to an inbound route as Tidal makes it; `headers` go on top (a value of undefined leaves one out). */
async function inbound(route, { account, headers = {}, method = 'GET', base = notes.base } = {}) {
  const all = { Authorization: `Bearer ${APP_KEY}`, ...(account ? { 'X-Tidal-Account': account } : {}), ...headers }
  for (const name of Object.keys(all)) if (all[name] === undefined) delete all[name]
  const res = await fetch(`${base}/internal/tidal${route}`, { method, headers: all })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* not JSON */
  }
  return { status: res.status, json }
}

/* ---------- The guard ---------- */

test('a request through the tunnel is 403 whatever it carries', async () => {
  const res = await inbound('/notes', { account: ADMIN_ID, headers: { 'CF-Connecting-IP': '203.0.113.7' } })
  assert.equal(res.status, 403)
  assert.equal(res.json.error, 'Internal routes are not open from outside.')
  assert.equal((await inbound('/notes/x', { account: ADMIN_ID, headers: { 'CF-Connecting-IP': '203.0.113.7' } })).status, 403)
})

test('a missing or wrong key is 401, compared as a whole key', async () => {
  for (const authorization of [undefined, '', `Bearer ${APP_KEY.slice(0, -1)}`, `Bearer ${APP_KEY}x`, `Basic ${APP_KEY}`, APP_KEY, 'Bearer']) {
    const res = await inbound('/notes', { account: ADMIN_ID, headers: { Authorization: authorization } })
    assert.equal(res.status, 401, String(authorization))
    assert.equal(res.json.error, 'Wrong key.')
  }
})

test('without Notes’ own Tidal key set, the routes are 503', async (t) => {
  const bare = await startNotes({ TIDAL_APP_KEY: undefined })
  t.after(() => bare.stop())
  const res = await inbound('/notes', { account: ADMIN_ID, base: bare.base })
  assert.equal(res.status, 503)
  assert.equal((await inbound('/notes', { account: ADMIN_ID, base: bare.base, headers: { 'CF-Connecting-IP': '1.2.3.4' } })).status, 403)
})

test('the account must be named as a Tidal account id', async () => {
  for (const account of [undefined, '', 'not-a-uuid', ADMIN_ID.toUpperCase(), `../${ADMIN_ID}`]) {
    const res = await inbound('/notes', { headers: { 'X-Tidal-Account': account } })
    assert.equal(res.status, 400, String(account))
  }
})

test('only GET, and only these two routes', async () => {
  assert.equal((await inbound('/notes', { account: ADMIN_ID, method: 'POST' })).status, 405)
  assert.equal((await inbound('/notes/x/y', { account: ADMIN_ID })).status, 404)
  assert.equal((await inbound('/other', { account: ADMIN_ID })).status, 404)
})

/* ---------- The list ---------- */

test('lists live notes with their subject and headings, newest first', async () => {
  const a = await newAccount()
  const sent = await sync(a.cookie, [
    folder('maths', 'Maths'),
    folder('algebra', 'Algebra', { parentId: 'maths' }),
    folder('quadratics', 'Quadratics', { parentId: 'algebra' }),
    folder('art', 'Art'),
    note('n-old', 'maths', doc(h(1, 'Numbers'), p('words'), h(2, 'Primes')), { updatedAt: T + 1 }),
    note('n-sub', 'quadratics', doc(h(2, 'Roots')), { updatedAt: T + 3 }),
    note('n-html', 'art', '<h1>Colour</h1><p>Imported</p>', { updatedAt: T + 2, title: '   ' }),
  ])
  assert.equal(sent.status, 200)

  const res = await inbound('/notes', { account: a.id })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json, {
    notes: [
      { id: 'n-sub', title: 'Title of n-sub', notebookId: 'maths', notebook: 'Maths', updatedAt: T + 3, headings: [{ level: 2, text: 'Roots' }] },
      { id: 'n-html', title: 'Untitled', notebookId: 'art', notebook: 'Art', updatedAt: T + 2, headings: [{ level: 1, text: 'Colour' }] },
      {
        id: 'n-old',
        title: 'Title of n-old',
        notebookId: 'maths',
        notebook: 'Maths',
        updatedAt: T + 1,
        headings: [
          { level: 1, text: 'Numbers' },
          { level: 2, text: 'Primes' },
        ],
      },
    ],
  })
})

test('a note in the Trash, in a folder in the Trash, under one, in Templates or with no folder is left out', async () => {
  const a = await newAccount()
  await sync(a.cookie, [
    folder('maths', 'Maths'),
    folder('templates', ' templates '),
    folder('inside-templates', 'Lecture', { parentId: 'templates' }),
    folder('maths-templates', 'Templates', { parentId: 'maths' }),
    folder('gone', 'Gone'),
    folder('below-gone', 'Below gone', { parentId: 'gone' }),
    folder('orphan', 'Orphan', { parentId: 'nowhere' }),
    folder('loop-a', 'Loop A', { parentId: 'loop-b' }),
    folder('loop-b', 'Loop B', { parentId: 'loop-a' }),
    note('kept', 'maths', doc(p('x'))),
    note('kept-sub-templates', 'maths-templates', doc(p('a subfolder named Templates is an ordinary folder'))),
    note('trashed', 'maths', doc(p('x')), { trashedAt: T + 5 }),
    note('template', 'templates', doc(p('x'))),
    note('template-sub', 'inside-templates', doc(p('x'))),
    note('in-gone', 'gone', doc(p('x'))),
    note('below-gone', 'below-gone', doc(p('x'))),
    note('orphan', 'orphan', doc(p('x'))),
    note('looped', 'loop-a', doc(p('x'))),
    note('no-folder', null, doc(p('x'))),
    note('deleted', 'maths', doc(p('x'))),
  ])
  await sync(a.cookie, [binnedFolder('gone'), { kind: 'note', id: 'deleted', updatedAt: T + 9, deleted: true, data: null }])

  const res = await inbound('/notes', { account: a.id })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json.notes.map((n) => n.id).sort(), ['kept', 'kept-sub-templates'])
  assert.equal(res.json.notes.find((n) => n.id === 'kept-sub-templates').notebookId, 'maths')

  for (const id of ['trashed', 'template', 'template-sub', 'in-gone', 'below-gone', 'orphan', 'looped', 'no-folder', 'deleted', 'never']) {
    const one = await inbound(`/notes/${id}`, { account: a.id })
    assert.equal(one.status, 404, id)
  }
})

test("one account's notes are never in another's answer", async () => {
  const a = await newAccount()
  const b = await newAccount()
  await sync(a.cookie, [folder('maths', 'Maths'), note('only-a', 'maths', doc(p('A wrote this')))])
  assert.deepEqual((await inbound('/notes', { account: b.id })).json, { notes: [] })
  assert.equal((await inbound('/notes/only-a', { account: b.id })).status, 404)
  assert.equal((await inbound('/notes/only-a', { account: a.id })).status, 200)
})

test('an account Notes has never seen has no notes, and no folder is made for it', async () => {
  const stranger = crypto.randomUUID()
  assert.deepEqual(await inbound('/notes', { account: stranger }), { status: 200, json: { notes: [] } })
  assert.equal((await inbound('/notes/anything', { account: stranger })).status, 404)
  assert.equal(fs.existsSync(path.join(notes.dataDir, 'accounts', stranger)), false)
})

/* ---------- One note ---------- */

test('one note comes as blocks, with its subject and pictures as data URLs', async () => {
  const a = await newAccount()
  const bytes = crypto.randomBytes(300)
  const id = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 40)
  const put = await fetch(`${notes.base}/api/asset/${id}`, { method: 'PUT', headers: { Cookie: a.cookie, 'Content-Type': 'image/png' }, body: bytes })
  assert.equal(put.status, 201)
  await sync(a.cookie, [
    folder('bio', 'Biology'),
    folder('cells', 'Cells', { parentId: 'bio' }),
    note(
      'cell note',
      'cells',
      doc(
        h(1, 'The cell'),
        p('The nucleus holds DNA', 'keyFact'),
        { type: 'bulletList', content: [{ type: 'listItem', content: [p('Membrane')] }] },
        { type: 'image', attrs: { src: `asset:${id}`, alt: 'A cell', keyFact: true } },
        { type: 'image', attrs: { src: 'https://example.test/x.png' } },
      ),
      { updatedAt: T + 7 },
    ),
  ])

  const res = await inbound(`/notes/${encodeURIComponent('cell note')}`, { account: a.id })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json, {
    note: {
      id: 'cell note',
      title: 'Title of cell note',
      notebookId: 'bio',
      updatedAt: T + 7,
      blocks: [
        { type: 'heading', level: 1, text: 'The cell' },
        { type: 'para', text: 'The nucleus holds DNA', keyFact: true },
        { type: 'bullet', text: 'Membrane', depth: 0 },
        { type: 'image', src: `data:image/png;base64,${bytes.toString('base64')}`, caption: 'A cell', keyFact: true },
      ],
    },
  })
})

test("the admin's notes are read the same way", async () => {
  const cookie = await signInAs(notes, tidal, ADMIN_ID)
  await sync(cookie, [folder('hist', 'History'), note('admin-note', 'hist', '<h2>Tudors</h2><p>Henry</p>')])
  const res = await inbound('/notes/admin-note', { account: ADMIN_ID })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json.note.blocks, [
    { type: 'heading', level: 2, text: 'Tudors' },
    { type: 'para', text: 'Henry' },
  ])
})

/* ---------- The page's link ---------- */

test("Tidal's blankUrl reaches the page through /api/tidal unchanged", async (t) => {
  const was = tidal.timer
  tidal.timer = () => ({ timer: { active: false }, subjects: [], blankUrl: 'https://blank.example.test' })
  t.after(() => {
    tidal.timer = was
  })
  const a = await newAccount()
  const res = await api(notes, a.cookie, 'GET', '/tidal')
  assert.equal(res.status, 200)
  assert.equal(res.json.blankUrl, 'https://blank.example.test')
})

/* ---------- Fix round ---------- */

test('only a connection from this machine is answered, whatever key it carries', async () => {
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(fromThisMachine({ socket: { remoteAddress: address } }), true, address)
  for (const address of ['10.10.0.112', '::ffff:10.10.0.5', '192.168.1.2', '127.0.0.2', '', undefined]) {
    assert.equal(fromThisMachine({ socket: { remoteAddress: address } }), false, String(address))
  }
  assert.equal(fromThisMachine({}), false)

  const handle = tidalInbound({ appKey: APP_KEY, dataDir: notes.dataDir, accounts: {} })
  const call = async (remoteAddress) => {
    const res = { status: 0, body: '', writeHead(status) { this.status = status }, end(body) { this.body = body } }
    const req = { method: 'GET', headers: { authorization: `Bearer ${APP_KEY}`, 'x-tidal-account': 'not-an-id' }, socket: { remoteAddress } }
    await handle(req, res, '/internal/tidal/notes')
    return res
  }
  const lan = await call('10.10.0.5')
  assert.equal(lan.status, 403)
  assert.equal(JSON.parse(lan.body).error, 'Internal routes are not open from outside.')
  // From this machine it gets past the guard (and is then refused for its bad account header).
  assert.equal((await call('::ffff:127.0.0.1')).status, 400)
})

test('a note longer than 2000 lines is sent up to its first 2000', async () => {
  const a = await newAccount()
  await sync(a.cookie, [folder('eng', 'English'), note('long', 'eng', doc(...Array.from({ length: 2500 }, (_, n) => p(`line ${n}`))))])
  const res = await inbound('/notes/long', { account: a.id })
  assert.equal(res.status, 200)
  assert.equal(res.json.note.blocks.length, 2000)
  assert.equal(res.json.note.blocks.at(-1).text, 'line 1999')
})

test('the list reads a note again only once it has changed', async () => {
  const a = await newAccount()
  await sync(a.cookie, [folder('geo', 'Geography'), note('rivers', 'geo', doc(h(2, 'Rivers')))])
  assert.deepEqual((await inbound('/notes', { account: a.id })).json.notes[0].headings, [{ level: 2, text: 'Rivers' }])

  // The file changed behind the store's back, with the same place in the change log: the copy already read stands.
  const file = path.join(notes.dataDir, 'accounts', a.id, 'records', 'note', `${sha('rivers').slice(0, 40)}.json`)
  const record = JSON.parse(fs.readFileSync(file, 'utf8'))
  record.data.content = doc(h(2, 'Not read'))
  fs.writeFileSync(file, JSON.stringify(record))
  assert.deepEqual((await inbound('/notes', { account: a.id })).json.notes[0].headings, [{ level: 2, text: 'Rivers' }])

  // A real change from a device is read.
  const again = await api(notes, a.cookie, 'POST', '/sync', { device: 'test-device', since: 0, changes: [{ ...note('rivers', 'geo', doc(h(2, 'Rivers and deltas'))), base: record.seq }] })
  assert.equal(again.status, 200)
  assert.deepEqual((await inbound('/notes', { account: a.id })).json.notes[0].headings, [{ level: 2, text: 'Rivers and deltas' }])
})
