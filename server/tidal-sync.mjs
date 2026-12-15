/**
 * Notes' side of Tidal's shared list of subjects, for every account that has a grant.
 *
 * A subject is a top-level notebook (a folder with no parentId). Each round sends Tidal one account's notebooks (and
 * the ones deleted) and makes the changes it asks for, written as ordinary records so every device of that account
 * picks them up on its next sync. Subfolders are sent with topLevel: false, so Tidal never makes one a subject.
 * Removing a subject removes its subfolders too and moves the notes in all of them to the Trash, as deleting it in
 * the app does. The top-level Templates notebook is never a subject.
 *
 * What Tidal sends back is checked like anything from a browser (checkActions): only known kinds, names and colours
 * within their limits, folders that exist in this account. Anything else is dropped with a log line, never applied.
 * A round only ever touches the store it is given, so one account's round cannot reach another's notes.
 */
import path from 'node:path'
import { refusalOf } from './tidal-client.mjs'

export { ACTIVE_DAYS } from './accounts.mjs'
export const ROUND_EVERY_MS = 15_000
export const MAX_NAME = 80
export const MAX_ACTIONS = 500
// A name's padding is not stored as a limit of its own, but it may not be used to make a huge one.
const MAX_RAW_NAME = 200
const MAX_ID = 200
const COLOUR = /^#[0-9a-f]{6}$/i
const KINDS = ['create', 'update', 'remove']
const TIDAL_WRITER = 'tidal'

const keyOf = (kind, id) => `${kind}:${id}`
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/* ---------- What Tidal may ask for ---------- */

/**
 * The actions in Tidal's reply that are fit to apply, and a reason for each one that is not. `dropped` holds reasons
 * only (never names or ids from Tidal), one for each dropped action.
 *
 * @param {unknown} raw `actions` as Tidal sent it
 * @param {{ index: Map<string, { deleted: boolean }> }} store this account's store
 * @returns {{ create: object[], update: object[], remove: object[], dropped: string[] }}
 */
export function checkActions(raw, store) {
  const out = { create: [], update: [], remove: [], dropped: [] }
  if (!isObject(raw)) {
    out.dropped.push('actions: not an object')
    return out
  }
  const live = (id) => store.index.get(keyOf('notebook', id))?.deleted === false
  for (const key of Object.keys(raw)) if (!KINDS.includes(key)) out.dropped.push('unknown action kind')

  for (const kind of KINDS) {
    const list = raw[kind]
    if (list === undefined) continue
    if (!Array.isArray(list)) {
      out.dropped.push(`${kind}: not a list`)
      continue
    }
    for (let n = MAX_ACTIONS; n < list.length; n++) out.dropped.push(`${kind}: over the limit of ${MAX_ACTIONS}`)
    for (const a of list.slice(0, MAX_ACTIONS)) {
      const drop = (why) => out.dropped.push(`${kind}: ${why}`)
      if (!isObject(a)) {
        drop('not an action')
        continue
      }
      if (typeof a.id !== 'string' || a.id.length < 1 || a.id.length > MAX_ID) {
        drop('bad id')
        continue
      }
      if (kind === 'remove') {
        if (live(a.id)) out.remove.push({ id: a.id })
        else drop('unknown folder')
        continue
      }
      if (typeof a.name !== 'string' || a.name.length > MAX_RAW_NAME || a.name.trim().length < 1 || a.name.trim().length > MAX_NAME) {
        drop('bad name')
        continue
      }
      if (typeof a.color !== 'string' || !COLOUR.test(a.color)) {
        drop('bad colour')
        continue
      }
      if (typeof a.updatedAt !== 'number' || !Number.isFinite(a.updatedAt) || !(a.updatedAt > 0)) {
        drop('bad time')
        continue
      }
      if (kind === 'update' && !live(a.id)) {
        drop('unknown folder')
        continue
      }
      // Never overwrite a notebook that is already there (for example one renamed to "Templates").
      if (kind === 'create' && live(a.id)) {
        drop('folder exists')
        continue
      }
      out[kind].push({ id: a.id, name: a.name, color: a.color, updatedAt: a.updatedAt })
    }
  }
  return out
}

/** "update: unknown folder x2, create: bad colour": the reasons with how often, and nothing that came from Tidal. */
function describe(dropped) {
  const counts = new Map()
  for (const reason of dropped) counts.set(reason, (counts.get(reason) ?? 0) + 1)
  return [...counts].map(([reason, n]) => (n > 1 ? `${reason} x${n}` : reason)).join(', ')
}

/* ---------- One account's folders ---------- */

async function tidalSnapshot(store) {
  const items = []
  const deleted = []
  for (const entry of store.index.values()) {
    if (entry.kind !== 'notebook') continue
    if (entry.deleted) {
      deleted.push(entry.id)
      continue
    }
    const nb = await store.readData('notebook', entry.id)
    if (!nb || typeof nb.name !== 'string') continue
    const topLevel = !nb.parentId
    if (topLevel && nb.name.trim().toLowerCase() === 'templates') continue
    items.push({
      id: entry.id,
      name: nb.name,
      color: nb.color ?? null,
      topLevel,
      updatedAt: Number(nb.updatedAt) || entry.updatedAt,
      seq: entry.seq,
    })
  }
  return { items, deleted }
}

/** A notebook and every subfolder below it, by the parentId in the records. A repeat ends the walk. */
async function tidalSubtree(store, rootId) {
  const kids = new Map()
  for (const e of store.index.values()) {
    if (e.kind !== 'notebook' || e.deleted) continue
    const parent = (await store.readData('notebook', e.id))?.parentId
    if (typeof parent !== 'string' || !parent) continue
    if (!kids.has(parent)) kids.set(parent, [])
    kids.get(parent).push(e.id)
  }
  const found = new Set([rootId])
  const queue = [rootId]
  while (queue.length) {
    for (const id of kids.get(queue.shift()) ?? []) {
      if (found.has(id)) continue
      found.add(id)
      queue.push(id)
    }
  }
  return found
}

/** Writes the checked actions as records; returns how many of them changed something. Runs inside a turn of the store. */
async function tidalApply(store, actions, snapshot) {
  const seqAtSnapshot = new Map(snapshot.items.map((i) => [i.id, i.seq]))
  const now = Date.now()
  let wrote = false
  let applied = 0
  const put = async (kind, id, data, updatedAt, deleted = false) => {
    await store.writeRecord({ kind, id, seq: store.counter + 1, updatedAt, deleted, writer: TIDAL_WRITER }, data)
    wrote = true
  }

  for (const a of actions.create) {
    // Checked again here: the folder may have appeared since the actions were checked.
    if (store.index.get(keyOf('notebook', a.id))?.deleted === false) continue
    await put('notebook', a.id, { id: a.id, name: a.name, color: a.color, createdAt: now, updatedAt: a.updatedAt }, a.updatedAt)
    applied += 1
  }
  for (const a of actions.update) {
    const entry = store.index.get(keyOf('notebook', a.id))
    // Edited on a device since the snapshot: leave it, and Tidal sorts it out next round.
    if (!entry || entry.deleted || entry.seq !== seqAtSnapshot.get(a.id)) continue
    const nb = await store.readData('notebook', a.id)
    if (!nb) continue
    await put('notebook', a.id, { ...nb, name: a.name, color: a.color, updatedAt: a.updatedAt }, a.updatedAt)
    applied += 1
  }
  for (const a of actions.remove) {
    const entry = store.index.get(keyOf('notebook', a.id))
    if (!entry || entry.deleted) continue
    const gone = await tidalSubtree(store, a.id)
    for (const id of gone) await put('notebook', id, null, now, true)
    for (const e of [...store.index.values()]) {
      if (e.kind !== 'note' || e.deleted) continue
      const note = await store.readData('note', e.id)
      if (!note?.meta || !gone.has(note.meta.notebookId) || note.meta.trashedAt != null) continue
      await put('note', e.id, { ...note, meta: { ...note.meta, trashedAt: now, updatedAt: now } }, now)
    }
    applied += 1
  }
  if (wrote) await store.syncLog()
  return applied
}

/**
 * One round for one account: this store's notebooks go to Tidal with this grant, and what comes back is checked and applied.
 * Returns the number of actions applied. Throws when the call failed (`.refusal` is 'revoked', 'declined' or 'deleted'
 * when Tidal ended the grant, and null for any other failure), so the caller decides what an error means.
 *
 * @param {object} store the account's store
 * @param {string} grant the account's grant
 * @param {{ reconcileNotes: Function }} client
 * @param {{ id?: string }} [who] the account id for the log (default: the store's folder name)
 */
export async function accountRound(store, grant, client, { id = path.basename(store.dir) } = {}) {
  const snapshot = await store.inTurn(() => tidalSnapshot(store))
  const reply = await client.reconcileNotes(grant, { items: snapshot.items.map(({ seq, ...item }) => item), deleted: snapshot.deleted })
  const refusal = refusalOf(reply)
  if (reply?.status !== 200) {
    throw Object.assign(new Error(refusal ? `Tidal ended the grant (${refusal})` : `Tidal answered ${reply?.status}`), { refusal })
  }
  const actions = reply.body?.actions
  if (!isObject(actions)) throw Object.assign(new Error('Tidal answered with something unexpected'), { refusal: null })
  // Checked and applied in one turn, so the folders checked against are the ones written to.
  return store.inTurn(async () => {
    const checked = checkActions(actions, store)
    if (checked.dropped.length) console.warn(`Dropped ${checked.dropped.length} actions from Tidal for account ${id} (${describe(checked.dropped)}).`)
    return tidalApply(store, checked, snapshot)
  })
}

/* ---------- Every account, one after another ---------- */

/**
 * Starts the rounds: every `every` ms each account in `accounts.active()` is synced, one after another, each in its own
 * try, so one account failing never stops the next. `soon(id)` runs that account alone after `soonMs` (a second): at
 * most one is waiting for an account at a time. A round that applied actions runs once more, to tell Tidal how it went.
 * A refusal from Tidal (revoked, declined, deleted) ends the account, if it still holds the grant the round was for.
 * The timers never keep the process alive. `first`, `soonMs` and `now` are for the tests.
 *
 * @param {{ accounts: object, client: object, every?: number, first?: number, soonMs?: number, now?: () => number }} options
 * @returns {{ soon: (id: string) => void, stop: () => void }}
 */
export function startTidalRounds({ accounts, client, every = ROUND_EVERY_MS, first = 2000, soonMs = 1000, now = Date.now }) {
  let stopped = false
  let timer = null
  const running = new Set()
  const waiting = new Map()
  // The last error logged for each account, so a long outage is one line and its end another.
  const lastError = new Map()

  async function runAccount(entry) {
    const { id, grant } = entry
    if (!grant || stopped) return
    // A round for this account is still going: look again soon.
    if (running.has(id)) return soon(id)
    running.add(id)
    try {
      const store = await accounts.storeFor(id)
      if ((await accountRound(store, grant, client, { id })) > 0) await accountRound(store, grant, client, { id })
      if (lastError.delete(id)) console.log(`Syncing subjects with Tidal again for account ${id}.`)
    } catch (err) {
      if (err?.refusal) {
        lastError.delete(id)
        // The account may have signed in again (a new grant) while Tidal was answering: that answer is about the old grant.
        if (accounts.get(id)?.grant === grant) {
          console.log(`Tidal ended an account's access (${err.refusal}); its sessions are signed out.`)
          await accounts.endAccount(id, err.refusal).catch((saveErr) => console.error(`An account could not be signed out (${saveErr?.code ?? saveErr?.message}).`))
        }
      } else {
        const message = err?.message ?? String(err)
        if (lastError.get(id) !== message) console.warn(`Could not sync subjects with Tidal for account ${id} (${message}).`)
        lastError.set(id, message)
      }
    } finally {
      running.delete(id)
    }
  }

  const activeEntry = (id) => accounts.active(now()).find((entry) => entry.id === id)

  function soon(id) {
    if (stopped || waiting.has(id)) return
    const wake = setTimeout(() => {
      waiting.delete(id)
      const entry = activeEntry(id)
      if (entry) runAccount(entry)
    }, soonMs)
    wake.unref?.()
    waiting.set(id, wake)
  }

  async function pass() {
    for (const entry of accounts.active(now())) {
      if (stopped) return
      await runAccount(entry)
    }
  }

  function schedule(delay) {
    timer = setTimeout(async () => {
      try {
        await pass()
      } catch (err) {
        console.error(`A round of subjects with Tidal failed (${err?.message ?? err}).`)
      } finally {
        if (!stopped) schedule(every)
      }
    }, delay)
    timer.unref?.()
  }
  schedule(first)

  return {
    soon,
    stop() {
      stopped = true
      clearTimeout(timer)
      for (const wake of waiting.values()) clearTimeout(wake)
      waiting.clear()
    },
  }
}
