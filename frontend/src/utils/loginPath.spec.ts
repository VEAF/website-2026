import { describe, expect, it } from 'vitest'
import { expiredLoginPath } from '@/utils/loginPath'

describe('the sign-in page of a dead session', () => {
  it.each([
    ['/replays', '?tab=sitac', '/login?expired=1&redirect=%2Freplays%3Ftab%3Dsitac'],
    ['/', '', '/login?expired=1'],
    ['/auth/discord/callback', '?code=a&state=b', '/login?expired=1'],
  ])('goes back to the page that was open', (pathname, search, path) => {
    expect(expiredLoginPath({ pathname, search })).toBe(path)
  })
})
