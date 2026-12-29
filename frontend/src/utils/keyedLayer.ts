// A map layer drawn again and again from fresh data, at each live read: what is drawn is told whole, under keys, and
// only what changed since the last time reaches the page. A marker whose place, icon and tooltip are the same is not
// touched: its element stays, with the hover, the click or the popup under way on it.
//   layer.begin(); layer.marker('unit:A', …); layer.path('route:A', …); layer.end()
import L from 'leaflet'
import type { LatLon } from '@/types/campaign'
import { followsSlider, setLayerOpacity, takeOwnOpacity } from '@/utils/layerOpacity'

/** A `L.divIcon` told by its options, to be compared with the one drawn. */
export interface IconSpec {
  className: string
  html: string
  iconSize?: [number, number]
  iconAnchor?: [number, number]
}

interface Spec {
  tooltip?: string // its HTML; empty or absent: none
  tooltipOptions?: L.TooltipOptions // read when the tooltip is created
  onClick?: (e: L.LeafletMouseEvent) => void // the latest one is called
}

export interface MarkerSpec extends Spec {
  pos: LatLon
  icon: IconSpec
  opacity?: number
  options?: L.MarkerOptions // read when the marker is created: the same for a key from one draw to the next
}

export interface PathSpec extends Spec {
  shape: 'polyline' | 'polygon' | 'circle' | 'circleMarker'
  at: LatLon | LatLon[] // the centre of a circle, the points of a line
  radius?: number // a circle's, metres; a circle marker's, pixels
  style: L.PathOptions
}

interface Item {
  layer: L.Marker | L.Path
  spec: MarkerSpec | PathSpec
  turn: number // the last draw that told it
  click: (e: L.LeafletMouseEvent) => void
}

// what Leaflet reads only when a path is created
const FIXED: (keyof L.PathOptions)[] = ['interactive', 'pane', 'className', 'bubblingMouseEvents']

function sameFlat(a: object, b: object): boolean {
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  for (const key in left) if (left[key] !== right[key]) return false
  for (const key in right) if (!(key in left)) return false
  return true
}

const samePoint = (a: LatLon, b: LatLon) => a[0] === b[0] && a[1] === b[1]
const isPoint = (at: LatLon | LatLon[]): at is LatLon => typeof at[0] === 'number'

function samePlace(a: LatLon | LatLon[], b: LatLon | LatLon[]): boolean {
  if (isPoint(a) || isPoint(b)) return isPoint(a) && isPoint(b) && samePoint(a, b)
  return a.length === b.length && a.every((p, i) => samePoint(p, b[i]))
}

const sameSize = (a?: [number, number], b?: [number, number]) => a?.[0] === b?.[0] && a?.[1] === b?.[1]
const sameIcon = (a: IconSpec, b: IconSpec) =>
  a.html === b.html && a.className === b.className && sameSize(a.iconSize, b.iconSize) && sameSize(a.iconAnchor, b.iconAnchor)

const isMarker = (spec: MarkerSpec | PathSpec): spec is MarkerSpec => 'icon' in spec

/** An open popup follows its marker without the map panning to it: the user may have moved the map since. */
export function moveMarker(marker: L.Marker, pos: LatLon) {
  const popup = marker.getPopup()
  const autoPan = popup?.options.autoPan
  if (popup) popup.options.autoPan = false
  marker.setLatLng(pos)
  if (popup) popup.options.autoPan = autoPan
}

// what Leaflet's tooltip has and its types do not say
interface TooltipInside {
  _container: HTMLElement
  size?: L.Point | null
}

/**
 * A permanent tooltip centred on its shape. Leaflet measures it at each zoom and each move of the map, twice for a zoom,
 * and the browser lays the whole page out to answer; this one is measured once for a text.
 */
const CentredTooltip = L.Tooltip.extend({
  _updateLayout(this: TooltipInside) {
    this.size = null // its text was just written
  },
  _setPosition(this: TooltipInside, pos: L.Point) {
    const el = this._container
    const size = this.size ?? L.point(el.offsetWidth, el.offsetHeight)
    if (size.x) this.size = size // zero: the map is not shown, asked again
    el.classList.add('leaflet-tooltip-center')
    L.DomUtil.setPosition(el, pos.subtract(size.divideBy(2).round()))
  },
}) as unknown as new (options?: L.TooltipOptions) => L.Tooltip

function bindTooltip(layer: L.Layer, html: string, options?: L.TooltipOptions) {
  if (options?.permanent && options.direction === 'center' && !options.offset) layer.bindTooltip(new CentredTooltip(options).setContent(html))
  else layer.bindTooltip(html, options)
}

export class KeyedLayer {
  readonly group = L.layerGroup()
  private items = new Map<string, Item>()
  private turn = 0
  private told: Item[] = []
  private drawn: Item[] = []
  // the keys told more than once in this draw, and how many times
  private repeats = new Map<string, number>()

  /** `factor`: where the opacity slider of the layer stands. */
  constructor(private factor: () => number = () => 1) {}

  get size(): number {
    return this.items.size
  }

  /** The shapes and markers, in the order they were told. */
  layers(): L.Layer[] {
    return this.drawn.map((item) => item.layer)
  }

  begin(): void {
    this.turn++
    this.told = []
    this.repeats.clear()
  }

  /** Takes away what this draw did not tell. Returns whether the order of what stays, or what there is, changed. */
  end(): boolean {
    for (const [key, item] of this.items)
      if (item.turn !== this.turn) {
        this.items.delete(key)
        this.group.removeLayer(item.layer)
      }
    const changed = this.told.length !== this.drawn.length || this.told.some((item, i) => item !== this.drawn[i])
    this.drawn = this.told
    return changed
  }

  marker(key: string, spec: MarkerSpec): L.Marker {
    return this.tell(key, spec) as L.Marker
  }

  path(key: string, spec: PathSpec): L.Path {
    return this.tell(key, spec) as L.Path
  }

  /** Two things under one key (two units of a group whose names the view does not carry) are told apart by their rank. */
  private unique(key: string): string {
    if (this.items.get(key)?.turn !== this.turn) return key
    const n = (this.repeats.get(key) ?? 1) + 1
    this.repeats.set(key, n)
    return `${key}#${n}`
  }

  private tell(asked: string, spec: MarkerSpec | PathSpec): L.Layer {
    const key = this.unique(asked)
    let item = this.items.get(key)
    if (item && !this.update(item, spec)) {
      this.group.removeLayer(item.layer)
      this.items.delete(key)
      item = undefined
    }
    if (!item) {
      item = this.create(spec)
      this.items.set(key, item)
    }
    item.turn = this.turn
    this.told.push(item)
    return item.layer
  }

  private create(spec: MarkerSpec | PathSpec): Item {
    const layer = isMarker(spec)
      ? L.marker(spec.pos, { ...spec.options, icon: L.divIcon({ ...spec.icon }), opacity: spec.opacity ?? 1 })
      : createPath(spec)
    const item: Item = { layer, spec, turn: this.turn, click: (e) => item.spec.onClick?.(e) }
    if (spec.tooltip) bindTooltip(layer, spec.tooltip, spec.tooltipOptions)
    // only where there is something to do: a layer that listens keeps the click from the map
    if (spec.onClick) layer.on('click', item.click)
    this.group.addLayer(layer)
    return item
  }

  /** Brings a layer to `spec`; false when it has to be created again. */
  private update(item: Item, spec: MarkerSpec | PathSpec): boolean {
    const { layer, spec: old } = item
    const onSlider = followsSlider(layer)
    let repainted: boolean
    if (isMarker(spec)) {
      if (!isMarker(old)) return false
      const marker = layer as L.Marker
      repainted = (old.opacity ?? 1) !== (spec.opacity ?? 1)
      if (!samePoint(old.pos, spec.pos)) moveMarker(marker, spec.pos)
      if (!sameIcon(old.icon, spec.icon)) marker.setIcon(L.divIcon({ ...spec.icon }))
      if (repainted) marker.setOpacity(spec.opacity ?? 1)
    } else {
      if (isMarker(old) || old.shape !== spec.shape || FIXED.some((key) => old.style[key] !== spec.style[key])) return false
      const path = layer as L.Path
      const moved = !samePlace(old.at, spec.at)
      // Leaflet moves a circle's tooltip with it, not a line's
      if (moved && spec.tooltip && !isPoint(spec.at)) return false
      repainted = !sameFlat(old.style, spec.style)
      if (repainted) path.setStyle({ ...defaults(old.style), ...(onSlider ? defaults(OPACITIES) : {}), ...spec.style })
      if (isPoint(spec.at)) {
        const circle = path as L.CircleMarker
        if (moved) circle.setLatLng(spec.at)
        if (old.radius !== spec.radius && spec.radius != null) circle.setRadius(spec.radius)
      } else if (moved) (path as L.Polyline).setLatLngs(spec.at)
    }
    if (old.onClick && !spec.onClick) layer.off('click', item.click)
    else if (!old.onClick && spec.onClick) layer.on('click', item.click)
    const named = !old.tooltip && !!spec.tooltip
    if (old.tooltip !== spec.tooltip) {
      if (!spec.tooltip) layer.unbindTooltip()
      else if (named) bindTooltip(layer, spec.tooltip, spec.tooltipOptions)
      else layer.setTooltipContent(spec.tooltip)
    }
    if (repainted && onSlider) takeOwnOpacity(layer)
    if (repainted || named) setLayerOpacity(layer, this.factor())
    item.spec = spec
    return true
  }
}

// a style told before and not any more goes back to Leaflet's own
const PATH_DEFAULTS = L.Path.prototype.options as Record<string, unknown>
const OPACITIES: L.PathOptions = { opacity: 1, fillOpacity: 0.2 }
const defaults = (style: L.PathOptions): L.PathOptions =>
  Object.fromEntries(Object.keys(style).map((key) => [key, PATH_DEFAULTS[key]]))

function createPath(spec: PathSpec): L.Path {
  const { shape, at, radius, style } = spec
  if (isPoint(at)) return shape === 'circleMarker' ? L.circleMarker(at, { ...style, radius }) : L.circle(at, { ...style, radius: radius ?? 0 })
  return shape === 'polygon' ? L.polygon(at, { ...style }) : L.polyline(at, { ...style })
}

/**
 * Puts the elements of `layers` in that order on the page: of two that overlap, the last one is drawn on top. A layer
 * updated in place keeps its element, so a newcomer, added last, has to be slipped in where a full redraw would have put
 * it. Only the elements out of place move; those of other layers stay where they are.
 */
export function settleOrder(layers: Iterable<L.Layer>): void {
  for (const [pane, wanted] of elementsByPane(layers)) {
    const ours = new Set(wanted)
    const next = (from: Element | null) => {
      while (from && !ours.has(from)) from = from.nextElementSibling
      return from
    }
    let cursor = next(pane.firstElementChild)
    for (const element of wanted) {
      // the one at the cursor left for later: it is passed over, and will be moved when its turn comes
      if (cursor && cursor !== element && next(cursor.nextElementSibling) === element) cursor = element
      if (cursor === element) cursor = next(element.nextElementSibling)
      else pane.insertBefore(element, cursor)
    }
  }
}

/** Puts the elements of `layers` above everything else of their pane, in that order; nothing moves when they are. */
export function keepOnTop(layers: Iterable<L.Layer>): void {
  for (const [pane, wanted] of elementsByPane(layers)) {
    let last = pane.lastElementChild
    const settled = wanted.every((_, i) => {
      const there = last === wanted[wanted.length - 1 - i]
      last = last?.previousElementSibling ?? null
      return there
    })
    if (!settled) pane.append(...wanted)
  }
}

/** The elements of the layers that are on the map, by the pane (or the SVG group) that holds them. */
function elementsByPane(layers: Iterable<L.Layer>): Map<Element, Element[]> {
  const byPane = new Map<Element, Element[]>()
  for (const layer of layers) {
    const element = (layer as L.Marker | L.Path).getElement?.()
    const pane = element?.parentElement
    if (!element || !pane) continue
    const list = byPane.get(pane)
    if (list) list.push(element)
    else byPane.set(pane, [element])
  }
  return byPane
}
