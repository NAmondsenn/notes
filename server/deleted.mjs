/**
 * Accounts Tidal has deleted (section 6.4 of the accounts design). Tidal keeps a list of them for 90 days; this asks
 * for it once an hour. From the day Tidal lists an account its sessions here end; seven days later its folder of notes
 * goes too, so a mistake can still be put right from the backups in that week. Only Tidal's explicit list ever
 * deletes anything: a failed call, an odd reply or an id that is not a lowercase UUID removes nothing, and the
 * admin's folder is never removed.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { ACCOUNT_ID } from './config.mjs'

export const DELETE_AFTER_MS = 7 * 24 * 60 * 60 * 1000
const FIRST_AFTER_MS = 60_000
const EVERY_MS = 60 * 60 * 1000

/** When Tidal deleted the account, in milliseconds: a number of ms or an ISO string; null for anything else. */
function deletedAtOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

/**
 * Asks Tidal for the deleted accounts and acts on each: under seven days, its sessions end and its notes stay; from
 * seven days, its notes, its entry and its sessions go. Returns the ids whose notes were removed.
 *
 * @param {{ client: object, accounts: object, dataDir: string, adminId: string, now?: number }} options
 * @returns {Promise<string[]>}
 */
export async function sweepDeletedAccounts({ client, accounts, dataDir, adminId, now = Date.now() }) {
  let reply
  try {
    reply = await client.deletedAccounts()
  } catch (err) {
    console.log(`Tidal could not be reached for the deleted accounts (${err?.name ?? 'error'}); nothing was removed.`)
    return []
  }
  if (reply?.status !== 200 || !Array.isArray(reply.body?.accounts)) {
    console.log(`Tidal's list of deleted accounts could not be used (${reply?.status}); nothing was removed.`)
    return []
  }
  const root = path.join(dataDir, 'accounts')
  const removed = []
  for (const item of reply.body.accounts) {
    const id = item?.id
    // Checked before the id is used as a folder name or looked up anywhere.
    if (typeof id !== 'string' || !ACCOUNT_ID.test(id)) continue
    const deletedAt = deletedAtOf(item.deletedAt)
    if (deletedAt === null) continue
    if (id === adminId) {
      console.log('Tidal lists the admin account as deleted; its notes are kept.')
      continue
    }
    try {
      const entry = accounts.get(id)
      // Signed out from the first sweep that sees it, and before anything is removed.
      if (entry && !entry.ended) await accounts.endAccount(id, 'deleted')
      if (now - deletedAt < DELETE_AFTER_MS) continue
      const folder = path.join(root, id)
      if (path.dirname(folder) !== root) continue
      // Tidal lists an account for 90 days, so most sweeps meet one that is already gone: nothing to do, nothing to say.
      const existed = accounts.get(id) !== undefined || (await fsp.stat(folder).catch(() => null)) !== null
      if (!existed) continue
      await accounts.closeStore(id)
      await fsp.rm(folder, { recursive: true, force: true })
      await accounts.forget(id)
      removed.push(id)
      console.log(`Removed the notes of a deleted account (${id}).`)
    } catch (err) {
      // It stays on the list, so the next hour tries again.
      console.error(`The notes of deleted account ${id} could not be removed (${err.code ?? err.message}).`)
    }
  }
  return removed
}

/**
 * Runs the sweep a minute after the start and then every hour. `firstMs` and `everyMs` are for the tests. The timers
 * are unref'd, so they never keep the server (or a test) running. Returns a function that stops them.
 *
 * @param {{ client: object, accounts: object, dataDir: string, adminId: string, firstMs?: number, everyMs?: number }} ctx
 */
export function startDeletedSweep({ firstMs = FIRST_AFTER_MS, everyMs = EVERY_MS, ...ctx }) {
  let running = false
  let stopped = false
  const run = async () => {
    // One sweep at a time, even if an hour's sweep is slow.
    if (running || stopped) return
    running = true
    try {
      await sweepDeletedAccounts(ctx)
    } catch (err) {
      console.error(`The sweep of deleted accounts failed (${err?.message ?? err}).`)
    } finally {
      running = false
    }
  }
  let every = null
  const first = setTimeout(() => {
    run()
    every = setInterval(run, everyMs)
    every.unref()
  }, firstMs)
  first.unref()
  return () => {
    stopped = true
    clearTimeout(first)
    clearInterval(every)
  }
}
