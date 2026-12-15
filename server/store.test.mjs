// Unit tests for the store: one folder of notes, opened directly with temporary folders.
// Run with: npm run test:server
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { openStore } from './store.mjs'

const T = 1_700_000_000_000
const folders = []
const open = []

function tempFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-store-'))
  folders.push(dir)
  return dir
}

async function openIn(dir, options) {
  const store = await openStore(dir, options)
  open.push(store)
  return store
}

after(async () => {
  for (const store of open) await store.close().catch(() => {})
  for (const dir of folders) fs.rmSync(dir, { recursive: true, force: true })
})

const change = (kind, id, data) => ({ kind, id, updatedAt: T, data })
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const syncIn = async (store, body) => {
  const reply = await store.inTurn(() => store.sync(body))
  return { status: reply.status, body: JSON.parse(reply.text) }
}

test('a store keeps its id and counter across reopening', async () => {
  const dir = tempFolder()
  const first = await openIn(dir)
  const sent = await syncIn(first, {
    device: 'd1',
    since: 0,
    changes: [
      change('notebook', 'nb1', { id: 'nb1', name: 'Maths' }),
      change('notebook', 'nb2', { id: 'nb2', name: 'Physics' }),
      change('note', 'n1', { id: 'n1', meta: { notebookId: 'nb1' } }),
    ],
  })
  assert.equal(sent.status, 200)
  assert.equal(sent.body.accepted.length, 3)
  await first.close()

  const second = await openIn(dir)
  assert.equal(second.id, first.id)
  assert.equal(second.counter, 3)
  const all = await syncIn(second, { device: 'd2', since: 0 })
  assert.equal(all.body.changes.length, 3)
})

test('two stores in two folders never see each other', async () => {
  const a = await openIn(tempFolder())
  const b = await openIn(tempFolder())
  await syncIn(a, { device: 'd1', since: 0, changes: [change('notebook', 'a', { id: 'a', name: 'Only in A' })] })
  assert.equal(a.index.size, 1)
  assert.equal(b.index.size, 0)
  assert.notEqual(b.id, a.id)
  const fromB = await syncIn(b, { device: 'd1', since: 0 })
  assert.equal(fromB.body.changes.length, 0)
})

test('a store written by the old server opens unchanged', async () => {
  const dir = tempFolder()
  const first = await openIn(dir)
  await first.close()
  // The live shape: the old server kept its password hash and device tokens in meta.json.
  const file = path.join(dir, 'meta.json')
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'))
  meta.password = { salt: 'ab'.repeat(16), hash: 'cd'.repeat(32) }
  meta.tokens = [{ hash: 'ef'.repeat(32), device: 'phone', created: '2026-12-01T10:00:00.000Z' }]
  fs.writeFileSync(file, JSON.stringify(meta, null, 2))
  const before = sha256(file)

  const again = await openIn(dir)
  assert.equal(sha256(file), before)
  assert.equal(again.id, first.id)
  assert.equal(again.meta.tokens.length, 1)
})

test('a store with no meta.json gets one with an id, and opening it again leaves it alone', async () => {
  const dir = tempFolder()
  const first = await openIn(dir)
  const file = path.join(dir, 'meta.json')
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).id, first.id)
  await first.close()
  const before = sha256(file)
  const again = await openIn(dir)
  assert.equal(again.id, first.id)
  assert.equal(sha256(file), before)
})

test('pictureBytes counts picture files only', async () => {
  const dir = tempFolder()
  const assets = path.join(dir, 'assets')
  fs.mkdirSync(assets, { recursive: true })
  for (const [name, size] of [['a'.repeat(40), 300], ['b'.repeat(40), 500]]) {
    fs.writeFileSync(path.join(assets, name), Buffer.alloc(size, 1))
    fs.writeFileSync(path.join(assets, `${name}.type`), 'image/png')
  }
  const store = await openIn(dir)
  assert.equal(store.pictureBytes(), 800)
  store.addPictureBytes(100)
  assert.equal(store.pictureBytes(), 900)
  assert.equal(store.assetFile('a'.repeat(40)), path.join(assets, 'a'.repeat(40)))
})

test('a wrong server id still gets 409 with the store\'s id', async () => {
  const store = await openIn(tempFolder())
  const wrong = await syncIn(store, { device: 'd1', since: 0, server: 'someone-else' })
  assert.equal(wrong.status, 409)
  assert.deepEqual(wrong.body, { reset: true, id: store.id })
  // So does a device that has seen more changes than this store holds.
  const ahead = await syncIn(store, { device: 'd1', since: 5, server: store.id })
  assert.equal(ahead.status, 409)
})

test('a notebook change calls onNotebookChange, a note change does not', async () => {
  let calls = 0
  const store = await openIn(tempFolder(), { onNotebookChange: () => calls++ })
  await syncIn(store, { device: 'd1', since: 0, changes: [change('note', 'n1', { id: 'n1' })] })
  assert.equal(calls, 0)
  await syncIn(store, { device: 'd1', since: 0, changes: [change('notebook', 'nb1', { id: 'nb1', name: 'X' })] })
  assert.equal(calls, 1)
})
