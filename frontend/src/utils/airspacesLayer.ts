// Draws a theatre's airspaces (`airspaces.ts`) into a Leaflet layer group. They are drawn when the layer is switched
// on, and again when the controller's own side cut changes (a capture): an airspace does not move, and the realtime
// feed redraws the other layers every second.
import L from 'leaflet'
import type { LatLon } from '@/types/campaign'
import { AIRSPACE_CASING, airspaceStyle, polygonArea, type AirspaceFile } from './airspaces'

export interface AirspacesDrawOptions {
  // the map pane they go in (under the campaign's shapes and markers)
  pane?: string
  // a click inside a zone, where it was clicked: the map lists every zone stacked there
  onClick: (at: LatLon) => void
  // while it answers true (the controllers' zones tool is placing points), a click goes on to the map instead
  passThrough?: () => boolean
}

/** Redraws `group` with every zone of `file`, the largest first so a CTR stays above its TMA; returns how many. */
export function drawAirspaces(group: L.LayerGroup, file: AirspaceFile | null, options: AirspacesDrawOptions): number {
  group.clearLayers()
  if (!file) return 0
  const zones = [...file.airspaces].sort((a, b) => polygonArea(b.polygon) - polygonArea(a.polygon))
  for (const airspace of zones) {
    const style = airspaceStyle(airspace)
    L.polygon(airspace.polygon, {
      color: AIRSPACE_CASING,
      weight: style.weight + 3,
      opacity: 0.6,
      fill: false,
      interactive: false,
      ...(options.pane ? { pane: options.pane } : {}),
      className: 'campaign-airspace-casing',
    }).addTo(group)
    L.polygon(airspace.polygon, {
      ...style,
      ...(options.pane ? { pane: options.pane } : {}),
      className: `campaign-airspace campaign-airspace-${airspace.type.toLowerCase()}`,
    })
      .on('click', (e: L.LeafletMouseEvent) => {
        if (options.passThrough?.()) return
        // a click in a zone is the zones', never an empty point of the map as well
        L.DomEvent.stopPropagation(e)
        options.onClick([e.latlng.lat, e.latlng.lng])
      })
      .addTo(group)
  }
  return zones.length
}
