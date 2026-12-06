// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import axios, { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios'
import apiClient from '@/api/client'
import { getCampaign } from '@/api/campaign'

const KEY = 'foothold2_server@Bouclier de l_Oronte'

// Node's own (empty) `localStorage` global shadows the DOM one here: give the client a plain in-memory one
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

function reply(config: InternalAxiosRequestConfig, status: number, data: unknown) {
  const response = { data, status, statusText: String(status), headers: {}, config }
  if (status >= 400) throw new AxiosError('error', String(status), config, null, response)
  return response
}

describe('campaign map and an expired token', () => {
  const original = apiClient.defaults.adapter
  afterEach(() => {
    apiClient.defaults.adapter = original
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('refreshes the token on the 401 and retries: the map keeps its level', async () => {
    // GIVEN: the backend refuses the expired token and accepts the refreshed one
    localStorage.setItem('access_token', 'expired')
    const seen: (string | undefined)[] = []
    const adapter: AxiosAdapter = async (config) => {
      const auth = String(config.headers.Authorization ?? '')
      seen.push(auth)
      return auth === 'Bearer fresh'
        ? reply(config, 200, { key: KEY, view: 'full', sitac: {} })
        : reply(config, 401, { detail: 'Invalid token' })
    }
    apiClient.defaults.adapter = adapter
    const refresh = vi.spyOn(axios, 'post').mockResolvedValue({ data: { access_token: 'fresh' } })

    // WHEN
    const data = await getCampaign(KEY)

    // THEN
    expect(refresh).toHaveBeenCalledWith('/api/auth/refresh')
    expect(seen).toEqual(['Bearer expired', 'Bearer fresh'])
    expect(data.view).toBe('full')
    expect(localStorage.getItem('access_token')).toBe('fresh')
  })

  it('sends no token for an anonymous visitor, who gets the public view', async () => {
    let auth: unknown = 'not called'
    apiClient.defaults.adapter = async (config) => {
      auth = config.headers.Authorization
      return reply(config, 200, { key: KEY, view: 'public', sitac: {} })
    }

    const data = await getCampaign(KEY)

    expect(auth).toBeUndefined()
    expect(data.view).toBe('public')
  })
})
