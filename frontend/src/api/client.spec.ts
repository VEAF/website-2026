// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import apiClient from '@/api/client'

const unauthorized = (detail: string) => async (config: InternalAxiosRequestConfig) => {
  throw new AxiosError('Request failed with status code 401', 'ERR_BAD_REQUEST', config, undefined, {
    status: 401,
    statusText: '',
    headers: {},
    config,
    data: { detail },
  })
}

describe('a 401', () => {
  const refresh = vi.spyOn(axios, 'post')

  beforeEach(() => {
    refresh.mockReset()
    refresh.mockRejectedValue(new Error('no session'))
    window.history.replaceState(null, '', '/login')
  })

  it('to a wrong password is an answer: no refresh, and the reason reaches the form', async () => {
    apiClient.defaults.adapter = unauthorized('E-mail ou mot de passe incorrect.')
    await expect(apiClient.post('/auth/login', {})).rejects.toMatchObject({
      response: { data: { detail: 'E-mail ou mot de passe incorrect.' } },
    })
    expect(refresh).not.toHaveBeenCalled()
  })

  it('to any other call renews the session first', async () => {
    apiClient.defaults.adapter = unauthorized('Invalid token')
    await expect(apiClient.get('/users/me')).rejects.toBeInstanceOf(AxiosError)
    expect(refresh).toHaveBeenCalledWith('/api/auth/refresh')
  })
})
