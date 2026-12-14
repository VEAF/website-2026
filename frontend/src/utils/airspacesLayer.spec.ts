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
    const polygons = group.getLayers() as L.Polygon[]
    expect(polygons.map((p) => (p.options as { className: string }).className)).toEqual([
      'campaign-airspace campaign-airspace-tma',
      'campaign-airspace campaign-airspace-ctr',
      'campaign-airspace campaign-airspace-r',
    ])
    expect(polygons.every((p) => p.options.pane === 'airspacePane' && p.options.bubblingMouseEvents === false)).toBe(true)
  })

  it('gives a click its point', () => {
    const onClick = vi.fn()
    const group = L.layerGroup()
    drawAirspaces(group, AIRSPACES, { onClick })
    ;(group.getLayers()[1] as L.Polygon).fire('click', { latlng: L.latLng(42.2, 42.5) })
    expect(onClick).toHaveBeenCalledWith([42.2, 42.5])
  })

  it('clears what it drew before', () => {
    const group = L.layerGroup()
    drawAirspaces(group, AIRSPACES, { onClick: vi.fn() })
    drawAirspaces(group, { ...AIRSPACES, airspaces: [] }, { onClick: vi.fn() })
    expect(group.getLayers()).toHaveLength(0)
  })
})
