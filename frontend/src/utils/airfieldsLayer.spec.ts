// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import L from 'leaflet'
import { drawAirfields, type AirfieldsDrawOptions } from './airfieldsLayer'
import { BATUMI } from './fixtures/airfields'

const FILE = { theatre: 'Caucasus', airfields: [BATUMI] }
const AROUND_BATUMI = L.latLngBounds([41.55, 41.5], [41.67, 41.7])
const FAR_AWAY = L.latLngBounds([45, 37], [45.2, 37.3])

function options(overrides: Partial<AirfieldsDrawOptions> = {}): AirfieldsDrawOptions {
  return {
    escape: (v) => String(v),
    label: (a) => a.name,
    onClick: vi.fn(),
    ilsTooltip: () => 'ILS',
    ...overrides,
  }
}

const count = (group: L.LayerGroup, type: new (...args: never[]) => L.Layer) =>
  group.getLayers().filter((layer) => layer instanceof type).length

describe('drawAirfields', () => {
  it('draws nothing below the zoom where a runway is readable', () => {
    const group = L.layerGroup()
    expect(drawAirfields(group, FILE, { zoom: 9, bounds: AROUND_BATUMI }, options())).toBe(0)
    expect(group.getLayers()).toHaveLength(0)
  })

  it("draws the label alone from far on a server's map, in the colour of the side that holds the field", () => {
    const group = L.layerGroup()
    const drawn = options({ far: () => true, color: () => '#123456' })
    expect(drawAirfields(group, FILE, { zoom: 7, bounds: AROUND_BATUMI }, drawn)).toBe(1)
    expect(group.getLayers()).toHaveLength(1)
    expect(((group.getLayers()[0] as L.Marker).options.icon!.options as L.DivIconOptions).html).toContain('color:#123456')
    drawAirfields(group, FILE, { zoom: 11, bounds: AROUND_BATUMI }, drawn)
    const runway = group.getLayers().find((l) => l instanceof L.Polygon) as L.Polygon
    expect(runway.options.color).toBe('#123456')
  })

  it("keeps the fields it is told to from afar, and shows them once zoomed in", () => {
    const hidden = options({ far: () => false })
    expect(drawAirfields(L.layerGroup(), FILE, { zoom: 9, bounds: AROUND_BATUMI }, hidden)).toBe(0)
    expect(drawAirfields(L.layerGroup(), FILE, { zoom: 10, bounds: AROUND_BATUMI }, hidden)).toBe(1)
  })

  it('draws nothing without a file', () => {
    expect(drawAirfields(L.layerGroup(), null, { zoom: 12, bounds: AROUND_BATUMI }, options())).toBe(0)
  })

  it('draws only the airfields of the view', () => {
    expect(drawAirfields(L.layerGroup(), FILE, { zoom: 12, bounds: FAR_AWAY }, options())).toBe(0)
  })

  it('draws the runway, its two numbers, the ILS line with its five ticks and the label', () => {
    const group = L.layerGroup()
    expect(drawAirfields(group, FILE, { zoom: 11, bounds: AROUND_BATUMI }, options())).toBe(1)
    expect(count(group, L.Polygon)).toBe(1)
    // the ILS line and its five ticks (the polygon is a polyline too)
    expect(count(group, L.Polyline) - count(group, L.Polygon)).toBe(6)
    // two runway numbers and the label
    expect(count(group, L.Marker)).toBe(3)
    // the parking stands wait for a closer zoom
    expect(count(group, L.CircleMarker)).toBe(0)
  })

  it('adds the parking stands up close', () => {
    const group = L.layerGroup()
    drawAirfields(group, FILE, { zoom: 14, bounds: AROUND_BATUMI }, options())
    expect(count(group, L.CircleMarker)).toBe(1)
  })

  it('writes no label for an airfield a campaign zone already names', () => {
    const group = L.layerGroup()
    drawAirfields(group, FILE, { zoom: 11, bounds: AROUND_BATUMI }, options({ label: () => null }))
    expect(count(group, L.Marker)).toBe(2)
  })

  it('hands a click on the runway to the caller, with the airfield', () => {
    const group = L.layerGroup()
    const onClick = vi.fn()
    drawAirfields(group, FILE, { zoom: 11, bounds: AROUND_BATUMI }, options({ onClick }))
    const runway = group.getLayers().find((layer) => layer instanceof L.Polygon) as L.Polygon
    runway.fire('click', { latlng: L.latLng(41.61, 41.6) })
    expect(onClick).toHaveBeenCalledWith(BATUMI, [41.61, 41.6])
  })

  it('draws an airfield whose runways are not captured yet: its ILS and its label', () => {
    const group = L.layerGroup()
    const uncaptured = { theatre: 'Caucasus', airfields: [{ ...BATUMI, runways: undefined }] }
    drawAirfields(group, uncaptured, { zoom: 11, bounds: AROUND_BATUMI }, options())
    expect(count(group, L.Polygon)).toBe(0)
    expect(count(group, L.Marker)).toBe(1)
    expect(count(group, L.Polyline)).toBe(6)
  })
})
