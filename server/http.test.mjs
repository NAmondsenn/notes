// The cookie, origin and rate-limit helpers. Run with: npm run test:server
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isHttps, cookiesOf, setCookie, sameOrigin, rateLimit } from './http.mjs'

const req = (headers = {}) => ({ headers })

test('isHttps believes the proxy headers', () => {
  assert.equal(isHttps(req()), false)
  assert.equal(isHttps(req({ 'x-forwarded-proto': 'https' })), true)
  assert.equal(isHttps(req({ 'cf-visitor': '{"scheme":"https"}' })), true)
  assert.equal(isHttps(req({ 'x-forwarded-proto': 'http' })), false)
})

test('cookiesOf reads every cookie, keeping = inside a value', () => {
  const found = cookiesOf(req({ cookie: 'a=1; notes_session=x=y; b=' }))
  assert.equal(found.get('a'), '1')
  assert.equal(found.get('notes_session'), 'x=y')
  assert.equal(found.get('b'), '')
  assert.equal(cookiesOf(req()).size, 0)
})

test('setCookie is HttpOnly and SameSite=Lax, Secure only over HTTPS, and never has a Domain', () => {
  const plain = setCookie(req(), 'notes_session', 'v', { path: '/', maxAgeSecs: 60 })
  assert.equal(plain, 'notes_session=v; Path=/; HttpOnly; SameSite=Lax; Max-Age=60')
  const secure = setCookie(req({ 'x-forwarded-proto': 'https' }), 'notes_flow', 'v', { path: '/auth', maxAgeSecs: 600 })
  assert.match(secure, /; Path=\/auth; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/)
  assert.doesNotMatch(secure, /Domain=/i)
  assert.doesNotMatch(setCookie(req(), 'a', 'b', {}), /Max-Age/)
})

test('sameOrigin lets no Origin through and refuses another host or null', () => {
  assert.equal(sameOrigin(req({ host: 'notes.example' })), true)
  assert.equal(sameOrigin(req({ host: 'notes.example', origin: 'http://notes.example' })), true)
  assert.equal(sameOrigin(req({ host: 'notes.example', origin: 'https://evil.example' })), false)
  assert.equal(sameOrigin(req({ host: 'notes.example', origin: 'null' })), false)
})

test('sameOrigin compares the scheme as well as the host', () => {
  const secure = { host: 'notes.example', 'x-forwarded-proto': 'https' }
  assert.equal(sameOrigin(req({ ...secure, origin: 'https://notes.example' })), true)
  assert.equal(sameOrigin(req({ ...secure, origin: 'HTTPS://Notes.Example' })), true, 'case does not matter')
  assert.equal(sameOrigin(req({ ...secure, origin: 'http://notes.example' })), false, 'http page against an https site')
  assert.equal(sameOrigin(req({ host: 'notes.example', origin: 'https://notes.example' })), false, 'https page against a plain-http request')
  assert.equal(sameOrigin(req({ host: 'notes.example', 'cf-visitor': '{"scheme":"https"}', origin: 'https://notes.example' })), true)
})

test('sameOrigin refuses a sibling subdomain, a longer name and another port', () => {
  const secure = { host: 'notes.example', 'x-forwarded-proto': 'https' }
  assert.equal(sameOrigin(req({ ...secure, origin: 'https://evil.notes.example' })), false)
  assert.equal(sameOrigin(req({ ...secure, origin: 'https://notes.example.evil.test' })), false)
  assert.equal(sameOrigin(req({ ...secure, origin: 'https://other.example' })), false)
  assert.equal(sameOrigin(req({ host: 'localhost:8787', origin: 'http://localhost:9999' })), false)
  assert.equal(sameOrigin(req({ host: 'localhost:8787', origin: 'http://localhost:8787' })), true)
  assert.equal(sameOrigin(req({ ...secure, origin: 'https://notes.example/' })), false, 'an Origin never has a path')
  assert.equal(sameOrigin(req({ origin: 'http://notes.example' })), false, 'no Host to match')
  assert.equal(sameOrigin(req({ ...secure, origin: '' })), false)
})

test('rateLimit allows max takes per key in a window, then again after it', () => {
  const limit = rateLimit({ windowMs: 1000, max: 2 })
  assert.equal(limit.take('a', 0), true)
  assert.equal(limit.take('a', 10), true)
  assert.equal(limit.take('a', 20), false)
  assert.equal(limit.take('b', 20), true)
  assert.equal(limit.take('a', 1005), true)
  assert.equal(limit.take('a', 1006), false)
})
