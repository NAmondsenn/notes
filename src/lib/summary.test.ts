import { describe, expect, test } from 'vitest'
import { MAX_PICTURES, MAX_REQUEST_CHARS, hashText, readPictures, summaryMessage } from './summary'

describe('hashText', () => {
  test('hash changes with text', () => {
    expect(hashText('Cells divide.')).toBe(hashText('Cells divide.'))
    expect(hashText('Cells divide.')).not.toBe(hashText('Cells divide!'))
    expect(hashText('')).not.toBe(hashText(' '))
    expect(hashText('ab')).not.toBe(hashText('ba'))
  })

  test('is FNV-1a as eight hex digits', () => {
    // The published FNV-1a 32-bit test values.
    expect(hashText('')).toBe('811c9dc5')
    expect(hashText('a')).toBe('e40c292c')
    expect(hashText('foobar')).toBe('bf9cf968')
  })

  test('reads every character, not just ASCII', () => {
    expect(hashText('café')).not.toBe(hashText('cafe'))
    expect(hashText('日本')).not.toBe(hashText('日本語'))
  })
})

describe('readPictures', () => {
  const sources = (n: number) => Array.from({ length: n }, (_v, i) => `pic-${i}`)

  test('reads in order and counts every picture in total', async () => {
    const out = await readPictures(sources(3), async (src) => `data-${src}`)
    expect(out.images.map((i) => i.base64)).toEqual(['data-pic-0', 'data-pic-1', 'data-pic-2'])
    expect(out.images.every((i) => i.mime === 'image/jpeg')).toBe(true)
    expect(out).toMatchObject({ read: 3, total: 3 })
  })

  test('stops at 20 pictures and counts the rest only in total', async () => {
    const asked: string[] = []
    const out = await readPictures(sources(64), async (src) => (asked.push(src), 'x'))
    expect(MAX_PICTURES).toBe(20)
    expect(out.read).toBe(20)
    expect(out.total).toBe(64)
    expect(asked).toHaveLength(20) // nothing is drawn that would be thrown away
  })

  test('a picture that cannot be read counts only in total and does not use a place', async () => {
    const out = await readPictures(sources(25), async (src) => (src === 'pic-1' || src === 'pic-2' ? null : 'x'))
    expect(out.read).toBe(20)
    expect(out.total).toBe(25)
    expect(out.images).toHaveLength(20)
    expect(out.images.some((i) => i.base64 === 'x')).toBe(true)
  })

  test('stops before the request would pass 9.5 MB of base64', async () => {
    const big = 'A'.repeat(4_000_000)
    const out = await readPictures(sources(6), async () => big)
    expect(out.read).toBe(2) // 8 MB fits, a third would make 12 MB
    expect(out.total).toBe(6)
  })

  test('a picture that exactly fills the budget is kept', async () => {
    const out = await readPictures(sources(3), async () => 'A'.repeat(MAX_REQUEST_CHARS / 2))
    expect(out.read).toBe(2)
  })

  test('yields between pictures so typing stays smooth', async () => {
    let ticks = 0
    const timer = setInterval(() => ticks++, 0)
    await readPictures(sources(5), async () => 'x')
    clearInterval(timer)
    expect(ticks).toBeGreaterThan(0)
  })

  test('stops as soon as it is cancelled', async () => {
    const controller = new AbortController()
    let drawn = 0
    const run = readPictures(
      sources(10),
      async () => {
        if (++drawn === 2) controller.abort()
        return 'x'
      },
      controller.signal,
    )
    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    expect(drawn).toBe(2)
  })
})

describe('summaryMessage', () => {
  test('401 is a sign-in problem', () => {
    expect(summaryMessage(401, 'whatever')).toMatch(/sign in/i)
  })
  test('404 says summaries are not set up', () => {
    expect(summaryMessage(404, 'ignored')).toBe("Summaries aren't set up on this server.")
  })
  test('413, 429, 502 and 504 show the server message', () => {
    for (const status of [413, 429, 502, 504]) expect(summaryMessage(status, 'Server words.')).toBe('Server words.')
  })
  test('a missing key points to GetFlashed Settings', () => {
    expect(summaryMessage(400, 'No API key. Add one in Settings.')).toBe('No API key. Add one in GetFlashed Settings.')
  })
  test('another 400 shows its message', () => {
    expect(summaryMessage(400, 'Nothing to summarise.')).toBe('Nothing to summarise.')
  })
  test('a reply with no message still says something', () => {
    expect(summaryMessage(502, '')).toMatch(/\S/)
    expect(summaryMessage(500, undefined)).toMatch(/\S/)
  })
})
