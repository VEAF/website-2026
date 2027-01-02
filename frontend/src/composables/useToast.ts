import { isAxiosError } from 'axios'
import { useToast as useVueToast, TYPE } from 'vue-toastification'

export function useToast() {
  const toast = useVueToast()

  function success(message: string) {
    toast(message, { type: TYPE.SUCCESS })
  }

  function error(err: unknown) {
    let message = 'Une erreur est survenue'
    if (typeof err === 'string') {
      message = err
    } else {
      // The server's own words first: an axios error is an Error too, whose message only gives the HTTP code
      const detail = (err as { response?: { data?: { detail?: unknown } } } | null)?.response?.data?.detail
      if (typeof detail === 'string' && detail) message = detail
      // axios' own messages are in English, and give a code that says nothing to a visitor
      else if (isAxiosError(err)) {
        if (!err.response) message = 'Le site ne répond pas : vérifiez votre connexion, puis réessayez.'
        else if (err.response.status === 422) message = "Une valeur saisie n'est pas acceptée."
        else if (err.response.status === 429) message = 'Trop de demandes : attendez un peu, puis réessayez.'
      } else if (err instanceof Error) message = err.message
    }
    toast(message, { type: TYPE.ERROR })
  }

  function info(message: string, timeout?: number) {
    toast(message, { type: TYPE.INFO, ...(timeout !== undefined && { timeout }) })
  }

  function warning(message: string) {
    toast(message, { type: TYPE.WARNING })
  }

  return { success, error, info, warning }
}
