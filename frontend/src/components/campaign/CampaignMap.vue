<script setup lang="ts">
// Leaflet map of one campaign: draws what buildMapModel() gives, redrawing the layers (not the view)
// whenever the data changes. Layers the data does not carry (every member-only one in the public view)
// are neither drawn nor offered in the layer control.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { CampaignSitac } from '@/types/campaign'
import type { GmExtra } from '@/utils/campaign'
import {
  DELIVERY_ICONS,
  KIND_ICONS,
  UNIT_ICONS,
  GM_EXTRAS,
  buildMapModel,
  olympusBasemap,
  sideColor,
  zoneRadius,
} from '@/utils/campaign'
import { formatDms, mgrsAsWritten } from '@/utils/coordinates'
import { useCampaignMessages } from '@/composables/useCampaignMessages'

// `fullscreen`: the map fills its parent (the full-screen tab); `fullscreenHref`: where the button on the map
// opens that tab (no button without it)
// `view`: the level the server granted; only `full` (game master) gets the switches of the extras. `sitac` is
// already trimmed by the page (`gmView`); `extras` are the switches that are on, kept by the page so they survive
// a refresh and also drive its header and panel.
const props = defineProps<{
  sitac: CampaignSitac
  fullscreen?: boolean
  fullscreenHref?: string
  view?: string
  extras?: GmExtra[]
}>()
const emit = defineEmits<{ 'update:extras': [extras: GmExtra[]] }>()

const { t } = useCampaignMessages()
const container = ref<HTMLDivElement | null>(null)

let map: L.Map | null = null
let control: L.Control.Layers | null = null
let groups: Record<string, L.LayerGroup> = {}
// the game master's switches: empty groups, on when added to the map (nothing is drawn in them)
let switches: Record<string, L.LayerGroup> = {}
let switchesListed = false
let fitted = false

const LAYERS = [
  'territory',
  'front',
  'connections',
  'zones',
  'convoys',
  'supply',
  'units',
  'support',
  'players',
  'ejected',
  'bullseye',
]

// The unit or zone whose coordinates the panel shows (click on its marker); DCS's own lat, lon and mgrs
interface Selection {
  title: string
  subtitle: string
  dms: string
  mgrs: string | null
}
const selected = ref<Selection | null>(null)
const copiedField = ref<'dms' | 'mgrs' | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

function select(title: string, subtitle: string, lat: number, lon: number, mgrs?: unknown) {
  selected.value = { title, subtitle, dms: formatDms(lat, lon), mgrs: mgrsAsWritten(mgrs) }
  copiedField.value = null
}

async function copy(field: 'dms' | 'mgrs') {
  const text = selected.value?.[field]
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // clipboard API refused (insecure context): select the text through a temporary field
    const area = document.createElement('textarea')
    area.value = text
    document.body.appendChild(area)
    area.select()
    document.execCommand('copy')
    area.remove()
  }
  copiedField.value = field
  if (copiedTimer) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => (copiedField.value = null), 1500)
}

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
  // a white halo under a dark dashed line: readable on the dark satellite imagery and on the light maps alike
  model.connections.forEach((c) => {
    L.polyline([c.from, c.to], { interactive: false, color: '#ffffff', weight: 5, opacity: 0.85 }).addTo(
      groups.connections,
    )
    L.polyline([c.from, c.to], { interactive: false, color: '#1f2937', weight: 2, opacity: 0.95, dashArray: '8, 12' }).addTo(
      groups.connections,
    )
  })

  model.zones.forEach((zone) => {
    const color = sideColor(zone.owner)
    const asleep = zone.awake === false
    const pick = () =>
      select(zone.name, t(`kind.${zone.kind}`, {}, zone.kind ?? ''), zone.lat, zone.lon, zone.mgrs)
    L.circle([zone.lat, zone.lon], {
      radius: zoneRadius(zone),
      color,
      weight: 2,
      fillColor: color,
      fillOpacity: asleep ? 0.12 : 0.3,
    })
      .on('click', pick)
      .addTo(groups.zones)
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
      .on('click', pick)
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

  // Deliveries on their way, along their `route` (only present when the view carries `supply`): a line
  // for a path, a marker for a single point (a staged convoy). A timer moves nothing: thin dotted line.
  model.supply.forEach((side) =>
    side.deliveries.forEach((d) => {
      const color = sideColor(side.side)
      const tooltip = [
        [d.source, d.zone].filter(Boolean).join(' → '),
        [d.how ? t(`how.${d.how}`, {}, d.how) : '', d.phase ? t(`phase.${d.phase}`, {}, d.phase) : '']
          .filter(Boolean)
          .join(' · '),
      ]
        .filter(Boolean)
        .map(escapeHtml)
        .join('<br>')
      const timer = d.how === 'timer'
      if (d.path.length >= 2)
        L.polyline(d.path, {
          color,
          weight: timer ? 2 : 3,
          opacity: timer ? 0.6 : 0.8,
          dashArray: timer ? '1, 8' : '10, 6',
        })
          .bindTooltip(tooltip)
          .addTo(groups.supply)
      // a path's ends are not where the vehicle is: only a single point gets a marker
      else if (d.path.length === 1)
        L.marker(d.path[0], { icon: icon(DELIVERY_ICONS[d.how ?? ''] ?? 'fa-box', color) })
          .bindTooltip(tooltip)
          .addTo(groups.supply)
    }),
  )

  model.units.forEach((u) => {
    const color = sideColor(u.side)
    if (u.route.length >= 2)
      L.polyline(u.route, { color, weight: 3, opacity: 0.7, dashArray: '4, 8', interactive: false }).addTo(
        groups.units,
      )
    const label = [u.type, u.group].filter(Boolean).join(' · ')
    L.marker(u.pos, { icon: icon(UNIT_ICONS[u.kind] ?? 'fa-crosshairs', color) })
      .bindTooltip(escapeHtml(label || u.kind))
      .on('click', () =>
        select(
          label || u.kind,
          [t(`side.${u.side}`, {}, u.side), u.zone ? t('unitIn', { zone: u.zone }) : '', u.detected === false ? t('unitDetected') : '']
            .filter(Boolean)
            .join(' · '),
          u.pos[0],
          u.pos[1],
          u.mgrs,
        ),
      )
      .addTo(groups.units)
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

  syncSwitches()

  if (!fitted && model.zones.length) {
    map.fitBounds(L.latLngBounds(model.zones.map((z) => [z.lat, z.lon] as [number, number])).pad(0.15))
    fitted = true
  }
}

// layers the user switched off stay off across refreshes
const hidden = new Set<string>()

// The game master's switches show in the control while the view is `full`, each on or off as the page says
function syncSwitches() {
  if (!map || !control) return
  const wanted = props.view === 'full'
  if (wanted !== switchesListed) {
    // add or remove the rows once: rebuilding the control while the user clicks in it would eat the click
    for (const name of GM_EXTRAS) {
      if (wanted) control.addOverlay(switches[name], t(`layer.gm.${name}`))
      else control.removeLayer(switches[name])
    }
    switchesListed = wanted
  }
  for (const name of GM_EXTRAS) {
    const sw = switches[name]
    const on = wanted && (props.extras?.includes(name) ?? false)
    if (on && !map.hasLayer(sw)) map.addLayer(sw)
    if (!on && map.hasLayer(sw)) map.removeLayer(sw)
  }
}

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
  const topo = L.tileLayer('https://tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    maxNativeZoom: 17,
    attribution: '&copy; OpenStreetMap, SRTM | &copy; OpenTopoMap (CC-BY-SA)',
  })
  const bases: Record<string, L.TileLayer> = {
    [t('layer.imagery')]: imagery,
    [t('layer.streets')]: streets,
    [t('layer.topo')]: topo,
  }
  // the Olympus tiles of this campaign's theatre, when we know some
  const olympus = olympusBasemap(props.sitac.theatre)
  if (olympus) {
    bases[t('layer.olympus')] = L.tileLayer(olympus.url, {
      maxZoom: 18,
      maxNativeZoom: olympus.maxNativeZoom,
      attribution: olympus.attribution,
    })
  }
  control = L.control.layers(bases, {}).addTo(map)

  map.createPane('territoryPane').style.zIndex = '350'
  map.createPane('frontPane').style.zIndex = '450'
  groups = Object.fromEntries(LAYERS.map((name) => [name, L.layerGroup()]))
  switches = Object.fromEntries(GM_EXTRAS.map((name) => [name, L.layerGroup()]))
  const switchedOn = (): GmExtra[] => GM_EXTRAS.filter((n) => map?.hasLayer(switches[n]))
  map.on('overlayremove', (e: L.LayersControlEvent) => {
    const name = LAYERS.find((n) => groups[n] === e.layer)
    if (name) hidden.add(name)
    if (GM_EXTRAS.some((n) => switches[n] === e.layer) && !sameExtras(switchedOn(), props.extras))
      emit('update:extras', switchedOn())
  })
  map.on('overlayadd', (e: L.LayersControlEvent) => {
    const name = LAYERS.find((n) => groups[n] === e.layer)
    if (name) hidden.delete(name)
    if (GM_EXTRAS.some((n) => switches[n] === e.layer) && !sameExtras(switchedOn(), props.extras))
      emit('update:extras', switchedOn())
  })
  draw()
})

function sameExtras(a: GmExtra[], b: GmExtra[] | undefined): boolean {
  return a.length === (b?.length ?? 0) && a.every((x) => b?.includes(x))
}

watch(() => props.sitac, draw)
watch(() => [props.view, props.extras], syncSwitches)

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
  map?.remove()
  map = null
})
</script>

<template>
  <div class="relative" :class="{ 'h-full': fullscreen }">
    <div ref="container" class="campaign-map" :class="{ 'campaign-map-fullscreen': fullscreen }"></div>
    <a
      v-if="fullscreenHref && !fullscreen"
      :href="fullscreenHref"
      target="_blank"
      rel="noopener"
      class="campaign-fullscreen-button leaflet-bar"
      :title="t('fullscreen')"
      :aria-label="t('fullscreen')"
      data-testid="map-fullscreen"
    >
      <i class="fa-solid fa-expand"></i>
    </a>
    <div
      v-if="selected"
      class="absolute left-3 bottom-3 z-[1000] w-72 rounded-lg bg-white shadow-lg p-3 text-sm"
      data-testid="coordinate-panel"
    >
      <button class="absolute right-2 top-1 text-gray-400 hover:text-gray-700" :title="t('closePanel')" @click="selected = null">
        <i class="fa-solid fa-xmark"></i>
      </button>
      <div class="font-semibold pr-5">{{ selected.title }}</div>
      <div v-if="selected.subtitle" class="text-xs text-gray-500 mb-2">{{ selected.subtitle }}</div>
      <button class="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left hover:bg-gray-100" :title="t('copy')" @click="copy('dms')">
        <span><span class="text-xs text-gray-500 mr-1">{{ t('coordDms') }}</span><span class="font-mono text-xs">{{ selected.dms }}</span></span>
        <i :class="['fa-solid text-xs', copiedField === 'dms' ? 'fa-check text-green-600' : 'fa-copy text-gray-400']"></i>
      </button>
      <button v-if="selected.mgrs" class="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left hover:bg-gray-100" :title="t('copy')" @click="copy('mgrs')">
        <span><span class="text-xs text-gray-500 mr-1">{{ t('coordMgrs') }}</span><span class="font-mono text-xs">{{ selected.mgrs }}</span></span>
        <i :class="['fa-solid text-xs', copiedField === 'mgrs' ? 'fa-check text-green-600' : 'fa-copy text-gray-400']"></i>
      </button>
    </div>
  </div>
</template>

<style>
.campaign-map {
  height: 70vh;
  min-height: 420px;
  border-radius: 0.5rem;
  z-index: 0;
}
.campaign-map-fullscreen {
  height: 100%;
  min-height: 0;
  border-radius: 0;
}
/* under Leaflet's zoom buttons, drawn like them */
.campaign-fullscreen-button {
  position: absolute;
  top: 80px;
  left: 10px;
  z-index: 1000;
  width: 34px;
  height: 34px;
  line-height: 30px;
  text-align: center;
  background: #fff;
  color: #333;
}
.campaign-fullscreen-button:hover {
  background: #f4f4f4;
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
