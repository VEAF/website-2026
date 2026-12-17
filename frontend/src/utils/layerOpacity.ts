// The opacity slider of a campaign map layer: what it does to the shapes, markers and tooltips of the layer. Every
// shape keeps the opacity it was drawn with (its base) and shows `base × factor`, at most 1: a dashed route drawn at
// 0.6 stays lighter than the line drawn at 0.9 beside it, and above 100 % a fill drawn at 0.12 grows denser while a
// line already at 1 stays at 1.
import L from 'leaflet'

interface Base {
  opacity: number
  fillOpacity: number
}

// the opacity each shape, marker or tooltip had before the slider first touched it
const bases = new WeakMap<object, Base>()

function baseOf(item: object, opacity: number | undefined, fillOpacity: number | undefined): Base {
  let base = bases.get(item)
  if (!base) {
    base = { opacity: opacity ?? 1, fillOpacity: fillOpacity ?? 1 }
    bases.set(item, base)
  }
  return base
}

/** Whether the slider has set this layer's opacity: what it shows is then no longer its own. */
export const followsSlider = (layer: L.Layer): boolean => bases.has(layer)

/** The layer was just given an opacity of its own: the slider's next one starts from it. */
export const takeOwnOpacity = (layer: L.Layer): boolean => bases.delete(layer)

const scaled = (base: number, factor: number) => Math.min(1, base * factor)

function setTooltipOpacity(tooltip: L.Tooltip | undefined, factor: number) {
  if (!tooltip) return
  if (factor === 1 && !bases.has(tooltip)) return
  // Leaflet's own default for a tooltip is 0.9
  tooltip.setOpacity(scaled(baseOf(tooltip, tooltip.options.opacity ?? 0.9, undefined).opacity, factor))
}

/** Shows `layer` (a group: every layer in it, nested groups included) at `factor` (0.1 to 2) of its own opacity, at
 * most 1. A layer the slider never touched, at 1, is left alone: the drawing as it was costs nothing. */
export function setLayerOpacity(layer: L.Layer, factor: number): void {
  if (layer instanceof L.LayerGroup) {
    layer.eachLayer((child) => setLayerOpacity(child, factor))
    return
  }
  setTooltipOpacity(layer.getTooltip(), factor)
  if (factor === 1 && !bases.has(layer)) return
  if (layer instanceof L.Path) {
    // Leaflet's own default for a fill is 0.2
    const base = baseOf(layer, layer.options.opacity, layer.options.fillOpacity ?? 0.2)
    layer.setStyle({ opacity: scaled(base.opacity, factor), fillOpacity: scaled(base.fillOpacity, factor) })
  } else if (layer instanceof L.Marker) {
    layer.setOpacity(scaled(baseOf(layer, layer.options.opacity, undefined).opacity, factor))
  }
}
