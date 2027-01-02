// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import apiClient from './client'
import { getSiteInfo, knownSiteInfo, resetSiteInfo } from './siteInfo'

afterEach(() => {
  vi.restoreAllMocks()
  resetSiteInfo()
})

describe('getSiteInfo', () => {
  it('asks GET /api once and keeps the answer', async () => {
    // GIVEN
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue({ data: { version: '1.0', esri_api_key: 'k' } })

    // WHEN
    const [first, second] = await Promise.all([getSiteInfo(), getSiteInfo()])
    const third = await getSiteInfo()

    // THEN
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('/')
    expect(first).toEqual({ version: '1.0', esri_api_key: 'k' })
    expect(second).toBe(first)
    expect(third).toBe(first)
    expect(knownSiteInfo()).toBe(first)
  })

  it('gives an empty answer when the API fails, and asks again next time', async () => {
    // GIVEN
    const get = vi
      .spyOn(apiClient, 'get')
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ data: { esri_api_key: 'k' } })

    // WHEN / THEN
    expect(knownSiteInfo()).toBeNull()
    expect(await getSiteInfo()).toEqual({})
    expect(knownSiteInfo()).toBeNull()
    expect(await getSiteInfo()).toEqual({ esri_api_key: 'k' })
    expect(get).toHaveBeenCalledTimes(2)
  })
})
