// The one live radio engine of the site, shared by the radio page and the campaign map's radio tool: going from one
// to the other keeps the connection and the settings. It lives outside any component (its own effect scope), and
// the router closes it on the other pages (`utils/liveRadioSession.ts`).
import { effectScope } from 'vue'
import { useLiveRadio } from '@/composables/useLiveRadio'
import { registerLiveRadioSession } from '@/utils/liveRadioSession'

export type LiveRadio = ReturnType<typeof useLiveRadio>

let shared: LiveRadio | null = null

export function useSharedLiveRadio(): LiveRadio {
  if (!shared) {
    // Detached: the watchers of the engine must not stop with the component that happened to create it
    const engine = effectScope(true).run(() => useLiveRadio({ disconnectOnUnmount: false }))
    if (!engine) throw new Error('live radio engine not created')
    shared = engine
    registerLiveRadioSession(engine)
  }
  return shared
}
