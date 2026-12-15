/**
 * Who has signed in to Notes, and the sign-in sessions of their devices.
 *
 * Two files in NOTES_DATA, both mode 0600 and written whole with writeAtomic, one after another through a single queue:
 *   accounts.json  { accounts: { [id]: Entry } }                  what Tidal told us about each account, and its grant
 *   sessions.json  { sessions: [{ hash, accountId, created, lastSeen }] }   one per signed-in device; only a hash of the token
 * A session token is 32 random bytes that exist only in the browser's cookie. Every sign-in makes a new one (a token
 * that came with the request is never reused), so a token planted in someone's browser is never the one they end up with.
 */
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { openStore, writeAtomic, sha } from './store.mjs'
import { ACCOUNT_ID } from './config.mjs'
import { refusalOf } from './tidal-client.mjs'

export const SESSION_DAYS = 90
// Tidal is asked about an account only while it has been used this recently (see active).
export const ACTIVE_DAYS = 30
const DAY = 24 * 60 * 60 * 1000
const SESSION_MS = SESSION_DAYS * DAY
// A session's lastSeen moves forward at most once a day, so a busy device is not a disk write on every request.
const SLIDE_AFTER = DAY
const KEEP_SESSIONS = 50
const TOUCH_SAVE_EVERY = 60 * 60 * 1000
const STATUSES = new Set(['pending', 'approved', 'declined'])
const ROLES = new Set(['admin', 'user'])
const NAME_MAX = 200
// Tidal is asked about an account at most this often.
const CHECK_EVERY = 60_000

/** What a good `account` from Tidal looks like, or null. Anything else is a refusal, so nothing odd is stored or used as a path. */
export function checkedAccount(account) {
  if (!account || typeof account !== 'object') return null
  const { id, username, displayName, status, role } = account
  if (typeof id !== 'string' || !ACCOUNT_ID.test(id)) return null
  if (typeof username !== 'string' || typeof displayName !== 'string') return null
  if (username.length > NAME_MAX || displayName.length > NAME_MAX) return null
  if (!STATUSES.has(status) || !ROLES.has(role)) return null
  return { id, username, displayName, status, role }
}

/** The JSON in `file`, or `fallback` when there is no such file. A file that is there but is not what it should be stops the start. */
async function readJson(file, fallback) {
  let text
  try {
    text = await fsp.readFile(file, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return fallback
    throw err
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${path.basename(file)} is not valid JSON; it was not changed.`)
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * @param {string} dataDir NOTES_DATA
 * @param {{ adminId: string, client?: object, now?: () => number, onNotebookChange?: (id: string) => void }} options `client` is the Tidal client (used by checkStatus); `onNotebookChange` is told which account changed a notebook
 */
export async function openAccounts(dataDir, { adminId, client, now = Date.now, onNotebookChange = () => {} }) {
  const ACCOUNTS = path.join(dataDir, 'accounts.json')
  const SESSIONS = path.join(dataDir, 'sessions.json')

  const accounts = new Map()
  const stored = await readJson(ACCOUNTS, { accounts: {} })
  for (const [id, entry] of Object.entries(isObject(stored.accounts) ? stored.accounts : {})) {
    // An id that is not a lowercase UUID is never kept, however it got into the file.
    if (ACCOUNT_ID.test(id) && isObject(entry)) accounts.set(id, { ended: null, grant: null, ...entry, id })
  }
  // Sessions by the hash of their token, oldest first.
  const sessions = new Map()
  const storedSessions = await readJson(SESSIONS, { sessions: [] })
  for (const s of Array.isArray(storedSessions.sessions) ? storedSessions.sessions : []) {
    if (isObject(s) && typeof s.hash === 'string' && accounts.has(s.accountId)) {
      sessions.set(s.hash, { hash: s.hash, accountId: s.accountId, created: Number(s.created) || 0, lastSeen: Number(s.lastSeen) || 0 })
    }
  }

  // One queue, so two saves never write the same file at once and the last one always holds the newest state.
  let queue = Promise.resolve()
  const lastSaved = new Map()
  function save({ accountsToo = true, sessionsToo = true } = {}) {
    const job = queue.then(async () => {
      if (accountsToo) await writeAtomic(ACCOUNTS, JSON.stringify({ accounts: Object.fromEntries(accounts) }, null, 2))
      if (sessionsToo) await writeAtomic(SESSIONS, JSON.stringify({ sessions: [...sessions.values()] }, null, 2))
    })
    queue = job.catch(() => {})
    return job
  }

  // Each account's notes: one store in accounts/<id>/, opened on first use and kept. The promise is cached, so two
  // requests arriving together open it once.
  const ACCOUNTS_DIR = path.join(dataDir, 'accounts')
  const stores = new Map()
  // A store that is being closed stays here until it has finished, so storeFor never opens a second store on the
  // folder while the first can still write to it.
  const closing = new Map()

  // Checks with Tidal under way, by account, and the last reason a check was logged for (so a long outage is one line).
  const checks = new Map()
  const logged = new Map()
  function logOnce(id, reason, line) {
    if (logged.get(id) === reason) return
    logged.set(id, reason)
    console.log(line)
  }

  async function check(entry) {
    const { id, grant } = entry
    // Counted as a check whatever happens, so a Tidal that is down is asked again in a minute, not at every request.
    entry.checkedAt = now()
    let reply
    try {
      reply = await client.account(grant)
    } catch (err) {
      logOnce(id, 'unreachable', `Tidal could not be reached to check an account (${err?.name ?? 'error'}); sessions go on.`)
      return
    }
    // The account may have signed in again (a new grant), ended or gone while Tidal was answering: that answer is about the old grant.
    const current = accounts.get(id)
    if (!current || current.grant !== grant || current.ended) return
    const reason = refusalOf(reply)
    if (reason) {
      logged.delete(id)
      console.log(`Tidal ended an account's access (${reason}); its sessions are signed out.`)
      await self.endAccount(id, reason)
      return
    }
    const account = reply?.status === 200 ? checkedAccount(reply.body?.account) : null
    // A 200 that names another account, or a declined one (that is a refusal's job), is not believed.
    if (!account || account.id !== id || account.status === 'declined') {
      logOnce(id, `odd ${reply?.status}`, `Tidal answered an account check with something unexpected (${reply?.status}); nothing was changed.`)
      return
    }
    logged.delete(id)
    const changed = current.username !== account.username || current.displayName !== account.displayName || current.status !== account.status
    current.username = account.username
    current.displayName = account.displayName
    current.status = account.status
    if (changed) await save({ sessionsToo: false })
  }

  function dropSessionsOf(id) {
    for (const [hash, s] of sessions) if (s.accountId === id) sessions.delete(hash)
  }

  const self = {
    get: (id) => accounts.get(id),

    /** Keeps the account and its grant and starts a session for this device; returns the session's token. */
    async signedIn({ account, grant }) {
      if (!ACCOUNT_ID.test(String(account?.id))) throw new TypeError('The account id is not a lowercase UUID.')
      if (!STATUSES.has(account.status)) throw new TypeError('The account status is not known.')
      const at = now()
      // The token reply is the sign-in check, so the account counts as checked now.
      accounts.set(account.id, {
        id: account.id,
        username: String(account.username),
        displayName: String(account.displayName),
        status: account.status,
        grant,
        checkedAt: at,
        lastUsedAt: at,
        ended: null,
      })
      lastSaved.set(account.id, at)
      const token = crypto.randomBytes(32).toString('base64url')
      sessions.set(sha(token), { hash: sha(token), accountId: account.id, created: at, lastSeen: at })
      // The newest 50 of this account's sessions stay.
      const mine = [...sessions.values()].filter((s) => s.accountId === account.id)
      for (const old of mine.slice(0, Math.max(0, mine.length - KEEP_SESSIONS))) sessions.delete(old.hash)
      await save()
      return token
    },

    /** Who this token belongs to, or null. `slide` is true when the session was last seen over a day ago (now saved), so the cookie should be renewed. */
    session(token) {
      if (typeof token !== 'string' || token === '') return null
      const hash = sha(token)
      const s = sessions.get(hash)
      if (!s) return null
      const at = now()
      const entry = accounts.get(s.accountId)
      if (!entry || entry.ended) return null
      if (at - s.lastSeen > SESSION_MS) {
        sessions.delete(hash)
        save({ accountsToo: false }).catch((err) => console.error(err))
        return null
      }
      let slide = false
      if (at - s.lastSeen > SLIDE_AFTER) {
        s.lastSeen = at
        slide = true
        save({ accountsToo: false }).catch((err) => console.error(err))
      }
      return { accountId: s.accountId, slide }
    },

    /** Ends one device's session. */
    async endSession(token) {
      if (typeof token !== 'string' || !sessions.delete(sha(token))) return
      await save({ accountsToo: false })
    },

    /** Tidal has ended this account's grant: every session of it ends, and the entry says why. */
    async endAccount(id, reason) {
      const entry = accounts.get(id)
      if (!entry) return
      entry.ended = { reason, at: now() }
      entry.grant = null
      dropSessionsOf(id)
      await save()
    },

    /** Removes the account and its sessions altogether (a deleted account). */
    async forget(id) {
      const had = accounts.delete(id)
      lastSaved.delete(id)
      dropSessionsOf(id)
      if (had) await save()
    },

    /**
     * Asks Tidal about the account (key and grant), at most once a minute and one call at a time. A 200 updates the
     * name and status; only an explicit refusal (revoked, declined, deleted) ends the sessions. A network error, a
     * 5xx, a 401, a 403 "pending" or anything odd changes nothing but the time of the check, so Tidal being down
     * never signs anyone out. Never rejects; the promise resolves when the check is over.
     */
    checkStatus(id) {
      const running = checks.get(id)
      if (running) return running
      const entry = accounts.get(id)
      if (!entry || entry.ended || !entry.grant) return Promise.resolve()
      if (now() - entry.checkedAt < CHECK_EVERY) return Promise.resolve()
      // A failed save must not become an unhandled rejection: most callers do not wait for the check.
      const job = check(entry)
        .catch((err) => console.error(`The status of an account could not be saved (${err.code ?? err.message}).`))
        .finally(() => checks.delete(id))
      checks.set(id, job)
      return job
    },

    /** Notes that the account was used. Saved at most once an hour. */
    touch(id) {
      const entry = accounts.get(id)
      if (!entry) return
      const at = now()
      entry.lastUsedAt = at
      if (at - (lastSaved.get(id) ?? 0) < TOUCH_SAVE_EVERY) return
      lastSaved.set(id, at)
      save({ sessionsToo: false }).catch((err) => console.error(err))
    },

    /** Accounts Tidal's rounds are for: approved, not ended, with a grant, and used in the last ACTIVE_DAYS days. */
    active(at = now()) {
      return [...accounts.values()].filter(
        (entry) => !entry.ended && entry.grant && entry.status === 'approved' && at - (Number(entry.lastUsedAt) || 0) <= ACTIVE_DAYS * DAY,
      )
    },

    /**
     * This account's store, opened on first use. The id is checked as a lowercase UUID, and the folder must sit
     * directly inside accounts/, before anything is made on disk.
     */
    storeFor(id) {
      if (typeof id !== 'string' || !ACCOUNT_ID.test(id)) return Promise.reject(new TypeError('The account id is not a lowercase UUID.'))
      const dir = path.join(ACCOUNTS_DIR, id)
      if (path.dirname(dir) !== ACCOUNTS_DIR) return Promise.reject(new TypeError('The account folder is outside accounts/.'))
      // A deleted account's folder is not opened or made again: a request that got past the session check just
      // before the account ended must not bring the folder back while (or after) it is removed. Never the admin's:
      // a stored ending for him must not stop the start-up, and his folder is never deleted anyway.
      if (id !== adminId && accounts.get(id)?.ended?.reason === 'deleted') {
        return Promise.reject(Object.assign(new Error('Sign in first.'), { status: 401 }))
      }
      // The folder is shut first by whoever is closing it; only then is it opened again.
      const closingNow = closing.get(id)
      if (closingNow) return closingNow.then(() => self.storeFor(id), () => self.storeFor(id))
      let opening = stores.get(id)
      if (!opening) {
        opening = openStore(dir, { onNotebookChange: () => onNotebookChange(id) })
        stores.set(id, opening)
        // A store that failed to open is not kept, so the next request tries again.
        opening.catch(() => {
          if (stores.get(id) === opening) stores.delete(id)
        })
      }
      return opening
    },

    /** Closes the account's store (after its pending changes) and forgets it; the next storeFor waits for that, then opens it afresh. */
    closeStore(id) {
      const running = closing.get(id)
      if (running) return running
      const opening = stores.get(id)
      if (!opening) return Promise.resolve()
      stores.delete(id)
      // The close is the store's last turn: everything queued before it finishes first, and a request that still
      // holds the store afterwards is refused with a 503, not left to fail on a shut log.
      const job = (async () => {
        const store = await opening.catch(() => null)
        if (store) await store.inTurn(() => store.close())
      })().finally(() => closing.delete(id))
      closing.set(id, job)
      return job
    },

    /** Closes every open store; the server does this on the way out. */
    async closeAll() {
      await Promise.allSettled([...stores.keys()].map((id) => self.closeStore(id)))
    },

    /** Resolves when every save so far has been written; the server waits for it before it exits. */
    flush: () => queue,

    isAdmin: (id) => id === adminId,

    publicAccount(id) {
      const entry = accounts.get(id)
      if (!entry) return null
      return {
        id: entry.id,
        username: entry.username,
        displayName: entry.displayName,
        status: entry.status,
        role: id === adminId ? 'admin' : 'user',
      }
    },
  }
  return self
}
