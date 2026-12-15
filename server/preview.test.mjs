// Tests of the numbers shown to visitors who are not signed in: how they are counted, that nothing but numbers leaves
// the server, that they are kept for a minute, and that Tidal's answer about Google is passed on.
// Run with: npm run test:server
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.mjs'
import { keyFactsIn, weekStart, previewNumbers } from './preview.mjs'
import { startFakeTidal } from './testing/fake-tidal.mjs'
import { ADMIN_ID, makeOldStore, startNotes, signInAs, api } from './testing/rig.mjs'

const folders = []
const fakes = []
const servers = []

function tempFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-preview-'))
  folders.push(dir)
  return dir
}

after(async () => {
  for (const server of servers) await server.stop()
  for (const fake of fakes) await fake.close()
  for (const dir of folders) fs.rmSync(dir, { recursive: true, force: true })
})

const T = 1_700_000_000_000
const text = (value, marks = [{ type: 'keyFact' }]) => ({ type: 'text', text: value, marks })
const para = (...content) => ({ type: 'paragraph', content })
const doc = (...content) => ({ type: 'doc', content })

/* ---------- Counting key facts ---------- */

test('adjacent marked text is one key fact, a new paragraph starts another', () => {
  assert.equal(keyFactsIn(doc(para(text('one '), text('two', [{ type: 'keyFact' }, { type: 'bold' }])))), 1)
  assert.equal(keyFactsIn(doc(para(text('one')), para(text('two')))), 2)
  // Something unmarked between two marked pieces splits them.
  assert.equal(keyFactsIn(doc(para(text('one'), text(' and ', []), text('two')))), 2)
  // Nested in a list, and a fact of spaces alone is not one.
  const list = { type: 'bulletList', content: [{ type: 'listItem', content: [para(text('deep'))] }] }
  assert.equal(keyFactsIn(doc(list, para(text('   ')))), 1)
})

test('a picture marked as a key fact is one', () => {
  assert.equal(keyFactsIn(doc({ type: 'image', attrs: { keyFact: true } })), 1)
  assert.equal(keyFactsIn(doc({ type: 'image', attrs: { keyFact: null } })), 0)
})

test('a note kept as HTML, or nothing, has none', () => {
  assert.equal(keyFactsIn('<p data-key-fact>x</p>'), 0)
  for (const odd of ['', null, undefined, 5, [], { type: 'doc' }, { type: 'doc', content: 'x' }]) assert.equal(keyFactsIn(odd), 0)
})

/* ---------- Weeks ---------- */

test('a week starts on Monday at midnight, local time', () => {
  const monday = new Date(2026, 11, 14, 0, 0, 0, 0).getTime()
  assert.equal(new Date(monday).getDay(), 1)
  assert.equal(weekStart(monday), monday)
  assert.equal(weekStart(new Date(2026, 11, 16, 12, 30).getTime()), monday)
  assert.equal(weekStart(new Date(2026, 11, 20, 23, 59, 59, 999).getTime()), monday)
  assert.equal(weekStart(monday - 1), new Date(2026, 11, 7, 0, 0, 0, 0).getTime())
})

/* ---------- The admin's numbers ---------- */

const NOW = new Date(2026, 11, 16, 12, 0, 0).getTime()
/** A moment in the week `back` weeks before the one NOW is in. */
function inWeek(back) {
  const d = new Date(weekStart(NOW))
  d.setDate(d.getDate() - 7 * back)
  d.setHours(10)
  return d.getTime()
}

/** The old store of the other tests, with some notes changed: this week's, the Trash, key facts and older edits. */
async function plantedStore() {
  const dir = tempFolder()
  await makeOldStore(dir, { notes: 34, folders: 11, pictures: 204, summaries: 3 })
  const store = await openStore(dir)
  try {
    const changes = []
    for (let n = 1; n <= 34; n++) {
      const id = `note-${n}`
      const meta = { id, notebookId: 'folder-1', title: `SECRET-title-${n}`, text: `SECRET-text-${n} one two three`, createdAt: T, updatedAt: T, trashedAt: null }
      let content = ''
      if (n <= 12) Object.assign(meta, { createdAt: inWeek(0), updatedAt: inWeek(0) })
      if (n >= 13 && n <= 17) meta.trashedAt = inWeek(0)
      if (n >= 18 && n <= 20) meta.updatedAt = inWeek(1)
      if (n >= 21 && n <= 22) meta.updatedAt = inWeek(7)
      if (n === 23) meta.updatedAt = inWeek(8)
      if (n === 1) content = doc(para(text('SECRET a'), text('SECRET b')))
      if (n === 2) content = doc(para(text('SECRET c')), para(text('SECRET d')))
      if (n === 3) content = doc({ type: 'image', attrs: { keyFact: true, src: 'asset:x' } }, para(text('SECRET e')))
      // In the Trash, so its key fact is not counted either.
      if (n === 13) content = doc(para(text('SECRET f')))
      if (n === 30) content = '<p><span data-key-fact>SECRET g</span></p>'
      changes.push({ kind: 'note', id, updatedAt: meta.updatedAt, deleted: false, data: { meta, content } })
    }
    const reply = await store.inTurn(() => store.sync({ device: 'old-device', since: 0, changes }))
    assert.equal(reply.status, 200)
  } finally {
    await store.close()
  }
  return dir
}

test("the admin's numbers", async () => {
  const dir = await plantedStore()
  const store = await openStore(dir)
  try {
    const numbers = await previewNumbers(store, NOW)
    // 34 notes, 5 of them in the Trash.
    assert.equal(numbers.totals.notes, 29)
    assert.equal(numbers.totals.folders, 11)
    assert.equal(numbers.totals.pictures, 204)
    // Four words in each of the 29 notes.
    assert.equal(numbers.totals.words, 29 * 4)
    assert.equal(numbers.totals.keyFacts, 5)
    assert.equal(numbers.thisWeek.written, 12)
    assert.equal(numbers.thisWeek.edited, 12)
    assert.equal(numbers.weeks.length, 8)
    assert.deepEqual(numbers.weeks.map((w) => w.edited), [2, 0, 0, 0, 0, 0, 3, 12])
    const monday = new Date(weekStart(NOW))
    assert.equal(numbers.weeks[7].start, `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`)
    assert.equal(numbers.weeks[0].start, '2026-10-26')
    assert.match(numbers.weeks[3].start, /^\d{4}-\d{2}-\d{2}$/)
  } finally {
    await store.close()
  }
})

test('a deleted note or folder is not counted, and no folder gives zeros', async () => {
  const dir = tempFolder()
  const store = await openStore(dir)
  try {
    const meta = { id: 'n', notebookId: null, title: 'x', text: 'one two', createdAt: NOW, updatedAt: NOW, trashedAt: null }
    await store.inTurn(() =>
      store.sync({
        device: 'd',
        since: 0,
        changes: [
          { kind: 'note', id: 'n', updatedAt: NOW, deleted: false, data: { meta, content: '' } },
          { kind: 'note', id: 'gone', updatedAt: NOW, deleted: true, data: null },
          { kind: 'notebook', id: 'b', updatedAt: NOW, deleted: true, data: null },
        ],
      }),
    )
    const numbers = await previewNumbers(store, NOW)
    assert.deepEqual([numbers.totals.notes, numbers.totals.folders, numbers.totals.words, numbers.totals.pictures], [1, 0, 2, 0])
  } finally {
    await store.close()
  }
  const none = await previewNumbers(null, NOW)
  assert.deepEqual(none.totals, { notes: 0, folders: 0, words: 0, pictures: 0, keyFacts: 0 })
  assert.deepEqual(none.thisWeek, { written: 0, edited: 0 })
  assert.equal(none.weeks.length, 8)
  assert.ok(none.weeks.every((w) => w.edited === 0))
})

/* ---------- What a visitor is sent ---------- */

async function startWith(env = {}, { dir, tidal } = {}) {
  const fake = tidal ?? (await startFakeTidal())
  if (!tidal) {
    fakes.push(fake)
    fake.addAccount({ id: ADMIN_ID, username: 'nathaniel', displayName: 'Nathaniel', role: 'admin' })
  }
  const notes = await startNotes(env, { tidal: fake, dir })
  servers.push(notes)
  return { notes, tidal: fake }
}

/** A root folder with the old store in its `data` folder, ready for startNotes; the server copies it into the admin's account. */
async function rootWithOldStore(options, extra = []) {
  const root = tempFolder()
  const data = path.join(root, 'data')
  fs.mkdirSync(data)
  const made = await makeOldStore(data, options)
  if (extra.length) {
    const store = await openStore(data)
    try {
      await store.inTurn(() => store.sync({ device: 'old-device', since: 0, changes: extra }))
    } finally {
      await store.close()
    }
  }
  return { root, ...made }
}

test('nothing names or contains a note, folder or subject', async () => {
  const now = Date.now()
  // Titles, folder names and text already carry SECRET; these add tags, key facts and a picture reference.
  const meta = { id: 'rich', notebookId: 'folder-1', title: 'SECRET rich title', text: 'SECRET body words', tags: ['SECRET-tag'], createdAt: now, updatedAt: now, trashedAt: null }
  const content = doc(para(text('SECRET key fact')), para(text('SECRET plain', [])), { type: 'image', attrs: { keyFact: true, src: 'asset:SECRET-picture' } })
  const rich = { kind: 'note', id: 'rich', updatedAt: now, deleted: false, data: { meta, content } }
  const { root, noteIds, pictureIds, serverId } = await rootWithOldStore({ notes: 6, folders: 3, pictures: 4, summaries: 2 }, [rich])
  const { notes } = await startWith({}, { dir: root })

  const res = await fetch(`${notes.base}/api/preview`)
  const body = await res.text()
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'public, max-age=60')
  const json = JSON.parse(body)
  assert.deepEqual(Object.keys(json), ['totals', 'thisWeek', 'weeks'])
  assert.deepEqual(Object.keys(json.totals), ['notes', 'folders', 'words', 'pictures', 'keyFacts'])
  assert.deepEqual(Object.keys(json.thisWeek), ['written', 'edited'])
  assert.equal(json.weeks.length, 8)
  for (const week of json.weeks) assert.deepEqual(Object.keys(week), ['start', 'edited'])
  // The numbers are right, so the test is not passing on an empty reply.
  assert.equal(json.totals.notes, 7)
  assert.equal(json.totals.folders, 3)
  assert.equal(json.totals.pictures, 4)
  assert.equal(json.totals.keyFacts, 2)
  assert.equal(json.thisWeek.written, 1)
  // Every value is a number or a date; no word of the fixture, and no id.
  assert.doesNotMatch(body, /SECRET/i)
  for (const id of [...noteIds, ...pictureIds, serverId, 'rich', 'folder-1']) assert.ok(!body.includes(id), `the reply holds ${id}`)
  for (const group of [json.totals, json.thisWeek]) for (const value of Object.values(group)) assert.equal(Number.isInteger(value), true)
  for (const week of json.weeks) assert.match(week.start, /^\d{4}-\d{2}-\d{2}$/)
})

test('a visitor needs no sign-in and a write is not allowed', async () => {
  const { root } = await rootWithOldStore({ notes: 1, folders: 1, pictures: 0, summaries: 0 })
  const { notes } = await startWith({}, { dir: root })
  const post = await fetch(`${notes.base}/api/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(post.status, 405)
  assert.equal(post.headers.get('allow'), 'GET')
})

test('the numbers are cached for a minute', async () => {
  const { root } = await rootWithOldStore({ notes: 3, folders: 1, pictures: 0, summaries: 0 })
  const { notes, tidal } = await startWith({}, { dir: root })
  const first = await api(notes, null, 'GET', '/preview')
  assert.equal(first.json.totals.notes, 3)
  // The admin adds a note; the next visitor, within the minute, still sees the first answer.
  const cookie = await signInAs(notes, tidal, ADMIN_ID)
  const meta = { id: 'later', notebookId: null, title: 'later', text: 'one', createdAt: Date.now(), updatedAt: Date.now(), trashedAt: null }
  const synced = await api(notes, cookie, 'POST', '/sync', { device: 'phone', since: 0, changes: [{ kind: 'note', id: 'later', updatedAt: meta.updatedAt, deleted: false, data: { meta, content: '' } }] })
  assert.equal(synced.status, 200)
  const second = await api(notes, null, 'GET', '/preview')
  assert.equal(second.text, first.text)
})

/* ---------- Whether to offer Google ---------- */

test("auth-options passes on Tidal's answer", async () => {
  const fake = await startFakeTidal()
  fakes.push(fake)
  fake.addAccount({ id: ADMIN_ID, username: 'nathaniel', displayName: 'Nathaniel', role: 'admin' })
  fake.google = true
  const { notes } = await startWith({}, { tidal: fake })
  const yes = await api(notes, null, 'GET', '/auth-options')
  assert.equal(yes.status, 200)
  assert.deepEqual(yes.json, { google: true })
  // Kept: Tidal is asked once for the next callers within the time.
  fake.google = false
  assert.deepEqual((await api(notes, null, 'GET', '/auth-options')).json, { google: true })
  assert.equal(fake.seen.filter((r) => r.path === '/api/auth-options').length, 1)
  assert.equal(fake.seen.find((r) => r.path === '/api/auth-options').headers.authorization, undefined)
})

test("auth-options says no when Tidal can't be reached, and when Google is off", async () => {
  const down = await startFakeTidal()
  fakes.push(down)
  down.addAccount({ id: ADMIN_ID, username: 'nathaniel', displayName: 'Nathaniel', role: 'admin' })
  down.google = true
  const started = await startWith({}, { tidal: down })
  down.fail = 'network'
  const offline = await api(started.notes, null, 'GET', '/auth-options')
  assert.equal(offline.status, 200)
  assert.deepEqual(offline.json, { google: false })
  down.fail = 500
  const off = await startWith({}, { tidal: down })
  assert.deepEqual((await api(off.notes, null, 'GET', '/auth-options')).json, { google: false })
  // No Tidal address at all.
  const none = await startNotes({ TIDAL_URL: '' })
  servers.push(none)
  assert.deepEqual((await api(none, null, 'GET', '/auth-options')).json, { google: false })
})
