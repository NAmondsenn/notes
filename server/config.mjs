/**
 * The server's settings, read once at start-up from the environment (see the list at the top of server.mjs).
 * A bad setting throws an Error whose message is one line the person running the server can act on.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_SUMMARY_MODEL, DEFAULT_API_URL } from './summary-ai.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** A Tidal account id: a lowercase UUID. Checked before an id is ever used as a folder name. */
export const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const MIN_KEY = 32
const trimSlashes = (url) => (url ?? '').replace(/\/+$/, '')

/** A key that is set must be long enough to be a key; an unset one is the feature being off. */
function keyFrom(env, name) {
  const value = env[name] ?? ''
  if (value && value.length < MIN_KEY) throw new Error(`${name} must be at least ${MIN_KEY} characters.`)
  return value
}

/** A whole number above zero, or the default when the setting is not given. */
function positiveInteger(env, name, fallback) {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a whole number above zero.`)
  return value
}

/**
 * Notes' own Anthropic key, trimmed; empty means summaries are off. A key with a space or a control character inside is
 * refused (the message names the setting, never the value).
 */
function anthropicKey(env) {
  const key = (env.ANTHROPIC_API_KEY ?? '').trim()
  // eslint-disable-next-line no-control-regex
  if (/[\s\x00-\x1f\x7f]/.test(key)) throw new Error('ANTHROPIC_API_KEY must not contain spaces or control characters. Check the line in the env file.')
  return key
}

export function readConfig(env) {
  const adminId = env.TIDAL_ADMIN_ACCOUNT_ID ?? ''
  if (!adminId) throw new Error("Set TIDAL_ADMIN_ACCOUNT_ID to the admin's Tidal account id before starting the server.")
  if (!ACCOUNT_ID.test(adminId)) throw new Error('TIDAL_ADMIN_ACCOUNT_ID must be a lowercase UUID.')
  return {
    dataDir: path.resolve(env.NOTES_DATA ?? path.join(HERE, '..', 'data')),
    distDir: path.resolve(env.NOTES_DIST ?? path.join(HERE, '..', 'dist')),
    port: Number(env.PORT ?? 8787),
    host: env.HOST ?? '0.0.0.0',
    tidalUrl: trimSlashes(env.TIDAL_URL),
    tidalPublicUrl: trimSlashes(env.TIDAL_PUBLIC_URL),
    appKey: keyFrom(env, 'TIDAL_APP_KEY'),
    adminId,
    // Summaries are made with this server's own Anthropic key; without one they are off.
    anthropicKey: anthropicKey(env),
    summaryModel: env.NOTES_SUMMARY_MODEL || DEFAULT_SUMMARY_MODEL,
    // Only the tests change this, to point at a stand-in for the Anthropic API.
    anthropicUrl: trimSlashes(env.ANTHROPIC_API_URL) || DEFAULT_API_URL,
    summaryTimeoutMs: positiveInteger(env, 'NOTES_SUMMARY_TIMEOUT_MS', 90_000),
    summaryUploadTimeoutMs: positiveInteger(env, 'NOTES_SUMMARY_UPLOAD_TIMEOUT_MS', 60_000),
    // One account's pictures, in bytes. A setting so that tests can use a small limit.
    pictureLimitBytes: positiveInteger(env, 'NOTES_PICTURE_LIMIT_BYTES', 1024 ** 3),
  }
}

/** A size for a message to a person: 1073741824 is "1 GB", 25 MiB "25 MB", and anything under 1 KiB is in bytes. */
export function describeSize(bytes) {
  for (const [unit, size] of [['GB', 1024 ** 3], ['MB', 1024 ** 2], ['KB', 1024]]) {
    if (bytes >= size) return `${Number((bytes / size).toFixed(1))} ${unit}`
  }
  return `${bytes} bytes`
}
