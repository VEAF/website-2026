// Preloads the tiles the campaign map is about to need, so that a pan or a zoom finds them in the browser's cache.
//
// A preload asks the same address as the map, with the header `X-Tile-Preload`: the site's nginx then answers from its
// own cache only, and 204 for a tile it does not have (deploy/nginx-tiles-http.conf). A preload never reaches a tile
// provider and never uses the visitor's allowance of new tiles.
import L from 'leaflet'

export interface Point {
  x: number
  y: number
}
/** A rectangle, or a point, in world units: 0 to 1 from west to east and from north to south, whatever the zoom */
export interface Rect {
  x0: number
  y0: number
  x1: number
  y1: number
}
export interface TileCoords extends Point {
  z: number
}

/** The tiles of a base map, as Leaflet asks them */
export interface PreloadSource {
  url: string
  minNativeZoom: number
  maxNativeZoom: number
  /** South-west and north-east corners of the tiles that exist (latitude, longitude); the whole world without it */
  bounds?: [[number, number], [number, number]]
}

export interface PreloadView {
  view: Rect
  zoom: number
  minZoom: number
  maxZoom: number
  /** where the next zoom step is expected: the mouse pointer, or null for the centre */
  pointer: Point | null
  /** the last pan, in world units (0, 0 when the last move was a zoom) */
  direction: Point
  /** how far around the view, in screens */
  margin: number
}

export const PRELOAD_HEADER = 'X-Tile-Preload'
/** The map must be still for this long, and its own tiles loaded, before a preload starts */
export const REST_MS = 150
/** Requests in flight at once */
export const PARALLEL = 16
/** Tiles the site does not have before a stage is given up: that area has not been visited yet */
export const MAX_ABSENT = 16
export const MARGIN = 0.5
export const PHONE_MARGIN = 0.25
/** Tiles remembered as already preloaded, so that the same area is not asked twice */
const MAX_REMEMBERED = 20000

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

function tilesIn(rect: Rect, z: number, limits: Rect): TileCoords[] {
  const n = 2 ** z
  const last = (value: number) => Math.ceil(value * n) - 1
  const tiles: TileCoords[] = []
  for (let x = Math.floor(Math.max(rect.x0, limits.x0) * n); x <= last(Math.min(rect.x1, limits.x1)); x++) {
    for (let y = Math.floor(Math.max(rect.y0, limits.y0) * n); y <= last(Math.min(rect.y1, limits.y1)); y++) {
      tiles.push({ x, y, z })
    }
  }
  return tiles
}

/** What the view becomes when the zoom changes by one step around `at`: twice smaller zooming in, twice larger out */
function zoomedView(view: Rect, at: Point, scale: 0.5 | 2): Rect {
  return {
    x0: at.x + (view.x0 - at.x) * scale,
    y0: at.y + (view.y0 - at.y) * scale,
    x1: at.x + (view.x1 - at.x) * scale,
    y1: at.y + (view.y1 - at.y) * scale,
  }
}

function worldLimits(source: PreloadSource): Rect {
  if (!source.bounds) return { x0: 0, y0: 0, x1: 1, y1: 1 }
  const [southWest, northEast] = source.bounds.map((corner) => L.CRS.EPSG3857.latLngToPoint(L.latLng(corner), 0))
  return { x0: southWest.x / 256, y0: northEast.y / 256, x1: northEast.x / 256, y1: southWest.y / 256 }
}

/**
 * The tiles to preload around a still view, in four stages, the nearest to the centre first in each: around the view on
 * the side the map last moved to, the view after one zoom step out, the view after one zoom step in, the rest around the
 * view. The zoom steps come before most of the surroundings because they gain more for less: a zoom needs a whole screen
 * of tiles at once, while a pan uncovers its tiles little by little (measured 2026-12-15). Tiles the view shows already,
 * and tiles the base map does not have, are left out.
 */
export function preloadStages(source: PreloadSource, at: PreloadView): TileCoords[][] {
  const { view } = at
  const limits = worldLimits(source)
  const native = (zoom: number) => clamp(zoom, source.minNativeZoom, source.maxNativeZoom)
  const z = native(at.zoom)
  const n = 2 ** z
  const width = view.x1 - view.x0
  const height = view.y1 - view.y0
  const centre = { x: (view.x0 + view.x1) / 2, y: (view.y0 + view.y1) / 2 }
  // the distance to the centre, in screens
  const distance = (tile: TileCoords) =>
    Math.hypot(((tile.x + 0.5) / 2 ** tile.z - centre.x) / width, ((tile.y + 0.5) / 2 ** tile.z - centre.y) / height)

  const isShown = (t: TileCoords) =>
    t.x < view.x1 * n && t.x + 1 > view.x0 * n && t.y < view.y1 * n && t.y + 1 > view.y0 * n
  // a pan is rarely quite straight: an axis counts from a third of the other one
  const { x: dx, y: dy } = at.direction
  const right = Math.abs(dx) * 3 > Math.abs(dy) ? Math.sign(dx) : 0
  const down = Math.abs(dy) * 3 > Math.abs(dx) ? Math.sign(dy) : 0
  const isAhead = (t: TileCoords) =>
    (right > 0 && t.x + 1 > view.x1 * n) ||
    (right < 0 && t.x < view.x0 * n) ||
    (down > 0 && t.y + 1 > view.y1 * n) ||
    (down < 0 && t.y < view.y0 * n)
  const around = tilesIn(
    {
      x0: view.x0 - width * at.margin,
      y0: view.y0 - height * at.margin,
      x1: view.x1 + width * at.margin,
      y1: view.y1 + height * at.margin,
    },
    z,
    limits,
  )
    .filter((tile) => !isShown(tile))
    .sort((a, b) => distance(a) - distance(b))

  const oneStep = (zoom: number, scale: 0.5 | 2) => {
    // beyond the deepest tiles, the map enlarges the ones it already shows
    if (zoom < at.minZoom || zoom > at.maxZoom || native(zoom) === z) return []
    const next = zoomedView(view, at.pointer ?? centre, scale)
    return tilesIn(next, native(zoom), limits).sort((a, b) => distance(a) - distance(b))
  }
  return [
    around.filter(isAhead),
    oneStep(at.zoom - 1, 2),
    oneStep(at.zoom + 1, 0.5),
    around.filter((tile) => !isAhead(tile)),
  ]
}

interface NetworkInformation {
  saveData?: boolean
  type?: string
  effectiveType?: string
}

/** False on a connection that is slow, metered or set to save data, as far as the browser tells */
export function connectionAllowsPreload(): boolean {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection
  if (connection?.saveData || connection?.type === 'cellular') return false
  if (connection?.effectiveType && connection.effectiveType !== '4g') return false
  return !window.matchMedia?.('(prefers-reduced-data: reduce)').matches
}

/**
 * Preloads for the base map given to `setLayer`, whenever the map rests in a visible page; the least move stops it. A
 * null source (a provider whose terms do not allow it) preloads nothing.
 */
export class TilePreloader {
  private layer: L.GridLayer | null = null
  private source: PreloadSource | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private run: AbortController | null = null
  private pointer: L.Point | null = null
  private restedAt: { zoom: number; centre: L.Point }
  private direction: Point = { x: 0, y: 0 }
  private moving = false
  private readonly done = new Set<string>()

  /** `map` must have a view already */
  constructor(private readonly map: L.Map) {
    this.restedAt = this.place()
    map.on('movestart zoomstart', this.onMoveStart, this)
    map.on('moveend', this.onMoveEnd, this)
    map.on('mousemove', this.onMouseMove, this)
    map.on('mouseout', this.onMouseOut, this)
    map.on('unload', this.destroy, this)
    document.addEventListener('visibilitychange', this.onVisibilityChange)
  }

  setLayer(layer: L.GridLayer, source: PreloadSource | null) {
    this.stop()
    this.layer?.off('loading', this.stop, this).off('load', this.schedule, this)
    this.layer = layer.on('loading', this.stop, this).on('load', this.schedule, this)
    this.source = source
    this.schedule()
  }

  destroy() {
    this.stop()
    this.layer?.off('loading', this.stop, this).off('load', this.schedule, this)
    this.layer = this.source = null
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    this.map.off('movestart zoomstart', this.onMoveStart, this)
    this.map.off('moveend', this.onMoveEnd, this)
    this.map.off('mousemove', this.onMouseMove, this)
    this.map.off('mouseout', this.onMouseOut, this)
    this.map.off('unload', this.destroy, this)
  }

  private onMouseMove(e: L.LeafletMouseEvent) {
    this.pointer = e.containerPoint
  }

  private onMouseOut() {
    this.pointer = null
  }

  private readonly onVisibilityChange = () => {
    if (document.hidden) this.stop()
    else this.schedule()
  }

  private onMoveStart() {
    this.moving = true
    this.stop()
  }

  private onMoveEnd() {
    this.moving = false
    const from = this.restedAt
    const to = (this.restedAt = this.place())
    this.direction =
      from.zoom === to.zoom ? { x: to.centre.x - from.centre.x, y: to.centre.y - from.centre.y } : { x: 0, y: 0 }
    this.schedule()
  }

  private place() {
    return { zoom: this.map.getZoom(), centre: this.map.project(this.map.getCenter(), 0) }
  }

  private stop() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.run?.abort()
    this.run = null
  }

  private schedule() {
    this.stop()
    // tiles that load during a drag bring us here too: not at rest yet, `moveend` comes back
    if (!this.source || this.moving || document.hidden) return
    this.timer = setTimeout(() => void this.preload(), REST_MS)
  }

  private async preload() {
    // The map's own tiles first: `load` comes back here once they are all there. Leaflet may believe it is still loading
    // after a zoom undone at once: no preload then, until the next move that needs tiles.
    if (!this.source || !this.layer || this.layer.isLoading() || !connectionAllowsPreload()) return
    const { url } = this.source
    const run = (this.run = new AbortController())
    if (this.done.size > MAX_REMEMBERED) this.done.clear()
    for (const stage of preloadStages(this.source, this.currentView())) {
      const todo = stage.map((tile) => L.Util.template(url, tile)).filter((address) => !this.done.has(address))
      let absent = 0
      const worker = async () => {
        while (!run.signal.aborted && absent < MAX_ABSENT) {
          const address = todo.shift()
          if (!address) return
          const status = await this.fetchTile(address, run.signal)
          // 404: the base map has no such tile, the browser now knows it too
          if (status === 200 || status === 404) this.done.add(address)
          else absent++
        }
      }
      await Promise.all(Array.from({ length: PARALLEL }, worker))
      if (run.signal.aborted) return
    }
  }

  /** The status of the answer, now in the browser's cache if it may be kept; 0 when there is none */
  private async fetchTile(address: string, signal: AbortSignal): Promise<number> {
    try {
      const options: RequestInit & { priority?: string } = { headers: { [PRELOAD_HEADER]: '1' }, signal, priority: 'low' }
      const response = await fetch(address, options)
      // read to the end: a body left unread may not be kept in the cache
      await response.arrayBuffer()
      return response.status
    } catch {
      return 0
    }
  }

  private currentView(): PreloadView {
    const { map } = this
    const size = 256 * 2 ** map.getZoom()
    const { min, max } = map.getPixelBounds() as { min: L.Point; max: L.Point }
    return {
      view: { x0: min.x / size, y0: min.y / size, x1: max.x / size, y1: max.y / size },
      zoom: map.getZoom(),
      minZoom: map.getMinZoom(),
      maxZoom: map.getMaxZoom(),
      pointer: this.pointer && { x: (min.x + this.pointer.x) / size, y: (min.y + this.pointer.y) / size },
      direction: this.direction,
      margin: L.Browser.mobile ? PHONE_MARGIN : MARGIN,
    }
  }
}
