// Starts the real Notes server as a child process on a free port with temporary data, against the fake Tidal, signed in
// as the admin, and checks the summary and picture routes. (The folder tests that used the real Tidal come back on the
// fake in the task that puts the Tidal rounds back.)
// Run with: npm run test:server
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeTidal } from './testing/fake-tidal.mjs'
import { ADMIN_ID, startNotes as startNotesRig, signInAs } from './testing/rig.mjs'

const SUMMARY_KEY = 's'.repeat(40)
const DEVICE = 'test-device'
const T = 1_700_000_000_000

let tidal
before(async () => {
  tidal = await startFakeTidal()
  tidal.addAccount({ id: ADMIN_ID, username: 'nathaniel', displayName: 'Nathaniel', role: 'admin' })
})
after(async () => {
  await tidal?.close()
})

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

test('the settings at the top of the server say where summaries are kept', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('./server.mjs', import.meta.url)), 'utf8')
  assert.match(source, /each summary is kept as a file in NOTES_DATA\/summaries/)
})

/* ---------- Summaries (POST /api/summary, forwarded to GetFlashed) ---------- */

/** A stand-in for GetFlashed's /internal/ai/summary. `handler(req, res, body)` decides each reply. */
async function startFakeGetFlashed(handler) {
  const seen = []
  const open = new Set()
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks)
    const entry = { method: req.method, url: req.url, headers: req.headers, body, aborted: false }
    seen.push(entry)
    open.add(res)
    res.on('close', () => {
      open.delete(res)
      if (!res.writableFinished) entry.aborted = true
    })
    handler(req, res, body, entry)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    seen,
    close: () => {
      for (const res of open) res.destroy()
      return new Promise((r) => server.close(r))
    },
  }
}

const answer = (status, body) => (req, res) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

/** A valid query for POST /api/summary: the note, the hash of its text, and the pictures read and in the note. */
const QUERY = 'note=n1&hash=abcd1234&read=0&total=0'

/** A lone Notes server for the summary route, signed in as the admin. `env` can set or remove FLASHCARDS_URL and the rest. */
async function startNotes(env = {}) {
  const server = await startNotesRig(env, { tidal })
  let cookie
  try {
    cookie = await signInAs(server, tidal, ADMIN_ID)
  } catch (err) {
    await server.stop()
    throw err
  }
  const { base } = server
  const child = { pid: server.pid }
  const output = server.output

  /** Posts with node:http so a big body is sent as one Buffer; returns { status, json } or { error }. */
  function post(body, { signedIn = true, type = 'application/json', query = QUERY } = {}) {
    return new Promise((resolve) => {
      const req = http.request(
        `${base}/api/summary?${query}`,
        { method: 'POST', headers: { 'Content-Type': type, 'Content-Length': body.length, ...(signedIn ? { Cookie: cookie } : {}) } },
        async (res) => {
          const chunks = []
          for await (const c of res) chunks.push(c)
          const text = Buffer.concat(chunks).toString()
          let json = null
          try {
            json = JSON.parse(text)
          } catch {}
          resolve({ status: res.statusCode, json, text })
        },
      )
      req.on('error', (error) => resolve({ error }))
      req.end(body)
    })
  }

  /** GET /api/summary?note=...; returns { status, json }. */
  async function get(note, { signedIn = true } = {}) {
    const res = await fetch(`${base}/api/summary?note=${encodeURIComponent(note)}`, { headers: signedIn ? { Cookie: cookie } : {} })
    return { status: res.status, json: await res.json().catch(() => null) }
  }

  /** POST /api/sync with these changes, as one device. */
  async function sync(changes) {
    const res = await fetch(`${base}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ since: 0, device: DEVICE, changes }),
    })
    return { status: res.status, json: await res.json() }
  }

  const rss = () => {
    const status = fs.readFileSync(`/proc/${child.pid}/status`, 'utf8')
    const kb = (name) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(status)[1])
    return { now: kb('VmRSS') * 1024, peak: kb('VmHWM') * 1024 }
  }

  return {
    base,
    cookie,
    post,
    get,
    sync,
    summaries: path.join(server.dataDir, 'accounts', ADMIN_ID, 'summaries'),
    rss,
    pid: child.pid,
    output,
    stop: () => server.stop(),
  }
}

const MB = 1024 * 1024
const summaryBody = (extra = {}) => Buffer.from(JSON.stringify({ title: 'Cells', text: 'Mitochondria make ATP.', images: [], ...extra }))
/** A body of about `size` bytes: `count` pictures of base64 text, which the server never decodes. */
const bigSummaryBody = (size, count = 64) => {
  const each = Math.floor((size - 1000) / count)
  const images = Array.from({ length: count }, () => ({ mime: 'image/png', base64: 'A'.repeat(each) }))
  return Buffer.from(JSON.stringify({ title: 'Long PDF', text: 'x', images }))
}

test('summary: signed out gets 401 and the upstream is never called', async () => {
  const gf = await startFakeGetFlashed(answer(200, { text: 'x' }))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const res = await notes.post(summaryBody(), { signedIn: false })
    assert.equal(res.status, 401)
    assert.equal(gf.seen.length, 0)
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: not set up gets 404, with no FLASHCARDS_URL or with no SUMMARY_KEY', async () => {
  for (const env of [{ FLASHCARDS_URL: '' }, { FLASHCARDS_URL: 'http://127.0.0.1:9', SUMMARY_KEY: '' }]) {
    const notes = await startNotes(env)
    try {
      const res = await notes.post(summaryBody())
      assert.equal(res.status, 404)
      assert.equal(res.json.error, "Summaries aren't set up on this server.")
      assert.equal((await notes.post(summaryBody(), { signedIn: false })).status, 401, 'signed-in check still comes first')
    } finally {
      await notes.stop()
    }
  }
})

test('summary: the same bytes go upstream with the key, and errors come back unchanged', async () => {
  const gf = await startFakeGetFlashed((req, res, body) => {
    const sent = JSON.parse(body)
    if (sent.title === 'bad') return answer(400, { error: 'Nothing to summarise.' })(req, res)
    if (sent.title === 'busy') return answer(429, { error: 'Another summary is in progress.' })(req, res)
    if (sent.title === 'big') return answer(413, { error: 'Too big.' })(req, res)
    answer(200, { text: 'A short summary.' })(req, res)
  })
  const notes = await startNotes({ FLASHCARDS_URL: `${gf.url}/` })
  try {
    const body = summaryBody({ images: [{ mime: 'image/png', base64: 'AAAA' }] })
    const ok = await notes.post(body)
    assert.equal(ok.status, 200)
    assert.equal(ok.json.text, 'A short summary.')
    const call = gf.seen[0]
    assert.equal(call.method, 'POST')
    assert.equal(call.url, '/internal/ai/summary')
    assert.equal(call.headers.authorization, `Bearer ${SUMMARY_KEY}`)
    assert.match(call.headers['content-type'], /^application\/json/)
    assert.ok(call.body.equals(body), 'the body is forwarded byte for byte')

    for (const [title, status, error] of [['bad', 400, 'Nothing to summarise.'], ['busy', 429, 'Another summary is in progress.'], ['big', 413, 'Too big.']]) {
      const res = await notes.post(summaryBody({ title }))
      assert.deepEqual([res.status, res.json], [status, { error }])
    }
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: a body that is not JSON is refused before it is read', async () => {
  const gf = await startFakeGetFlashed(answer(200, { text: 'x' }))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const res = await notes.post(Buffer.from('plain text'), { type: 'text/plain' })
    assert.equal(res.status, 415)
    assert.equal(gf.seen.length, 0)
    assert.equal((await notes.post(summaryBody())).status, 200, 'the slot is free again')
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: over 10 MB gets 413 and the slot is freed', async () => {
  const gf = await startFakeGetFlashed(answer(200, { text: 'x' }))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    // A real fetch with a stated length: the answer is a readable 413 with a message.
    const res = await fetch(`${notes.base}/api/summary?${QUERY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: notes.cookie },
      body: bigSummaryBody(10 * MB + 1024),
    })
    assert.equal(res.status, 413)
    assert.equal((await res.json()).error, 'That note is too big to summarise.')
    assert.equal(gf.seen.length, 0, 'nothing reached GetFlashed')
    const next = await notes.post(summaryBody())
    assert.equal(next.status, 200, 'the next summary is not stuck on the one-at-a-time flag')

    // A body sent in chunks has no length to check, so it is cut off at the limit: a dropped
    // connection rather than a 413. The slot is still freed.
    const big = bigSummaryBody(10 * MB + 1024)
    const chunked = new ReadableStream({
      start(c) {
        for (let at = 0; at < big.length; at += 256 * 1024) c.enqueue(big.subarray(at, at + 256 * 1024))
        c.close()
      },
    })
    await assert.rejects(
      fetch(`${notes.base}/api/summary?${QUERY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: notes.cookie },
        body: chunked,
        duplex: 'half',
      }),
    )
    assert.equal(gf.seen.length, 1, 'only the small request that followed reached GetFlashed')
    assert.equal((await notes.post(summaryBody())).status, 200, 'the slot is free after the cut-off')
    assert.ok(!/aborted/.test(notes.output()), 'no stack trace is logged for it')
    // Just under the limit still goes through.
    assert.equal((await notes.post(bigSummaryBody(10 * MB - 4096))).status, 200)
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: a second request gets 429 while one is running, and the next works after', async () => {
  const held = []
  const gf = await startFakeGetFlashed((req, res) => held.push(res))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const first = notes.post(summaryBody())
    await until('the first call upstream', () => gf.seen.length === 1, 5000)
    const second = await notes.post(summaryBody())
    assert.equal(second.status, 429)
    assert.match(second.json.error, /already|in progress|one at a time/i)
    assert.equal(gf.seen.length, 1)
    held[0].writeHead(200, { 'Content-Type': 'application/json' })
    held[0].end(JSON.stringify({ text: 'done' }))
    assert.equal((await first).status, 200)
    const third = notes.post(summaryBody())
    await until('the third call upstream', () => gf.seen.length === 2, 5000)
    held[1].writeHead(200, { 'Content-Type': 'application/json' })
    held[1].end(JSON.stringify({ text: 'done' }))
    assert.equal((await third).status, 200)
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test("summary: GetFlashed down gets 502 with a clear message, and the slot is freed", async () => {
  const dead = await freePort()
  const notes = await startNotes({ FLASHCARDS_URL: `http://127.0.0.1:${dead}` })
  try {
    for (let i = 0; i < 2; i++) {
      const res = await notes.post(summaryBody())
      assert.equal(res.status, 502)
      assert.equal(res.json.error, "GetFlashed can't be reached right now.")
    }
  } finally {
    await notes.stop()
  }
})

test('summary: an upstream that sends something other than JSON gets 502', async () => {
  const gf = await startFakeGetFlashed((req, res) => {
    res.writeHead(502, { 'Content-Type': 'text/html' })
    res.end('<html>Bad gateway</html>')
  })
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const res = await notes.post(summaryBody())
    assert.equal(res.status, 502)
    assert.ok(res.json?.error, 'a JSON error, not the HTML')
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: an upstream that takes too long gets 504, is cut off, and the slot is freed', async () => {
  const gf = await startFakeGetFlashed((req, res, body, entry) => {
    if (gf.seen.length === 1) return // never answers
    answer(200, { text: 'x' })(req, res)
  })
  const notes = await startNotes({ FLASHCARDS_URL: gf.url, FLASHCARDS_TIMEOUT_MS: '600' })
  try {
    const res = await notes.post(summaryBody())
    assert.equal(res.status, 504)
    assert.match(res.json.error, /too long|time/i)
    await until('upstream to see the call cut off', () => gf.seen[0].aborted, 3000)
    assert.equal((await notes.post(summaryBody())).status, 200)
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: a browser disconnect aborts the upstream call and frees the slot', async () => {
  const gf = await startFakeGetFlashed((req, res) => {
    if (gf.seen.length > 1) answer(200, { text: 'x' })(req, res)
  })
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const body = summaryBody()
    const req = http.request(`${notes.base}/api/summary?${QUERY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, Cookie: notes.cookie },
    })
    req.on('error', () => {})
    req.end(body)
    await until('the call upstream', () => gf.seen.length === 1, 5000)
    req.destroy()
    await until('upstream to see the call aborted', () => gf.seen[0].aborted, 3000)
    const next = await until('the slot to be free', async () => {
      const res = await notes.post(summaryBody())
      return res.status === 429 ? null : res
    })
    assert.equal(next.status, 200)

    // A browser that goes away halfway through the upload frees the slot too.
    const partial = http.request(`${notes.base}/api/summary?${QUERY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': 5000, Cookie: notes.cookie },
    })
    partial.on('error', () => {})
    partial.write('{"title":')
    await sleep(200)
    partial.destroy()
    const after = await until('the slot to be free after a cut-off upload', async () => {
      const res = await notes.post(summaryBody())
      return res.status === 429 ? null : res
    })
    assert.equal(after.status, 200)
    assert.ok(!/aborted|Error/.test(notes.output()), 'a browser leaving mid-upload logs nothing')
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test("a summary in progress doesn't delay sync", async () => {
  const gf = await startFakeGetFlashed(() => {}) // never answers
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const pending = notes.post(summaryBody())
    await until('the call upstream', () => gf.seen.length === 1, 5000)
    const started = Date.now()
    const note = { kind: 'note', id: 'sum-n', updatedAt: T, deleted: false, data: { meta: { id: 'sum-n', notebookId: 'x', title: 't', text: '', createdAt: T, updatedAt: T, trashedAt: null }, content: '' } }
    const res = await fetch(`${notes.base}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: notes.cookie },
      body: JSON.stringify({ since: 0, device: DEVICE, changes: [note] }),
    })
    assert.equal(res.status, 200)
    assert.ok(Date.now() - started < 2000, `sync took ${Date.now() - started} ms`)
    assert.equal((await res.json()).accepted.length, 1)
    await gf.close()
    assert.equal((await pending).status, 502)
  } finally {
    await notes.stop()
  }
})

test('summary: no logging of the body, the title, the text or the reply', async () => {
  const gf = await startFakeGetFlashed((req, res, body) => {
    if (JSON.parse(body).title.startsWith('fail')) return answer(502, { error: 'REPLY-SECRET-ERROR upstream failed' })(req, res)
    answer(200, { text: 'REPLY-SECRET-SUMMARY' })(req, res)
  })
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  const dead = await startNotes({ FLASHCARDS_URL: 'http://127.0.0.1:9' })
  try {
    const marks = { title: 'TITLE-SECRET', text: 'TEXT-SECRET', images: [{ mime: 'image/png', base64: 'IMAGE-SECRET' }] }
    await notes.post(summaryBody(marks))
    await notes.post(summaryBody({ ...marks, title: 'fail TITLE-SECRET' }))
    await dead.post(summaryBody(marks))
    await notes.post(bigSummaryBody(10 * MB + 1024))
    await sleep(200)
    for (const n of [notes, dead]) {
      const out = n.output()
      for (const secret of ['TITLE-SECRET', 'TEXT-SECRET', 'IMAGE-SECRET', 'REPLY-SECRET', 'Mitochondria', SUMMARY_KEY]) {
        assert.ok(!out.includes(secret), `the log does not contain ${secret}`)
      }
    }
  } finally {
    await notes.stop()
    await dead.stop()
    await gf.close()
  }
})

test('summary: 64 pictures, 10 MB body: extra RSS stays under 100 MB', async (t) => {
  const gf = await startFakeGetFlashed(answer(200, { text: 'A summary.' }))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const body = bigSummaryBody(10 * MB - 4096, 64)
    assert.ok(body.length > 9.9 * MB && body.length < 10 * MB, `body is ${body.length} bytes`)
    const before = notes.rss().now
    let sampled = 0
    const sampler = setInterval(() => (sampled = Math.max(sampled, notes.rss().now)), 10)
    const peaks = []
    for (let i = 0; i < 8; i++) {
      const res = await notes.post(body)
      assert.equal(res.status, 200)
      peaks.push(Math.max(sampled, notes.rss().peak) - before)
    }
    clearInterval(sampler)
    const extra = Math.max(...peaks)
    const after = notes.rss().now
    t.diagnostic(
      `summary memory: before ${(before / MB).toFixed(1)} MB, after 8 calls ${(after / MB).toFixed(1)} MB, ` +
        `peak extra ${(extra / MB).toFixed(1)} MB (per call: ${peaks.map((p) => (p / MB).toFixed(0)).join(', ')}), sampled peak extra ${((sampled - before) / MB).toFixed(1)} MB`,
    )
    assert.ok(extra < 100 * MB, `extra RSS was ${(extra / MB).toFixed(1)} MB`)
    assert.ok(gf.seen.every((c) => c.body.length === body.length))
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('pictures still upload whole, with a stated length and with a chunked body', async () => {
  const notes = await startNotes()
  try {
    const upload = (bytes, chunked) =>
      fetch(`${notes.base}/api/asset/${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 40)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'image/png', Cookie: notes.cookie },
        // A stream body has no length, so it is sent chunked.
        ...(chunked ? { body: new ReadableStream({ start: (c) => (c.enqueue(bytes.subarray(0, 1000)), c.enqueue(bytes.subarray(1000)), c.close()) }), duplex: 'half' } : { body: bytes }),
      })
    for (const chunked of [false, true]) {
      const bytes = crypto.randomBytes(300_000)
      const put = await upload(bytes, chunked)
      assert.equal(put.status, 201, `chunked: ${chunked}`)
      const got = await fetch(put.url, { headers: { Cookie: notes.cookie } })
      assert.ok(Buffer.from(await got.arrayBuffer()).equals(bytes))
    }
  } finally {
    await notes.stop()
  }
})

test('summary: a stalled upload frees the slot at its own deadline', async () => {
  const gf = await startFakeGetFlashed(answer(200, { text: 'x' }))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url, FLASHCARDS_UPLOAD_TIMEOUT_MS: '800' })
  const socket = net.connect(Number(new URL(notes.base).port), '127.0.0.1')
  socket.on('error', () => {})
  try {
    // Declares 10 MB, sends 9 bytes, then holds the connection open.
    const started = Date.now()
    socket.write(
      `POST /api/summary?${QUERY} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${10 * MB - 4096}\r\nCookie: ${notes.cookie}\r\n\r\n{"title":`,
    )
    await sleep(300)
    assert.equal((await notes.post(summaryBody())).status, 429, 'the stalled upload holds the slot')
    const free = await until('the slot to be free', async () => {
      const res = await notes.post(summaryBody())
      return res.status === 429 ? null : res
    }, 3000)
    assert.equal(free.status, 200)
    assert.ok(Date.now() - started < 2500, `freed after ${Date.now() - started} ms`)
    assert.ok(!/aborted|Error/.test(notes.output()), 'nothing is logged for it')
  } finally {
    socket.destroy()
    await notes.stop()
    await gf.close()
  }
})

test("summary: GetFlashed refusing this server's key is a 502, not a 401", async () => {
  const gf = await startFakeGetFlashed(answer(401, { error: 'Not authorised' }))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const res = await notes.post(summaryBody())
    assert.equal(res.status, 502)
    assert.equal(res.json.error, "GetFlashed refused this server's key.")
    assert.equal((await notes.post(summaryBody())).status, 502, 'and the slot is freed')
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: a reply over 1 MB is cut off and gets 502', async () => {
  const gf = await startFakeGetFlashed((req, res, body) => {
    const small = JSON.parse(body).title === 'small'
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ text: 'a'.repeat(small ? 1_000_000 : 1_100_000) }))
  })
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const big = await notes.post(summaryBody())
    assert.equal(big.status, 502)
    assert.ok(big.text.length < 1000, 'the big reply is not passed on')
    const ok = await notes.post(summaryBody({ title: 'small' }))
    assert.equal(ok.status, 200, 'a reply just under the cap passes, and the slot was freed')
    assert.equal(ok.json.text.length, 1_000_000)
  } finally {
    await notes.stop()
    await gf.close()
  }
})

/* ---------- Where summaries are kept (GET /api/summary and the files behind it) ---------- */

const noteChange = (id, extra = {}, deleted = false) => ({
  kind: 'note',
  id,
  updatedAt: T,
  deleted,
  data: deleted ? null : { meta: { id, notebookId: 'x', title: 't', text: '', createdAt: T, updatedAt: T, trashedAt: null, ...extra }, content: '' },
})
const queryFor = (note, extra = '') => `note=${encodeURIComponent(note)}&hash=abcd1234&read=2&total=5${extra}`

test('summary: GET signed out gets 401, and a note with none gets 404', async () => {
  const notes = await startNotes()
  try {
    assert.equal((await notes.get('n1', { signedIn: false })).status, 401)
    const none = await notes.get('n1')
    assert.equal(none.status, 404)
    assert.equal((await notes.get('')).status, 400)
    assert.equal((await notes.get('x'.repeat(201))).status, 400)
  } finally {
    await notes.stop()
  }
})

test('summary: POST writes the file, returns what it wrote, and GET reads it back', async () => {
  const gf = await startFakeGetFlashed(answer(200, { text: '  First summary.\n' }))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    assert.equal(fs.statSync(notes.summaries).mode & 0o777, 0o700, 'the folder is private')
    const before = Date.now()
    const res = await notes.post(summaryBody(), { query: queryFor('n1') })
    assert.equal(res.status, 200)
    assert.deepEqual(Object.keys(res.json), ['noteId', 'text', 'textHash', 'at', 'read', 'total'])
    assert.deepEqual({ ...res.json, at: 0 }, { noteId: 'n1', text: 'First summary.', textHash: 'abcd1234', at: 0, read: 2, total: 5 })
    assert.ok(res.json.at >= before && res.json.at <= Date.now())

    const [name] = fs.readdirSync(notes.summaries)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(notes.summaries, name), 'utf8')), res.json)
    assert.equal(fs.statSync(path.join(notes.summaries, name)).mode & 0o777, 0o600)
    const read = await notes.get('n1')
    assert.deepEqual([read.status, read.json], [200, res.json])
    assert.equal((await notes.get('n2')).status, 404, 'another note has none')
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: a second summary for the same note replaces the first, and another note gets its own file', async () => {
  let n = 0
  const gf = await startFakeGetFlashed((req, res) => answer(200, { text: `Summary ${++n}.` })(req, res))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    await notes.post(summaryBody(), { query: queryFor('n1') })
    await notes.post(summaryBody(), { query: queryFor('n1') })
    await notes.post(summaryBody(), { query: queryFor('n2') })
    assert.equal(fs.readdirSync(notes.summaries).length, 2)
    assert.equal((await notes.get('n1')).json.text, 'Summary 2.')
    assert.equal((await notes.get('n2')).json.text, 'Summary 3.')
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: file names are hashes, never the note id', async () => {
  const gf = await startFakeGetFlashed(answer(200, { text: 'x' }))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const id = 'my-private-note-id/../../etc'
    assert.equal((await notes.post(summaryBody(), { query: queryFor(id) })).status, 200)
    const names = fs.readdirSync(notes.summaries)
    assert.equal(names.length, 1)
    assert.match(names[0], /^[0-9a-f]{40}\.json$/)
    assert.ok(!names[0].includes('private') && !names[0].includes('etc'))
    assert.equal((await notes.get(id)).json.noteId, id)
    assert.ok(!fs.existsSync(path.join(notes.summaries, '..', '..', 'etc')))
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: a failed request writes nothing, and an older summary survives it', async () => {
  const replies = [
    answer(200, { text: 'The good one.' }),
    answer(500, { error: 'The provider failed.' }),
    answer(429, { error: 'Limit reached.' }),
    answer(401, { error: 'Not authorised' }),
    (req, res) => res.end('this is not JSON'),
    answer(200, { text: '   ' }),
    answer(200, { nope: true }),
  ]
  const gf = await startFakeGetFlashed((req, res, body, entry) => replies[gf.seen.indexOf(entry)](req, res))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const first = await notes.post(summaryBody(), { query: queryFor('n1') })
    assert.equal(first.status, 200)
    for (const status of [500, 429, 502, 502, 502, 502]) {
      const res = await notes.post(summaryBody(), { query: queryFor('n1', '&x=1') })
      assert.equal(res.status, status)
      assert.ok(!('text' in (res.json ?? {})), 'no summary in a failed reply')
      assert.deepEqual((await notes.get('n1')).json, first.json, `the old summary is kept after a ${status}`)
    }
    assert.deepEqual(fs.readdirSync(notes.summaries).length, 1, 'no leftover files')
    // A note that never had one still has none after a failure.
    assert.equal(gf.seen.length, 7)
    gf.seen.length = 0
    replies.splice(0, replies.length, answer(500, { error: 'x' }))
    assert.equal((await notes.post(summaryBody(), { query: queryFor('n9') })).status, 500)
    assert.equal((await notes.get('n9')).status, 404)
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: a bad query gets 400 before the body is read', async () => {
  const gf = await startFakeGetFlashed(answer(200, { text: 'x' }))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const good = { note: 'n1', hash: 'abcd1234', read: '1', total: '2' }
    const bad = [
      { note: '' },
      { note: null },
      { note: 'n'.repeat(201) },
      { hash: null },
      { hash: '' },
      { hash: 'a b' },
      { hash: 'a'.repeat(65) },
      { read: null },
      { read: '-1' },
      { read: '1.5' },
      { read: 'x' },
      { read: '1e3' },
      { total: null },
      { total: '-2' },
      { total: 'x' },
      { read: '3', total: '2' },
    ]
    for (const change of bad) {
      const params = new URLSearchParams()
      for (const [k, v] of Object.entries({ ...good, ...change })) if (v !== null) params.set(k, v)
      // The head promises 5000 bytes and none follow: the answer comes without waiting for them.
      const head = `POST /api/summary?${params} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 5000\r\nCookie: ${notes.cookie}\r\n`
      assert.equal(await rawRequest(notes.base, head, [], { wait: 150 }), 400, JSON.stringify(change))
    }
    // The longest allowed note id still works.
    assert.equal((await notes.post(summaryBody(), { query: queryFor('n'.repeat(200)) })).status, 200)
    assert.equal(gf.seen.length, 1, 'only the valid request reached GetFlashed')
    assert.equal((await notes.post(summaryBody(), { query: 'note=n1' })).status, 400)
    assert.equal(fs.readdirSync(notes.summaries).length, 1)
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test("summary: deleting a note removes its summary; trashing it doesn't", async () => {
  const gf = await startFakeGetFlashed(answer(200, { text: 'Kept for now.' }))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    assert.equal((await notes.sync([noteChange('keep'), noteChange('gone')])).json.accepted.length, 2)
    for (const id of ['keep', 'gone']) assert.equal((await notes.post(summaryBody(), { query: queryFor(id) })).status, 200)
    assert.equal(fs.readdirSync(notes.summaries).length, 2)

    // Moved to the Trash: still a note, so the summary stays.
    const trashed = noteChange('gone', { trashedAt: T + 1 })
    assert.equal((await notes.sync([{ ...trashed, updatedAt: T + 1 }])).json.accepted.length, 1)
    assert.equal((await notes.get('gone')).status, 200)

    // Deleted for good: the tombstone takes the summary with it, and not the other note's.
    assert.equal((await notes.sync([{ ...noteChange('gone', {}, true), updatedAt: T + 2 }])).json.accepted.length, 1)
    assert.equal((await notes.get('gone')).status, 404)
    assert.equal((await notes.get('keep')).status, 200)
    assert.equal(fs.readdirSync(notes.summaries).length, 1)

    // A summary that finishes after its note was deleted leaves nothing behind.
    assert.equal((await notes.post(summaryBody(), { query: queryFor('gone') })).status, 200)
    assert.equal((await notes.get('gone')).status, 404)
    assert.equal(fs.readdirSync(notes.summaries).length, 1)
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: a note deleted while GetFlashed is still working gets no summary file', async () => {
  const held = []
  const gf = await startFakeGetFlashed((req, res) => held.push(res))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    await notes.sync([noteChange('gone'), noteChange('stays')])
    const finish = (text) => {
      const res = held.shift()
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ text }))
    }

    // The note is deleted while the upstream call is open (the check before the file is written).
    const pending = notes.post(summaryBody(), { query: queryFor('gone') })
    await until('the upstream call', () => held.length === 1)
    assert.equal((await notes.sync([{ ...noteChange('gone', {}, true), updatedAt: T + 1 }])).json.accepted.length, 1)
    finish('Too late.')
    assert.equal((await pending).status, 200, 'the caller is still answered')
    assert.equal((await notes.get('gone')).status, 404)
    assert.equal(fs.readdirSync(notes.summaries).length, 0, 'no file was left behind')

    // Control: another note being deleted during the call changes nothing for this one.
    const other = notes.post(summaryBody(), { query: queryFor('stays') })
    await until('the upstream call', () => held.length === 1)
    await notes.sync([{ ...noteChange('gone', {}, true), updatedAt: T + 2 }])
    finish('Still wanted.')
    assert.equal((await other).status, 200)
    assert.equal((await notes.get('stays')).json.text, 'Still wanted.')
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: a note deleted while its summary is being written leaves no file', async () => {
  // The reply is large, so parsing and writing take a moment, and the deletion is sent as the reply goes out.
  // Whichever side of the write the deletion lands on, nothing may be left behind.
  const big = 'x'.repeat(900_000)
  let notes
  const gf = await startFakeGetFlashed((req, res) => {
    // Requests come one at a time, in the order of the notes.
    const mine = `n${gf.seen.length - 1}`
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ text: big }), () => void notes.sync([{ ...noteChange(mine, {}, true), updatedAt: T + 1 }]).catch(() => {}))
  })
  notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    const rounds = 30
    await notes.sync(Array.from({ length: rounds }, (_v, i) => noteChange(`n${i}`)))
    for (let i = 0; i < rounds; i++) {
      assert.equal((await notes.post(summaryBody(), { query: queryFor(`n${i}`) })).status, 200)
    }
    // Let the last deletion finish, then nothing may remain for any of them.
    await until('every upstream call', () => gf.seen.length === rounds)
    await new Promise((r) => setTimeout(r, 300))
    assert.deepEqual(fs.readdirSync(notes.summaries), [])
  } finally {
    await notes.stop()
    await gf.close()
  }
})

test('summary: a summary is not a sync change', async () => {
  const gf = await startFakeGetFlashed(answer(200, { text: 'Only in its own file.' }))
  const notes = await startNotes({ FLASHCARDS_URL: gf.url })
  try {
    await notes.sync([noteChange('n1')])
    const reply = (await notes.sync([])).json
    const before = JSON.stringify(reply.changes)
    await notes.post(summaryBody(), { query: queryFor('n1') })
    const after = (await notes.sync([])).json
    assert.equal(JSON.stringify(after.changes), before, 'the note record is unchanged')
    assert.equal(after.seq, reply.seq, 'and nothing was added to the sync log')
    assert.ok(!JSON.stringify(after).includes('Only in its own file'))
  } finally {
    await notes.stop()
    await gf.close()
  }
})

/** Sends one hand-made request on a raw socket; resolves with the status line's code, or null if none came. */
function rawRequest(base, head, parts, { end = false, wait = 300 } = {}) {
  return new Promise((resolve) => {
    const socket = net.connect(Number(new URL(base).port), '127.0.0.1')
    let got = ''
    socket.on('data', (d) => (got += d))
    socket.on('error', () => {})
    socket.on('close', () => resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(got)?.[1]) || null))
    socket.write(head + '\r\n')
    for (const part of parts) socket.write(part)
    setTimeout(() => (end ? socket.end() : socket.destroy()), wait)
  })
}

test('a picture whose upload is cut off, or whose length is wrong, is not stored', async () => {
  const notes = await startNotes()
  try {
    const whole = crypto.randomBytes(1000)
    const id = crypto.createHash('sha256').update(whole).digest('hex').slice(0, 40)
    const head = (length) =>
      `PUT /api/asset/${id} HTTP/1.1\r\nHost: x\r\nContent-Type: image/png\r\nContent-Length: ${length}\r\nCookie: ${notes.cookie}\r\n`
    const stored = async () => (await fetch(`${notes.base}/api/asset/${id}`, { headers: { Cookie: notes.cookie } })).status

    // 1. The connection drops halfway through.
    await rawRequest(notes.base, head(1000), [whole.subarray(0, 500)])
    assert.equal(await stored(), 404, 'cut-off upload')
    // 2. It says 1000 bytes, sends 500 and closes its side.
    await rawRequest(notes.base, head(1000), [whole.subarray(0, 500)], { end: true })
    assert.equal(await stored(), 404, 'length longer than what was sent')
    // 3. It says 500 bytes but sends the whole picture: the 500 read do not match the name.
    await rawRequest(notes.base, head(500), [whole], { end: true })
    assert.equal(await stored(), 404, 'length shorter than what was sent')

    // The same picture sent properly is stored, so the 404s above were not a broken route.
    const put = await fetch(`${notes.base}/api/asset/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png', Cookie: notes.cookie },
      body: whole,
    })
    assert.equal(put.status, 201)
    assert.equal(await stored(), 200)
  } finally {
    await notes.stop()
  }
})
