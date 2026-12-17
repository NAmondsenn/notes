// Tests of the settings and of the first-start copy of the old single store into the admin's folder.
// Run with: npm run test:server
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readConfig, ACCOUNT_ID } from './config.mjs'
import { copyOldStore, fingerprint, MigrationError } from './migrate.mjs'
import { makeOldStore, startNotesRaw, freePort } from './testing/rig.mjs'

const ADMIN = '3f2c9a10-7b1e-4d55-9c3a-0a1b2c3d4e5f'
const folders = []

function tempFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-migrate-'))
  folders.push(dir)
  return dir
}

after(() => {
  for (const dir of folders) fs.rmSync(dir, { recursive: true, force: true })
})

const mtimes = (dir) => ['records', 'assets', 'meta.json'].map((name) => fs.statSync(path.join(dir, name)).mtimeMs)

test('the old store is copied whole into the admin\'s folder', async () => {
  const dir = tempFolder()
  await makeOldStore(dir, { notes: 34, folders: 11, pictures: 204, summaries: 3 })
  const result = await copyOldStore(dir, ADMIN)
  assert.equal(result.copied, true)
  assert.equal(result.records, 45)
  assert.equal(result.assets, 408)
  assert.equal(result.summaries, 3)
  const original = await fingerprint(dir)
  const copy = await fingerprint(path.join(dir, 'accounts', ADMIN))
  assert.equal(copy.hash, original.hash)
  assert.equal(copy.bytes, original.bytes)
  assert.equal(result.hash, original.hash)
  assert.equal(fs.statSync(path.join(dir, 'accounts', ADMIN)).mode & 0o777, 0o700)
  assert.equal(fs.existsSync(path.join(dir, 'accounts.partial')), false)
})

test('the originals are untouched', async () => {
  const dir = tempFolder()
  await makeOldStore(dir, { notes: 6, folders: 3, pictures: 10, summaries: 2 })
  const before = { print: await fingerprint(dir), times: mtimes(dir) }
  await copyOldStore(dir, ADMIN)
  const after = { print: await fingerprint(dir), times: mtimes(dir) }
  assert.equal(after.print.hash, before.print.hash)
  assert.deepEqual(after.times, before.times)
})

test('the server id is kept', async () => {
  const dir = tempFolder()
  const { serverId } = await makeOldStore(dir, { notes: 3, folders: 1, pictures: 2, summaries: 1 })
  await copyOldStore(dir, ADMIN)
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'accounts', ADMIN, 'meta.json'), 'utf8'))
  assert.equal(meta.id, serverId)
})

test('a second start copies nothing', async () => {
  const dir = tempFolder()
  await makeOldStore(dir, { notes: 4, folders: 2, pictures: 5, summaries: 1 })
  await copyOldStore(dir, ADMIN)
  const first = await fingerprint(path.join(dir, 'accounts', ADMIN))
  assert.deepEqual(await copyOldStore(dir, ADMIN), { copied: false })
  assert.equal((await fingerprint(path.join(dir, 'accounts', ADMIN))).hash, first.hash)
})

test('a mismatch refuses', async () => {
  const dir = tempFolder()
  const { pictureIds } = await makeOldStore(dir, { notes: 4, folders: 2, pictures: 5, summaries: 1 })
  const afterCopy = (copy) => fs.rmSync(path.join(copy, 'assets', pictureIds[0]))
  await assert.rejects(copyOldStore(dir, ADMIN, { afterCopy }), (err) => {
    assert.ok(err instanceof MigrationError)
    assert.match(err.message, /assets/)
    return true
  })
  assert.equal(fs.existsSync(path.join(dir, 'accounts')), false)
  // The copy is left for inspection, and the originals still have the picture.
  assert.equal(fs.existsSync(path.join(dir, 'accounts.partial')), true)
  assert.equal(fs.existsSync(path.join(dir, 'assets', pictureIds[0])), true)
})

test('a changed byte in a record or in meta.json is a mismatch too', async () => {
  for (const [part, file] of [['records', null], ['meta.json', 'meta.json']]) {
    const dir = tempFolder()
    await makeOldStore(dir, { notes: 3, folders: 1, pictures: 1, summaries: 0 })
    const afterCopy = (copy) => {
      const target = file ? path.join(copy, file) : path.join(copy, 'records', 'note', fs.readdirSync(path.join(copy, 'records', 'note'))[0])
      // Same length, one letter different: the counts and bytes still agree, only the hash can tell.
      const text = fs.readFileSync(target, 'utf8')
      fs.writeFileSync(target, text.replace(/[a-z]/, (c) => (c === 'x' ? 'y' : 'x')))
    }
    await assert.rejects(copyOldStore(dir, ADMIN, { afterCopy }), (err) => err instanceof MigrationError && err.message.includes(part))
    assert.equal(fs.existsSync(path.join(dir, 'accounts')), false)
  }
})

test('a symlink anywhere in the store refuses, and nothing is made', async () => {
  const where = [
    ['records', (dir) => path.join(dir, 'records', 'note', 'stray.json')],
    ['assets', (dir) => path.join(dir, 'assets', 'a'.repeat(40))],
    ['summaries', (dir) => path.join(dir, 'summaries', 'stray.json')],
    ['meta.json', null],
  ]
  for (const [part, place] of where) {
    const dir = tempFolder()
    await makeOldStore(dir, { notes: 3, folders: 1, pictures: 2, summaries: 1 })
    const outside = path.join(tempFolder(), 'elsewhere.txt')
    fs.writeFileSync(outside, 'not part of the store')
    if (place) fs.symlinkSync(outside, place(dir))
    else {
      fs.rmSync(path.join(dir, 'meta.json'))
      fs.symlinkSync(outside, path.join(dir, 'meta.json'))
    }
    const before = await fingerprint(dir).catch((err) => err.message)
    await assert.rejects(copyOldStore(dir, ADMIN), (err) => err instanceof MigrationError && err.message.includes(part))
    assert.equal(fs.existsSync(path.join(dir, 'accounts')), false)
    assert.equal(fs.lstatSync(place ? place(dir) : path.join(dir, 'meta.json')).isSymbolicLink(), true)
    assert.equal(await fingerprint(dir).catch((err) => err.message), before)
  }
})

test('a copy cut short is thrown away and made again', async () => {
  const dir = tempFolder()
  await makeOldStore(dir, { notes: 5, folders: 2, pictures: 6, summaries: 1 })
  const stray = path.join(dir, 'accounts.partial', ADMIN, 'records', 'note')
  fs.mkdirSync(stray, { recursive: true })
  fs.writeFileSync(path.join(stray, 'half-written.json'), '{"kind":"no')
  const result = await copyOldStore(dir, ADMIN)
  assert.equal(result.copied, true)
  assert.equal(result.hash, (await fingerprint(dir)).hash)
  assert.equal((await fingerprint(path.join(dir, 'accounts', ADMIN))).hash, result.hash)
  assert.equal(fs.existsSync(path.join(dir, 'accounts.partial')), false)
  assert.equal(fs.existsSync(path.join(dir, 'accounts', ADMIN, 'records', 'note', 'half-written.json')), false)
})

test('a fresh install gets an empty accounts folder', async () => {
  const dir = tempFolder()
  assert.deepEqual(await copyOldStore(dir, ADMIN), { copied: false })
  assert.deepEqual(fs.readdirSync(path.join(dir, 'accounts')), [])
  assert.equal(fs.existsSync(path.join(dir, 'records')), false)
  // And later starts copy nothing even though accounts/ is empty.
  assert.deepEqual(await copyOldStore(dir, ADMIN), { copied: false })
})

test('a bad admin id is refused before any folder is made', async () => {
  const dir = tempFolder()
  await makeOldStore(dir, { notes: 1, folders: 1, pictures: 1, summaries: 0 })
  for (const bad of ['../x', '', ADMIN.toUpperCase(), `${ADMIN}/..`]) {
    await assert.rejects(copyOldStore(dir, bad))
  }
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith('accounts')), [])
})

test('readConfig refuses a missing or non-UUID admin id, and short keys', () => {
  const good = { TIDAL_ADMIN_ACCOUNT_ID: ADMIN }
  assert.throws(() => readConfig({}), /TIDAL_ADMIN_ACCOUNT_ID/)
  assert.throws(() => readConfig({ TIDAL_ADMIN_ACCOUNT_ID: 'nathaniel' }), /TIDAL_ADMIN_ACCOUNT_ID/)
  assert.throws(() => readConfig({ TIDAL_ADMIN_ACCOUNT_ID: ADMIN.toUpperCase() }), /TIDAL_ADMIN_ACCOUNT_ID/)
  assert.throws(() => readConfig({ ...good, TIDAL_APP_KEY: 'short' }), /TIDAL_APP_KEY/)
  assert.throws(() => readConfig({ ...good, NOTES_SUMMARY_TIMEOUT_MS: 'soon' }), /NOTES_SUMMARY_TIMEOUT_MS/)
  assert.throws(() => readConfig({ ...good, NOTES_SUMMARY_UPLOAD_TIMEOUT_MS: '0' }), /NOTES_SUMMARY_UPLOAD_TIMEOUT_MS/)
  assert.ok(ACCOUNT_ID.test(ADMIN))
  assert.equal(ACCOUNT_ID.test('../x'), false)
})

test('readConfig reads the settings, trims the slashes and keeps the defaults', () => {
  const config = readConfig({
    TIDAL_ADMIN_ACCOUNT_ID: ADMIN,
    TIDAL_URL: 'http://127.0.0.1:8790//',
    TIDAL_PUBLIC_URL: 'https://tidal.amondsen.uk/',
    TIDAL_APP_KEY: 'a'.repeat(32),
    ANTHROPIC_API_KEY: 'sk-ant-test-key',
    NOTES_DATA: '/srv/notes',
    PORT: '9000',
  })
  assert.equal(config.tidalUrl, 'http://127.0.0.1:8790')
  assert.equal(config.tidalPublicUrl, 'https://tidal.amondsen.uk')
  assert.equal(config.anthropicKey, 'sk-ant-test-key')
  assert.equal(config.dataDir, '/srv/notes')
  assert.equal(config.port, 9000)
  assert.equal(config.adminId, ADMIN)
  assert.equal(config.pictureLimitBytes, 1024 ** 3)
  assert.equal(config.host, '0.0.0.0')
  assert.equal(config.summaryModel, 'claude-sonnet-5-5')
  assert.equal(config.anthropicUrl, 'https://api.anthropic.com')
  assert.equal(config.summaryTimeoutMs, 90_000)
  assert.equal(config.summaryUploadTimeoutMs, 60_000)
  assert.equal(readConfig({ TIDAL_ADMIN_ACCOUNT_ID: ADMIN, ANTHROPIC_API_KEY: '  sk-ant-test-key\n' }).anthropicKey, 'sk-ant-test-key', 'trimmed')
  assert.equal(readConfig({ TIDAL_ADMIN_ACCOUNT_ID: ADMIN, ANTHROPIC_API_KEY: '   ' }).anthropicKey, '', 'blank: summaries off')
  for (const bad of ['sk-ant-SECRET part', 'sk-ant-SECRET\tpart', 'sk-ant-SECRET\npart', 'sk-ant-SECRET\u0000part', 'sk-ant-SECRET\u007fpart']) {
    assert.throws(() => readConfig({ TIDAL_ADMIN_ACCOUNT_ID: ADMIN, ANTHROPIC_API_KEY: bad }), (err) => /ANTHROPIC_API_KEY/.test(err.message) && !err.message.includes('SECRET'))
  }
  const summaries = readConfig({ TIDAL_ADMIN_ACCOUNT_ID: ADMIN, NOTES_SUMMARY_MODEL: 'claude-test', ANTHROPIC_API_URL: 'http://127.0.0.1:9/' })
  assert.equal(summaries.anthropicKey, '', 'no key: summaries are off')
  assert.equal(summaries.summaryModel, 'claude-test')
  assert.equal(summaries.anthropicUrl, 'http://127.0.0.1:9')
  assert.equal(readConfig({ TIDAL_ADMIN_ACCOUNT_ID: ADMIN, NOTES_PICTURE_LIMIT_BYTES: '5000' }).pictureLimitBytes, 5000)
  assert.throws(() => readConfig({ TIDAL_ADMIN_ACCOUNT_ID: ADMIN, NOTES_PICTURE_LIMIT_BYTES: 'lots' }), /NOTES_PICTURE_LIMIT_BYTES/)
})

test('the server refuses to start on a mismatch', async () => {
  const dir = tempFolder()
  await makeOldStore(dir, { notes: 5, folders: 2, pictures: 6, summaries: 1 })
  const before = await fingerprint(dir)
  const run = startNotesRaw({
    NOTES_PASSWORD: 'test-password-1',
    NOTES_DATA: dir,
    NOTES_DIST: path.join(dir, 'no-dist'),
    TIDAL_ADMIN_ACCOUNT_ID: ADMIN,
    NOTES_TEST_BREAK_COPY: '1',
    PORT: String(await freePort()),
    HOST: '127.0.0.1',
  })
  const code = await Promise.race([run.exited, new Promise((r) => setTimeout(() => r('timeout'), 20_000))])
  if (code === 'timeout') await run.stop()
  assert.notEqual(code, 'timeout', 'the server should have exited')
  assert.equal(code, 78, 'EX_CONFIG, which the service file does not restart')
  assert.match(run.output(), /did not match/)
  assert.doesNotMatch(run.output(), /is running/)
  assert.equal(fs.existsSync(path.join(dir, 'accounts')), false)
  assert.equal((await fingerprint(dir)).hash, before.hash)
})

test('the server copies the old notes on a good start and says so', async () => {
  const dir = tempFolder()
  const { serverId } = await makeOldStore(dir, { notes: 5, folders: 2, pictures: 6, summaries: 1 })
  const before = await fingerprint(dir)
  const run = startNotesRaw({
    NOTES_PASSWORD: 'test-password-1',
    NOTES_DATA: dir,
    NOTES_DIST: path.join(dir, 'no-dist'),
    TIDAL_ADMIN_ACCOUNT_ID: ADMIN,
    PORT: String(await freePort()),
    HOST: '127.0.0.1',
  })
  const end = Date.now() + 20_000
  while (!run.output().includes('is running') && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
  await run.stop()
  assert.match(run.output(), /Copied the old notes into the admin's account: 7 records, 6 pictures, 1 summaries\./)
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'accounts', ADMIN, 'meta.json'), 'utf8')).id, serverId)
  assert.equal((await fingerprint(dir)).hash, before.hash)
})

const startOptions = (dir, extra = {}) => ({
  NOTES_PASSWORD: 'test-password-1',
  NOTES_DATA: dir,
  NOTES_DIST: path.join(dir, 'no-dist'),
  TIDAL_ADMIN_ACCOUNT_ID: ADMIN,
  HOST: '127.0.0.1',
  ...extra,
})
const exitOf = async (run) => {
  const code = await Promise.race([run.exited, new Promise((r) => setTimeout(() => r('timeout'), 20_000))])
  if (code === 'timeout') await run.stop()
  return code
}

test('the server refuses to start on a symlink in the old store, and exits 78', async () => {
  const dir = tempFolder()
  await makeOldStore(dir, { notes: 3, folders: 1, pictures: 2, summaries: 0 })
  fs.symlinkSync(path.join(dir, 'meta.json'), path.join(dir, 'records', 'note', 'link.json'))
  const before = fs.readdirSync(path.join(dir, 'records', 'note')).length
  const run = startNotesRaw(startOptions(dir, { PORT: String(await freePort()) }))
  assert.equal(await exitOf(run), 78)
  assert.match(run.output(), /did not match/)
  assert.match(run.output(), /records\/note\/link\.json/)
  assert.equal(fs.existsSync(path.join(dir, 'accounts')), false)
  assert.equal(fs.readdirSync(path.join(dir, 'records', 'note')).length, before)
})

test('a copy that fails for another reason says so in one line, leaves the originals, and exits 78', async (t) => {
  if (process.getuid?.() === 0) return t.skip('root can read a file with no permissions')
  const dir = tempFolder()
  const { pictureIds } = await makeOldStore(dir, { notes: 3, folders: 1, pictures: 3, summaries: 0 })
  const locked = path.join(dir, 'assets', pictureIds[0])
  fs.chmodSync(locked, 0o000)
  t.after(() => fs.chmodSync(locked, 0o600))
  const run = startNotesRaw(startOptions(dir, { PORT: String(await freePort()) }))
  assert.equal(await exitOf(run), 78)
  const lines = run.output().trim().split('\n')
  assert.equal(lines.length, 1, 'no stack trace')
  assert.match(lines[0], /could not be copied \(EACCES\)\. The originals were not touched/)
  assert.equal(fs.existsSync(path.join(dir, 'accounts')), false)
})

test('an AI key with a space inside stops the start with 78, naming the setting and never the value', async () => {
  const dir = tempFolder()
  const run = startNotesRaw({ ...startOptions(dir, { PORT: String(await freePort()) }), ANTHROPIC_API_KEY: 'sk-ant-KEYVALUE broken' })
  assert.equal(await exitOf(run), 78)
  assert.match(run.output(), /ANTHROPIC_API_KEY must not contain spaces or control characters/)
  assert.ok(!run.output().includes('KEYVALUE'))
})

test('a missing admin id exits 78 too, and the service file does not restart on 78', async () => {
  const dir = tempFolder()
  const options = startOptions(dir, { PORT: String(await freePort()) })
  delete options.TIDAL_ADMIN_ACCOUNT_ID
  const run = startNotesRaw({ ...options, TIDAL_ADMIN_ACCOUNT_ID: '' })
  assert.equal(await exitOf(run), 78)
  assert.match(run.output(), /TIDAL_ADMIN_ACCOUNT_ID/)
  const unit = fs.readFileSync(new URL('../deploy/notes.service', import.meta.url), 'utf8')
  assert.match(unit, /^RestartPreventExitStatus=78$/m)
  // Node 24, with --expose-gc so memory goes back straight after a summary; the drop-in says the same.
  const start = /^ExecStart=\/opt\/node24\/bin\/node --expose-gc \/opt\/notes\/server\/server\.mjs$/m
  assert.match(unit, start)
  assert.match(fs.readFileSync(new URL('../deploy/notes-accounts.conf', import.meta.url), 'utf8'), start)
})
