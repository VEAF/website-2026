// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import L from 'leaflet'
import type { LatLon } from '@/types/campaign'
import { KeyedLayer, keepOnTop, settleOrder, type MarkerSpec } from '@/utils/keyedLayer'
import { setLayerOpacity } from '@/utils/layerOpacity'

let map: L.Map
let layer: KeyedLayer
let touched: MutationRecord[]
let observer: MutationObserver

beforeEach(() => {
  const el = document.createElement('div')
  document.body.appendChild(el)
  map = L.map(el, { center: [36, 37], zoom: 8 })
  layer = new KeyedLayer()
  layer.group.addTo(map)
  touched = []
  observer = new MutationObserver(() => {})
  observer.observe(el, { childList: true, subtree: true, attributes: true, characterData: true })
})
afterEach(() => {
  observer.disconnect()
  map.remove()
  document.body.replaceChildren()
})

const icon = (text: string) => ({ className: 'test', html: `<i>${text}</i>`, iconSize: [10, 10] as [number, number] })
const unit = (name: string, pos: LatLon = [36, 37], more: Partial<MarkerSpec> = {}) => ({ name, pos, more })
function draw(...units: ReturnType<typeof unit>[]) {
  layer.begin()
  for (const u of units) layer.marker(u.name, { pos: u.pos, icon: icon(u.name), tooltip: u.name, ...u.more })
  return layer.end()
}
const texts = () => [...document.querySelectorAll('.test')].map((e) => e.textContent)
const elements = () => [...document.querySelectorAll<HTMLElement>('.test')]
/** What the page went through since the last call. */
const changes = () => (touched = observer.takeRecords())

describe('a keyed layer', () => {
  it('touches nothing when it is told the same thing again', () => {
    draw(unit('A'), unit('B', [36.1, 37]))
    changes()
    const changed = draw(unit('A'), unit('B', [36.1, 37]))
    expect(changes()).toEqual([])
    expect(changed).toBe(false)
  })

  it('touches the one marker that moved, and keeps its element', () => {
    draw(unit('A'), unit('B', [36.1, 37]), unit('C', [36.2, 37]))
    const before = elements()
    changes()
    draw(unit('A'), unit('B', [36.15, 37]), unit('C', [36.2, 37]))
    changes()
    expect(new Set(touched.map((m) => m.target))).toEqual(new Set([before[1]]))
    expect(elements()).toEqual(before)
  })

  it('changes an icon and a tooltip in place', () => {
    draw(unit('A', [36, 37]))
    const [element] = elements()
    const marker = layer.layers()[0]
    marker.openTooltip()
    draw(unit('A', [36, 37], { icon: icon('A2'), tooltip: 'A, tourné' }))
    expect(elements()).toEqual([element])
    expect(texts()).toEqual(['A2'])
    expect(document.querySelector('.leaflet-tooltip')?.textContent).toBe('A, tourné')
  })

  it('adds and removes only what came and went', () => {
    draw(unit('A'), unit('B'))
    const [a] = elements()
    draw(unit('A'), unit('C'))
    expect(texts()).toEqual(['A', 'C'])
    expect(elements()[0]).toBe(a)
    expect(layer.size).toBe(2)
    expect(layer.group.getLayers()).toHaveLength(2)
  })

  it('keeps apart two things told under the same key', () => {
    draw(unit('A', [36, 37]), unit('A', [36.1, 37]), unit('A', [36.2, 37]))
    expect(elements()).toHaveLength(3)
    changes()
    draw(unit('A', [36, 37]), unit('A', [36.1, 37]), unit('A', [36.2, 37]))
    expect(changes()).toEqual([])
    draw(unit('A', [36, 37]))
    expect(elements()).toHaveLength(1)
  })

  it('calls the click of the last draw, on the marker of the first', () => {
    const first = vi.fn()
    const last = vi.fn()
    draw(unit('A', [36, 37], { onClick: first }))
    const [element] = elements()
    draw(unit('A', [36, 37], { onClick: last }))
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(first).not.toHaveBeenCalled()
    expect(last).toHaveBeenCalledOnce()
  })

  it('leaves the click to the map once a marker has none of its own', () => {
    const onMap = vi.fn()
    map.on('click', onMap)
    draw(unit('A', [36, 37], { tooltip: '', onClick: () => {} }))
    elements()[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onMap).not.toHaveBeenCalled()
    draw(unit('A', [36, 37], { tooltip: '' }))
    elements()[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onMap).toHaveBeenCalledOnce()
  })

  it('moves and restyles a path in place, and drops the dashes it no longer has', () => {
    const path = (points: LatLon[], style: L.PathOptions) => {
      layer.begin()
      layer.path('route', { shape: 'polyline', at: points, style })
      layer.end()
      return document.querySelector('path')!
    }
    const element = path([[36, 37], [36.1, 37]], { color: '#f00', dashArray: '4, 8' })
    expect(path([[36, 37], [36.2, 37.2]], { color: '#00f' })).toBe(element)
    expect((layer.layers()[0] as L.Polyline).getLatLngs()).toEqual([L.latLng(36, 37), L.latLng(36.2, 37.2)])
    expect(element.getAttribute('stroke')).toBe('#00f')
    expect(element.getAttribute('stroke-dasharray')).toBeNull()
  })

  it('moves and resizes a circle in place', () => {
    const circle = (pos: LatLon, radius: number) => {
      layer.begin()
      layer.path('zone', { shape: 'circle', at: pos, radius, style: { color: '#f00' } })
      layer.end()
      return layer.layers()[0] as L.Circle
    }
    const drawn = circle([36, 37], 1000)
    expect(circle([36.1, 37], 2000)).toBe(drawn)
    expect(drawn.getLatLng().lat).toBe(36.1)
    expect(drawn.getRadius()).toBe(2000)
  })

  it('keeps the opacity of the slider when a marker fades, in place', () => {
    layer = new KeyedLayer(() => 0.5)
    layer.group.addTo(map)
    map.on('layeradd', (e) => setLayerOpacity(e.layer, 0.5))
    draw(unit('A', [36, 37], { opacity: 0.8 }))
    const [element] = elements()
    expect(element.style.opacity).toBe('0.4')
    draw(unit('A', [36, 37], { opacity: 0.4 }))
    expect(elements()).toEqual([element])
    expect(element.style.opacity).toBe('0.2')
    setLayerOpacity(layer.group, 1)
    expect(element.style.opacity).toBe('0.4')
  })

  it('keeps the opacity of the slider when a path changes colour', () => {
    layer = new KeyedLayer(() => 0.5)
    layer.group.addTo(map)
    map.on('layeradd', (e) => setLayerOpacity(e.layer, 0.5))
    const path = (color: string) => {
      layer.begin()
      layer.path('zone', { shape: 'circle', at: [36, 37], radius: 1000, style: { color, fillOpacity: 0.4 } })
      layer.end()
      return document.querySelector('path')!
    }
    const element = path('#f00')
    expect(element.getAttribute('fill-opacity')).toBe('0.2')
    expect(path('#00f')).toBe(element)
    expect([element.getAttribute('fill-opacity'), element.getAttribute('stroke-opacity')]).toEqual(['0.2', '0.5'])
  })

  it('gains and loses a tooltip in place, an open popup with it', () => {
    draw(unit('A', [36, 37], { tooltip: '' }))
    const marker = layer.layers()[0] as L.Marker
    marker.bindPopup('A').openPopup()
    draw(unit('A', [36, 37], { tooltip: 'endormie' }))
    expect(layer.layers()[0]).toBe(marker)
    expect(marker.getTooltip()?.getContent()).toBe('endormie')
    draw(unit('A', [36, 37], { tooltip: '' }))
    expect(marker.getTooltip()).toBeFalsy()
    expect(marker.isPopupOpen()).toBe(true)
  })

  it('does not pan the map to the open popup of a marker that moves', () => {
    draw(unit('A'))
    const marker = layer.layers()[0] as L.Marker
    marker.bindPopup('A').openPopup()
    const pan = vi.spyOn(map, 'panBy')
    draw(unit('A', [36.3, 37.4]))
    expect(pan).not.toHaveBeenCalled()
    expect(marker.isPopupOpen()).toBe(true)
    expect(marker.getPopup()!.getLatLng()!.lat).toBe(36.3)
  })
})

describe('the order on the page', () => {
  it('slips a newcomer in where a full redraw would have put it, and moves nothing else', () => {
    draw(unit('A'), unit('C'), unit('D'))
    expect(draw(unit('A'), unit('B'), unit('C'), unit('D'))).toBe(true)
    expect(texts()).toEqual(['A', 'C', 'D', 'B'])
    changes()
    settleOrder(layer.layers())
    expect(texts()).toEqual(['A', 'B', 'C', 'D'])
    changes()
    expect(new Set(touched.flatMap((m) => [...m.addedNodes]).map((n) => n.textContent))).toEqual(new Set(['B']))
  })

  it.each([
    [['A', 'B', 'C', 'D'], ['B', 'C', 'D', 'A'], 1],
    [['A', 'B', 'C', 'D'], ['D', 'A', 'B', 'C'], 1],
    [['A', 'B', 'C', 'D'], ['D', 'C', 'B', 'A'], 4],
    [['A', 'B', 'C', 'D'], ['A', 'B', 'C', 'D'], 0],
  ])('goes from %s to %s', (from, to, moves) => {
    draw(...from.map((n) => unit(n)))
    draw(...to.map((n) => unit(n)))
    changes()
    settleOrder(layer.layers())
    expect(texts()).toEqual(to)
    changes()
    expect(touched.flatMap((m) => [...m.addedNodes]).length).toBeLessThanOrEqual(moves)
  })

  it("does not move another layer's elements", () => {
    draw(unit('A'))
    L.marker([36, 37], { icon: L.divIcon({ className: 'test', html: 'autre' }) }).addTo(map)
    draw(unit('B'), unit('A'))
    changes()
    settleOrder(layer.layers())
    expect(texts().filter((t) => t !== 'autre')).toEqual(['B', 'A'])
    changes()
    expect(touched.flatMap((m) => [...m.addedNodes]).map((n) => n.textContent)).not.toContain('autre')
  })
})

describe('the name written on a shape', () => {
  const name = (text: string) => {
    layer.begin()
    layer.path('zone', {
      shape: 'circle',
      at: [36, 37],
      radius: 5000,
      style: {},
      tooltip: text,
      tooltipOptions: { permanent: true, direction: 'center' },
    })
    layer.end()
  }

  it('stays centred through a zoom, measured once for a text', () => {
    // GIVEN names 41 pixels wide, then 80
    let size = 41
    const measured = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => size)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(20)
    name('CAP Nord')
    const tip = document.querySelector<HTMLElement>('.leaflet-tooltip')!
    const left = () => map.latLngToLayerPoint([36, 37]).x - L.DomUtil.getPosition(tip).x
    expect(left()).toBe(21)
    measured.mockClear()

    // WHEN, THEN
    map.setView([36.2, 37.3], 10, { animate: false })
    expect(left()).toBe(21)
    expect(measured).not.toHaveBeenCalled()
    size = 80
    name('CAP Nord-Ouest')
    expect(tip.textContent).toBe('CAP Nord-Ouest')
    expect(left()).toBe(40)
    vi.restoreAllMocks()
  })

  it('is measured again while the map is not shown', () => {
    name('CAP Nord') // nothing has a size here
    const measured = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(40)
    map.setView([36.2, 37.3], 10, { animate: false })
    expect(measured).toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})

describe('the shapes kept on top', () => {
  it('go above what came after them, and stay put otherwise', () => {
    draw(unit('A'), unit('B'))
    keepOnTop(layer.layers())
    changes()
    keepOnTop(layer.layers())
    expect(changes()).toEqual([])
    L.marker([36, 37], { icon: L.divIcon({ className: 'test', html: 'autre' }) }).addTo(map)
    keepOnTop(layer.layers())
    expect(texts()).toEqual(['autre', 'A', 'B'])
  })
})
