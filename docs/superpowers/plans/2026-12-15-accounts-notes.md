# Notes accounts through Tidal: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Notes loses its shared password: people sign in through Tidal, each account has its own notes on the server and in the browser, visitors see a numbers-only live preview, and Nathaniel's 34 notes, 11 folders, 204 pictures and any unsent edits on his devices carry over intact.

**Architecture:** The one-file server is split into small modules under `server/` (store, accounts, sign-in, Tidal rounds, migration, preview) with `server/server.mjs` left as routes and start-up. Every account gets the single store it has today, in `NOTES_DATA/accounts/<id>/`; the old store is copied (never moved) into the admin's folder on first start. The page asks `/api/me` before opening any IndexedDB database, opens one database pair per account, and shows a preview front page with the sign-in card when signed out.

**Tech Stack:** Node 24 built-ins only on the server (`node:http`, `node:crypto`, `node:fs`), `node:test`; React 19, Tiptap 3, idb, Vite 8 with vite-plugin-pwa, Vitest 5 with jsdom and fake-indexeddb.

**Spec:** `/home/nathaniel/work/accounts/tidal/docs/superpowers/specs/2026-12-15-study-accounts-design.md` (section 13 is the fixed contract; read it before every task).

## Global Constraints

- Section 13 is final. Never change a name, route, header, cookie, reply shape or env variable from it: `/auth/start?via=password|google|signup`, `/auth/callback?code&state`, `notes_flow` (HMAC-signed `{state, verifier, exp}`, `HttpOnly`, `SameSite=Lax`, `Path=/auth`, `Secure` over HTTPS, 600 s), `notes_session` (host-only, `HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS, 90 days sliding, only a hash stored, never `Domain=`), `TIDAL_URL`, `TIDAL_PUBLIC_URL`, `TIDAL_APP_KEY`, `TIDAL_ADMIN_ACCOUNT_ID`, `SUMMARY_KEY`, `Authorization: Bearer <app key>`, `X-Tidal-Grant`, `POST /internal/connect/token`, `GET /internal/account`, `GET|POST /internal/timer`, `POST /internal/reconcile/notes`, `GET /internal/deleted-accounts`, `GET /api/me` → `{ account: { id, username, displayName, status, role } | null, tidalUrl }`, `GET /api/preview` with `Cache-Control: public, max-age=60`, `POST /api/logout`.
- `state` and the PKCE verifier are 32 random bytes, base64url (43 characters); `code_challenge` = base64url(SHA-256(verifier)). `/auth/start` is limited to 30 starts per address in 15 minutes. Redirect to `TIDAL_PUBLIC_URL/connect?app=notes&state=<s>&code_challenge=<c>&via=<v>`. Callback failures: 302 to `/?signin=failed` (reason logged, never shown).
- Sessions end only on a 403 `{ error: "grant_ended", reason }` with reason `revoked`, `declined` or `deleted`. A network error, a 5xx, a 401 `unknown_grant`, a 403 `pending` or anything unexpected changes nothing.
- Account ids are lowercase UUIDs, checked with `ACCOUNT_ID` (Task 3) before any use as a folder name.
- Removed: `NOTES_PASSWORD`, `TIDAL_SYNC_KEY`, `POST /api/login`, `deploy/notes-set-password`. No new packages. Server stays package-free.
- The old single store (`NOTES_DATA/records`, `assets`, `summaries`, `index.jsonl`, `meta.json`) is never written, moved or deleted by the new server.
- British spelling in code, comments and interface text; no em dashes; short comments that say why, in the style of `server/server.mjs`.
- Interface text fixed by the spec, verbatim: "Live preview · read only"; "Sign in with Tidal"; "Continue with Google"; "Create a Tidal account"; "Notes uses your Tidal account."; "Signing in didn't finish. Try again."; "Tidal can't be reached right now"; "Thanks for signing up, <name>. New sign-ups require admin approval. You will be signed in automatically once your account has been approved. In the meantime, you can view the live preview."; "N changes haven't reached the server. Sign out anyway?"; "You were signed out. N changes on this device haven't reached the server yet; sign in again as <name> to send them."
- Commits: short and plain, staging named files only, each message ending with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Work in `/home/nathaniel/work/accounts/notes` on branch `accounts`.
- **CT 109 load rules (2 cores; it has crashed before), for every verification step:**
  - Run `cat /proc/loadavg` first; if the first number is above 3, wait and check again before running anything.
  - Prefix every command with `nice -n 19 timeout 600`.
  - Server tests: `node --max-old-space-size=768 --test --test-concurrency=1 <files>`.
  - Page tests: `npx vitest run --maxWorkers=1 <files>`.
  - Never `assert.deepEqual`/`expect(...).toEqual` on DOM nodes or large objects; compare counts, ids, small key lists and hashes.
  - At most one full suite per task, never two suites at once, no repeat runs of a passing command.
  - Below, `RUN_NODE <files>` means `cat /proc/loadavg && nice -n 19 timeout 600 node --max-old-space-size=768 --test --test-concurrency=1 <files>` and `RUN_VITEST <files>` means `cat /proc/loadavg && nice -n 19 timeout 600 npx vitest run --maxWorkers=1 <files>`.

## Review Focus

1. **An old device with unsent edits.** His phone still holds the `folio` database with outbox entries and `folio.sync` `{ server, seq, token }` from the password version. Expected: his first sign-in as the admin adopts that database as is, keeps `server` and `seq`, drops the token, and sends every outbox entry. Pinned in Task 9 (`the admin adopts the existing database and its unsent changes`).
2. **Tidal down or odd while people are signed in.** Expected: a network error, 500, 401 `unknown_grant` or 403 `pending` from Tidal leaves every session working and sync answering. Pinned in Task 6 (`only revoked, declined and deleted end sessions`).
3. **A restart in the middle of the first-start copy.** Expected: a half-written copy is never used; the next start copies again from the untouched originals and checks the result. Pinned in Task 3 (`a copy cut short is thrown away and made again`).
4. **A bad account id from Tidal** (`../x`, upper case, empty). Expected: refused before any path is built; no folder appears outside `accounts/`. Pinned in Task 4 (`an account id that is not a lowercase UUID is refused`) and Task 6 (`a non-UUID id in the deleted list touches nothing`).
5. **A second account signing in on the admin's device while his kept database has unsent changes.** Expected: it gets its own database, never opens his, and his changes are sent at his next sign-in there. Pinned in Task 9 (`another account on that device never opens the old database` and `a kept database is sent on that account's next sign-in`).

---

## File structure

Server (all ES modules, package-free):

| File | Responsibility |
|---|---|
| `server/http.mjs` (new) | `send`, `readJson`, `readBytes`, `addressOf`, `isHttps`, `cookiesOf`, `setCookie`, `sameOrigin`, `rateLimit`, `SECURITY_HEADERS` (moved out of server.mjs) |
| `server/store.mjs` (new) | One store in one folder: index, counter, meta, log, records, pictures, summaries, `sync()` (moved out of server.mjs) |
| `server/config.mjs` (new) | `readConfig(env)`, `ACCOUNT_ID`; refuses bad settings |
| `server/tidal-client.mjs` (new) | Every call to Tidal over `TIDAL_URL`, and `refusalOf` |
| `server/migrate.mjs` (new) | First-start copy of the old store into the admin's folder, with the count and fingerprint check |
| `server/accounts.mjs` (new) | `accounts.json`, `sessions.json`, grants, status checks, `storeFor` |
| `server/auth.mjs` (new) | Flow cookie, `/auth/start`, `/auth/callback`, session cookie |
| `server/tidal-sync.mjs` (new) | Per-account subject rounds, action checks, round scheduler |
| `server/deleted.mjs` (new) | Hourly deleted-accounts sweep |
| `server/preview.mjs` (new) | Section 7 numbers, key facts count |
| `server/server.mjs` (modify) | Config, routes, static files, start-up, shutdown |
| `server/testing/fake-tidal.mjs` (new) | Reusable fake Tidal implementing 13.3 (plus `/api/auth-options`) |
| `server/testing/rig.mjs` (new) | `startNotes`, `signInAs`, `api`, `makeOldStore` fixture |
| `server/*.test.mjs` | One test file per module, plus `server/server.test.mjs` (kept, updated) |

Page:

| File | Responsibility |
|---|---|
| `src/lib/account.ts` (new) | `fetchMe`, database choice and adoption, per-account keys, unsent count, kept notices, forced and chosen sign-out, `boot`, `AccountContext` |
| `src/lib/db.ts`, `src/lib/assets.ts` (modify) | Open the current account's databases; `unsentCount`, `waitingCount` |
| `src/lib/sync.ts` (modify) | Cookie instead of token, per-account saved state, 401/403/507 handling |
| `src/lib/library.ts` (modify) | Per-account `folio.seeded` key |
| `src/lib/preview.ts` (new) | `fetchPreview`, `fetchAuthOptions` |
| `src/components/Front.tsx`, `src/components/SignInCard.tsx` (new) | Preview front page, sign-in card, waiting card |
| `src/main.tsx`, `src/App.tsx`, `src/components/Sidebar.tsx`, `src/components/SummaryPanel.tsx`, `src/editor/NoteView.tsx` (modify) | Boot by account, sign-out, account row, admin-only Summary |
| `vite.config.ts` (modify) | `/auth/` through the service worker and the dev proxy |

---

### Task 1: One store per folder

Move storage and sync out of `server/server.mjs` into a store that lives in any folder, so later tasks can open one per account. Behaviour and file layout stay byte-for-byte as today; the server still runs one store at `NOTES_DATA` in this task.

**Files:**
- Create: `server/http.mjs`, `server/store.mjs`, `server/store.test.mjs`
- Modify: `server/server.mjs` (lines 103-338 storage and sync, 672-738 pictures, 842-876 HTTP helpers)

**Interfaces:**
- Produces (`server/http.mjs`): `SECURITY_HEADERS`, `send(res, status, body, headers = {})`, `readJson(req, limit)`, `readBytes(req, limit)`, `addressOf(req)` and `LOOPBACK` moved unchanged from server.mjs. Also new, used from Task 4: `isHttps(req): boolean` (`x-forwarded-proto === 'https'` or `cf-visitor` contains `https`, as Tidal's `server/http.mjs`), `cookiesOf(req): Map<string, string>`, `setCookie(req, name, value, { path, maxAgeSecs }): string` (always `HttpOnly; SameSite=Lax`, `Secure` when `isHttps`, never `Domain=`), `sameOrigin(req): boolean`, `rateLimit({ windowMs, max }): { take(key: string, now: number): boolean }`.
- Produces (`server/store.mjs`): `writeAtomic(file, text)`, `sha(text): string`, `KINDS`, and
  ```js
  /** @returns {Promise<Store>} */
  export async function openStore(dir, { onNotebookChange = () => {} } = {})
  // Store: { dir, id: string, get counter(): number, index: Map<string, Entry>,
  //   inTurn(fn), sync(body) -> Promise<{ status, text }>, readData(kind, id), writeRecord(entry, data),
  //   syncLog(), assetFile(id), pictureBytes(): number, addPictureBytes(n), summaryFile(noteId), close(),
  //   meta, saveMeta() }   // meta and saveMeta are for the password code only, and go in Task 4
  ```
  `sync`, `writeRecord`, `parseChange`, `isEntry`, `entryOf`, `remember`, `rebuildIndexFromRecords`, `recordFile`, `summaryFile` keep today's logic, now on the store's own `index`, `counter`, `meta` and `log`. `openStore` writes `meta.json` only when it has no `id` (unknown fields such as the old `password` and `tokens` are left in the file untouched). `onNotebookChange()` is called where `scheduleTidal(1000)` is called today. `pictureBytes()` is the summed size of the picture files (not `.type`) in `assets/`, counted once at open.

- [ ] **Step 1: Write the failing tests** in `server/store.test.mjs` (unit, imports `openStore` directly, temp folders under `os.tmpdir()`):
  - `a store keeps its id and counter across reopening`: open, sync two notebooks and a note, close, reopen: `id` same, `counter === 3`, `sync({ since: 0 })` returns 3 changes.
  - `two stores in two folders never see each other`: write `notebook:a` in store A; `B.index.size === 0`; `B.id !== A.id`; B's `sync({ since: 0 })` has 0 changes.
  - `a store written by the old server opens unchanged`: build a folder with `openStore` then add `password` and `tokens` to its `meta.json` by hand (the live shape); reopen; `meta.json` bytes unchanged (SHA-256 before and after), `id` unchanged.
  - `pictureBytes counts picture files only`: two assets of 300 and 500 bytes plus their `.type` files → `pictureBytes() === 800`.
  - `a wrong server id still gets 409 with the store's id` (the reset rule from `sync()` as today).
- [ ] **Step 2: Run to see them fail.** `RUN_NODE server/store.test.mjs` → FAIL, cannot find `./store.mjs`.
- [ ] **Step 3: Move the code.** Create `server/http.mjs` and `server/store.mjs` as above; in `server/server.mjs` replace the module-level storage with `const store = await openStore(DATA, { onNotebookChange: () => scheduleTidal(1000) })` and pass `store` to `tidalSnapshot`, `tidalSubtree`, `tidalApply`, `asset`, `readSummary`, `summary` (each gains a first parameter `store`). Password checking keeps `meta.password` and `meta.tokens` exactly as today, through `store.meta` and `store.saveMeta()` (so from Task 3 it writes only the admin's copied `meta.json`, never the original; Task 4 deletes it).
- [ ] **Step 4: Run the new tests and the existing suite once.** `cat /proc/loadavg && TIDAL_SERVER=/nonexistent nice -n 19 timeout 600 node --max-old-space-size=768 --test --test-concurrency=1 server/store.test.mjs server/server.test.mjs` → all PASS with the five folder tests skipped (planner's call: `../tidal` is the sibling worktree, changing under its own plan; the folder logic is tested again on the fake in Task 7).
- [ ] **Step 5: Commit.**
  ```bash
  git add server/http.mjs server/store.mjs server/store.test.mjs server/server.mjs
  git commit -m "Move storage into a store that can live in any folder" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
  ```

**Data proof:** the reopen and old-meta tests show a store written by today's code opens with the same id, counter and bytes.

---

### Task 2: A fake Tidal and the Tidal client

One reusable fake of section 13.3 for every later server test, and the only module that talks to Tidal.

**Files:**
- Create: `server/testing/fake-tidal.mjs`, `server/tidal-client.mjs`, `server/tidal-client.test.mjs`
- Modify: `package.json` (`test:server` and `bundle` scripts)

**Interfaces:**
- Produces (`server/testing/fake-tidal.mjs`):
  ```js
  export const APP_KEY      // 'n'.repeat(40)
  export async function startFakeTidal({ appKey = APP_KEY } = {}) -> FakeTidal
  // FakeTidal: {
  //   url,
  //   addAccount({ id?, username?, displayName?, status = 'approved', role = 'user' }) -> account  // id from crypto.randomUUID()
  //   accounts: Map<id, account>,
  //   issueCode(accountId, challenge) -> code         // what POST /api/connect/approve does: 43-char base64url, 60 s, single use, bound to app 'notes'
  //   grantsOf(accountId) -> string[],
  //   endGrants(accountId, reason)                    // 'revoked' | 'declined' | 'deleted'; 'deleted' also removes the account and adds { id, deletedAt } to deleted
  //   deleted: { id, deletedAt }[],
  //   google: boolean,                                // answered by GET /api/auth-options
  //   reconcile: (accountId, body) => actions,        // default () => ({ create: [], update: [], remove: [] }); tests replace it
  //   timer: (accountId, app, body | null) => object, // default returns { timer: { active: false }, subjects: [] }
  //   fail: null | 'network' | number,                // 'network' destroys the socket; a number answers that status with {}
  //   seen: { method, path, headers, body, accountId }[],
  //   close()
  // }
  ```
  It implements exactly: Bearer app key on every `/internal/*` route (wrong or missing: 401 `{ error: "wrong_key" }`); 403 when `cf-connecting-ip` is present; `POST /internal/connect/token` `{ code, codeVerifier }` → 200 `{ account, grant }` or 400 `{ error: "invalid_code" }` for unknown, used, expired or verifier mismatch, the code used up even when the verifier is wrong; grant checks on per-account routes → 401 `{ error: "unknown_grant" }` or 403 `{ error: "grant_ended", reason }` (`pending` refused on all but `/internal/account`); `GET /internal/account` → `{ account }`; `GET /internal/timer?app=notes`, `POST /internal/timer`, `POST /internal/reconcile/notes` → `{ actions }`; `GET /internal/deleted-accounts` (key only) → `{ accounts }`; public `GET /api/auth-options` → `{ google }`.
- Produces (`server/tidal-client.mjs`):
  ```js
  export function tidalClient({ url, appKey, timeoutMs = 10_000 })
  // -> { token(code, codeVerifier), account(grant), timer(grant, body | null), reconcileNotes(grant, body),
  //      deletedAccounts(), authOptions() }
  // each resolves to { status: number, body: unknown } and rejects only on a network error or timeout
  export function refusalOf(reply) -> 'revoked' | 'declined' | 'deleted' | null
  ```
  `refusalOf` is non-null only for status 403, `body.error === 'grant_ended'` and one of the three reasons. `timer(grant, null)` is the GET; with a body it is the POST.

- [ ] **Step 1: Write the failing tests** in `server/tidal-client.test.mjs` (client against the fake):
  - `a code swaps once for the account and a grant`: `token()` → 200, `body.account.id` equals the added account, `body.grant` matches `/^[A-Za-z0-9_-]{43}$/`; the same code again → 400 `invalid_code`.
  - `a wrong verifier uses the code up`: wrong verifier → 400; right verifier after → 400.
  - `a grant alone or a key alone does nothing`: client with a wrong key → `account(grant)` 401; right key, made-up grant → 401 `unknown_grant`.
  - `refusalOf names only the three reasons`: after `endGrants(id, r)` for each of `revoked`, `declined`, `deleted` → `refusalOf` returns `r`; for a pending account's timer call (403 `pending`), a 401, a 500 and a 200 → `null`.
  - `a request through the tunnel is refused`: raw fetch with `cf-connecting-ip` → 403.
  - `deletedAccounts needs only the key`: → 200 `{ accounts: [...] }` listing an account after `endGrants(id, 'deleted')`.
  - `a network failure rejects`: `fail = 'network'` → `account()` rejects.
- [ ] **Step 2: Run to see them fail.** `RUN_NODE server/tidal-client.test.mjs` → FAIL, module not found.
- [ ] **Step 3: Write `server/testing/fake-tidal.mjs` and `server/tidal-client.mjs`.** In `package.json`: `"test:server": "node --max-old-space-size=768 --test --test-concurrency=1 server/*.test.mjs"`, and add `--exclude='server/testing'` to the `bundle` tar (planner's call: test helpers never ship).
- [ ] **Step 4: Run.** `RUN_NODE server/tidal-client.test.mjs` → PASS.
- [ ] **Step 5: Commit** `server/testing/fake-tidal.mjs server/tidal-client.mjs server/tidal-client.test.mjs package.json` with "Add a fake Tidal for tests and one client for every call to Tidal".

---

### Task 3: Settings and the first-start copy

**Files:**
- Create: `server/config.mjs`, `server/migrate.mjs`, `server/testing/rig.mjs` (fixture part only), `server/migrate.test.mjs`
- Modify: `server/server.mjs` (start-up)

**Interfaces:**
- Produces (`server/config.mjs`):
  ```js
  export const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  export function readConfig(env) -> Config   // throws Error with a one-line reason
  // Config: { dataDir, distDir, port, host, tidalUrl, tidalPublicUrl, appKey, adminId, summaryKey,
  //   flashcardsUrl, summaryTimeoutMs, summaryUploadTimeoutMs, pictureLimitBytes }
  ```
  Rules: `TIDAL_ADMIN_ACCOUNT_ID` required and must match `ACCOUNT_ID`; `TIDAL_APP_KEY` and `SUMMARY_KEY`, when set, 32+ characters; trailing slashes trimmed from URLs; `pictureLimitBytes` from `NOTES_PICTURE_LIMIT_BYTES`, default `1024 ** 3` (planner's call: a setting so tests can use a small limit). Existing `NOTES_DATA`, `NOTES_DIST`, `PORT`, `HOST`, `FLASHCARDS_URL`, `FLASHCARDS_TIMEOUT_MS`, `FLASHCARDS_UPLOAD_TIMEOUT_MS` keep their defaults.
- Produces (`server/migrate.mjs`):
  ```js
  export async function fingerprint(dir) -> { records: number, assets: number, summaries: number, bytes: number, hash: string }
  // over records/, assets/, summaries/, index.jsonl, meta.json: counts files per part, sums bytes,
  // hash = SHA-256 of the sorted lines "<relative path>\t<sha256 of the file>"
  export async function copyOldStore(dataDir, adminId) -> { copied: false } | { copied: true, ...fingerprint }
  export class MigrationError extends Error {}
  ```
  Copy only when `dataDir/records` exists and `dataDir/accounts` does not. Copy into `dataDir/accounts.partial/<adminId>/`, fingerprint source and copy, throw `MigrationError` naming the parts that differ on any mismatch (leaving `accounts.partial` for inspection), else rename `accounts.partial` to `accounts` (planner's call: the rename makes the copy all-or-nothing). A leftover `accounts.partial` with no `accounts` is removed and the copy made again. No copy and no `records`: create an empty `accounts/`. Files are copied with `fsp.copyFile` (byte-identical); folders made `0o700`.
- Produces (`server/testing/rig.mjs`): `export async function makeOldStore(dir, { notes = 34, folders = 11, pictures = 204, summaries = 3, marker = 'SECRET' } = {}) -> { serverId, counter, pictureIds: string[], noteIds: string[] }`: writes today's layout through `openStore` (notebooks named `${marker}-folder-<n>`, notes titled `${marker}-title-<n>` with text `${marker}-text-<n> one two three`, small random pictures), then adds the live `meta.json` fields `password` and `tokens`.

- [ ] **Step 1: Write the failing tests** in `server/migrate.test.mjs`:
  - `the old store is copied whole into the admin's folder`: `makeOldStore` (34/11/204/3); `copyOldStore` → `copied: true`, `records === 45`, `assets === 408` (pictures and `.type` files), `summaries === 3`; `fingerprint(accounts/<admin>)` hash equals `fingerprint(dataDir)` hash.
  - `the originals are untouched`: fingerprint and the mtimes of `records/`, `assets/`, `meta.json` before the copy equal those after.
  - `the server id is kept`: `JSON.parse(accounts/<admin>/meta.json).id === serverId`.
  - `a second start copies nothing`: second call → `copied: false`, copy's fingerprint unchanged.
  - `a mismatch refuses`: monkey-patch for the test (option `{ afterCopy: (dir) => fs.rmSync(one picture) }`, a test-only third parameter) → rejects with `MigrationError` mentioning `assets`; `accounts/` does not exist.
  - `a copy cut short is thrown away and made again`: create `accounts.partial/<admin>/records` with one stray file; call → copied, final fingerprint equals the source's, no `accounts.partial` left.
  - `a fresh install gets an empty accounts folder`.
  - `readConfig refuses a missing or non-UUID admin id, and short keys`: four cases throw; `'ABCDEF…'` upper-case UUID throws.
  - `the server refuses to start on a mismatch` (spawned through `launch` from `server/server.test.mjs`'s pattern, copied into rig.mjs as `startNotesRaw(env)`): with a data folder whose copy is forced to differ via `NOTES_TEST_BREAK_COPY=1` (planner's call: a test-only switch read only in `server.mjs` start-up, passed as `afterCopy`), the process exits non-zero and prints `did not match`; the originals' fingerprint is unchanged.
- [ ] **Step 2: Run to see them fail.** `RUN_NODE server/migrate.test.mjs` → FAIL.
- [ ] **Step 3: Write `config.mjs`, `migrate.mjs`, the fixture**, and in `server/server.mjs` call `readConfig(process.env)` (print the reason and `process.exit(1)` on error) and `copyOldStore` before anything opens a store (log `Copied the old notes into the admin's account: N records, N pictures, N summaries.`; on `MigrationError` log `The copy of the old notes did not match (…). Nothing was changed; the server will not start.` and exit 1). The single store from Task 1 now opens at `accounts/<adminId>/` (the server still has one store until Task 5).
- [ ] **Step 4: Run.** `RUN_NODE server/migrate.test.mjs` → PASS.
- [ ] **Step 5: Commit** the five files with "Copy the old notes into the admin's folder on first start, checked".

**Data proof:** counts 45/408/3, identical fingerprint hash, untouched originals, kept server id, refusal on mismatch, and a cut-short copy redone.

---

### Task 4: Sign in through Tidal

Replace the password with the hand-over in 13.2, sessions in `notes_session`, `/api/me`, `/api/logout` and Origin checks.

**Files:**
- Create: `server/accounts.mjs`, `server/auth.mjs`, `server/auth.test.mjs`
- Modify: `server/server.mjs` (remove `PASSWORD`, `login`, `signedIn`, `samePassword`, `failures`/`lockRemaining`/`waitWords`, the Tidal round and timer proxy that used `TIDAL_SYNC_KEY` (back per account in Task 7); summaries switch to `SUMMARY_KEY` here), `server/testing/rig.mjs`, `server/server.test.mjs`
- Delete: `deploy/notes-set-password`

**Interfaces:**
- Consumes: `tidalClient`, `refusalOf` (Task 2); `readConfig`, `ACCOUNT_ID` (Task 3); `setCookie`, `cookiesOf`, `sameOrigin`, `rateLimit`, `addressOf` (Task 1).
- Produces (`server/accounts.mjs`):
  ```js
  export async function openAccounts(dataDir, { adminId, client, now = Date.now }) -> Accounts
  // Accounts: {
  //   get(id) -> Entry | undefined,
  //   signedIn({ account, grant }) -> Promise<string>    // saves the entry (checkedAt = now: the token reply is the sign-in check) and returns a new session token
  //   session(token) -> { accountId, slide: boolean } | null   // null when unknown or lastSeen older than 90 days; slide true when lastSeen was over a day old (then saved)
  //   endSession(token), endAccount(id, reason), forget(id),
  //   checkStatus(id) -> Promise<void>,                  // Task 6 fills in; here a no-op
  //   touch(id), active(now) -> Entry[], isAdmin(id) -> boolean, publicAccount(id) -> { id, username, displayName, status, role } }
  // Entry: { id, username, displayName, status: 'pending'|'approved'|'declined', grant: string | null,
  //          checkedAt, lastUsedAt, ended: null | { reason, at } }
  export const SESSION_DAYS = 90
  ```
  Files (planner's call): `NOTES_DATA/accounts.json` `{ accounts: { [id]: Entry } }` and `NOTES_DATA/sessions.json` `{ sessions: [{ hash, accountId, created, lastSeen }] }`, both `0o600`, written with `writeAtomic` through one queue; the 50 newest sessions per account kept; `touch` saves at most once an hour per account. `publicAccount(id).role` is `'admin'` only when `id === adminId`, else `'user'` (planner's call: Notes' admin is the one its data and summaries belong to).
- Produces (`server/auth.mjs`):
  ```js
  export function flowCookie(key) -> { make({ state, verifier }, now) -> string, read(value, now) -> { state, verifier } | null }
  // value = base64url(JSON {state, verifier, exp}) + '.' + base64url(HMAC-SHA256(key, payload)); exp = now + 600_000
  export async function authStart(req, res, ctx)     // ctx: { config, flow, limit }
  export async function authCallback(req, res, ctx)  // ctx: { config, flow, client, accounts }
  export function sessionOf(req, accounts) -> { accountId, slide } | null
  export const SESSION_COOKIE = 'notes_session', FLOW_COOKIE = 'notes_flow'
  ```
  The HMAC key is 32 random bytes in `NOTES_DATA/flow-key` (`0o600`), made at first start (planner's call: no new env setting). `authStart`: `via` not one of the three, or `tidalPublicUrl`/`appKey` unset → 302 `/?signin=failed`; over 30 in 15 minutes per `addressOf(req)` → 302 `/?signin=failed&reason=busy` (planner's call). `authCallback`: missing or bad flow cookie, `state` mismatch (timing-safe), token reply not 200, `account.id` not matching `ACCOUNT_ID`, `status` or `role` not in their sets, `status === 'declined'`, or a grant not 43 base64url characters → 302 `/?signin=failed`; a network error or timeout → 302 `/?signin=failed&reason=unreachable` (planner's call, shown as "Tidal can't be reached right now"). Always clears `notes_flow` (`Path=/auth`, `Max-Age=0`). Success: `accounts.signedIn`, `Set-Cookie: notes_session=<token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=7776000[; Secure]`, 302 `/`.
- Produces (routes in `server/server.mjs`): `GET /auth/start`, `GET /auth/callback`; `GET /api/me` (no session → `{ account: null, tidalUrl }`); `POST /api/logout` (ends this device's session, clears the cookie, 200 `{ ok: true }` signed in or not); every `POST`, `PUT`, `PATCH`, `DELETE` under `/api/` refused with 403 `{ error: 'Cross-site request refused.' }` when `sameOrigin(req)` is false (planner's call: an `Origin` header that is present must have the request's `Host`; `null` is refused; no `Origin` is allowed, since `SameSite=Lax` already keeps the cookie off cross-site posts). Every other `/api/` route needs an approved session: none → 401 `{ error: 'Sign in first.' }`; pending → 403 `{ error: 'Your account is waiting for approval.' }`. `GET /api/status` → `{ folio: 2 }` with no id (ids are per account now). `/api/login` → 404. `Authorization` headers are ignored. Start-up warns once when `NOTES_PASSWORD` or `TIDAL_SYNC_KEY` is still set: `NOTES_PASSWORD is no longer used: Notes signs in through Tidal.`
- Produces (`server/testing/rig.mjs`):
  ```js
  export async function startNotes(env = {}, { tidal } = {}) -> { base, dir, dataDir, output(), stop() }
  // env defaults: TIDAL_URL = tidal.url, TIDAL_PUBLIC_URL = 'http://tidal.test', TIDAL_APP_KEY = APP_KEY,
  //   TIDAL_ADMIN_ACCOUNT_ID = ADMIN_ID, SUMMARY_KEY = 's'.repeat(40), HOST 127.0.0.1, a free PORT, temp NOTES_DATA and NOTES_DIST
  export const ADMIN_ID   // a fixed lowercase UUID
  export async function signInAs(notes, tidal, accountId) -> string   // 'notes_session=…', via /auth/start, tidal.issueCode, /auth/callback
  export async function api(notes, cookie, method, route, body?) -> { status, json, headers }
  ```

- [ ] **Step 1: Write the failing tests** in `server/auth.test.mjs` (spawned Notes plus fake Tidal):
  - `start sets a signed flow cookie and goes to Tidal`: 302; `Location` starts `http://tidal.test/connect?app=notes&state=`; `state` and `code_challenge` each match `/^[A-Za-z0-9_-]{43}$/`; `via=password`; `Set-Cookie` contains `notes_flow=`, `Path=/auth`, `HttpOnly`, `SameSite=Lax`, `Max-Age=600`, no `Domain=`, no `Secure`; with `X-Forwarded-Proto: https` it has `Secure`.
  - `an unknown via fails`: `via=sms` → 302 `/?signin=failed`.
  - `the 31st start in 15 minutes is refused`: 30 × 302 to Tidal, then `/?signin=failed&reason=busy`.
  - `a full sign-in sets notes_session and /api/me names the account`: `signInAs` → cookie has `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=7776000`, no `Domain=`; `/api/me` → `account.username` and `status === 'approved'`, `role === 'user'`, `tidalUrl === 'http://tidal.test'`; `Cache-Control: no-store`.
  - `the admin's role is admin`: sign in as `ADMIN_ID` → `role === 'admin'`.
  - `only a hash of the session is stored`: `sessions.json` does not contain the cookie's token; it contains `sha(token)`.
  - `a wrong state, a missing flow cookie or a reused code fails`: three cases → 302 `/?signin=failed`, no `notes_session` set; `notes_flow` cleared in each.
  - `Tidal unreachable at the callback`: `tidal.fail = 'network'` → 302 `/?signin=failed&reason=unreachable`.
  - `an account id that is not a lowercase UUID is refused`: `tidal.addAccount({ id: '../../x' })` and `{ id: ADMIN_ID.toUpperCase() }` → `/?signin=failed`; `fs.readdirSync(accounts/)` has no new entry.
  - `a waiting account gets /api/me and nothing else`: pending account → `/api/me` 200 `status: 'pending'`; `POST /api/sync` → 403.
  - `logout ends this device only`: two sessions for one account; logout with the first → first gets `/api/me` `account: null`, second still named; reply clears `notes_session` (`Max-Age=0`).
  - `a session slides and expires at 90 days`: rewrite `sessions.json` (server stopped) with `lastSeen` 89 days ago → `/api/me` named and a new `Set-Cookie`; 91 days ago → `account: null`.
  - `a cross-site post is refused`: `POST /api/logout` with `Origin: https://evil.test` → 403; with `Origin: http://<host of base>` → 200.
  - `the password is gone`: `POST /api/login` → 404; `Authorization: Bearer <old token>` on `/api/sync` → 401; start with `NOTES_PASSWORD` set → output contains `NOTES_PASSWORD is no longer used`.
- [ ] **Step 2: Run to see them fail.** `RUN_NODE server/auth.test.mjs` → FAIL.
- [ ] **Step 3: Implement** `accounts.mjs`, `auth.mjs`, the routes, and the rig helpers. In `server/server.test.mjs`: replace the local `startNotes` with the rig's (signed in as `ADMIN_ID`, `Cookie` instead of `Authorization`, `SUMMARY_KEY` instead of `TIDAL_SYNC_KEY`); delete the five `needsTidal` folder tests with `startRig` and `startRecorder` (replaced on the fake in Task 7, same names); replace the three `sign-in timeout` tests with nothing (the password limiter is gone; `/auth/start`'s limit is tested above). Summaries in this task: `postBytes` sends `Authorization: Bearer ${config.summaryKey}`; not set up when `FLASHCARDS_URL` or `SUMMARY_KEY` is missing. Delete `deploy/notes-set-password`.
- [ ] **Step 4: Run the new file, then the existing one.** `RUN_NODE server/auth.test.mjs`, then `RUN_NODE server/server.test.mjs` → PASS.
- [ ] **Step 5: Commit** `server/accounts.mjs server/auth.mjs server/auth.test.mjs server/server.mjs server/server.test.mjs server/testing/rig.mjs` and `git rm deploy/notes-set-password`, with "Sign in through Tidal instead of a shared password".

---

### Task 5: Each account's own data

Route sync, pictures and storage to the signed-in account's store, with the picture limit.

**Files:**
- Create: `server/data.test.mjs`
- Modify: `server/accounts.mjs` (add `storeFor`, `closeStore`), `server/server.mjs` (`api()` routes `/sync`, `/asset/`, `/storage`; `asset()`)

**Interfaces:**
- Consumes: `openStore` (Task 1), `ACCOUNT_ID` (Task 3), sessions (Task 4).
- Produces (on `Accounts`): `storeFor(id) -> Promise<Store>` (checks `ACCOUNT_ID` and that `path.join(dataDir, 'accounts', id)` stays inside `accounts/`, opens once and caches; `onNotebookChange` calls `onNotebookChange(id)` given to `openAccounts`), `closeStore(id) -> Promise<void>`, and option `onNotebookChange: (id) => void` on `openAccounts`.
- Produces (routes): `PUT /api/asset/<id>` refuses a new picture that would take a non-admin account over `config.pictureLimitBytes` with 507 `{ error: "Pictures on this account have reached the 1 GB limit. Text still saves; new pictures stay on this device until some are removed." }` (planner's call: 507; the limit wording follows the setting, `1 GB` for the default). A picture the account already has is never refused and never counted twice. `GET /api/storage`: admin → the disk numbers as today; others → `{ total: limit, used: pictureBytes, available: limit - used }`.

- [ ] **Step 1: Write the failing tests** in `server/data.test.mjs`:
  - `the admin's copied notes are served unchanged`: data folder from `makeOldStore`; start; sign in as `ADMIN_ID`; `POST /api/sync { since: counter, server: serverId, changes: [] }` → 200 (not 409), `id === serverId`; `since: 0` → 45 changes (34 notes, 11 notebooks by kind count); every id in `pictureIds` → `GET` 200 and SHA-256 of the body starts with the id.
  - `an account sees only its own notes`: A and B sign in; A syncs `notebook:a1` and a note; B `since: 0` → 0 changes and B's `id !== A's id`; A's reply has no B record.
  - `a picture in one account is never found from another`: A `PUT` a picture; B `HEAD` the same id → 404; B `PUT` the same bytes → 201 and stored under B's folder only (`accounts/<B>/assets/<id>` exists).
  - `two accounts syncing at once keep their own counters`: 10 interleaved `Promise.all` syncs from A and B → A's final `seq` and B's final `seq` each equal their own record count.
  - `pictures stop at the limit and text still saves`: `NOTES_PICTURE_LIMIT_BYTES=1000`; B `PUT` 600 bytes → 201; another 600 → 507 with the message; the first again → 201; `POST /api/sync` with a note → 200; `/api/storage` → `total 1000, used 600`.
  - `the admin has no limit`: same limit; admin puts two 600-byte pictures → 201 both.
  - `a waiting account reaches no data`: pending → `/api/sync`, `/api/asset/<id>`, `/api/storage` all 403.
- [ ] **Step 2: Run to see them fail.** `RUN_NODE server/data.test.mjs` → FAIL.
- [ ] **Step 3: Implement** `storeFor`, `closeStore`, the routing and the limit (count bytes from `addPictureBytes` after a successful write of a new file only).
- [ ] **Step 4: Run.** `RUN_NODE server/data.test.mjs` → PASS.
- [ ] **Step 5: Commit** with "Keep each account's notes and pictures in its own folder".

**Data proof:** his 45 records and 204 pictures come back byte-identical through his session, with his server id, so his devices neither reset nor re-download.

---

### Task 6: Status from Tidal, deleted accounts, summaries for the admin

**Files:**
- Create: `server/deleted.mjs`, `server/lifecycle.test.mjs`
- Modify: `server/accounts.mjs` (`checkStatus`), `server/server.mjs` (`/api/me`, background checks, `readSummary`, `summary`, start the sweep), `server/server.test.mjs` (summary tests)

**Interfaces:**
- Produces (`checkStatus(id)` in `server/accounts.mjs`): does nothing when the entry has no grant, is ended, was checked under 60 s ago (`now() - checkedAt < 60_000`) or a check for it is running. Otherwise `client.account(grant)`: 200 with a valid account (same checks as the callback) → update `username`, `displayName`, `status`, `checkedAt`; `refusalOf(reply)` non-null → `endAccount(id, reason)` (every session of the account deleted, `grant = null`, `ended = { reason, at }`); anything else, including a rejection → log once per account per distinct reason, change nothing but `checkedAt`. Planner's calls: `/api/me` awaits a due check for up to 5 s; every other signed-in request starts it without waiting. Any Tidal reply in Task 7 that `refusalOf` names also calls `endAccount`.
- Produces (`server/deleted.mjs`):
  ```js
  export const DELETE_AFTER_MS = 7 * 24 * 60 * 60 * 1000
  export async function sweepDeletedAccounts({ client, accounts, dataDir, adminId, now = Date.now() }) -> string[]  // ids whose data was removed
  export function startDeletedSweep(ctx) -> () => void   // first run after 60 s, then every hour; timers unref'd
  ```
  For each listed `{ id, deletedAt }` (`deletedAt` a number of ms or an ISO string, planner's call): skip unless `ACCOUNT_ID` matches; never touch `adminId` (log `Tidal lists the admin account as deleted; its notes are kept.`, planner's call); under 7 days → `endAccount(id, 'deleted')` only; from 7 days → `closeStore(id)`, `fsp.rm(accounts/<id>, { recursive: true, force: true })`, `forget(id)`. A failed call to Tidal removes nothing.
- Produces (summaries): `GET` and `POST /api/summary` → 403 `{ error: 'Summaries are only on the admin account.' }` for any account but `adminId`, before the body is read; the admin's summaries use his store's `summaries/` and `Authorization: Bearer <SUMMARY_KEY>` to `FLASHCARDS_URL/internal/ai/summary`.

- [ ] **Step 1: Write the failing tests** in `server/lifecycle.test.mjs` (unit `openAccounts` with the fake and an injected `now`, plus two spawned cases):
  - `a check runs at most once a minute`: `checkStatus` at t, t+59 999 → fake saw one `/internal/account`; at t+60 000 → two.
  - `only revoked, declined and deleted end sessions`: for each reason → `session(token) === null` and `get(id).grant === null`; for `fail = 'network'`, `fail = 500`, 401 `unknown_grant` (a grant the fake never made), and a pending account's 200 → session still valid.
  - `Tidal's answer updates the account`: fake changes `displayName` and `status: 'pending'` → entry updated; spawned: that session's `POST /api/sync` → 403, `/api/me` → `pending`.
  - `sessions keep working while Tidal is down` (spawned): sign in; `tidal.fail = 'network'`; move the entry's `checkedAt` back 2 minutes (server stopped, file edited, restarted); `/api/me` still names the account and `POST /api/sync` → 200.
  - `six days after deletion: signed out, notes kept`: sweep with `deletedAt = now - 6 days` → sessions gone, `accounts/<id>` still has its files.
  - `seven days after deletion: everything goes`: → folder gone, entry gone, returned ids contain it.
  - `the admin's folder is never deleted`: list contains `ADMIN_ID` at 30 days → folder fingerprint unchanged.
  - `a non-UUID id in the deleted list touches nothing`: ids `'..'`, `'../accounts'`, `''` → `fingerprint(dataDir)` unchanged.
  - `Tidal unreachable: nothing is deleted`.
  - `summaries are for the admin only` (spawned): user B `POST /api/summary` → 403 and the fake GetFlashed saw no request; `GET` → 403.
- In `server/server.test.mjs`, update the existing summary tests: the upstream sees `authorization === 'Bearer ' + 's'.repeat(40)`; "not set up" is now `with no FLASHCARDS_URL or with no SUMMARY_KEY`; `summaries` path is `accounts/<ADMIN_ID>/summaries`.
- [ ] **Step 2: Run to see them fail.** `RUN_NODE server/lifecycle.test.mjs` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the new file, then the existing one.** `RUN_NODE server/lifecycle.test.mjs`, then `RUN_NODE server/server.test.mjs` → PASS.
- [ ] **Step 5: Commit** with "Take each account's status from Tidal, remove deleted accounts after a week, keep summaries for the admin".

---

### Task 7: Tidal rounds and the timer, per account

**Files:**
- Create: `server/tidal-sync.mjs`, `server/tidal-sync.test.mjs`
- Modify: `server/server.mjs` (remove the old `tidalSnapshot`…`scheduleTidal`; add `/api/tidal` per account; start the rounds)

**Interfaces:**
- Consumes: `Store` (Task 1), `tidalClient`, `refusalOf` (Task 2), `Accounts.active`, `storeFor`, `endAccount`, `touch` (Tasks 4 to 6).
- Produces (`server/tidal-sync.mjs`):
  ```js
  export const ROUND_EVERY_MS = 15_000, ACTIVE_DAYS = 30, MAX_NAME = 80, MAX_ACTIONS = 500
  export function checkActions(raw, store) -> { create: object[], update: object[], remove: object[], dropped: string[] }
  export async function accountRound(store, grant, client) -> number   // actions applied; throws on a failed call, with .refusal set from refusalOf
  export function startTidalRounds({ accounts, client, every = ROUND_EVERY_MS }) -> { soon(accountId), stop() }
  ```
  `tidalSnapshot(store)`, `tidalSubtree(store, rootId)` and `tidalApply(store, actions, snapshot)` move here unchanged in logic. `checkActions` (planner's call on limits): only the keys `create`, `update`, `remove`; each an array, at most 500 entries; `id` a string of 1 to 200 characters; `create`/`update` need `name` a string whose trimmed length is 1 to 80, `color` matching `/^#[0-9a-f]{6}$/i`, `updatedAt` a finite number above 0; `update` and `remove` ids must be live notebooks in this store; `create` ids must not be a live notebook (as today). Each dropped item adds a reason like `update: unknown folder` to `dropped`; the round logs `Dropped N actions from Tidal for account <id> (…reasons)` with no names. Names are stored as given text, never parsed. `startTidalRounds`: every 15 s runs `accountRound` for each `accounts.active(now)` entry (has a grant, approved, not ended, `lastUsedAt` within 30 days), one after another, each in its own `try`, logging a changed error once per account; a refusal calls `endAccount`. `soon(id)` runs that account alone after 1 s (the old `scheduleTidal(1000)`), merged if already due. As today, a round that applied actions runs once more.
- Produces (route): `GET /api/tidal` and `POST /api/tidal` (body `{ action, notebookId?, detail? }`) as today's `tidalTimerProxy`, through `client.timer(grant, …)` for the signed-in account; `touch(id)`; a refusal ends the account and answers 401 `{ error: 'Sign in first.' }`; a network error → 502 `{ error: 'Tidal can’t be reached right now.' }`; no grant or no Tidal → 404 as today.

- [ ] **Step 1: Write the failing tests** in `server/tidal-sync.test.mjs`:
  - Unit `checkActions`: `unknown kinds are dropped` (`{ rename: [...] }`); `names over 80 characters or blank are dropped`; `colours must be #rrggbb` (`'red'`, `'#12345'` dropped); `update and remove only for this account's folders` (an id that exists only in another store is dropped); `over 500 actions of one kind are cut to 500`; `a name with markup stays text` (`'<b>Maths</b>'` is applied and read back exactly).
  - Spawned with `tidal.reconcile` scripted, the five tests that left `server.test.mjs` in Task 4, same names: `subfolder never becomes a subject` (the fake saw the subfolder with `topLevel: false`), `removing a subject trashes notes in its subfolders` (fake answers `remove` once; notes in both subfolders get `trashedAt`), `an update keeps parentId`, `deleting a subfolder never deletes a subject` (the sent `deleted` list has the subfolder and the next round's items still list the top folder), `two devices: folder moves and subtree deletes cross in any order and no note is lost` (counts of live and trashed notes equal the number made).
  - `each round carries its own grant and only its own folders`: A and B each add a notebook; `seen` reconcile calls for A carry A's grant and only A's ids; same for B.
  - `one account failing does not stop the next`: `reconcile` throws for A (fake answers 500) → B's round still arrives within 20 s.
  - `only accounts used in the last 30 days are synced`: unit `accounts.active(now)` excludes `lastUsedAt` 31 days old, no grant, ended, pending.
  - `a revoked grant during a round signs the account out`: `endGrants(A, 'revoked')`, nudge → A's `/api/me` `account: null`; B unaffected.
  - `the timer acts for the signed-in account`: `GET /api/tidal` as A → fake saw `/internal/timer?app=notes` with A's grant; `POST { action: 'start', notebookId: 'n1' }` → fake body `{ app: 'notes', action: 'start', itemId: 'n1' }`.
- [ ] **Step 2: Run to see them fail.** `RUN_NODE server/tidal-sync.test.mjs` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the new file, then the whole server suite once.** `RUN_NODE server/tidal-sync.test.mjs`, then `RUN_NODE server/*.test.mjs` → PASS.
- [ ] **Step 5: Commit** with "Sync each account's subjects with Tidal, checking what comes back".

---

### Task 8: The live preview numbers

**Files:**
- Create: `server/preview.mjs`, `server/preview.test.mjs`
- Modify: `server/server.mjs` (`/api/preview`, `/api/auth-options`)

**Interfaces:**
- Produces (`server/preview.mjs`):
  ```js
  export function keyFactsIn(content) -> number
  export function weekStart(ms) -> number      // Monday 00:00 server local time (planner's call)
  export async function previewNumbers(store | null, now = Date.now()) -> Preview
  // Preview: { totals: { notes, folders, words, pictures, keyFacts },
  //            thisWeek: { written, edited },
  //            weeks: { start: 'YYYY-MM-DD', edited: number }[8] }   // oldest first, the last is this week
  ```
  Planner's calls: notes = live notes not in the Trash; folders = live notebooks; words = the sum over those notes of `meta.text.trim().split(/\s+/)` lengths (as `countWords` in the page); pictures = picture files in the admin's `assets/`; key facts = runs of text marked `keyFact` within one text block (adjacent marked text nodes are one fact) plus images with `attrs.keyFact`, over each note's editor JSON (an HTML string counts 0); written = `createdAt` this week; edited = `updatedAt` this week; `weeks[i].edited` counts notes whose last edit falls in that week (the store keeps only the last edit). A missing admin folder gives all zeros.
- Produces (routes): `GET /api/preview`, no sign-in, the numbers for `adminId` computed at most once a minute (kept in memory), answered with `Cache-Control: public, max-age=60`. `GET /api/auth-options` → `{ google: boolean }` from `client.authOptions()` (Tidal's public `/api/auth-options`), kept 5 minutes, `{ google: false }` when Tidal can't be reached (planner's call: how the page knows whether Tidal offers Google).

- [ ] **Step 1: Write the failing tests** in `server/preview.test.mjs`:
  - `keyFactsIn`: two adjacent marked text nodes in one paragraph → 1; marked text in two paragraphs → 2; an image with `keyFact: true` → 1; `'<p data-key-fact>x</p>'` → 0.
  - `the admin's numbers`: `makeOldStore` with fixed times (12 notes created this week, 5 trashed, 3 notes with key facts) → `totals.notes === 29` (34 − 5), `folders === 11`, `pictures === 204`, `words` equals the computed sum, `thisWeek.written === 12`, `weeks.length === 8`, `weeks[7].start` is this week's Monday.
  - `nothing names or contains a note, folder or subject` (spawned): `GET /api/preview` without a cookie → 200, `Cache-Control: public, max-age=60`; `Object.keys(json)` is `['totals', 'thisWeek', 'weeks']`; the response text contains no `SECRET` (every title, folder name and text in the fixture carries it) and no record id or picture id from the fixture.
  - `the numbers are cached for a minute`: a note synced by the admin after a first `GET` is not counted by a second `GET` within the minute.
  - `auth-options passes on Tidal's answer`: `tidal.google = true` → `{ google: true }`; `fail = 'network'` with a fresh server → `{ google: false }`.
- [ ] **Step 2: Run to see them fail.** `RUN_NODE server/preview.test.mjs` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** `RUN_NODE server/preview.test.mjs` → PASS.
- [ ] **Step 5: Commit** with "Add the live preview numbers for visitors".

---

### Task 9: Each account's notes in the browser

**Files:**
- Create: `src/lib/account.ts`, `src/lib/account.test.ts`, `src/lib/sync.test.ts`, `src/lib/serviceWorker.test.ts`
- Modify: `src/lib/db.ts` (`db()`), `src/lib/assets.ts` (`db()`), `src/lib/sync.ts`, `src/lib/library.ts` (`SEEDED`), `src/lib/library.test.tsx` (setup), `src/main.tsx`, `src/App.tsx` (props and `startSync(account)` only), `vite.config.ts`

**Interfaces:**
- Produces (`src/lib/account.ts`):
  ```ts
  export interface Account { id: string; username: string; displayName: string; status: 'pending' | 'approved' | 'declined'; role: 'admin' | 'user' }
  export interface Me { account: Account | null; tidalUrl: string }
  export interface Databases { notes: string; assets: string }
  export interface Kept { accountId: string; displayName: string; count: number }
  export const LEGACY: Databases            // { notes: 'folio', assets: 'folio-assets' }
  export async function fetchMe(): Promise<Me | 'offline'>     // GET api/me, cache: 'no-store'
  export function setDatabases(names: Databases): void
  export function databaseNames(): Databases                   // throws 'No account is open yet.' before setDatabases
  export async function chooseDatabases(account: Account): Promise<Databases>
  export function accountKey(base: string, accountId: string): string   // `${base}.${accountId}`
  export async function countUnsent(): Promise<number>          // store.unsentCount() + assets.waitingCount()
  export async function deleteLocalData(accountId: string, names: Databases): Promise<void>
  export function keptChanges(): Kept[]; export function forgetKept(accountId: string): void
  export function changesText(n: number): string                // '1 change' | 'N changes'
  export async function signedOutElsewhere(account: Account): Promise<string | null>   // the notice, or null when nothing was kept
  export function keptNotice(k: Kept): string                    // the same sentence, for the front page
  export const AccountContext: React.Context<Account | null>; export function useAccount(): Account | null
  export type Boot =
    | { kind: 'app'; account: Account; tidalUrl: string | null }
    | { kind: 'front'; account: Account | null; notice: string | null; kept: Kept[] }   // account set only when pending
  export async function boot(search: string): Promise<Boot>
  ```
  `boot` order: `fetchMe()`. Approved → `chooseDatabases`, `setDatabases`, cache `folio.account`, `forgetKept(id)` (its kept changes go with the sync that follows), `app`. Pending → `front` with the account and no database opened. `account: null` while `folio.account` is cached → `signedOutElsewhere(cached)`, then `front` (its line shows through `kept`). `'offline'` with a cached approved account → `app` from the cache (Notes works offline); without → `front`. `notice` comes from `search`: `signin=failed` → `Signing in didn't finish. Try again.`; with `reason=unreachable` → `Tidal can't be reached right now. Try again in a little while.`; with `reason=busy` → `Too many sign-in attempts. Try again in a few minutes.` (planner's calls on the last two); `signin=cancelled` → none. `boot` removes `signin` and `reason` from the address bar with `history.replaceState`.
- Produces (`src/main.tsx`): after `recoverPages()`, `const b = await boot(location.search)`; `app` → `<AccountContext.Provider value={b.account}><App account={b.account} tidalUrl={b.tidalUrl} /></AccountContext.Provider>`; `front` → a plain placeholder `<p>Signed out.</p>` that Task 10 replaces with `<Front boot={b} />`.
  Rules (planner's calls): other accounts get `{ notes: 'folio:<id>', assets: 'folio-assets:<id>' }`. The admin (`role === 'admin'`) gets `LEGACY` when `localStorage['folio.adopted'] === id`, or when it is unset and `indexedDB.databases()` lists `folio`; adopting sets `folio.adopted` and copies `available`, `device`, `server`, `seq` from `folio.sync` into `folio.sync.<id>` (never `token`) and `folio.assets.wanted` into its per-account key, so the database is used in place: no copy, nothing re-downloaded, and a stale tab of the old page still writes into his database. Per-account localStorage keys: `folio.sync.<id>`, `folio.assets.wanted.<id>`, `folio.seeded.<id>`; display preferences stay device-wide. The last signed-in account is cached as `folio.account` (`{ id, username, displayName, role }`) for offline starts. `signedOutElsewhere`: with unsent changes keeps the databases and per-account keys, adds a `Kept` to `folio.kept`, returns `You were signed out. ${changesText(n)} on this device haven't reached the server yet; sign in again as ${displayName} to send them.` (with `hasn't` for 1); with none, deletes them and returns null; clears `folio.account` either way.
- Produces (`src/lib/db.ts`, `src/lib/assets.ts`): `db()` opens `databaseNames().notes` / `.assets` (same versions and upgrades); `store.unsentCount(): Promise<number>` (outbox count); `assets.waitingCount(): Promise<number>`.
- Produces (`src/lib/sync.ts`): `Saved` loses `token`; state is loaded lazily from `accountKey('folio.sync', id)` by `startSync(account: Account)` (signature change); `serverFetch` and every fetch use `credentials: 'same-origin'` and no `Authorization`; on a 401 from any call, `fetchMe()` decides: `account: null` → `onSignedOut` listeners (App handles it in Task 11); a 403 → `fetchMe()` and, if pending, reload; a `PUT` asset answering 507 → `onSyncNotice` listeners get the server's `error` once per page load. `signIn`, `signOut`, `SignInResult` and the `'locked'` dialog path are removed; `SyncState` keeps `'locked'` only as "signed out" for the Sidebar label. New exports: `onSignedOut(fn): () => void`, `onSyncNotice(fn: (text: string) => void): () => void`.
- `vite.config.ts`: `navigateFallbackDenylist: [/\/api\//, /\/auth\//]`; dev `proxy` for both `/api` and `/auth`.

- [ ] **Step 1: Write the failing tests.** `src/lib/account.test.ts` (jsdom, fake-indexeddb, a fresh `IDBFactory` and `localStorage.clear()` per test, modules reset):
  - `the admin adopts the existing database and its unsent changes`: with `setDatabases(LEGACY)` put 2 notebooks and 1 note through `store` (outbox 3); set `folio.sync` to `{ available: true, token: 'old', device: 'dev1', server: 'S1', seq: 40 }`; reset modules; `chooseDatabases(admin)` → `notes === 'folio'`; `localStorage['folio.adopted'] === admin.id`; parsed `folio.sync.<admin.id>` has `server 'S1'`, `seq 40`, `device 'dev1'` and no `token` key; after `setDatabases(result)`, `countUnsent() === 3`.
  - `another account on that device never opens the old database`: same legacy set-up; spy on `indexedDB.open`; `chooseDatabases(user)` and `setDatabases` and `store.loadAll()` → no `open` call named `folio` or `folio-assets`; `notes === 'folio:' + user.id`; legacy outbox still 3 (reopened afterwards as the admin).
  - `the admin on a device without the old database gets his own named one` → `'folio:' + admin.id`, `folio.adopted` unset.
  - `nothing opens before an account is known`: `databaseNames()` throws; `store.loadAll()` rejects.
  - `a forced sign-out keeps a database with unsent changes and says so`: 2 unsent → returns exactly `You were signed out. 2 changes on this device haven't reached the server yet; sign in again as Sam to send them.`; `indexedDB.databases()` still lists it; `keptChanges()` has `{ accountId, count: 2 }`; 1 unsent → `1 change on this device hasn't reached`.
  - `a forced sign-out with nothing unsent deletes the database`: returns null; database gone; `folio.sync.<id>` gone.
  - `boot opens the app for an approved account` (`kind 'app'`, `databaseNames().notes === 'folio:' + id`, `folio.account` cached).
  - `boot shows the waiting card for a pending account and opens no database` (no `indexedDB.open` call).
  - `boot opens the app offline from the cached account`.
  - `boot runs the forced sign-out when the server no longer knows this device`: cached account with 2 unsent, `/api/me` → `account: null` → `kind 'front'`, `kept` has it and `keptNotice(kept[0])` is the exact sentence above.
  - `boot turns signin=failed into the message`, and `reason=unreachable` into `Tidal can't be reached right now. Try again in a little while.`; `history.replaceState` called with an address without `signin`.
  - `a kept database is sent on that account's next sign-in`: kept for A (2 unsent); user B boots → B's names, A's database untouched; A boots → A's same names, `countUnsent() === 2` (the first sync sends them), `keptChanges()` empty.
- `src/lib/sync.test.ts` (fetch mocked): `requests carry the cookie, never a token` (every call has `credentials: 'same-origin'` and no `Authorization`, with an old `token` left in `folio.sync`); `a 401 asks /api/me before signing out` (`account: null` → `onSignedOut` called once; `/api/me` naming the account → not called); `a picture refused for space is told once` (two 507s → one notice with the server's text).
- `src/lib/serviceWorker.test.ts`: reads `vite.config.ts` as text; asserts it contains `/\/auth\//` in `navigateFallbackDenylist` and `'/auth'` in the dev proxy.
- In `src/lib/library.test.tsx` `beforeEach`: after the imports, `(await import('./account')).setDatabases({ notes: 'folio', assets: 'folio-assets' })`.
- [ ] **Step 2: Run to see them fail.** `RUN_VITEST src/lib/account.test.ts src/lib/sync.test.ts src/lib/serviceWorker.test.ts` → FAIL.
- [ ] **Step 3: Implement.** `App` takes `{ account: Account; tidalUrl: string | null }` and calls `startSync(account)`; its password dialog and sign-out go in Task 11 (until then `stopSyncing` and `askForPassword` only reload the page).
- [ ] **Step 4: Run the new tests, then the whole page suite once and the type check.** `RUN_VITEST src/lib/account.test.ts src/lib/sync.test.ts src/lib/serviceWorker.test.ts`, then `RUN_VITEST` (no files), then `cat /proc/loadavg && nice -n 19 timeout 600 npx tsc --noEmit` → PASS, no type errors.
- [ ] **Step 5: Commit** with "Keep each account's notes in its own browser database; the admin adopts this device's".

**Data proof:** the adoption test shows his existing database, its 3 unsent changes and his sync position (`S1`, 40) carry over with nothing copied; the forced sign-out and next-sign-in tests show unsent changes are kept, never opened by another account, and still there for their own account.

---

### Task 10: The front page, the sign-in card and the waiting card

**Files:**
- Create: `src/lib/preview.ts`, `src/components/Front.tsx`, `src/components/SignInCard.tsx`, `src/components/Front.test.tsx`
- Modify: `src/main.tsx` (the placeholder), `src/styles.css`

**Interfaces:**
- Consumes: `Boot`, `Kept`, `keptNotice`, `fetchMe` (Task 9).
- Produces (`src/lib/preview.ts`): `type Preview` (as Task 8), `fetchPreview(): Promise<Preview | null>`, `fetchAuthOptions(): Promise<{ google: boolean }>` (false on any failure).
- Produces (components):
  ```tsx
  export function Front(props: { boot: Extract<Boot, { kind: 'front' }> }): JSX.Element
  export function SignInCard(props: { google: boolean }): JSX.Element    // three <a> links and the line
  export function WaitingCard(props: { name: string }): JSX.Element
  ```
  `Front`: heading "Notes" and "Live preview · read only"; the notice and `keptNotice(k)` for each kept entry above the card; the five totals, "This week" written and edited, and eight bars (plain `div`s with heights from the counts, labelled by week date, planner's call); the sign-in card where the main content would start, or the waiting card for a pending account. The links are `auth/start?via=password`, `auth/start?via=google` (only when `google`), `auth/start?via=signup`, relative so the app works from any base like the rest of it. While pending, `fetchMe()` every 30 000 ms; when it says `approved`, `window.location.reload()`. Styles follow Notes' existing look and accents in `src/styles.css`.
- `src/main.tsx`: the Task 9 placeholder becomes `<Front boot={b} />`.

- [ ] **Step 1: Write the failing tests.** In `src/components/Front.test.tsx` (jsdom, `fetchPreview`/`fetchAuthOptions`/`fetchMe` mocked): `the front page says what it is` (text contains `Notes` and `Live preview · read only`); `it shows the numbers` (`34`, `11`, `204` present; 8 elements with class `preview-bar`); `the sign-in card links to Tidal through Notes` (three hrefs ending `auth/start?via=password|google|signup`; text has `Sign in with Tidal`, `Continue with Google`, `Create a Tidal account`, `Notes uses your Tidal account.`); `Google is left out when Tidal doesn't offer it`; `the waiting card is worded as Tidal's` (exact sentence for `Sam`); `the waiting card checks every 30 seconds and opens the app once approved` (fake timers: 29 999 ms → `fetchMe` not called again; 30 000 → called; answer approved → `location.reload` called once); `a kept notice is shown above the card`.
- [ ] **Step 2: Run to see them fail.** `RUN_VITEST src/components/Front.test.tsx` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** `RUN_VITEST src/components/Front.test.tsx`, then `cat /proc/loadavg && nice -n 19 timeout 600 npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** with "Show a live preview with the sign-in card when signed out".

---

### Task 11: Signed in: sign-out, the account row, Summary for the admin, the docs

**Files:**
- Create: `src/lib/signOut.test.ts`
- Modify: `src/lib/account.ts` (`signOutHere`), `src/App.tsx`, `src/components/Sidebar.tsx`, `src/components/SummaryPanel.tsx`, `src/components/SummaryPanel.test.tsx`, `src/editor/NoteView.tsx` (lines 811-818 Summary button), `README.md`, `deploy/notes.service`

**Interfaces:**
- Produces (`src/lib/account.ts`):
  ```ts
  export async function signOutHere(account: Account, ask: (question: string) => Promise<boolean>): Promise<'signed-out' | 'stayed'>
  ```
  Runs `syncNow()`, then `countUnsent()`; when above 0 asks `${changesText(n)} haven't reached the server. Sign out anyway?` (`hasn't` for 1) and returns `'stayed'` on no, changing nothing. Then `POST api/logout`, `deleteLocalData` for this account (the admin's adopted `LEGACY` names included, and `folio.adopted` removed), every `folio.summary.*` key removed (planner's call: cached summaries leave with the account), `folio.account` removed, `window.location.assign('./')`.
- Produces (`src/components/SummaryPanel.tsx`): `export function SummaryToggle(props: { open: boolean; onClick: () => void }): JSX.Element | null` rendering today's button from NoteView (`aria-label="Summary"`, `aria-pressed`) only when `useAccount()?.role === 'admin'`. `NoteView` uses it in place of its inline button and opens the panel only for the admin.
- `App.tsx` takes `{ account: Account; tidalUrl: string | null }`; removes `askForPassword`, the "first time a server is found" effect and `stopSyncing`; `startSync(account)`; `onSignedOut` → `signedOutElsewhere(account)` then `location.assign('./')`; `onSyncNotice` → `notify(text)`; Sidebar's `onSignOut` → `signOutHere(account, ask)` where `ask` opens the existing `confirm` dialog (title `Sign out?`, the question as body, confirm `Sign out`, `danger`). `onSyncClick` no longer has a `'locked'` branch (reload instead).
- `Sidebar.tsx`: props gain `account: Account` and `tidalUrl: string | null`; Settings shows a `MenuLabel` `Signed in as <displayName>`, a link item `Your Tidal account` to `tidalUrl` when set, and `Sign out` in place of `Stop syncing on this device`. `SYNC_LABELS.locked` becomes `{ label: 'Signed out', … }`.
- Docs: `README.md` sections "Sync between devices", "Linking Tidal and GetFlashed", "If you forget the password" (removed) and "Without a server" rewritten for sign-in through Tidal, the env table of 13.1 for Notes, `NOTES_PICTURE_LIMIT_BYTES`, the `accounts/` layout and the first-start copy; `deploy/notes.service` comment names the new settings.

- [ ] **Step 1: Write the failing tests.** `src/lib/signOut.test.ts` (fake-indexeddb, fetch and `syncNow` mocked): `with nothing unsent it signs out without asking` (`ask` not called; `/api/logout` posted once; database gone); `with unsent changes it asks first` (`ask` called with `2 changes haven't reached the server. Sign out anyway?`); `saying no changes nothing` (returns `'stayed'`, no logout call, database and `folio.account` still there); `saying yes deletes this account's database only` (another account's `folio:<other>` still listed); `the admin's adopted database goes and folio.adopted is cleared`; `cached summaries leave with the account`. In `src/components/SummaryPanel.test.tsx`: `the Summary button shows only for the admin` (provider with `role: 'user'` → no element with `aria-label="Summary"`; `role: 'admin'` → one).
- [ ] **Step 2: Run to see them fail.** `RUN_VITEST src/lib/signOut.test.ts src/components/SummaryPanel.test.tsx` → FAIL.
- [ ] **Step 3: Implement**, and update the docs.
- [ ] **Step 4: Run the whole page suite once, the type check, then one build.** `RUN_VITEST` (no files) → PASS; `cat /proc/loadavg && nice -n 19 timeout 600 npx tsc --noEmit` → no errors; `cat /proc/loadavg && nice -n 19 timeout 600 npx vite build` → builds, and `grep -c 'auth' dist/sw.js` is at least 1 (the denylist made it into the service worker).
- [ ] **Step 5: Commit** `src/lib/account.ts src/lib/signOut.test.ts src/App.tsx src/components/Sidebar.tsx src/components/SummaryPanel.tsx src/components/SummaryPanel.test.tsx src/editor/NoteView.tsx README.md deploy/notes.service` with "Sign out with a check for unsent changes; Summary for the admin only".

**Data proof:** sign-out never deletes unsent changes without the question, and "no" leaves everything in place; only the signing-out account's database goes.

---

## Self-review

1. **Spec coverage.** Shared password removed: T4. `/auth/start`, `/auth/callback`, `notes_flow`: T4. Sessions hashed, 90 days sliding: T4. Grants per account: T4 (`accounts.json`). Status at most once a minute, explicit refusals only: T6 (and T7 for round refusals). Origin checks: T4. Per-account storage with UUID check: T3, T4, T5. Picture limit 1 GB, admin none: T5. First-start copy with kept server id, count and fingerprint check, refusal, originals untouched: T3. Per-account Tidal rounds (grant, 30 days, one after another, failures isolated, immediate round after a subject change) and action checks: T7. Timer proxy per account: T7. `/api/me`, `/api/logout`: T4; `/api/preview` with section 7 numbers only: T8. Deleted accounts hourly, 7 days: T6. Summaries admin only with `SUMMARY_KEY`: T4 (key), T6 (admin only), T11 (button). Page: front page, sign-in and waiting cards, 30 s checks: T10. Per-account IndexedDB, admin-only adoption: T9. Sign-out with unsent changes: T11. Forced sign-out keeping unsent changes with the 6.2 message: T9 (kept, boot), T10 (shown). Token to `HttpOnly` cookie: T4, T9. Service worker lets `/auth/` through: T9 (test), T11 (build check). "Tidal can't be reached right now" for new sign-ins: T4, T10.
2. **Step scan.** Every code step names files, signatures and the values the spec pins; behaviour the tests fix is not restated as code.
3. **Type consistency.** `openStore`, `Store`, `tidalClient`, `refusalOf`, `readConfig`, `ACCOUNT_ID`, `openAccounts`, `storeFor`, `closeStore`, `endAccount`, `checkStatus`, `active`, `startTidalRounds`, `sweepDeletedAccounts`, `previewNumbers`, `setDatabases`, `databaseNames`, `chooseDatabases`, `countUnsent`, `signedOutElsewhere`, `keptNotice`, `signOutHere`, `boot`, `startSync(account)` are each defined once and used with the same names after.
4. **Review Focus.** Five lines, each with its named test in its owning task.
5. **Proportion.** Signatures, test names and assertions only; no function bodies beyond the fixed formats.

## Planner's calls (collected)

- The server splits into the modules listed in File structure; `server.mjs` keeps routes and start-up.
- Test helpers live in `server/testing/` and are left out of the bundle; the five folder tests move to the fake Tidal, so the suite no longer needs the tidal repo beside it.
- Files: `NOTES_DATA/accounts.json` and `NOTES_DATA/sessions.json`; 50 sessions kept per account; a session slides at most once a day; `touch` saved at most once an hour.
- The flow cookie's HMAC key is `NOTES_DATA/flow-key`, made at first start.
- The first-start copy goes into `accounts.partial/` and is renamed to `accounts/` only after the check; a leftover partial copy is thrown away and made again.
- `NOTES_PICTURE_LIMIT_BYTES` (default 1 GB) sets the limit; over it, `PUT` answers 507 with a message.
- Origin: refused when present and not this host (or `null`); allowed when absent.
- `/api/me` waits up to 5 s for a due status check; other routes check in the background. The token reply counts as the sign-in check.
- `role` in `/api/me` is `admin` only for `TIDAL_ADMIN_ACCOUNT_ID`.
- Callback and start failures add `reason=unreachable` or `reason=busy` to `/?signin=failed`.
- `/api/auth-options` passes on Tidal's public answer so the page knows whether to offer Google.
- Action limits: names 1 to 80 characters, colours `#rrggbb`, at most 500 per kind.
- `deletedAt` may be ms or ISO; the admin's folder is never deleted; before the 7 days the account is only signed out.
- Preview: weeks start Monday 00:00 server time; "edited per week" counts each note's last edit; pictures are files in the admin's `assets/`.
- The admin adopts the device's database by keeping its old names (`folio`, `folio-assets`), not by copying it; other accounts get `folio:<id>` and `folio-assets:<id>`.
- Per-account localStorage keys for sync state, wanted pictures and the welcome note; display preferences stay device-wide; cached summaries are removed at sign-out.
