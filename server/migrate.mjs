/**
 * The first start of the accounts server: the old single store (NOTES_DATA/records, assets, summaries,
 * index.jsonl, meta.json) is copied into the admin's folder, NOTES_DATA/accounts/<admin id>/. The originals are
 * only ever read. The copy is made beside the real place, checked against the originals, and only then renamed
 * into place, so a start that stops half way leaves nothing that is used.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { ACCOUNT_ID } from './config.mjs'

/** The copy does not match the originals. The server must not start on it. */
export class MigrationError extends Error {}

const DIRECTORIES = ['records', 'assets', 'summaries']
const FILES = ['index.jsonl', 'meta.json']
const PARTS = [...DIRECTORIES, ...FILES]

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * A symlink, pipe or socket inside the store would be neither copied nor counted, so the check would pass on an
 * incomplete copy. It stops the start instead. Nothing is followed.
 */
function refuseOdd(base, full) {
  const relative = path.relative(base, full).split(path.sep).join('/')
  return new MigrationError(`${relative.split('/')[0]} holds something that is not a file or a folder: ${relative}`)
}

/** Every regular file under `dir`, as paths relative to `base`, with `/` as the separator. */
async function filesUnder(base, dir) {
  const found = []
  let entries
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') return found
    throw err
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) found.push(...(await filesUnder(base, full)))
    else if (entry.isFile()) found.push(path.relative(base, full).split(path.sep).join('/'))
    else throw refuseOdd(base, full)
  }
  return found
}

/** What each part of a store holds: how many files, how many bytes, and one hash over their names and contents. */
async function measure(dir) {
  const parts = {}
  for (const part of PARTS) {
    const stat = await fsp.lstat(path.join(dir, part)).catch(() => null)
    if (stat && !stat.isFile() && !stat.isDirectory()) throw refuseOdd(dir, path.join(dir, part))
    const files = DIRECTORIES.includes(part) ? await filesUnder(dir, path.join(dir, part)) : stat ? [part] : []
    files.sort()
    const lines = []
    let bytes = 0
    for (const file of files) {
      bytes += (await fsp.stat(path.join(dir, file))).size
      lines.push(`${file}\t${await sha256File(path.join(dir, file))}`)
    }
    parts[part] = { count: files.length, bytes, lines }
  }
  return parts
}

function summarise(parts) {
  const lines = PARTS.flatMap((part) => parts[part].lines).sort()
  return {
    records: parts.records.count,
    assets: parts.assets.count,
    summaries: parts.summaries.count,
    bytes: PARTS.reduce((sum, part) => sum + parts[part].bytes, 0),
    hash: crypto.createHash('sha256').update(lines.join('\n')).digest('hex'),
  }
}

/** Counts per part, bytes and one hash for the parts of the store in `dir`. */
export async function fingerprint(dir) {
  return summarise(await measure(dir))
}

/** The parts whose files, bytes or contents are not the same in both. */
function differing(a, b) {
  return PARTS.filter(
    (part) => a[part].count !== b[part].count || a[part].bytes !== b[part].bytes || a[part].lines.join('\n') !== b[part].lines.join('\n'),
  )
}

const exists = (file) =>
  fsp.access(file).then(
    () => true,
    () => false,
  )

/** Flushes a file, or a folder's own entry (a new file name, a rename), to disk. */
async function syncPath(file) {
  const handle = await fsp.open(file, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** Byte-identical, and on disk before the copy is checked, so that what is checked is what a restart will find. */
async function copyFlushed(from, to) {
  await fsp.copyFile(from, to)
  await syncPath(to)
}

async function copyTree(base, from, to) {
  await fsp.mkdir(to, { recursive: true, mode: 0o700 })
  for (const entry of await fsp.readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name)
    const target = path.join(to, entry.name)
    if (entry.isDirectory()) await copyTree(base, source, target)
    else if (entry.isFile()) await copyFlushed(source, target)
    else throw refuseOdd(base, source)
  }
  await syncPath(to)
}

/**
 * Copies the old store into the admin's folder, once. `afterCopy(dir)` is for tests only: it runs on the copy
 * before it is checked.
 *
 * @returns {Promise<{ copied: false } | { copied: true, records: number, assets: number, summaries: number, bytes: number, hash: string }>}
 */
export async function copyOldStore(dataDir, adminId, { afterCopy } = {}) {
  // The id becomes a folder name, so it is checked here too, whatever read it.
  if (!ACCOUNT_ID.test(adminId)) throw new Error('The admin id is not a lowercase UUID.')
  const accounts = path.join(dataDir, 'accounts')
  const partial = path.join(dataDir, 'accounts.partial')

  if (await exists(accounts)) return { copied: false }

  // A copy that was cut short is never used: it is thrown away and made again from the originals.
  await fsp.rm(partial, { recursive: true, force: true })

  if (!(await exists(path.join(dataDir, 'records')))) {
    await fsp.mkdir(accounts, { recursive: true, mode: 0o700 })
    return { copied: false }
  }

  const target = path.join(partial, adminId)
  await fsp.mkdir(target, { recursive: true, mode: 0o700 })
  for (const part of PARTS) {
    const source = path.join(dataDir, part)
    const stat = await fsp.lstat(source).catch(() => null)
    if (stat && !stat.isFile() && !stat.isDirectory()) throw refuseOdd(dataDir, source)
    if (stat?.isDirectory()) await copyTree(dataDir, source, path.join(target, part))
    else if (stat?.isFile()) await copyFlushed(source, path.join(target, part))
  }
  await syncPath(target)
  await syncPath(partial)
  if (afterCopy) await afterCopy(target)

  const original = await measure(dataDir)
  const copy = await measure(target)
  const wrong = differing(original, copy)
  if (wrong.length) {
    throw new MigrationError(`${wrong.join(', ')} differ between the originals and the copy in ${partial}`)
  }

  // One rename puts the whole copy in place at once.
  await fsp.rename(partial, accounts)
  await syncPath(dataDir)
  return { copied: true, ...summarise(copy) }
}
