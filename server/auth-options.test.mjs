// Tests of what a visitor who is not signed in can ask for: whether Tidal offers Google, and that the old numbers
// preview is gone (the signed-out page is a demo that runs in the browser and needs nothing from here).
// Run with: npm run test:server
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startFakeTidal } from './testing/fake-tidal.mjs'
import { ADMIN_ID, startNotes, api } from './testing/rig.mjs'

const fakes = []
const servers = []

after(async () => {
  for (const server of servers) await server.stop()
  for (const fake of fakes) await fake.close()
})

async function startWith(env = {}, { tidal } = {}) {
  const fake = tidal ?? (await startFakeTidal())
  if (!tidal) {
    fakes.push(fake)
    fake.addAccount({ id: ADMIN_ID, username: 'nathaniel', displayName: 'Nathaniel', role: 'admin' })
  }
  const notes = await startNotes(env, { tidal: fake })
  servers.push(notes)
  return { notes, tidal: fake }
}

test('the numbers preview is gone: nothing at /api/preview, for a visitor or anyone', async () => {
  const { notes } = await startWith()
  for (const method of ['GET', 'POST']) {
    const res = await api(notes, null, method, '/preview', method === 'POST' ? {} : undefined)
    assert.equal(res.status, 404)
    assert.doesNotMatch(res.text, /totals|thisWeek|weeks/)
  }
})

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
