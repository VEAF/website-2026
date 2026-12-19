// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import L from 'leaflet'
import { FALLBACK_LEVELS, fallbackTileLayer, parentStyle, parentTile } from './fallbackTiles'

describe('parentTile', () => {
  it('finds the tile one zoom up and where the failed tile lies in it', () => {
    // GIVEN the bottom right quarter of a tile
    const coords = { x: 5, y: 7, z: 10 }

    // WHEN its parent is asked
    const parent = parentTile(coords, 1, 256)

    // THEN it is the tile that covers it, enlarged twice, the failed tile at its bottom right
    expect(parent).toEqual({ x: 2, y: 3, z: 9, scale: 2, left: 256, top: 256 })
  })

  it('goes several zooms up', () => {
    // GIVEN / WHEN a tile's parent three zooms up
    const parent = parentTile({ x: 13, y: 2, z: 12 }, 3, 256)

    // THEN it is enlarged 8 times, the tile at its 6th column and 3rd row
    expect(parent).toMatchObject({ x: 1, y: 0, z: 9, scale: 8, left: 5 * 256, top: 2 * 256 })
  })
})

describe('parentStyle', () => {
  it('enlarges the parent and keeps only the failed tile square of it', () => {
    // GIVEN the parent of a top right quarter
    const parent = parentTile({ x: 1, y: 0, z: 4 }, 1, 256)

    // WHEN its style is made
    const style = parentStyle(parent, 256)

    // THEN the parent is twice as large, moved so the quarter falls on the tile's square, the rest hidden
    expect(style).toEqual({
      width: '512px',
      height: '512px',
      marginLeft: '-256px',
      marginTop: '0px',
      clipPath: 'inset(0px 0px 256px 256px)',
    })
  })
})

describe('fallbackTileLayer', () => {
  function coordsAt(x: number, y: number, z: number) {
    const point = L.point(x, y) as L.Coords
    point.z = z
    return point
  }

  it('shows the tile above a failed one, then the one above that', () => {
    // GIVEN a layer and one of its tiles
    const layer = fallbackTileLayer('/tiles/olympus/caucasus/{z}/{x}/{y}.png', { minNativeZoom: 6 })
    const done = (() => {}) as L.DoneCallback
    const tile = (layer as unknown as { createTile(c: L.Coords, d: L.DoneCallback): HTMLImageElement }).createTile(
      coordsAt(301, 190, 10),
      done,
    )

    // WHEN it fails
    tile.dispatchEvent(new Event('error'))

    // THEN it shows the tile one zoom up, enlarged and cut to its square
    expect(tile.getAttribute('src')).toBe('/tiles/olympus/caucasus/9/150/95.png')
    expect(tile.style.width).toBe('512px')
    expect(tile.style.marginLeft).toBe('-256px')

    // WHEN that one fails too
    tile.dispatchEvent(new Event('error'))

    // THEN the one two zooms up
    expect(tile.getAttribute('src')).toBe('/tiles/olympus/caucasus/8/75/47.png')
    expect(tile.style.width).toBe('1024px')
  })

  it('gives up at the lowest native zoom, and after a few zooms', () => {
    // GIVEN a tile just above the layer's lowest native zoom
    const layer = fallbackTileLayer('/t/{z}/{x}/{y}.png', { minNativeZoom: 6 })
    const done = (() => {}) as L.DoneCallback
    const create = (layer as unknown as { createTile(c: L.Coords, d: L.DoneCallback): HTMLImageElement }).createTile
    const low = create.call(layer, coordsAt(20, 20, 7), done)

    // WHEN it fails twice
    low.dispatchEvent(new Event('error'))
    low.dispatchEvent(new Event('error'))

    // THEN it stopped at zoom 6
    expect(low.getAttribute('src')).toBe('/t/6/10/10.png')

    // AND a deep tile looks FALLBACK_LEVELS zooms up at most
    const deep = create.call(layer, coordsAt(4096, 4096, 16), done)
    for (let i = 0; i < FALLBACK_LEVELS + 3; i++) deep.dispatchEvent(new Event('error'))
    expect(deep.getAttribute('src')).toBe(`/t/${16 - FALLBACK_LEVELS}/${4096 / 2 ** FALLBACK_LEVELS}/${4096 / 2 ** FALLBACK_LEVELS}.png`)
  })

  it('leaves a tile that loads as it is', () => {
    // GIVEN a tile of the layer
    const layer = fallbackTileLayer('/t/{z}/{x}/{y}.png')
    const done = (() => {}) as L.DoneCallback
    const tile = (layer as unknown as { createTile(c: L.Coords, d: L.DoneCallback): HTMLImageElement }).createTile(
      coordsAt(1, 1, 3),
      done,
    )

    // WHEN it loads
    tile.dispatchEvent(new Event('load'))

    // THEN nothing changes in its style
    expect(tile.style.width).toBe('')
    expect(tile.style.clipPath).toBe('')
  })
})
