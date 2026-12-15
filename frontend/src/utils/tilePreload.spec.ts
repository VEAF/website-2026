// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import L from 'leaflet'
import {
  MAX_ABSENT,
  PARALLEL,
  REST_MS,
  TilePreloader,
  connectionAllowsPreload,
  preloadStages,
  type PreloadSource,
  type PreloadView,
  type TileCoords,
} from '@/utils/tilePreload'

const WORLD: PreloadSource = { url: '/tiles/set/{z}/{x}/{y}.png', minNativeZoom: 1, maxNativeZoom: 13 }
const key = (t: TileCoords) => `${t.z}/${t.x}/${t.y}`

// a view of 8 x 4 whole tiles at zoom 5 (32 tiles across the world): columns 8 to 15, rows 12 to 15
const VIEW: PreloadView = {
  view: { x0: 8 / 32, y0: 12 / 32, x1: 16 / 32, y1: 16 / 32 },
  zoom: 5,
  minZoom: 0,
  maxZoom: 18,
  pointer: null,
  direction: { x: 0, y: 0 },
  margin: 0.5,
}

describe('preloadStages', () => {
  it('goes half a screen around the view, without the tiles already shown', () => {
    const [ahead, , , around] = preloadStages(WORLD, VIEW)
    // no pan yet: no side comes first
    expect(ahead).toEqual([])
    // 16 x 8 tiles, less the 8 x 4 of the view
    expect(around).toHaveLength(16 * 8 - 8 * 4)
    expect(around.every((t) => t.z === 5 && t.x >= 4 && t.x <= 19 && t.y >= 10 && t.y <= 17)).toBe(true)
    expect(around.some((t) => t.x >= 8 && t.x <= 15 && t.y >= 12 && t.y <= 15)).toBe(false)
    expect(new Set(around.map(key)).size).toBe(around.length)
  })

  it('starts with the side the map last moved to', () => {
    // GIVEN a pan to the east, slightly to the south
    const [east, , , others] = preloadStages(WORLD, { ...VIEW, direction: { x: 0.1, y: 0.01 } })
    // THEN the 4 columns on the right come first, the nearest ones before the corners, and the other sides last
    expect(east).toHaveLength(4 * 8)
    expect(others.every((t) => t.x < 16)).toBe(true)
    expect(others).toHaveLength(16 * 8 - 8 * 4 - 4 * 8)
    expect(east.every((t) => t.x >= 16)).toBe(true)
    expect(east[0]).toMatchObject({ x: 16 })
    expect([13, 14]).toContain(east[0].y)
  })

  it('takes what one zoom step would show, around the pointer', () => {
    // GIVEN the pointer on the top left corner of the view
    const [, out, zoomedIn] = preloadStages(WORLD, { ...VIEW, pointer: { x: 8 / 32, y: 12 / 32 } })
    // THEN each zoom step is one screen of tiles that keeps this corner in place
    expect(zoomedIn).toHaveLength(8 * 4)
    expect(zoomedIn.every((t) => t.z === 6 && t.x >= 16 && t.x <= 23 && t.y >= 24 && t.y <= 27)).toBe(true)
    expect(out).toHaveLength(8 * 4)
    expect(out.every((t) => t.z === 4 && t.x >= 4 && t.x <= 11 && t.y >= 6 && t.y <= 9)).toBe(true)
  })

  it('zooms around the centre without a pointer', () => {
    const [, , zoomedIn] = preloadStages(WORLD, VIEW)
    expect(zoomedIn.every((t) => t.x >= 20 && t.x <= 27 && t.y >= 26 && t.y <= 29)).toBe(true)
  })

  it('preloads no zoom the map does not have, nor the same tiles again beyond the deepest ones', () => {
    expect(preloadStages(WORLD, { ...VIEW, minZoom: 5, maxZoom: 5 }).slice(1, 3)).toEqual([[], []])
    expect(preloadStages({ ...WORLD, maxNativeZoom: 5 }, VIEW)[2]).toEqual([])
    // at zoom 6 the view is drawn with the tiles of zoom 5: the same ones once zoomed out
    expect(preloadStages({ ...WORLD, maxNativeZoom: 5 }, { ...VIEW, zoom: 6 }).slice(1, 3)).toEqual([[], []])
  })

  it('stays inside the tiles the set has, and inside the world', () => {
    // GIVEN a set that ends with the view on the east (longitude 0)
    const bounds: PreloadSource['bounds'] = [[-80, -180], [80, -0.001]]
    expect(preloadStages({ ...WORLD, bounds }, VIEW).flat().every((t) => t.x < 2 ** t.z / 2)).toBe(true)
    // GIVEN a view on the western edge of the world
    const edge = { ...VIEW, view: { x0: 0, y0: 0, x1: 8 / 32, y1: 4 / 32 } }
    expect(preloadStages(WORLD, edge).flat().every((t) => t.x >= 0 && t.y >= 0)).toBe(true)
  })
})

describe('connectionAllowsPreload', () => {
  afterEach(() => vi.unstubAllGlobals())
  const on = (connection: object | undefined, reducedData = false) => {
    vi.stubGlobal('navigator', { connection })
    vi.stubGlobal('matchMedia', () => ({ matches: reducedData }))
    return connectionAllowsPreload()
  }

  it('preloads on an ordinary connection, or when the browser says nothing about it', () => {
    expect(on(undefined)).toBe(true)
    expect(on({ effectiveType: '4g', saveData: false })).toBe(true)
  })

  it('preloads nothing on a connection that is metered, slow or set to save data', () => {
    expect(on({ saveData: true, effectiveType: '4g' })).toBe(false)
    expect(on({ type: 'cellular', effectiveType: '4g' })).toBe(false)
    expect(on({ effectiveType: '3g' })).toBe(false)
    expect(on(undefined, true)).toBe(false)
  })
})

describe('TilePreloader', () => {
  let map: L.Map
  let loading: boolean
  let layer: L.GridLayer
  let preloader: TilePreloader
  let asked: { url: string; signal: AbortSignal; answer: (status: number) => void }[]
  const rest = () => vi.advanceTimersByTimeAsync(REST_MS)

  beforeEach(() => {
    vi.useFakeTimers()
    asked = []
    loading = false
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (url: string, { signal }: { signal: AbortSignal }) =>
          new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
            asked.push({ url, signal, answer: (status) => resolve({ status, arrayBuffer: async () => new ArrayBuffer(0) }) })
          }),
      ),
    )
    const container = document.createElement('div')
    Object.defineProperties(container, { clientWidth: { value: 2048 }, clientHeight: { value: 1024 } })
    map = L.map(container, { center: [35, 38], zoom: 7, zoomAnimation: false })
    layer = Object.assign(new L.GridLayer(), { isLoading: () => loading })
    preloader = new TilePreloader(map)
  })

  afterEach(() => {
    map.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('asks a few tiles at a time, marked as preloads, once the map has rested', async () => {
    preloader.setLayer(layer, WORLD)
    expect(asked).toHaveLength(0)
    await rest()
    expect(asked).toHaveLength(PARALLEL)
    expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({ headers: { 'X-Tile-Preload': '1' }, priority: 'low' })
    // WHEN one is there THEN the next one is asked
    asked[0].answer(200)
    await vi.advanceTimersByTimeAsync(0)
    expect(asked).toHaveLength(PARALLEL + 1)
  })

  it('waits for the tiles of the view', async () => {
    // GIVEN a map still loading its own tiles
    loading = true
    preloader.setLayer(layer, WORLD)
    await rest()
    expect(asked).toHaveLength(0)
    // WHEN they are all there
    loading = false
    layer.fire('load')
    await rest()
    // THEN
    expect(asked).toHaveLength(PARALLEL)
  })

  it.each(['movestart', 'zoomstart'])('drops every request on %s, and asks no other', async (event) => {
    preloader.setLayer(layer, WORLD)
    await rest()
    map.fire(event)
    await vi.advanceTimersByTimeAsync(1000)
    expect(asked).toHaveLength(PARALLEL)
    expect(asked.every(({ signal }) => signal.aborted)).toBe(true)
  })

  it('drops every request when the view needs new tiles', async () => {
    preloader.setLayer(layer, WORLD)
    await rest()
    layer.fire('loading')
    expect(asked.every(({ signal }) => signal.aborted)).toBe(true)
  })

  it('asks nothing while the map is dragged, even when tiles load on the way', async () => {
    // GIVEN a drag under way
    preloader.setLayer(layer, WORLD)
    map.fire('movestart')
    // WHEN the tiles it uncovers are there
    layer.fire('load')
    await vi.advanceTimersByTimeAsync(1000)
    expect(asked).toHaveLength(0)
    // THEN the preload starts after the end of the drag only, with no new tile needed
    map.fire('moveend')
    await rest()
    expect(asked).toHaveLength(PARALLEL)
  })

  it('stops when the page is hidden, and starts again when it is shown', async () => {
    preloader.setLayer(layer, WORLD)
    await rest()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(asked.every(({ signal }) => signal.aborted)).toBe(true)
    // GIVEN a map that rests while hidden
    map.fire('moveend')
    await rest()
    expect(asked).toHaveLength(PARALLEL)
    // WHEN the page is shown THEN
    hidden.mockRestore()
    document.dispatchEvent(new Event('visibilitychange'))
    await rest()
    expect(asked).toHaveLength(2 * PARALLEL)
  })

  // the column and the zoom of the first tiles asked, and those of the view's centre
  const firstTiles = () => asked.map(({ url }) => url.match(/(\d+)\/(\d+)\/(\d+)\.png/)!.slice(1).map(Number))
  const centreColumn = (zoom: number) => map.project(map.getCenter(), zoom).x / 256

  it('starts with the side of the last pan', async () => {
    preloader.setLayer(layer, WORLD)
    map.panBy([600, 0], { animate: false })
    await rest()
    // THEN at the same zoom, on the right of the view (4 tiles from its centre)
    expect(asked).toHaveLength(PARALLEL)
    expect(firstTiles().every(([z, x]) => z === 7 && x + 1 > centreColumn(7) + 4)).toBe(true)
  })

  it('aims the zoom steps at the mouse pointer, and at the centre once it has left', async () => {
    // GIVEN the pointer on the left edge: one zoom step out shows more on the right
    const meanColumn = async () => {
      for (let i = 0; i < asked.length && firstTiles().every(([z]) => z === 6); i++) {
        asked[i].answer(404)
        await vi.advanceTimersByTimeAsync(0)
      }
      const columns = firstTiles().filter(([z]) => z === 6).map(([, x]) => x + 0.5)
      return columns.reduce((sum, x) => sum + x, 0) / columns.length
    }
    map.fire('mousemove', { containerPoint: L.point(0, 512) })
    preloader.setLayer(layer, WORLD)
    await rest()
    expect(await meanColumn()).toBeGreaterThan(centreColumn(6) + 1)
    // WHEN the pointer leaves (a new map: the tiles it has are not asked again)
    preloader.destroy()
    preloader = new TilePreloader(map)
    map.fire('mousemove', { containerPoint: L.point(0, 512) })
    asked.length = 0
    preloader.setLayer(layer, WORLD)
    map.fire('mouseout')
    map.fire('moveend')
    await rest()
    expect(Math.abs((await meanColumn()) - centreColumn(6))).toBeLessThan(1)
  })

  it('asks nothing on a connection that saves data', async () => {
    vi.stubGlobal('navigator', { connection: { saveData: true } })
    preloader.setLayer(layer, WORLD)
    await rest()
    expect(asked).toHaveLength(0)
  })

  it('stops when the map is removed', async () => {
    preloader.setLayer(layer, WORLD)
    await rest()
    map.remove()
    expect(asked.every(({ signal }) => signal.aborted)).toBe(true)
    layer.fire('load')
    document.dispatchEvent(new Event('visibilitychange'))
    await rest()
    expect(asked).toHaveLength(PARALLEL)
    map = L.map(document.createElement('div')) // for afterEach
  })

  it('does not ask again what it has, after a small move', async () => {
    // GIVEN a first rest, entirely preloaded
    preloader.setLayer(layer, WORLD)
    await rest()
    for (let i = 0; i < asked.length; i++) {
      asked[i].answer(200)
      await vi.advanceTimersByTimeAsync(0)
    }
    const first = asked.map(({ url }) => url)
    expect(new Set(first).size).toBe(first.length)
    // WHEN the map rests again at the same place
    map.fire('moveend')
    await rest()
    // THEN
    expect(asked).toHaveLength(first.length)
  })

  it('gives a stage up when the site does not have its tiles, and goes to the next', async () => {
    preloader.setLayer(layer, WORLD)
    await rest()
    for (let i = 0; i < asked.length; i++) {
      asked[i].answer(204)
      await vi.advanceTimersByTimeAsync(0)
    }
    // THEN each stage stopped soon
    expect(new Set(asked.map(({ url }) => url.split('/')[3]))).toEqual(new Set(['7', '6', '8']))
    expect(asked.length).toBeLessThan(3 * (MAX_ABSENT + PARALLEL))
  })

  it('preloads nothing for a base map without a source', async () => {
    preloader.setLayer(layer, WORLD)
    preloader.setLayer(layer, null)
    map.fire('moveend')
    await rest()
    expect(asked).toHaveLength(0)
  })
})
