// Starts the real Notes server (and the real Tidal server, from ~/work/tidal) as child processes on
// free ports with temporary data, and checks how folders reach Tidal and how Tidal changes come back.
// Run with: npm run test:server
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const NOTES_SERVER = path.join(HERE, 'server.mjs')
const TIDAL_SERVER = process.env.TIDAL_SERVER ?? path.resolve(HERE, '../../tidal/server/server.mjs')
const PASSWORD = 'test-password-1'
const SYNC_KEY = 'k'.repeat(40)
const DEVICE = 'test-device'
const T = 1_700_000_000_000

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function until(what, fn, timeout = 25_000) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await sleep(200)
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

/** Runs a server script until `ready` shows in its output. */
async function launch(script, env, ready) {
  const child = spawn(process.execPath, [script], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stderr.on('data', (d) => (output += d))
  await new Promise((resolve, reject) => {
    child.on('exit', (code) => reject(new Error(`${path.basename(script)} exited early (${code}): ${output}`)))
    child.stdout.on('data', (d) => {
      output += d
      if (output.includes(ready)) resolve()
    })
  })
  return child
}

const stopChild = (child) =>
  new Promise((resolve) => {
    child.on('exit', resolve)
    child.kill('SIGTERM')
  })

/** Sits between Notes and Tidal and writes down each subject round, so a test can wait for one. */
async function startRecorder(target) {
  const rounds = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks)
    const upstream = await fetch(target + req.url, { method: req.method, headers: req.headers, body: req.method === 'GET' ? undefined : body })
    const reply = Buffer.from(await upstream.arrayBuffer())
    if (req.url === '/internal/reconcile/notes') {
      rounds.push({ sent: JSON.parse(body.toString()), reply: JSON.parse(reply.toString()) })
    }
    res.writeHead(upstream.status, { 'Content-Type': 'application/json' })
    res.end(reply)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${server.address().port}`, rounds, close: () => new Promise((r) => server.close(r)) }
}

/** One Tidal, one Notes, and the calls a test needs, all on temporary data. */
async function startRig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-server-test-'))
  const tidalPort = await freePort()
  const tidal = await launch(
    TIDAL_SERVER,
    { TIDAL_DATA: path.join(dir, 'tidal'), TIDAL_PASSWORD: PASSWORD, TIDAL_SYNC_KEY: SYNC_KEY, PORT: String(tidalPort), HOST: '127.0.0.1' },
    'Tidal is running',
  )
  const tidalBase = `http://127.0.0.1:${tidalPort}`
  const recorder = await startRecorder(tidalBase)
  fs.mkdirSync(path.join(dir, 'dist'))
  const notesPort = await freePort()
  const notes = await launch(
    NOTES_SERVER,
    {
      NOTES_PASSWORD: PASSWORD,
      NOTES_DATA: path.join(dir, 'notes'),
      NOTES_DIST: path.join(dir, 'dist'),
      TIDAL_URL: recorder.url,
      TIDAL_SYNC_KEY: SYNC_KEY,
      PORT: String(notesPort),
      HOST: '127.0.0.1',
    },
    'Notes is running',
  )
  const notesBase = `http://127.0.0.1:${notesPort}`

  const login = async (base, password = PASSWORD) =>
    fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) })
  const token = (await (await login(notesBase)).json()).token
  const tidalCookie = (await login(tidalBase)).headers.get('set-cookie').split(';')[0]

  async function tidalApi(method, route, body) {
    const res = await fetch(`${tidalBase}/api${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: tidalCookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return res.json()
  }
  const subjects = async () => (await tidalApi('GET', '/state')).subjects.filter((s) => !s.deletedAt)

  async function sync(changes = [], since = 0) {
    const res = await fetch(`${notesBase}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ since, device: DEVICE, changes }),
    })
    assert.equal(res.status, 200)
    return res.json()
  }
  const change = (kind, id, data) => ({ kind, id, updatedAt: data?.updatedAt ?? T, deleted: data == null, data })

  /** Every record the server holds, newest version of each: { 'notebook:id': data | null }. */
  async function records() {
    const out = {}
    for (const c of (await sync()).changes) out[`${c.kind}:${c.id}`] = c.deleted ? null : c.data
    return out
  }

  return {
    sync,
    records,
    subjects,
    tidalApi,
    rounds: recorder.rounds,
    notebook: (id, name, parentId, extra = {}) =>
      change('notebook', id, { id, name, color: '#2f5bd7', createdAt: T, updatedAt: T, ...(parentId === undefined ? {} : { parentId }), ...extra }),
    note: (id, notebookId, extra = {}) =>
      change('note', id, { meta: { id, notebookId, title: id, text: '', createdAt: T, updatedAt: T, trashedAt: null, ...extra }, content: '' }),
    deleted: (kind, id) => change(kind, id, null),
    /** Sending a notebook again, unchanged, makes the server ask Tidal soon instead of in 15 seconds. */
    nudge: (nb) => sync([nb]),
    async stop() {
      await stopChild(notes)
      await recorder.close()
      await stopChild(tidal)
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

let rig
before(async () => {
  rig = await startRig()
})
after(async () => {
  await rig.stop()
})

// Notebooks used by every test below; each test uses its own ids so they can share the servers.
const lastRoundWith = (id) => [...rig.rounds].reverse().find((r) => r.sent.items.some((i) => i.id === id))
const live = async () => (await rig.subjects()).map((s) => s.name).sort()

test('subfolder never becomes a subject', async () => {
  const maths = rig.notebook('sf-maths', 'Maths Sf')
  const algebra = rig.notebook('sf-algebra', 'Algebra Sf', 'sf-maths')
  const linear = rig.notebook('sf-linear', 'Linear Sf', 'sf-algebra')
  const orphan = rig.notebook('sf-orphan', 'Orphan Sf', 'sf-gone')
  // Templates is skipped only at the top level: inside a subject it is an ordinary folder.
  const templates = rig.notebook('sf-templates', 'Templates')
  const innerTemplates = rig.notebook('sf-inner', 'Templates', 'sf-maths')
  await rig.sync([maths, algebra, linear, orphan, templates, innerTemplates])

  const round = await until('a round carrying the folders', () => {
    const r = lastRoundWith('sf-linear')
    return r && r.sent.items.some((i) => i.id === 'sf-inner') ? r : null
  })
  const flag = (id) => round.sent.items.find((i) => i.id === id)?.topLevel
  assert.equal(flag('sf-maths'), true)
  assert.equal(flag('sf-algebra'), false)
  assert.equal(flag('sf-linear'), false)
  assert.equal(flag('sf-orphan'), false, 'a subfolder with a missing parent is still not a subject')
  assert.equal(flag('sf-inner'), false)
  assert.equal(flag('sf-templates'), undefined, 'the top-level Templates notebook is not sent')

  await until('Maths Sf as a subject', async () => (await live()).includes('Maths Sf'))
  const names = await live()
  for (const n of ['Algebra Sf', 'Linear Sf', 'Orphan Sf', 'Templates']) assert.ok(!names.includes(n), `${n} is not a subject`)
})

test('removing a subject trashes notes in its subfolders', async () => {
  const batch = [
    rig.notebook('rm-maths', 'Maths Rm'),
    rig.notebook('rm-algebra', 'Algebra Rm', 'rm-maths'),
    rig.notebook('rm-linear', 'Linear Rm', 'rm-algebra'),
    rig.notebook('rm-art', 'Art Rm'),
    // Junk that loops must not hang the walk, and is not touched.
    rig.notebook('rm-loop-a', 'Loop A', 'rm-loop-b'),
    rig.notebook('rm-loop-b', 'Loop B', 'rm-loop-a'),
    rig.note('rm-n1', 'rm-maths'),
    rig.note('rm-n2', 'rm-algebra'),
    rig.note('rm-n3', 'rm-linear'),
    rig.note('rm-n4', 'rm-art'),
    rig.note('rm-n5', 'rm-algebra', { trashedAt: T + 7, updatedAt: T + 7 }),
    rig.note('rm-n6', 'rm-loop-a'),
  ]
  await rig.sync(batch)
  const subject = await until('Maths Rm as a subject', async () => (await rig.subjects()).find((s) => s.name === 'Maths Rm'))
  await rig.tidalApi('DELETE', `/subjects/${subject.id}`)
  await rig.nudge(batch[3])

  await until('Maths Rm removed from Notes', async () => (await rig.records())['notebook:rm-maths'] === null)
  const records = await rig.records()
  assert.equal(records['notebook:rm-algebra'], null, 'subfolder tombstoned')
  assert.equal(records['notebook:rm-linear'], null, 'nested subfolder tombstoned')
  assert.ok(records['notebook:rm-art'], 'another subject is untouched')
  assert.ok(records['notebook:rm-loop-a'] && records['notebook:rm-loop-b'], 'unrelated folders are untouched')
  const trashed = (id) => records[`note:${id}`].meta.trashedAt
  for (const id of ['rm-n1', 'rm-n2', 'rm-n3']) assert.ok(trashed(id) > T + 7, `${id} is in the Trash`)
  assert.equal(trashed('rm-n4'), null)
  assert.equal(trashed('rm-n5'), T + 7, 'a note already in the Trash is left as it was')
  assert.equal(trashed('rm-n6'), null)
  assert.ok(!(await live()).includes('Maths Rm'))
})

test('an update keeps parentId', async () => {
  // Tidal renames a subject: the notebook record is rewritten, and nothing else about it or its subfolders changes.
  const batch = [
    rig.notebook('up-maths', 'Maths Up', null),
    rig.notebook('up-algebra', 'Algebra Up', 'up-maths'),
    rig.notebook('up-art', 'Art Up'),
  ]
  await rig.sync(batch)
  const subject = await until('Maths Up as a subject', async () => (await rig.subjects()).find((s) => s.name === 'Maths Up'))
  await rig.tidalApi('PATCH', `/subjects/${subject.id}`, { name: 'Mathematics Up' })
  await rig.nudge(batch[2])

  const records = await until('the rename in Notes', async () => {
    const r = await rig.records()
    return r['notebook:up-maths']?.name === 'Mathematics Up' ? r : null
  })
  assert.equal(records['notebook:up-maths'].parentId, null, 'the record keeps its parentId')
  assert.equal(records['notebook:up-algebra'].parentId, 'up-maths')
  assert.equal(records['notebook:up-algebra'].name, 'Algebra Up')
})

test('deleting a subfolder never deletes a subject', async () => {
  const maths = rig.notebook('dl-maths', 'Maths Dl')
  const algebra = rig.notebook('dl-algebra', 'Algebra Dl', 'dl-maths')
  await rig.sync([maths, algebra, rig.note('dl-n1', 'dl-algebra')])
  await until('Maths Dl as a subject', async () => (await live()).includes('Maths Dl'))

  // The subfolder is deleted on a device. Its tombstone goes to Tidal, which has never linked it.
  await rig.sync([rig.deleted('notebook', 'dl-algebra')])
  const round = await until('a round with the tombstone', () =>
    rig.rounds.find((r) => r.sent.deleted.includes('dl-algebra') && r.sent.items.some((i) => i.id === 'dl-maths')),
  )
  assert.deepEqual(round.reply.actions.remove, [], 'Tidal asks for nothing to be removed')
  assert.ok((await live()).includes('Maths Dl'), 'the subject is still there')
  assert.ok((await rig.records())['notebook:dl-maths'], 'and so is its folder')
})
