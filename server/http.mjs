/**
 * HTTP helpers: replies, request bodies, cookies, the visitor's address, and the security headers every reply carries.
 */

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
}

export function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...headers,
  })
  res.end(typeof body === 'string' ? body : JSON.stringify(body))
}

export function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('Request too large'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(Object.assign(new Error('Not valid JSON'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

export function readBytes(req, limit) {
  return new Promise((resolve, reject) => {
    // When the sender says how long the body is, copy it into one buffer as it arrives. Keeping
    // every small chunk and joining them at the end costs twice the size at the peak, and the
    // scattered chunks leave memory that is slow to come back. (Node stops a body at its stated
    // length, so the buffer never overflows.)
    const declared = Number(req.headers['content-length'])
    const whole = Number.isInteger(declared) && declared > 0 && declared <= limit ? Buffer.allocUnsafe(declared) : null
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      if (size + chunk.length > limit) {
        reject(Object.assign(new Error('Request too large'), { status: 413 }))
        req.destroy()
        return
      }
      if (whole) chunk.copy(whole, size)
      else chunks.push(chunk)
      size += chunk.length
    })
    req.on('end', () => resolve(whole ? whole.subarray(0, size) : Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export function addressOf(req) {
  const peer = req.socket.remoteAddress ?? 'unknown'
  // Behind a Cloudflare Tunnel the visitor's address arrives in this header. The tunnel runs on this
  // machine, so only a connection from here is believed: anyone else could send any value and so
  // never reach the timeout. (A tunnel pointed at this machine's own address connects from that address.)
  const fromHere = LOOPBACK.has(peer) || peer === req.socket.localAddress
  return String((fromHere && req.headers['cf-connecting-ip']) || peer)
}

/** Whether the request reached the proxy in front of this server over HTTPS. */
export function isHttps(req) {
  return req.headers['x-forwarded-proto'] === 'https' || String(req.headers['cf-visitor'] ?? '').includes('https')
}

/** The cookies that came with the request, by name. */
export function cookiesOf(req) {
  const found = new Map()
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=')
    if (name && !found.has(name)) found.set(name, rest.join('='))
  }
  return found
}

/**
 * A Set-Cookie value for a cookie that scripts can't read and other sites can't send along, kept for `maxAgeSecs`
 * (0 removes it; left out, it ends with the browser), sent only to addresses under `path`, and only over HTTPS when
 * the site is on HTTPS. There is never a Domain, so only this host gets it back. Remove a cookie with the path it was set with.
 */
export function setCookie(req, name, value, { path = '/', maxAgeSecs } = {}) {
  const age = maxAgeSecs === undefined ? '' : `; Max-Age=${maxAgeSecs}`
  return `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax${age}${isHttps(req) ? '; Secure' : ''}`
}

/**
 * Whether a browser made this request from this site: the `Origin` must be this request's scheme and host exactly
 * (as Tidal's crossSite does), so http against https and a sibling subdomain both fail. A request with no `Origin` is
 * not from a browser page (a script, a test) and passes, since SameSite=Lax already keeps the cookie off cross-site
 * posts. `null`, which a sandboxed frame or a redirect from another site sends, does not.
 */
export function sameOrigin(req) {
  const origin = req.headers.origin
  if (origin === undefined) return true
  const own = `${isHttps(req) ? 'https' : 'http'}://${req.headers.host ?? ''}`.toLowerCase()
  return String(origin).toLowerCase() === own
}

/**
 * At most `max` takes per key in any `windowMs`. Times are passed in as `now` (milliseconds), so nothing here reads
 * the clock. A refused take is not counted. The counts live in memory only, so a restart starts them again.
 */
export function rateLimit({ windowMs, max }) {
  const byKey = new Map()
  let sweptAt = null
  return {
    take(key, now) {
      // Once a window has gone by, forget the keys that have gone quiet, so one that never comes back does not stay for ever.
      if (sweptAt === null) sweptAt = now
      if (now - sweptAt >= windowMs) {
        sweptAt = now
        for (const [k, times] of byKey) if (!times.some((t) => t > now - windowMs)) byKey.delete(k)
      }
      const times = (byKey.get(key) ?? []).filter((t) => t > now - windowMs)
      if (times.length >= max) {
        byKey.set(key, times)
        return false
      }
      times.push(now)
      byKey.set(key, times)
      return true
    },
  }
}
