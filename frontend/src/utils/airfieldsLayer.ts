// Draws a theatre's airfield diagrams (`airfields.ts`) into a Leaflet layer group, for the view the map shows:
// nothing below AIRFIELDS_MIN_ZOOM, the airfields of the view only, the parking stands from PARKING_MIN_ZOOM.
// The campaign map calls it on its own events (layer switched on, zoom, move), never at a data refresh: an
// airfield does not move, and the realtime feed redraws the other layers every second.
import L from 'leaflet'
import type { LatLon } from '@/types/campaign'
import {
  AIRFIELDS_MIN_ZOOM,
  PARKING_MIN_ZOOM,
  ilsCenterline,
  runwayNumberPlace,
  runwayOutline,
  type Airfield,
  type AirfieldFile,
} from './airfields'

const RUNWAY_COLOR = '#f8fafc'
const RUNWAY_EDGE = '#0f172a'
const ILS_COLOR = '#22d3ee'
const PARKING_COLOR = '#facc15'

export interface AirfieldsView {
  zoom: number
  bounds: L.LatLngBounds
}

export interface AirfieldsDrawOptions {
  escape: (value: unknown) => string
  // the title written beside an airfield; null: none (a campaign zone's marker already names it)
  label: (airfield: Airfield) => string | null
  // a click on a runway or on the label
  onClick: (airfield: Airfield, at: LatLon) => void
  // an ILS's hover text
  ilsTooltip: (airfield: Airfield, index: number) => string
}

/** Redraws `group` for `view`; returns how many airfields were drawn. */
export function drawAirfields(group: L.LayerGroup, file: AirfieldFile | null, view: AirfieldsView, options: AirfieldsDrawOptions): number {
  group.clearLayers()
  if (!file || view.zoom < AIRFIELDS_MIN_ZOOM) return 0
  // a field whose ILS line crosses the view is drawn too: 10 NM is about 0.3° of latitude
  const area = view.bounds.pad(0.5)
  let drawn = 0
  for (const airfield of file.airfields) {
    if (!area.contains([airfield.lat, airfield.lon])) continue
    drawAirfield(group, airfield, view.zoom, options)
    drawn += 1
  }
  return drawn
}

function drawAirfield(group: L.LayerGroup, airfield: Airfield, zoom: number, options: AirfieldsDrawOptions) {
  const click = (e: L.LeafletMouseEvent) => options.onClick(airfield, [e.latlng.lat, e.latlng.lng])
  airfield.ils?.forEach((ils, index) => {
    const centreline = ilsCenterline(ils)
    if (!centreline) return
    L.polyline(centreline.line, { color: ILS_COLOR, weight: 2, opacity: 0.9, dashArray: '10, 6' })
      .bindTooltip(options.escape(options.ilsTooltip(airfield, index)), { sticky: true })
      .addTo(group)
    centreline.ticks.forEach((tick) =>
      L.polyline(tick, { color: ILS_COLOR, weight: 2, opacity: 0.9, interactive: false }).addTo(group),
    )
  })
  if (zoom >= PARKING_MIN_ZOOM)
    airfield.parking.forEach(([lat, lon]) =>
      L.circleMarker([lat, lon], {
        radius: 2,
        stroke: false,
        fillColor: PARKING_COLOR,
        fillOpacity: 0.9,
        interactive: false,
      }).addTo(group),
    )
  airfield.runways?.forEach((runway) => {
    L.polygon(runwayOutline(runway), {
      color: RUNWAY_EDGE,
      weight: 1,
      fillColor: RUNWAY_COLOR,
      fillOpacity: 0.85,
      // a click on the runway is the airfield's, never an empty point of the map as well
      bubblingMouseEvents: false,
    })
      .on('click', click)
      .addTo(group)
    ;([0, 1] as const).forEach((index) =>
      L.marker(runwayNumberPlace(runway, index), {
        interactive: false,
        icon: L.divIcon({
          className: 'campaign-runway-number',
          html: `<span>${options.escape(runway.ends[index].number)}</span>`,
          iconSize: [0, 0],
        }),
      }).addTo(group),
    )
  })
  const label = options.label(airfield)
  if (label)
    L.marker([airfield.lat, airfield.lon], {
      bubblingMouseEvents: false,
      icon: L.divIcon({
        className: 'campaign-airfield-label',
        html: `<span><i class="fa-solid fa-plane-departure"></i> ${options.escape(label)}</span>`,
        iconSize: [0, 0],
      }),
    })
      .on('click', click)
      .addTo(group)
}
