// @vitest-environment happy-dom
// The aircraft of a replay move between two recorded frames, on the map and on the radar; the live map's do not.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import L from 'leaflet'
import CampaignMap from '@/components/campaign/CampaignMap.vue'
import { resetCampaignScope, useCampaignScope } from '@/composables/useCampaignScope'
import { placeKey, type Place } from '@/utils/replayMotion'
import type { CampaignSitac, LatLon } from '@/types/campaign'

const ZIP: LatLon = [42, 42]
const MIG: LatLon = [42.2, 42.4]
const SITAC = {
  theatre: 'Caucasus',
  player_side: 'blue',
  zones: [{ name: 'Kutaisi', kind: 'airfield', lat: 42.17, lon: 42.48 }],
  players: [{ playerName: 'Zip', name: 'Viper-1-1', unitType: 'F-16C_50', coalition: 'blue', latitude: ZIP[0], longitude: ZIP[1], heading: 90, speed: 200, altitude: 6000 }],
  units: [{ kind: 'aircraft', side: 'red', type: 'MiG-29S', group: 'CAP', name: 'CAP-1', lat: MIG[0], lon: MIG[1], heading: 350, speed: 200, altitude: 8000 }],
} as unknown as CampaignSitac

// the frames of the screen, one at a time
let waiting: FrameRequestCallback[] = []
function screenFrame() {
  waiting.splice(0).forEach((f) => f(0))
}

const playing = ref(true)
const time = ref(1000)
let places: Map<string, Place> | null = null
function replayOn() {
  useCampaignScope().replay.value = { now: () => time.value, past: (times) => times.map(() => null), reads: () => 0, playing: () => playing.value, places: () => places }
}
const at = (zip: LatLon, mig: LatLon, heading: number) =>
  new Map<string, Place>([
    [placeKey(ZIP), { pos: zip, heading: 90, altitude: 6000 }],
    [placeKey(MIG), { pos: mig, heading, altitude: 8000 }],
  ])

// where the markers are told to be; happy-dom lays nothing out
const markers = new Set<L.Marker>()
const onAdd = L.Marker.prototype.onAdd
beforeEach(() => {
  localStorage.clear()
  resetCampaignScope()
  playing.value = true
  time.value = 1000
  places = null
  waiting = []
  markers.clear()
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => waiting.push(f))
  vi.stubGlobal('cancelAnimationFrame', () => (waiting = []))
  vi.spyOn(L.Marker.prototype, 'onAdd').mockImplementation(function (this: L.Marker, map: L.Map) {
    markers.add(this)
    return onAdd.call(this, map)
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const markerOf = (text: string) => [...markers].find((m) => (m.getElement()?.outerHTML ?? '').includes(text))!
const placeOf = (m: L.Marker): LatLon => [m.getLatLng().lat, m.getLatLng().lng]
const turnOf = (m: L.Marker) => m.getElement()!.querySelector('i')!.style.transform

async function open(radar: boolean) {
  const scope = useCampaignScope()
  scope.available.value = radar
  scope.setRadar(radar)
  const wrapper = mount(CampaignMap, { props: { sitac: SITAC }, attachTo: document.body })
  await wrapper.vm.$nextTick()
  return wrapper
}

describe('the aircraft of a replay, between two recorded frames', () => {
  it('move at each frame of the screen while it plays, and are back where the live map has them after it', async () => {
    replayOn()
    const wrapper = await open(false)
    const zip = markerOf('Zip')
    const mig = markerOf('data-heading')
    expect(placeOf(zip)).toEqual(ZIP)
    // WHEN a frame of the screen comes, the recorded one the same
    places = at([42.1, 42.3], [42.25, 42.5], 355)
    screenFrame()
    expect(placeOf(zip)).toEqual([42.1, 42.3])
    expect(placeOf(mig)).toEqual([42.25, 42.5])
    expect(turnOf(mig)).toBe('rotate(265.0deg)')
    // the map drawn again keeps them there
    await wrapper.setProps({ sitac: { ...SITAC } })
    expect(placeOf(zip)).toEqual([42.1, 42.3])
    // WHEN the replay ends
    useCampaignScope().replay.value = null
    await wrapper.vm.$nextTick()
    expect(placeOf(zip)).toEqual(ZIP)
    expect(turnOf(mig)).toBe('rotate(260.0deg)')
    expect(waiting).toHaveLength(0)
    wrapper.unmount()
  })

  it('jump at once with the clock when paused, and stay out of a zoom under way', async () => {
    playing.value = false
    replayOn()
    const wrapper = await open(false)
    const mig = markerOf('data-heading')
    expect(waiting).toHaveLength(0)
    places = at(ZIP, [42.3, 42.6], 350)
    time.value = 1500
    await wrapper.vm.$nextTick()
    expect(placeOf(mig)).toEqual([42.3, 42.6])
    // a zoom under way: Leaflet moves the symbols
    const map = (mig as unknown as { _map: L.Map })._map
    playing.value = true
    await wrapper.vm.$nextTick()
    map.fire('zoomstart')
    places = at(ZIP, [42.35, 42.7], 350)
    screenFrame()
    expect(placeOf(mig)).toEqual([42.3, 42.6])
    map.fire('zoomend')
    expect(placeOf(mig)).toEqual([42.35, 42.7])
    wrapper.unmount()
  })

  it('take their block, vector and rings along on the radar', async () => {
    const lines = new Map<L.Polyline, L.LatLng[]>()
    const setLatLngs = L.Polyline.prototype.setLatLngs
    vi.spyOn(L.Polyline.prototype, 'setLatLngs').mockImplementation(function (this: L.Polyline, points) {
      const out = setLatLngs.call(this, points)
      lines.set(this, this.getLatLngs() as L.LatLng[])
      return out
    })
    replayOn()
    const wrapper = await open(true)
    const icon = [...markers].find((m) => m.getElement()?.classList.contains('scope-contact') && placeOf(m)[0] === ZIP[0])!
    places = at([42.1, 42.3], [42.25, 42.5], 355)
    screenFrame()
    expect(placeOf(icon)).toEqual([42.1, 42.3])
    // the vector starts at the symbol
    expect([...lines.values()].some((l) => l.length === 2 && l[0].lat === 42.1 && l[0].lng === 42.3)).toBe(true)
    // a live tick later, it is where the feed says
    useCampaignScope().replay.value = null
    await wrapper.vm.$nextTick()
    expect(placeOf(icon)).toEqual(ZIP)
    wrapper.unmount()
  })

  it('never ask for a frame of the screen on the live map', async () => {
    const wrapper = await open(true)
    expect(waiting).toHaveLength(0)
    wrapper.unmount()
  })
})
