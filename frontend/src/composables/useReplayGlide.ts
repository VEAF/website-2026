// The aircraft of a replay at each frame of the screen (the recording has one a second): `place` puts them where they are
// at this very moment, while the replay plays, and once when its clock is moved by hand. The live map never runs it.
import { onBeforeUnmount, onMounted, watch } from 'vue'
import type { Map as LeafletMap } from 'leaflet'
import { useCampaignScope } from '@/composables/useCampaignScope'

export function useReplayGlide(map: () => LeafletMap | null | undefined, place: () => void) {
  const scope = useCampaignScope()
  let request: number | null = null
  // Leaflet scales the symbols itself during a zoom: one moved then would land out of place
  let zooming = false
  let heard: LeafletMap | null = null

  function step() {
    request = requestAnimationFrame(step)
    if (!zooming) place()
  }
  function stop() {
    if (request !== null) cancelAnimationFrame(request)
    request = null
  }
  const onZoomStart = () => (zooming = true)
  function onZoomEnd() {
    zooming = false
    if (scope.replay.value) place()
  }

  onMounted(() => {
    heard = map() ?? null
    heard?.on('zoomstart', onZoomStart).on('zoomend', onZoomEnd)
    watch(
      () => !!scope.replay.value?.playing(),
      (on) => {
        stop()
        if (on) step()
      },
      { immediate: true },
    )
    // paused: a jump of the clock inside the same recorded frame; and the end of the replay, back to the places given
    watch([scope.replay, () => scope.replay.value?.now()], () => {
      if (request === null && !zooming) place()
    })
  })
  onBeforeUnmount(() => {
    stop()
    heard?.off('zoomstart', onZoomStart).off('zoomend', onZoomEnd)
  })
}
