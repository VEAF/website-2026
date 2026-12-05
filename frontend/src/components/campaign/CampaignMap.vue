<script setup lang="ts">
// Leaflet map of one campaign: draws what buildMapModel() gives, redrawing the layers (not the view)
// whenever the data changes. Layers the data does not carry (every member-only one in the public view)
// are neither drawn nor offered in the layer control.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { CampaignSitac } from '@/types/campaign'
import { KIND_ICONS, buildMapModel, sideColor, zoneRadius } from '@/utils/campaign'
import { useCampaignMessages } from '@/composables/useCampaignMessages'

const props = defineProps<{ sitac: CampaignSitac }>()

const { t } = useCampaignMessages()
const container = ref<HTMLDivElement | null>(null)

let map: L.Map | null = null
let control: L.Control.Layers | null = null
let groups: Record<string, L.LayerGroup> = {}
let fitted = false

const LAYERS = ['territory', 'front', 'connections', 'zones', 'convoys', 'support', 'players', 'ejected', 'bullseye']

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

function icon(faClass: string, color: string, label = ''): L.DivIcon {
  const text = label ? `<span class="campaign-label">${escapeHtml(label)}</span>` : ''
  return L.divIcon({
    className: 'campaign-icon',
    html: `<i class="fa-solid ${faClass}" style="color:${color}"></i>${text}`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  })
}

function feet(meters?: number): string {
  return meters == null ? '' : `${Math.round((meters * 3.28084) / 100) * 100} ft`
}

function draw() {
  if (!map || !control) return
  const model = buildMapModel(props.sitac)

  for (const group of Object.values(groups)) group.clearLayers()

  model.territory.forEach((cell) =>
    L.polygon(cell.polygon, {
      pane: 'territoryPane',
      interactive: false,
      stroke: false,
      fillColor: cell.color,
      fillOpacity: 0.12,
    }).addTo(groups.territory),
  )
  model.front.forEach((segment) =>
    L.polyline(segment, { pane: 'frontPane', interactive: false, color: '#222', weight: 3, opacity: 0.85 }).addTo(
      groups.front,
    ),
  )
  model.connections.forEach((c) =>
    L.polyline([c.from, c.to], { color: '#e5e7eb', weight: 2, opacity: 0.7, dashArray: '8, 12' }).addTo(
      groups.connections,
    ),
  )

  model.zones.forEach((zone) => {
    const color = sideColor(zone.owner)
    const asleep = zone.awake === false
    L.circle([zone.lat, zone.lon], {
      radius: zoneRadius(zone),
      color,
      weight: 2,
      fillColor: color,
      fillOpacity: asleep ? 0.12 : 0.3,
    }).addTo(groups.zones)
    if (zone.capture?.side) {
      L.circle([zone.lat, zone.lon], {
        radius: zoneRadius(zone) * 1.3,
        color: sideColor(zone.capture.side),
        weight: 2,
        dashArray: '4, 6',
        fill: false,
        interactive: false,
      }).addTo(groups.zones)
    }
    const rows = [`<b>${escapeHtml(zone.name)}</b>`]
    if (zone.kind) rows.push(escapeHtml(t(`kind.${zone.kind}`, {}, zone.kind)))
    if (zone.owner) rows.push(escapeHtml(t(`side.${zone.owner}`, {}, zone.owner)))
    if (zone.waypoint != null) rows.push(escapeHtml(t('waypoint', { n: zone.waypoint })))
    if (zone.garrison?.total != null)
      rows.push(escapeHtml(t('garrison', { alive: zone.garrison.alive ?? 0, total: zone.garrison.total })))
    if (zone.structures?.total != null)
      rows.push(
        escapeHtml(t('buildings', { standing: zone.structures.standing ?? 0, total: zone.structures.total })),
      )
    if (zone.capture?.side)
      rows.push(
        escapeHtml(
          t('capturing', {
            side: t(`side.${zone.capture.side}`, {}, zone.capture.side),
            time: `${Math.floor((zone.capture.seconds ?? 0) / 60)}:${String(Math.round((zone.capture.seconds ?? 0) % 60)).padStart(2, '0')}`,
          }),
        ),
      )
    if (asleep) rows.push(escapeHtml(t('asleep')))
    L.marker([zone.lat, zone.lon], {
      icon: icon(KIND_ICONS[zone.kind ?? ''] ?? 'fa-circle', color, zone.name),
    })
      .bindPopup(rows.join('<br>'))
      .addTo(groups.zones)
  })

  model.convoys.forEach((c) => {
    L.polyline([c.from, c.to], { color: sideColor(c.side), weight: 4, opacity: 0.9 }).addTo(groups.convoys)
    // the convoy's true position is not saved: its truck is drawn two thirds of the way to its target
    const pos: [number, number] = [
      c.from[0] + ((c.to[0] - c.from[0]) * 2) / 3,
      c.from[1] + ((c.to[1] - c.from[1]) * 2) / 3,
    ]
    L.marker(pos, { icon: icon('fa-truck-moving', sideColor(c.side)) })
      .bindTooltip(
        escapeHtml(
          t('convoy', {
            side: t(`side.${c.side}`, {}, c.side),
            from: c.fromName,
            to: c.toName,
            n: c.units,
          }),
        ),
      )
      .addTo(groups.convoys)
  })

  model.support.forEach((s) => {
    if (s.route.length >= 2)
      L.polyline(s.route, { color: s.color, weight: 2, opacity: 0.6, dashArray: '2, 8', interactive: false }).addTo(
        groups.support,
      )
    if (s.orbit.length >= 2)
      L.polyline(s.orbit, { color: s.color, weight: 4, opacity: 0.85, interactive: false }).addTo(groups.support)
    else if (s.orbit.length === 1)
      // a Circle orbit: its radius is not in the block, so a fixed 5 nm ring marks the pattern
      L.circle(s.orbit[0], { radius: 9260, color: s.color, weight: 3, opacity: 0.85, fill: false, interactive: false }).addTo(
        groups.support,
      )
    if (!s.pos) return
    const radio = [s.frequency != null ? `${s.frequency.toFixed(2)} MHz` : '', s.tacan ? `TACAN ${s.tacan}` : '']
      .filter(Boolean)
      .join(' · ')
    L.marker(s.pos, { icon: icon(s.kind === 'awacs' ? 'fa-satellite-dish' : 'fa-gas-pump', s.color, s.name) })
      .bindTooltip(
        [`<b>${escapeHtml(s.name)}</b> — ${escapeHtml(t(`support.${s.kind}`, {}, t('support.tanker')))}`, radio, feet(s.altitude)]
          .filter(Boolean)
          .map((line, i) => (i === 0 ? line : escapeHtml(line)))
          .join('<br>'),
      )
      .addTo(groups.support)
  })

  model.players.forEach((p) =>
    L.marker(p.pos, { icon: icon('fa-plane', p.color, p.name) })
      .bindTooltip([escapeHtml(p.name), escapeHtml(p.unit), escapeHtml(feet(p.altitude))].filter(Boolean).join('<br>'))
      .addTo(groups.players),
  )

  model.ejected.forEach((p) =>
    L.marker(p.pos, { icon: icon('fa-parachute-box', '#f59e0b', p.name) })
      .bindTooltip(
        `${escapeHtml(p.name)}<br>${escapeHtml(t('ejected', { alt: Math.round(p.altitude ?? 0) }))}`,
      )
      .addTo(groups.ejected),
  )

  model.bullseyes.forEach((b) =>
    L.marker(b.pos, { icon: icon('fa-bullseye', sideColor(b.side)) })
      .bindTooltip(escapeHtml(t('bullseyeOf', { side: t(`side.${b.side}`, {}, b.side) })))
      .addTo(groups.bullseye),
  )

  // only the layers that carry something show in the control
  for (const name of LAYERS) {
    const group = groups[name]
    const has = group.getLayers().length > 0
    control.removeLayer(group)
    if (has) control.addOverlay(group, t(`layer.${name}`))
    if (!has && map.hasLayer(group)) map.removeLayer(group)
    if (has && !map.hasLayer(group) && !hidden.has(name)) map.addLayer(group)
  }

  if (!fitted && model.zones.length) {
    map.fitBounds(L.latLngBounds(model.zones.map((z) => [z.lat, z.lon] as [number, number])).pad(0.15))
    fitted = true
  }
}

// layers the user switched off stay off across refreshes
const hidden = new Set<string>()

onMounted(() => {
  if (!container.value) return
  map = L.map(container.value, { center: [35, 38], zoom: 7 })
  const imagery = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 18, attribution: 'Tiles &copy; Esri' },
  ).addTo(map)
  const streets = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap',
  })
  control = L.control.layers({ [t('layer.imagery')]: imagery, [t('layer.streets')]: streets }, {}).addTo(map)

  map.createPane('territoryPane').style.zIndex = '350'
  map.createPane('frontPane').style.zIndex = '450'
  groups = Object.fromEntries(LAYERS.map((name) => [name, L.layerGroup()]))
  map.on('overlayremove', (e: L.LayersControlEvent) => {
    const name = LAYERS.find((n) => groups[n] === e.layer)
    if (name) hidden.add(name)
  })
  map.on('overlayadd', (e: L.LayersControlEvent) => {
    const name = LAYERS.find((n) => groups[n] === e.layer)
    if (name) hidden.delete(name)
  })
  draw()
})

watch(() => props.sitac, draw)

onBeforeUnmount(() => {
  map?.remove()
  map = null
})
</script>

<template>
  <div ref="container" class="campaign-map"></div>
</template>

<style>
.campaign-map {
  height: 70vh;
  min-height: 420px;
  border-radius: 0.5rem;
  z-index: 0;
}
.campaign-icon {
  background: none;
  border: none;
  text-align: center;
  font-size: 18px;
  text-shadow: 0 0 3px #000, 0 0 3px #000;
}
.campaign-icon .campaign-label {
  display: block;
  font-size: 11px;
  font-weight: 600;
  color: #fff;
  white-space: nowrap;
  transform: translateX(-50%);
  margin-left: 14px;
}
</style>
