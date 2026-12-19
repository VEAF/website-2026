// A base map's tile that fails is replaced by the tile of a lower zoom that covers it, enlarged and cut to its square,
// instead of an empty square.
//
// Why: on 2026-12-19, maps.dcsolympus.com answered Cloudflare 522 after about 19 s; an Olympus tile the site's cache did
// not hold then stayed blank, while the tile above it, one zoom out, was often in the browser's cache already (shown a
// moment before, or preloaded, `tilePreload.ts`). Leaflet counts a failed tile as done and takes the tiles of the zoom
// before off the map: without this, a zoom in over a dead source leaves holes.
//
// The tile above is asked at the same address with a lower zoom: the browser's cache answers it when it can. When it
// fails too, the next one up is asked, FALLBACK_LEVELS at most and never below the layer's lowest native zoom.
import L from 'leaflet'

/** How many zooms up a failed tile looks for a replacement: 4 is a tile 16 times larger, blurred but readable */
export const FALLBACK_LEVELS = 4

export interface ParentTile {
  x: number
  y: number
  z: number
  /** how much the parent tile is enlarged: 2 for one zoom up */
  scale: number
  /** where the failed tile lies inside the enlarged parent, in pixels from its top left corner */
  left: number
  top: number
}

/** The tile *levels* zooms above *coords*, and where *coords* lies in it once enlarged to the zoom of *coords* */
export function parentTile(coords: { x: number; y: number; z: number }, levels: number, tileSize: number): ParentTile {
  const scale = 2 ** levels
  const x = Math.floor(coords.x / scale)
  const y = Math.floor(coords.y / scale)
  return { x, y, z: coords.z - levels, scale, left: (coords.x - x * scale) * tileSize, top: (coords.y - y * scale) * tileSize }
}

/** The style that enlarges a parent tile over the failed tile's square and hides the rest of it */
export function parentStyle(parent: ParentTile, tileSize: number): Record<string, string> {
  const size = tileSize * parent.scale
  const right = size - parent.left - tileSize
  const bottom = size - parent.top - tileSize
  return {
    width: `${size}px`,
    height: `${size}px`,
    marginLeft: `${-parent.left}px`,
    marginTop: `${-parent.top}px`,
    clipPath: `inset(${parent.top}px ${right}px ${bottom}px ${parent.left}px)`,
  }
}

type FallbackTile = HTMLImageElement & { _fallback?: { x: number; y: number; z: number; levels: number } }

interface Internals {
  options: L.TileLayerOptions
  getTileSize(): L.Point
  createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement
  _url: string
  _getSubdomain(coords: L.Coords): string
  _tileOnError(done: L.DoneCallback, tile: HTMLElement, e: Error): void
}

/**
 * A tile layer whose failed tiles show the tile above them: `L.tileLayer` with the same options, its tiles given the
 * fallback. `minNativeZoom` bounds the search. `tms`, `zoomOffset` and `zoomReverse`, which the campaign map does not
 * use, are not handled.
 */
export function fallbackTileLayer(url: string, options?: L.TileLayerOptions): L.TileLayer {
  const created = L.tileLayer(url, options)
  const layer = created as unknown as Internals
  const ownCreate = layer.createTile.bind(layer)
  const ownError = layer._tileOnError.bind(layer)
  layer.createTile = (coords: L.Coords, done: L.DoneCallback) => {
    const tile = ownCreate(coords, done) as FallbackTile
    tile._fallback = { x: coords.x, y: coords.y, z: coords.z, levels: 0 }
    return tile
  }
  layer._tileOnError = (done: L.DoneCallback, tile: FallbackTile, e: Error) => {
    const own = tile._fallback
    const lowest = Math.max(0, layer.options.minNativeZoom ?? layer.options.minZoom ?? 0)
    if (!own || own.levels >= FALLBACK_LEVELS || own.z - own.levels - 1 < lowest) {
      // nothing above it either: the empty square, as Leaflet does
      ownError(done, tile, e)
      return
    }
    own.levels++
    const tileSize = layer.getTileSize().x
    const parent = parentTile(own, own.levels, tileSize)
    Object.assign(tile.style, parentStyle(parent, tileSize))
    // its `load` marks the tile done, as for its own image; another error comes back here, one zoom further up
    tile.src = L.Util.template(layer._url, {
      ...layer.options,
      s: layer._getSubdomain(parent as unknown as L.Coords),
      r: L.Browser.retina ? '@2x' : '',
      x: parent.x,
      y: parent.y,
      z: parent.z,
    })
  }
  return created
}
