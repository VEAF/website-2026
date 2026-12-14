// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import L from 'leaflet'
import { setLayerOpacity } from '@/utils/layerOpacity'

describe('setLayerOpacity', () => {
  let map: L.Map | null = null
  afterEach(() => {
    map?.remove()
    map = null
  })

  function drawn() {
    const el = document.createElement('div')
    document.body.appendChild(el)
    map = L.map(el, { center: [36, 37], zoom: 7 })
    const group = L.layerGroup().addTo(map)
    const zone = L.polygon(
      [
        [36, 37],
        [36.5, 37],
        [36.5, 37.5],
      ],
      { opacity: 0.8, fillOpacity: 0.12 },
    ).addTo(group)
    const line = L.polyline([[36, 37], [36.2, 37.2]], { opacity: 1 }).addTo(group)
    const faded = L.marker([36, 37], { opacity: 0.4 }).addTo(group)
    const marker = L.marker([36.1, 37.1]).bindTooltip('Minakh', { permanent: true }).addTo(group)
    return { group, zone, line, faded, marker }
  }

  it('scales each shape by its own opacity below 100 %', () => {
    const { group, zone, faded, marker } = drawn()
    setLayerOpacity(group, 0.5)
    expect(zone.options.opacity).toBeCloseTo(0.4)
    expect(zone.options.fillOpacity).toBeCloseTo(0.06)
    expect(faded.options.opacity).toBeCloseTo(0.2)
    expect(marker.getTooltip()!.options.opacity).toBeCloseTo(0.45)
  })

  it('makes faint shapes denser above 100 %, never past 1', () => {
    // GIVEN a layer WHEN its slider goes to 200 %
    const { group, zone, line, faded, marker } = drawn()
    setLayerOpacity(group, 2)
    // THEN the faint fill doubles, the outline and the line already near or at 1 stop at 1
    expect(zone.options.fillOpacity).toBeCloseTo(0.24)
    expect(zone.options.opacity).toBe(1)
    expect(line.options.opacity).toBe(1)
    expect(faded.options.opacity).toBeCloseTo(0.8)
    expect(marker.options.opacity).toBe(1)
    expect(marker.getTooltip()!.options.opacity).toBe(1)
  })

  it('gives back each shape its own opacity at 100 %, whatever came before', () => {
    const { group, zone, faded } = drawn()
    setLayerOpacity(group, 2)
    setLayerOpacity(group, 0.3)
    setLayerOpacity(group, 1)
    expect(zone.options.opacity).toBeCloseTo(0.8)
    expect(zone.options.fillOpacity).toBeCloseTo(0.12)
    expect(faded.options.opacity).toBeCloseTo(0.4)
  })
})
