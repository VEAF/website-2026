import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, type AxiosResponse } from 'axios'
import { useToast } from '@/composables/useToast'

const show = vi.fn()
vi.mock('vue-toastification', () => ({ useToast: () => show, TYPE: { ERROR: 'error' } }))

const axiosError = (detail: unknown) =>
  new AxiosError('Request failed with status code 409', '409', undefined, undefined, { data: { detail } } as AxiosResponse)

describe('useToast', () => {
  beforeEach(() => show.mockReset())

  it.each([
    ['a text', 'a text'],
    [axiosError('La raison'), 'La raison'],
    [axiosError([{ msg: 'field' }]), 'Request failed with status code 409'],
    [new Error('réseau'), 'réseau'],
    [null, 'Une erreur est survenue'],
  ])('shows the reason the server gives, else the error', (error, message) => {
    useToast().error(error)
    expect(show).toHaveBeenCalledWith(message, { type: 'error' })
  })
})
