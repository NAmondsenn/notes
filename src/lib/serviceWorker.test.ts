import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'

const config = readFileSync(new URL('../../vite.config.ts', import.meta.url), 'utf8')

describe('the service worker and the sign-in pages', () => {
  test('the navigation fallback lets /auth/ through as it does /api/', () => {
    const line = config.split('\n').find((l) => l.includes('navigateFallbackDenylist')) ?? ''
    expect(line).toContain('/\\/api\\//')
    expect(line).toContain('/\\/auth\\//')
  })

  test('the dev proxy carries /auth to the server too', () => {
    expect(config).toContain("'/api'")
    expect(config).toContain("'/auth'")
  })
})
