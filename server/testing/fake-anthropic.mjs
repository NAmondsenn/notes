/**
 * A stand-in for the Anthropic Messages API, for the summary tests: Notes is started with ANTHROPIC_API_URL set to
 * `fake.url` and ANTHROPIC_API_KEY set to TEST_API_KEY. Every request is recorded in `seen` (its body parsed as
 * `json` when it is JSON and under 2 MB), and `handler(req, res, entry)` decides each reply; by default a short summary.
 */
import http from 'node:http'

/** A made-up key: long enough to be found in any output it leaks into, and never a real one. */
export const TEST_API_KEY = `sk-ant-test-${'k'.repeat(48)}`

/** A Messages API reply: `text` as one text block, with `stop` as the stop reason. `extra` goes on top. */
export const reply =
  (text, { stop = 'end_turn', status = 200, content, extra = {} } = {}) =>
  (req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ type: 'message', role: 'assistant', content: content ?? [{ type: 'text', text }], stop_reason: stop, ...extra }))
  }

/** An error reply from the API, with `status`. */
export const apiError = (status, message = 'Something went wrong.') => (req, res) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message } }))
}

export async function startFakeAnthropic(handler = reply('A summary.')) {
  const seen = []
  const open = new Set()
  const fake = {
    seen,
    handler,
    url: '',
    close: () => {
      for (const res of open) res.destroy()
      server.closeAllConnections()
      return new Promise((resolve) => server.close(resolve))
    },
  }
  const server = http.createServer(async (req, res) => {
    const chunks = []
    try {
      for await (const c of req) chunks.push(c)
    } catch {
      return
    }
    const body = Buffer.concat(chunks)
    // Big requests are only counted, so a run of them doesn't fill the test's memory.
    let json = null
    try {
      if (body.length < 2 * 1024 * 1024) json = JSON.parse(body.toString('utf8'))
    } catch {}
    const entry = { method: req.method, url: req.url, headers: req.headers, size: body.length, json, aborted: false }
    seen.push(entry)
    open.add(res)
    res.on('close', () => {
      open.delete(res)
      if (!res.writableFinished) entry.aborted = true
    })
    fake.handler(req, res, entry)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  fake.url = `http://127.0.0.1:${server.address().port}`
  return fake
}
