import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, type AxiosResponse } from 'axios'
import { useToast } from '@/composables/useToast'

const show = vi.fn()
vi.mock('vue-toastification', () => ({ useToast: () => show, TYPE: { ERROR: 'error' } }))

const axiosError = (detail: unknown, status = 409) =>
  new AxiosError(`Request failed with status code ${status}`, `${status}`, undefined, undefined, {
    status,
    data: { detail },
  } as AxiosResponse)

describe('useToast', () => {
  beforeEach(() => show.mockReset())

  it.each([
    ['a text', 'a text'],
    [axiosError('La raison'), 'La raison'],
    [axiosError([{ msg: 'field' }], 422), "Une valeur saisie n'est pas acceptée."],
    [axiosError(undefined, 429), 'Trop de demandes : attendez un peu, puis réessayez.'],
    [axiosError(undefined, 500), 'Une erreur est survenue'],
    [new AxiosError('Network Error'), 'Le site ne répond pas : vérifiez votre connexion, puis réessayez.'],
    [new Error('réseau'), 'réseau'],
    [null, 'Une erreur est survenue'],
  ])('shows the reason the server gives, else the error', (error, message) => {
    useToast().error(error)
    expect(show).toHaveBeenCalledWith(message, { type: 'error' })
  })
})
