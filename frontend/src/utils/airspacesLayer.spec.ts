// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import L from 'leaflet'
import { drawAirspaces } from './airspacesLayer'
import { AIRSPACES } from './fixtures/airspaces'

describe('drawAirspaces', () => {
  it('draws nothing without a file', () => {
    expect(drawAirspaces(L.layerGroup(), null, { onClick: vi.fn() })).toBe(0)
  })

  it('draws every zone, the largest first so the smaller stay above, in the pane asked', () => {
    const group = L.layerGroup()
    expect(drawAirspaces(group, AIRSPACES, { pane: 'airspacePane', onClick: vi.fn() })).toBe(3)
    const all = group.getLayers() as L.Polygon[]
    // each over its dark casing, which takes no click
    expect(all).toHaveLength(6)
    expect(all.filter((p) => p.options.interactive === false)).toEqual([all[0], all[2], all[4]])
    expect(all.every((p) => p.options.pane === 'airspacePane')).toBe(true)
    const polygons = all.filter((p) => p.options.interactive !== false)
    expect(polygons.map((p) => (p.options as { className: string }).className)).toEqual([
      'campaign-airspace campaign-airspace-tma',
      'campaign-airspace campaign-airspace-ctr',
      'campaign-airspace campaign-airspace-r',
    ])
  })

  it('gives a click its point', () => {
    const onClick = vi.fn()
    const group = L.layerGroup()
    drawAirspaces(group, AIRSPACES, { onClick })
    ;(group.getLayers()[3] as L.Polygon).fire('click', { latlng: L.latLng(42.2, 42.5) })
    expect(onClick).toHaveBeenCalledWith([42.2, 42.5])
  })

  it('keeps a click from the map, unless a tool asks to let it through', () => {
    const map = L.map(document.createElement('div')).setView([42.2, 42.5], 8)
    const onMap = vi.fn()
    map.on('click', onMap)
    let through = false
    const onClick = vi.fn()
    const group = L.layerGroup().addTo(map)
    drawAirspaces(group, AIRSPACES, { onClick, passThrough: () => through })
    const ctr = group.getLayers()[3] as L.Polygon
    // a real DOM click on the zone's path, which Leaflet hands to the zone, then to the map unless stopped
    const click = () => ctr.getElement()!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    click()
    expect([onClick.mock.calls.length, onMap.mock.calls.length]).toEqual([1, 0])
    through = true
    click()
    expect([onClick.mock.calls.length, onMap.mock.calls.length]).toEqual([1, 1])
    map.remove()
  })

  it('clears what it drew before', () => {
    const group = L.layerGroup()
    drawAirspaces(group, AIRSPACES, { onClick: vi.fn() })
    drawAirspaces(group, { ...AIRSPACES, airspaces: [] }, { onClick: vi.fn() })
    expect(group.getLayers()).toHaveLength(0)
  })
})
