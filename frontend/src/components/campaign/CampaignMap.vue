<script setup lang="ts">
// Leaflet map of one campaign: draws what buildMapModel() gives, again whenever the data changes: each draw tells
// every symbol of every layer under a key, and only those that changed reach the page (`KeyedLayer`). Layers the data
// does not carry (every member-only one in the public view) are neither drawn nor offered in the layer control.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { CampaignPoint, CampaignSitac, LatLon } from '@/types/campaign'
import {
  DELIVERY_ICONS,
  KIND_ICONS,
  MISSION_ICONS,
  SIDE_COLORS,
  buildMapModel,
  formatHeight,
  labelLevel,
  missionAuthor,
  missionsOnMap,
  olympusBasemap,
  playerSide,
  sideColor,
  unitGlyph,
  lossGlyph,
  lossAgeOf,
  withinLossWindow,
  zoneIntelLines,
  zoneRadius,
} from '@/utils/campaign'
import { mgrsAsWritten } from '@/utils/coordinates'
import { TilePreloader, type PreloadSource } from '@/utils/tilePreload'
import { fallbackTileLayer } from '@/utils/fallbackTiles'
import { ESRI_IMAGERY_ATTRIBUTION, esriImageryUrl } from '@/utils/esriImagery'
import { getSiteInfo, knownSiteInfo } from '@/api/siteInfo'
import {
  distanceMeters,
  formatCoordinates,
  formatDistance,
  type CoordFormat,
  type DistanceUnit,
} from '@/utils/mapTools'
import { LOSS_WINDOWS, readLayerPrefs, readPrefs, writeLayerPrefs, writePrefs, type LayerPrefs, type LossWindow, type Markpoint } from '@/utils/campaignPrefs'
import { setLayerOpacity } from '@/utils/layerOpacity'
import { KeyedLayer, moveMarker, settleOrder, type IconSpec } from '@/utils/keyedLayer'
import { followTrails } from '@/utils/campaignLive'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import type { MapRadioTarget } from '@/utils/radioShortcut'
import { applyHalo, speakingPlayers, type Speaker } from '@/utils/campaignSpeaking'
import { airfieldWeatherLines } from '@/utils/campaignWeather'
import { useCampaignScope } from '@/composables/useCampaignScope'
import { useReplayGlide } from '@/composables/useReplayGlide'
import { placeKey } from '@/utils/replayMotion'
import { filterVerdict, formatHeading, formatSpeed, ownBullseye, threatCircles, type ScopePlace } from '@/utils/campaignScope'
import CampaignScopeLayer from './CampaignScopeLayer.vue'
import CampaignZonesTool from './CampaignZonesTool.vue'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { callsignOf, latLonToMgrs } from '@/utils/campaignControl'
import { hasTimers, missionNow, timeLeftText, zoneTimerLines, type MissionClock } from '@/utils/campaignTimers'
import { AIRFIELDS_MIN_ZOOM, airfieldAt, airfieldCardLines, ilsLine, loadAirfields, shownFromAfar, type Airfield, type AirfieldFile } from '@/utils/airfields'
import { drawAirfields } from '@/utils/airfieldsLayer'
import { airspaceAttribution, airspaceCardLines, airspacesAt, loadAirspaces, type AirspaceFile } from '@/utils/airspaces'
import { loadUnitNames, typeLabel, typeText, unitName, type UnitNameFile } from '@/utils/unitNames'
import { drawAirspaces } from '@/utils/airspacesLayer'
import { airfieldSides, heldAirfieldIds, ownSideAirfields, ownSideAirspaces } from '@/utils/ownSideAirspace'
import AirfieldLegend from './AirfieldLegend.vue'
import AirspaceLegend from './AirspaceLegend.vue'

// `fullscreen`: the map fills its parent (the workspace) instead of a fixed height. The tools: `tool` turns a click on the map into a
// ruler point or a markpoint (`mapClick`), `rulerPoints` and `markpoints` are drawn, `coordFormat` and `unit`
// write coordinates and distances. `radioReady`: the live radio listens to the campaign's server, so the panel of an
// airfield, an aircraft or a support aircraft offers a "Radio" button (`radioTarget`).
const props = withDefaults(
  defineProps<{
    sitac: CampaignSitac
    fullscreen?: boolean
    tool?: 'ruler' | 'markpoint' | null
    rulerPoints?: LatLon[]
    markpoints?: Markpoint[]
    coordFormat?: CoordFormat
    unit?: DistanceUnit
    radioReady?: boolean
    // who is talking on the live radio's radios now (#270): their pilot's marker is highlighted
    speakers?: Speaker[]
    // when the save was written (ms since the epoch), to age a loss or an impact from now; null: from the save itself
    savedAt?: number | null
    // the map frozen on a save copy (the save history): when it was written (ms since the epoch); the losses and the
    // impacts are aged from it, all of them shown, with no timeline slider (the live map's choice is not this copy's)
    frozenAt?: number | null
    // the mission's clock since the save (its age, when it was read, whether it runs): a zone popup counts its
    // timers down from it; without it, the time left is the one of the save
    clock?: MissionClock
    // the airfields and airspaces of the players' side only (VMCT FEAT-SITAC-ATC-OWN-SIDE): every view below the game
    // master's full one; R, P and D areas stay for everyone
    ownSideOnly?: boolean
    // the profile Contrôleur: its layers are a set of their own, kept apart (VMCT FEAT-SITAC-CONTROLLER-PROFILE)
    controllerLayers?: boolean
    // the tasks the game master may end, by number: a click on one is told (`missionClick`); and those he ended, which
    // the save still has
    closableMissions?: number[]
    closingMissions?: number[]
  }>(),
  {
    tool: null,
    rulerPoints: () => [],
    markpoints: () => [],
    coordFormat: 'dms',
    unit: 'nm',
    radioReady: false,
    speakers: () => [],
    savedAt: null,
    frozenAt: null,
    clock: () => ({}),
    ownSideOnly: false,
    controllerLayers: false,
    closableMissions: () => [],
    closingMissions: () => [],
  },
)

const emit = defineEmits<{
  cursor: [pos: LatLon | null]
  mapClick: [pos: LatLon]
  markpointClick: [index: number]
  radioTarget: [target: MapRadioTarget]
  // a right click (a long press on a touch screen) at a point, where the user's actions open (FEAT-CAMPAIGN-SITAC-GAME-MASTER)
  mapMenu: [pos: LatLon, at: { x: number; y: number }]
  // a click on a tactical note (VMCT FEAT-SITAC-LIVE-FEEDBACK): the workspace opens its panel
  noteClick: [id: number]
  // a click on a task the game master may end: the workspace opens its panel
  missionClick: [id: number]
}>()

const { t, locale } = useCampaignMessages()
const container = ref<HTMLDivElement | null>(null)

let map: L.Map | null = null
// the same map for the radar's layer, once it exists
const leaflet = shallowRef<L.Map | null>(null)
const scope = useCampaignScope()
// part C: the contact cards name the pilots by their callsign, and the controllers' zones (VMCT
// FEAT-CAMPAIGN-SITAC-CONTROLLER 19, 21)
const campaignControl = useCampaignControl()
let control: L.Control.Layers | null = null
// The layer control, whose boxes tell the password managers to keep away (`data-1p-ignore`), as every field of the
// workspace does: Leaflet builds them again at each draw, every second in real time. Each data layer's line ends
// with its opacity slider.
interface ControlItem {
  layer: L.Layer
  name: string
  overlay?: boolean
}
const QuietLayers = L.Control.Layers.extend({
  _addItem(this: L.Control.Layers, obj: ControlItem): HTMLElement {
    const proto = L.Control.Layers.prototype as unknown as { _addItem(o: ControlItem): HTMLElement }
    const label = proto._addItem.call(this, obj)
    // the slider sits beside the <label>, not in it: a click on it can never tick the layer's box
    const key = obj.overlay ? overlayKey(obj.layer) : null
    const line = key ? document.createElement('div') : label
    if (key) {
      line.className = 'campaign-layer-row'
      label.replaceWith(line)
      line.append(label, opacitySlider(key, obj.name))
    }
    line.querySelectorAll('input').forEach((input) => {
      input.setAttribute('autocomplete', 'off')
      input.setAttribute('data-1p-ignore', '')
    })
    return label
  },
  // Leaflet folds the control as the mouse leaves it: not while a slider is held, the drag would stop half-way
  collapse(this: L.Control.Layers & { _sliding?: boolean }) {
    if (this._sliding) return this
    return (L.Control.Layers.prototype as unknown as { collapse(): L.Control.Layers }).collapse.call(this)
  },
}) as unknown as new (
  bases: L.Control.LayersObject,
  overlays: L.Control.LayersObject,
  options?: L.Control.LayersOptions,
) => L.Control.Layers
// The line of the control that explains a sleeping zone (dashed border, moon): there only while a zone sleeps. It sits
// in the control's own panel, after the lists Leaflet rebuilds, so it survives their redraw.
let legend: HTMLElement | null = null
let legendSays = ''
function drawLegend() {
  if (!control) return
  if (!sleeping.value && !intelShown.value) {
    legend?.remove()
    legend = null
    return
  }
  if (!legend) {
    const panel = control.getContainer()?.querySelector('.leaflet-control-layers-list')
    if (!panel) return
    legend = document.createElement('div')
    legend.className = 'campaign-legend-asleep'
    legend.dataset.testid = 'legend-asleep'
    panel.appendChild(legend)
    legendSays = ''
  }
  const says = [sleeping.value ? t('legendAsleep') : '', intelShown.value ? t('legendIntel') : ''].join('|')
  if (says === legendSays) return
  legendSays = says
  const lines: Node[] = []
  if (sleeping.value) {
    const moon = document.createElement('i')
    moon.className = 'fa-solid fa-moon mr-1 text-indigo-500'
    lines.push(moon, document.createTextNode(t('legendAsleep')))
  }
  // the two levels of what the players' side knows of an enemy zone (FEAT-CAMPAIGN-SITAC-ENEMY-VISIBILITY)
  if (intelShown.value) {
    const intel = document.createElement('div')
    intel.dataset.testid = 'legend-intel'
    intel.textContent = t('legendIntel')
    lines.push(intel)
  }
  legend.replaceChildren(...lines)
}
let buildControl: () => void = () => {}
// the overlays the control offers now: Leaflet rebuilds the whole list at each add or remove, so only a change is sent
const inControl = new Set<string>()
// the data layers, by name: what is drawn in them, and their group in the control
let paint: Record<string, KeyedLayer> = {}
let groups: Record<string, L.LayerGroup> = {}
// a symbol reached the map since the symbols were last put in order
let unsettled = false
let fitted = false

// The airfield diagrams (VMCT FEAT-SITAC-AIRFIELD-DIAGRAMS): the theatre's file, loaded once, drawn into a layer of its
// own, off unless the user switched it on; on a server's live map, on unless he switched it off (VMCT
// FEAT-SITAC-LIVE-FEEDBACK): it has no zone to tell where the fields are. Not one of LAYERS: those are told again at each data refresh, and an airfield
// does not move; this one is drawn when it is switched on, zoomed or moved, and when the fields its side holds change.
const airfieldsGroup = L.layerGroup()
let airfieldFile: AirfieldFile | null = null
let airfieldsInControl = false
// the airfields a campaign zone stands on (airfield id -> zone name), from the last draw of the zones
let zoneAirfields = new Map<number, string>()

// The real airspaces (VMCT FEAT-SITAC-AIRSPACES): like the airfields, the theatre's file, loaded once, in a layer of
// its own, off unless switched on, drawn when switched on and when the fields its side holds change. Its attribution
// shows while it is on.
const airspacesGroup = L.layerGroup()
let airspaceFile: AirspaceFile | null = null
let airspacesInControl = false
let airspacesCredit: string | null = null
// the airfields the players' side holds (FEAT-SITAC-ATC-OWN-SIDE), from the last draw of the zones, and what the
// two layers were last cut to: a capture or a change of view redraws them
let heldAirfields = new Set<number>()
let ownSideKey = ''
// on a server's live map, the side of each field as the mission says it; null until it does: the fields are then drawn
// in grey, for everyone (those `shownFromAfar` leaves out, from AIRFIELDS_MIN_ZOOM only)
let fieldSides: Map<number, string> | null = null
/** Whether the two layers are cut to the side's fields: below the game master's view, once the fields' sides are known. */
const cutToOwnSide = () => props.ownSideOnly && !(props.sitac.live_only && !fieldSides)

/** The airfield file the layer draws: the side's held fields in a view below the game master's, else all of them. */
function shownAirfieldFile(): AirfieldFile | null {
  if (!airfieldFile || !cutToOwnSide()) return airfieldFile
  return ownSideAirfields(airfieldFile, heldAirfields)
}

/** The airspace file the layer draws: the held fields' airspaces and the hazards below the game master's view. Cut
 * once per set of held fields: a click in a zone reads it again. */
let ownSideAirspaceCut: { key: string; file: AirspaceFile } | null = null
function shownAirspaceFile(): AirspaceFile | null {
  if (!airspaceFile || !cutToOwnSide()) return airspaceFile
  const key = `${ownSideKey}|${airfieldFile ? airfieldFile.airfields.length : 0}`
  if (ownSideAirspaceCut?.key !== key)
    ownSideAirspaceCut = { key, file: ownSideAirspaces(airspaceFile, airfieldFile?.airfields ?? [], heldAirfields) }
  return ownSideAirspaceCut.file
}

// The NATO names of the air defence types (VMCT FEAT-SITAC-NATO-NAMES), loaded once: a unit, a loss, a weapon's
// shooter or target is named « SA-11 Gadfly », its DCS type after it, smaller; until the file comes, by its DCS type
let unitNames: UnitNameFile | null = null

const LAYERS = [
  'territory',
  'front',
  'connections',
  'zones',
  'convoys',
  'supply',
  'losses',
  'impacts',
  'threats',
  'units',
  'aircraft',
  'weapons',
  'support',
  'players',
  'ejected',
  'missions',
  'bullseye',
  'controlZones',
  'notes',
]
// the order they are drawn in: of two symbols that overlap, the later one is on top
const DRAW_ORDER = [
  'territory',
  'front',
  'connections',
  'zones',
  'convoys',
  'supply',
  'losses',
  'impacts',
  'units',
  'threats',
  'aircraft',
  'weapons',
  'support',
  'players',
  'ejected',
  'controlZones',
  'notes',
  'missions',
  'bullseye',
]

// The opacity of each data layer, by its key (FEAT-CAMPAIGN-LAYER-OPACITY): 1 unless its slider moved, kept with the
// other map preferences. Every shape a layer receives takes it as it reaches the map (`layeradd`), so a redraw, the
// real time and a layer offered late keep the chosen opacity.
const opacities: Record<string, number> = { ...(readPrefs().opacity ?? {}) }
const opacityOf = (key: string) => opacities[key] ?? 1

/** The key of an overlay of the control (what the preferences remember), or null for any other layer. */
function overlayKey(layer: L.Layer): string | null {
  if (layer === airfieldsGroup) return 'airfields'
  if (layer === airspacesGroup) return 'airspaces'
  return LAYERS.find((name) => groups[name] === layer) ?? null
}

function overlayOf(key: string): L.LayerGroup | undefined {
  if (key === 'airfields') return airfieldsGroup
  if (key === 'airspaces') return airspacesGroup
  return groups[key]
}

/** The key of the overlay a shape or marker was drawn into, or null when it belongs to none (the tools, a popup). */
function ownerKey(layer: L.Layer): string | null {
  if (airfieldsGroup.hasLayer(layer)) return 'airfields'
  if (airspacesGroup.hasLayer(layer)) return 'airspaces'
  return LAYERS.find((name) => groups[name]?.hasLayer(layer)) ?? null
}

/** The slider at the end of a layer's line: 10 to 200 %, applied as it moves, remembered when let go. */
function opacitySlider(key: string, name: string): HTMLElement {
  const wrap = document.createElement('span')
  wrap.className = 'campaign-layer-opacity'
  const input = document.createElement('input')
  input.type = 'range'
  input.min = '10'
  input.max = '200'
  input.step = '5'
  input.value = String(Math.round(opacityOf(key) * 100))
  input.dataset.testid = `opacity-${key}`
  input.setAttribute('aria-label', t('layerOpacity', { layer: name }))
  const describe = () => {
    input.setAttribute('aria-valuetext', t('layerOpacityPercent', { value: input.value }))
    input.title = t('layerOpacityValue', { value: input.value })
  }
  describe()
  input.addEventListener('input', () => {
    opacities[key] = Number(input.value) / 100
    const group = overlayOf(key)
    if (group) setLayerOpacity(group, opacityOf(key))
    describe()
  })
  input.addEventListener('change', () => writePrefs({ opacity: { ...opacities } }))
  // held, the slider keeps the control open (`collapse` above); let go outside it, the control folds as usual
  input.addEventListener('pointerdown', () => {
    const held = control as (L.Control.Layers & { _sliding?: boolean }) | null
    if (!held) return
    held._sliding = true
    const done = new AbortController()
    const release = (e: PointerEvent) => {
      done.abort()
      held._sliding = false
      const box = held.getContainer()?.getBoundingClientRect()
      const inside = box && e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom
      if (!inside) held.collapse()
    }
    window.addEventListener('pointerup', release, { signal: done.signal })
    window.addEventListener('pointercancel', release, { signal: done.signal })
  })
  // a click, a drag or the wheel on the slider must not reach the map (pan, zoom)
  L.DomEvent.disableClickPropagation(wrap)
  L.DomEvent.disableScrollPropagation(wrap)
  wrap.appendChild(input)
  return wrap
}

// The unit or zone whose coordinates the panel shows (click on its marker); DCS's own lat, lon and mgrs
interface Selection {
  title: string
  subtitle: string
  lat: number
  lon: number
  coords: string // in the format of the settings
  mgrs: string | null
  // what the "Radio" button tunes (an airfield, an aircraft, a support aircraft); none for other objects
  radio: MapRadioTarget | null
  lines: string[] // more about it (a ground unit's name, speed and heading), each left out when the view lacks it
  // its height (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION): an aircraft's `altitude`, the terrain's `elevation` under anything
  // else, in feet and metres; null when the block carries none. `pending` while DCS is asked for an empty point,
  // `unavailable` when it could not answer: the coordinates are then the site's own (`siteCoords`)
  height: { kind: 'altitude' | 'elevation'; text: string | null; pending?: boolean } | null
  siteCoords: boolean
  // what follows the title, smaller: an air defence unit's role, radar and DCS type (FEAT-SITAC-NATO-NAMES)
  note?: string
}
const selected = ref<Selection | null>(null)
// a zone of the map is asleep: the layer control's legend line says what its dashed border and its moon mean
const sleeping = ref(false)
const intelShown = ref(false)
// the airspaces' layer is on: their legend is shown
const airspacesOn = ref(false)
// the sides the airfields of a server's map may show, for its legend; none while the layer is off
const airfieldSidesShown = ref<string[]>([])
const copiedField = ref<'coords' | 'mgrs' | 'height' | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

function select(
  title: string,
  subtitle: string,
  lat: number,
  lon: number,
  mgrs?: unknown,
  radio: MapRadioTarget | null = null,
  lines: string[] = [],
  height: { kind: 'altitude' | 'elevation'; meters?: number } | null = null,
  note = '',
) {
  // a click meant for a tool is not a selection
  if (props.tool) return
  pointAsked++
  selected.value = {
    title,
    subtitle,
    lat,
    lon,
    coords: formatCoordinates(lat, lon, props.coordFormat),
    mgrs: mgrsAsWritten(mgrs),
    radio,
    lines,
    height: height && typeof height.meters === 'number' ? { kind: height.kind, text: formatHeight(height.meters) } : null,
    siteCoords: false,
    note,
  }
  copiedField.value = null
}

// the empty point asked last: a later click, or a click on an object, makes an earlier answer stale
let pointAsked = 0

/** An empty point of the map in the panel (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION 04): at once with the clicked
 * coordinates, then with DCS's own lat/lon, MGRS and terrain elevation when `answer` resolves; when it fails, the
 * site's own coordinates, said so, and « altitude indisponible ». */
async function showPoint(lat: number, lon: number, answer: Promise<CampaignPoint>): Promise<void> {
  if (props.tool) return
  const asked = ++pointAsked
  selected.value = {
    title: t('pointTitle'),
    subtitle: '',
    lat,
    lon,
    coords: formatCoordinates(lat, lon, props.coordFormat),
    mgrs: null,
    radio: null,
    lines: [],
    height: { kind: 'elevation', text: null, pending: true },
    siteCoords: false,
  }
  copiedField.value = null
  let point: CampaignPoint | null = null
  try {
    point = await answer
  } catch {
    point = null
  }
  if (asked !== pointAsked || !selected.value) return
  if (point) {
    selected.value = {
      ...selected.value,
      lat: point.latitude,
      lon: point.longitude,
      coords: formatCoordinates(point.latitude, point.longitude, props.coordFormat),
      mgrs: mgrsAsWritten(point.mgrs),
      height: { kind: 'elevation', text: formatHeight(point.elevation) },
    }
  } else {
    selected.value = { ...selected.value, height: { kind: 'elevation', text: null }, siteCoords: true }
  }
}

/** An empty point of a replay (VMCT FEAT-SITAC-REPLAY-LIVE-TOOLS 07): no DCS behind it, the site computes its
 * coordinates and MGRS; `lines` say more (its bearing and range from the bullseye). No altitude: the site has none. */
function showSitePoint(lat: number, lon: number, lines: string[] = []): void {
  select(t('pointTitle'), '', lat, lon, latLonToMgrs(lat, lon), null, lines)
}

watch(
  () => props.coordFormat,
  (format) => {
    if (selected.value) selected.value.coords = formatCoordinates(selected.value.lat, selected.value.lon, format)
  },
)

async function copy(field: 'coords' | 'mgrs' | 'height') {
  const text = field === 'height' ? selected.value?.height?.text : selected.value?.[field]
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

/** A unit named in a tooltip: its NATO name, its role, radar and DCS type after it, smaller, then its group. */
function typeHtml(named: { name: string; note: string }, group: string): string {
  const note = named.note ? ` <span class="campaign-type-note">${escapeHtml(named.note)}</span>` : ''
  const name = named.name ? `${escapeHtml(named.name)}${note}` : ''
  return [name, escapeHtml(group)].filter(Boolean).join(' · ')
}

/** Who fired: « Zip (F-16C_50) »; an air defence unit by its NATO name, « Buk-1, SA-11 Gadfly (SA-11 Buk LN 9A310M1) ». */
function shooterOf(shooter: string, type: string | undefined): string {
  if (!type) return shooter
  return unitName(type, unitNames) ? `${shooter}, ${typeText(type, unitNames)}` : `${shooter} (${type})`
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

// What goes into a marker's HTML unescaped is checked first: a replay opened from a file (VMCT
// FEAT-SITAC-FLIGHT-RECORDING 04) hands the map frames and objects nobody vouches for, as an imported recording does.
const CSS_COLOR = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})$/
function safeColor(value: unknown): string {
  return typeof value === 'string' && CSS_COLOR.test(value) ? value : SIDE_COLORS.neutral
}
function safeNumber(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}
const FA_CLASS = /^fa-[a-z0-9-]+$/
function safeFa(value: unknown, fallback: string): string {
  return typeof value === 'string' && FA_CLASS.test(value) ? value : fallback
}

// `label` shows from the middle zoom on, `detail` (a player's aircraft) up close only: see `labelLevel`.
// `faClass` is a Font Awesome class, or an inline `<svg>` for a glyph Font Awesome has not (`unitGlyph`).
function icon(
  faClass: string,
  color: string,
  label = '',
  detail = '',
  asleep = false,
  mic = false,
  priority = false,
): IconSpec {
  const more = detail ? `<span class="campaign-label-detail"> · ${escapeHtml(detail)}</span>` : ''
  const text = label ? `<span class="campaign-label">${escapeHtml(label)}${more}</span>` : ''
  // a sleeping zone wears a small moon on its icon, seen without a click (FEAT-CAMPAIGN-SITAC-PARITY 05)
  // a pilot's microphone, shown by CSS while he talks on the radio (#270)
  const micBadge = mic ? '<i class="fa-solid fa-microphone campaign-mic-badge"></i>' : ''
  const moon = asleep ? '<i class="fa-solid fa-moon campaign-sleep-badge" data-asleep="true"></i>' : ''
  // the base a side short of aircraft concentrates its defence on (VMCT FEAT-CAMPAIGN-AIR-ECONOMY): game master only
  const shield = priority
    ? '<i class="fa-solid fa-shield-halved campaign-priority-badge" data-priority-base="true"></i>'
    : ''
  // an inline <svg> comes from the glyph tables of `unitGlyph`, never from the data
  const svg = typeof faClass === 'string' && faClass.startsWith('<svg')
  color = safeColor(color)
  return {
    className: 'campaign-icon',
    html: svg
      ? `<span style="color:${color}">${faClass}</span>${moon}${shield}${micBadge}${text}`
      : `<i class="fa-solid ${safeFa(faClass, 'fa-circle')}" style="color:${color}"></i>${moon}${shield}${micBadge}${text}`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  }
}

// An enemy aircraft: Font Awesome's plane points to the east, turned so that its nose follows the heading (degrees
// from the north, clockwise); no heading, no turn. The label is the type, from the middle zoom on.
function aircraftIcon(color: string, heading: number | undefined, type: string): IconSpec {
  heading = heading == null ? undefined : safeNumber(heading)
  color = safeColor(color)
  const turn = heading == null ? 0 : heading - 90
  const text = type ? `<span class="campaign-label">${escapeHtml(type)}</span>` : ''
  return {
    className: 'campaign-icon',
    html: `<i class="fa-solid fa-plane" style="color:${color};transform:rotate(${turn}deg);display:inline-block" data-heading="${heading ?? ''}"></i>${text}`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  }
}

// A destroyed unit (FEAT-CAMPAIGN-SITAC-LOSSES): its family's glyph, grey and half transparent; its marker goes in a
// pane under the markers' one, so that a living unit is always drawn above a wreck
const LOSS_COLOR = '#6b7280'
function lossIcon(glyph: { fa?: string; svg?: string }, label: string): IconSpec {
  const text = label ? `<span class="campaign-label">${escapeHtml(label)}</span>` : ''
  const style = `color:${LOSS_COLOR};opacity: 0.5`
  return {
    className: 'campaign-icon',
    html: glyph.svg
      ? `<span data-loss="true" style="${style}">${glyph.svg}</span>${text}`
      : `<i data-loss="true" class="fa-solid ${safeFa(glyph.fa, 'fa-crosshairs')}" style="${style}"></i>${text}`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  }
}

// The weapons of the running mission (VMCT FEAT-CAMPAIGN-SITAC-WEAPONS): a glyph per category, in
// its side's colour. A missile and a rocket salvo point where they fly: the glyph's own direction is turned off first
// (the rocket points north-east, the meteor's head south-west)
const WEAPON_GLYPHS: Record<string, { fa: string; points: number }> = {
  missile: { fa: 'fa-rocket', points: 45 },
  rocket: { fa: 'fa-meteor', points: 225 },
  bomb: { fa: 'fa-bomb', points: 0 },
}

function weaponIcon(category: string, color: string, heading?: number, count = 1): IconSpec {
  const glyph = Object.hasOwn(WEAPON_GLYPHS, category) ? WEAPON_GLYPHS[category] : WEAPON_GLYPHS.missile
  const turn = heading == null || category === 'bomb' ? 0 : safeNumber(heading) - glyph.points
  count = Math.round(safeNumber(count))
  color = safeColor(color)
  const text = count > 1 ? `<span class="campaign-label">×${count}</span>` : ''
  return {
    className: 'campaign-icon',
    html: `<i data-weapon="${escapeHtml(category)}" class="fa-solid ${glyph.fa}" style="color:${color};font-size:12px;transform:rotate(${turn}deg);display:inline-block"></i>${text}`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  }
}

/** Where a weapon ended: a burst in the shooter's colour, in a pane under the living units' markers. */
function impactIcon(category: string, color: string): IconSpec {
  color = safeColor(color)
  return {
    className: 'campaign-icon',
    html: `<i data-impact="${escapeHtml(category)}" class="fa-solid fa-burst" style="color:${color};font-size:13px;opacity:0.85"></i>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  }
}

// Each weapon in flight's last positions, kept from one live read to the next (`followTrails`)
let weaponTrails = new Map<number, LatLon[]>()

/** « il y a 12 min », as the freshness widget says it; empty when the age is unknown. */
function agoText(seconds: number | null): string {
  if (seconds == null) return ''
  const s = Math.round(seconds)
  if (s < 60) return t('agoSeconds', { n: s })
  const m = Math.floor(s / 60)
  return m < 60 ? t('agoMinutes', { n: m }) : t('agoHours', { n: Math.floor(m / 60) })
}

function feet(meters?: number): string {
  return meters == null ? '' : `${Math.round((meters * 3.28084) / 100) * 100} ft`
}

/** The line a zone shows on hover: asleep, or why the dormancy keeps it awake; empty when neither is known. */
function zoneHover(zone: {
  name: string
  awake?: boolean
  wake_reason?: string
  intel?: { level?: string }
}): string {
  // what the players' side knows of an enemy zone, the same words as its popup and the legend
  const level = zone.intel?.level
  const intel = level === 'informed' || level === 'detected' ? ` · ${t(level === 'detected' ? 'hoverDetected' : 'hoverInformed')}` : ''
  if (zone.awake === false) return `${zone.name} · ${t('asleep')}${intel}`
  if (intel && !zone.wake_reason) return `${zone.name}${intel}`
  if (zone.wake_reason)
    return `${zone.name} · ${t(`wake.${zone.wake_reason}`, {}, t('wakeOther', { reason: zone.wake_reason }))}${intel}`
  return ''
}

// the markers of the pilots by name, to light the one who talks without redrawing the map every 400 ms
const playerMarkers = new Map<string, L.Marker>()

// the aircraft and the players' as drawn: a replay moves them between two recorded frames (`useReplayGlide`)
interface Flying {
  marker: L.Marker
  pos: LatLon
  heading?: number // only for a symbol turned along it
  glyph?: HTMLElement | null
}
let flying: Flying[] = []
let glided = false // some are elsewhere than drawn
function placeFlying() {
  const places = scope.replay.value?.places() ?? null
  if (!map || (!places && !glided)) return
  glided = !!places
  for (const f of flying) {
    const place = places?.get(placeKey(f.pos))
    const pos = place?.pos ?? f.pos
    const el = f.marker.getElement()
    // less than a pixel: nothing to see
    if (!el || !L.DomUtil.getPosition(el)?.equals(map.latLngToLayerPoint(pos).round())) moveMarker(f.marker, pos)
    const heading = place?.heading ?? f.heading
    if (f.heading == null || heading == null) continue
    if (!f.glyph?.isConnected) f.glyph = el?.querySelector('i')
    if (f.glyph) f.glyph.style.transform = `rotate(${(heading - 90).toFixed(1)}deg)`
  }
}
function applySpeaking() {
  const talking = speakingPlayers([...playerMarkers.keys()], props.speakers)
  playerMarkers.forEach((marker, name) => {
    const el = marker.getElement()
    if (el) applyHalo(el, talking.get(name))
  })
}

// The popup that is open, and the zone it belongs to: only the zone markers bind a popup, the other layers carry hover
// tooltips. Both stay open through a redraw, which keeps the markers.
let openPopupKey: string | null = null
let openPopup: L.Popup | null = null
const zoneMarkers = new Map<string, L.Marker>()
// what each zone's popup says, rebuilt on demand: a zone with a running timer has its open popup rewritten every second
const popupContents = new Map<string, { timed: boolean; build: () => string }>()
const TIMER_TICK_MS = 1000
let timerTick: ReturnType<typeof setInterval> | null = null

/** The lines of a zone's running timers, with their time left now; none when the block has no mission time. */
function timerLines(zone: Parameters<typeof zoneTimerLines>[0]): string[] {
  const now = missionNow(props.sitac.updated, props.clock, Date.now())
  return now == null ? [] : zoneTimerLines(zone, now, t)
}

/** Rewrites the open popup when its zone counts a timer down (only then: nothing runs while no such popup is open). */
function tickOpenPopup() {
  const content = openPopupKey ? popupContents.get(openPopupKey) : undefined
  if (!openPopup || !content?.timed) return
  const html = content.build()
  if (openPopup.getContent() !== html) setContentInPlace(openPopup, html)
}

/** New content for a popup that stays open: Leaflet's `setContent` pans the map to it, which must not happen at a
 * refresh nor at each second of a countdown (the user may have moved the map since the popup opened). */
function setContentInPlace(popup: L.Popup, html: string) {
  const autoPan = popup.options.autoPan
  popup.options.autoPan = false
  popup.setContent(html)
  popup.options.autoPan = autoPan
}

/** The airfield layer in the control, once the theatre has a file: Leaflet would list it twice if added twice. */
function offerAirfields() {
  if (!control || !airfieldFile || airfieldsInControl) return
  control.addOverlay(airfieldsGroup, t('layer.airfields'))
  airfieldsInControl = true
}

/** The airspace layer in the control, once the theatre has a file. */
function offerAirspaces() {
  if (!control || !airspaceFile || airspacesInControl) return
  control.addOverlay(airspacesGroup, t('layer.airspaces'))
  airspacesInControl = true
}

/** Every zone stacked at a point, the smallest first, each with its card. */
function airspacesPopupHtml(at: [number, number]): string {
  const file = shownAirspaceFile()
  if (!file) return ''
  return airspacesAt(file, at)
    .map((airspace) => {
      const [title, ...rest] = airspaceCardLines(airspace, file, t)
      return [`<b>${escapeHtml(title)}</b>`, ...rest.map(escapeHtml)].join('<br>')
    })
    .join('<hr class="campaign-airspace-separator">')
}

/** Draws the airspaces and shows their attribution, or clears both, as the layer is on or off. */
function redrawAirspaces() {
  if (!map) return
  airspacesOn.value = map.hasLayer(airspacesGroup)
  const credits = map.attributionControl
  if (airspacesCredit) credits?.removeAttribution(airspacesCredit)
  airspacesCredit = null
  const file = shownAirspaceFile()
  if (!map.hasLayer(airspacesGroup) || !file) {
    airspacesGroup.clearLayers()
    return
  }
  drawAirspaces(airspacesGroup, file, {
    pane: 'airspacePane',
    // the zones tool listens to the map's clicks: a point placed inside a CTR must reach it
    passThrough: () => !!campaignControl.zoneTool.value,
    onClick: (at) => {
      const html = airspacesPopupHtml(at)
      if (map && html) L.popup().setLatLng(at).setContent(html).openOn(map)
    },
  })
  airspacesCredit = escapeHtml(airspaceAttribution(file))
  credits?.addAttribution(airspacesCredit)
}

/** An airfield's card; on a server's live map, its weather first, as a campaign zone's popup gives it (VMCT
 * FEAT-SITAC-LIVE-WEATHER). */
function airfieldPopupHtml(airfield: Airfield): string {
  const weather = props.sitac.live_only ? props.sitac.airfields_weather?.find((w) => w?.id === airfield.id)?.weather : undefined
  return [
    `<b>${escapeHtml(airfield.name)}</b>`,
    ...(weather ? airfieldWeatherLines(weather, props.unit, t).map(escapeHtml) : []),
    ...airfieldCardLines(airfield, t).map(escapeHtml),
  ].join('<br>')
}

function redrawAirfields() {
  if (!map) return
  if (!map.hasLayer(airfieldsGroup) || !props.sitac.live_only || !airfieldFile) airfieldSidesShown.value = []
  else airfieldSidesShown.value = cutToOwnSide() ? [playerSide(props.sitac)] : ['blue', 'red', 'neutral']
  if (!map.hasLayer(airfieldsGroup)) {
    airfieldsGroup.clearLayers()
    return
  }
  const zonesShown = map.hasLayer(groups.zones)
  const fromAfar = airfieldFile ? shownFromAfar(airfieldFile) : () => false
  drawAirfields(airfieldsGroup, shownAirfieldFile(), { zoom: map.getZoom(), bounds: map.getBounds() }, {
    escape: escapeHtml,
    // a campaign zone's marker already names its airfield
    label: (airfield) => (zonesShown && zoneAirfields.has(airfield.id) ? null : airfield.name),
    onClick: (airfield) => {
      const zone = zoneAirfields.get(airfield.id)
      const marker = zone && zonesShown ? zoneMarkers.get(zone) : undefined
      if (marker) marker.openPopup()
      else if (map) L.popup().setLatLng([airfield.lat, airfield.lon]).setContent(airfieldPopupHtml(airfield)).openOn(map)
    },
    ilsTooltip: (airfield, index) => `${airfield.name} · ${ilsLine(airfield.ils![index], t)}`,
    ...(props.sitac.live_only
      ? { far: (airfield: Airfield) => fromAfar(airfield, fieldSides?.get(airfield.id)), color: (airfield: Airfield) => sideColor(fieldSides?.get(airfield.id)) }
      : {}),
  })
}

// the model of the last draw, for `updatePlaces` between two draws (a layer switched, the map zoomed)
let drawnModel: ReturnType<typeof buildMapModel> | null = null

/** The symbols of the ground the radar's BRAA lines can be attached to: those this map knows, so nothing the view does
 * not carry, each `shown` when it is drawn now. An enemy unit goes by its type alone, for the game master too. */
function updatePlaces() {
  if (!map || !drawnModel || !scope.on.value) return
  const view = map
  const on = (name: string) => view.hasLayer(groups[name])
  const own = playerSide(props.sitac)
  const places: ScopePlace[] = []
  for (const u of drawnModel.units) {
    // without its name in the view, a unit cannot be told from another at the next read
    if (!u.name) continue
    const type = typeLabel(u.type, unitNames, t).name || (u.role ? t(`role.${u.role}`, {}, u.role) : u.kind)
    places.push({
      ref: { kind: 'unit', id: u.name },
      pos: u.pos,
      heading: u.heading,
      speed: u.speed,
      ground: true,
      label: u.side === own && u.group ? `${type} · ${u.group}` : type,
      shown: on('units') && filterVerdict({ kind: 'ground', side: u.side, speed: u.speed }, scope.settings.value.filters) !== 'hide',
    })
  }
  for (const n of campaignControl.notes.value) {
    const kind = t(`note.${n.kind}`)
    const label = n.text ? t('scope.notePlace', { kind, text: n.text }) : kind
    places.push({ ref: { kind: 'note', id: String(n.id) }, pos: [n.lat, n.lon], ground: true, label, shown: on('notes') })
  }
  // a markpoint has no id, and DCS's answer moves it by a hair (`askMarkpoint`): known by its place, rounded to 4 decimals (about ten metres)
  for (const m of props.markpoints)
    places.push({ ref: { kind: 'markpoint', id: `${m.lat.toFixed(4)},${m.lon.toFixed(4)}` }, pos: [m.lat, m.lon], ground: true, label: m.label, shown: true })
  const bullseye = ownBullseye(props.sitac)
  if (bullseye) places.push({ ref: { kind: 'bullseye' }, pos: bullseye, ground: true, label: '', shown: on('bullseye') })
  for (const z of drawnModel.zones)
    places.push({ ref: { kind: 'zone', id: z.name }, pos: [z.lat, z.lon], ground: true, label: z.name, shown: on('zones') })
  const far = view.getZoom() < AIRFIELDS_MIN_ZOOM
  const fromAfar = props.sitac.live_only && airfieldFile ? shownFromAfar(airfieldFile) : () => false
  for (const a of shownAirfieldFile()?.airfields ?? [])
    places.push({
      ref: { kind: 'airfield', id: String(a.id) },
      pos: [a.lat, a.lon],
      ground: true,
      label: a.name,
      shown: view.hasLayer(airfieldsGroup) && (!far || fromAfar(a, fieldSides?.get(a.id))),
    })
  scope.places.value = places
}

function draw() {
  if (!map || !control) return
  followLayerSet()
  const model = buildMapModel(props.sitac)
  drawnModel = model
  // the zones a side concentrates its defence on, by name: only the game master's block carries them
  const prioritySides = new Map<string, string>()
  for (const [side, values] of Object.entries(props.sitac.sides ?? {}))
    if (values?.priority_base) prioritySides.set(values.priority_base, side)
  sleeping.value = model.zones.some((z) => z.awake === false)
  intelShown.value = model.zones.some((z) => z.intel?.level === 'informed' || z.intel?.level === 'detected')
  drawLegend()

  for (const layer of Object.values(paint)) layer.begin()
  zoneMarkers.clear()
  popupContents.clear()
  const previousZoneAirfields = [...zoneAirfields].join()
  zoneAirfields = new Map()

  model.territory.forEach((cell, i) =>
    paint.territory.path(`${i}`, {
      shape: 'polygon',
      at: cell.polygon,
      style: { pane: 'territoryPane', interactive: false, stroke: false, fillColor: cell.color, fillOpacity: 0.12 },
    }),
  )
  model.front.forEach((segment, i) =>
    paint.front.path(`${i}`, {
      shape: 'polyline',
      at: segment,
      style: { pane: 'frontPane', interactive: false, color: '#222', weight: 3, opacity: 0.85 },
    }),
  )
  // a white halo under a dark dashed line: readable on the dark satellite imagery and on the light maps alike
  model.connections.forEach((c, i) => {
    const line = { shape: 'polyline' as const, at: [c.from, c.to] }
    paint.connections.path(`${i}:halo`, { ...line, style: { interactive: false, color: '#ffffff', weight: 5, opacity: 0.85 } })
    paint.connections.path(`${i}:line`, {
      ...line,
      style: { interactive: false, color: '#1f2937', weight: 2, opacity: 0.95, dashArray: '8, 12' },
    })
  })

  // « WP2 - Minakh »: the waypoint of the pilots' flight plan before the name, the name alone without one
  const zoneLabel = (zone: { name: string; waypoint?: number | null }) =>
    zone.waypoint != null ? t('zoneLabel', { n: zone.waypoint, name: zone.name }) : zone.name

  model.zones.forEach((zone) => {
    const color = sideColor(zone.owner)
    const asleep = zone.awake === false
    const pick = () =>
      select(
        zone.name,
        t(`kind.${zone.kind}`, {}, zone.kind ?? ''),
        zone.lat,
        zone.lon,
        zone.mgrs,
        zone.kind === 'airfield' ? { kind: 'airfield', name: zone.name } : null,
        [],
        { kind: 'elevation', meters: zone.elevation },
      )
    paint.zones.path(`${zone.name}:area`, {
      shape: 'circle',
      at: [zone.lat, zone.lon],
      radius: zoneRadius(zone),
      style: {
        color,
        weight: 2,
        fillColor: color,
        fillOpacity: asleep ? 0.12 : 0.3,
        dashArray: asleep ? '6, 6' : undefined,
        // a click on the zone is the zone's, never an empty point of the map as well
        bubblingMouseEvents: false,
      },
      onClick: pick,
    })
    if (zone.capture?.side)
      paint.zones.path(`${zone.name}:capture`, {
        shape: 'circle',
        at: [zone.lat, zone.lon],
        radius: zoneRadius(zone) * 1.3,
        style: { color: sideColor(zone.capture.side), weight: 2, dashArray: '4, 6', fill: false, interactive: false },
      })
    const rows = [`<b>${escapeHtml(zone.name)}</b>`]
    if (zone.kind) rows.push(escapeHtml(t(`kind.${zone.kind}`, {}, zone.kind)))
    if (zone.owner) rows.push(escapeHtml(t(`side.${zone.owner}`, {}, zone.owner)))
    if (zone.waypoint != null) rows.push(escapeHtml(t('waypoint', { n: zone.waypoint })))
    if (typeof zone.elevation === 'number') rows.push(escapeHtml(t('heightLine.elevation', { h: formatHeight(zone.elevation) })))
    if (zone.garrison?.total != null)
      rows.push(escapeHtml(t('garrison', { alive: zone.garrison.alive ?? 0, total: zone.garrison.total })))
    rows.push(...zoneIntelLines(zone, t, unitNames).map(escapeHtml))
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
    // the time left on its campaign timers, after the capture: counted down while the popup is open
    const timersAt = rows.length
    if (asleep) rows.push(escapeHtml(t('asleep')))
    // an airfield's weather, as its ATIS gives it (VMCT writes it in airfield zones only)
    if (zone.weather) rows.push(...airfieldWeatherLines(zone.weather, props.unit, t).map(escapeHtml))
    // the airfield it stands on, as DCS describes it: runways, frequencies, TACAN, ILS (FEAT-SITAC-AIRFIELD-DIAGRAMS)
    const field = zone.kind === 'airfield' && airfieldFile ? airfieldAt(airfieldFile.airfields, [zone.lat, zone.lon]) : null
    if (field) {
      zoneAirfields.set(field.id, zone.name)
      rows.push(...airfieldCardLines(field, t, typeof zone.elevation !== 'number').map(escapeHtml))
    }
    const priorityOf = prioritySides.get(zone.name)
    if (priorityOf) rows.push(escapeHtml(t('priorityBase', { side: t(`side.${priorityOf}`, {}, priorityOf).toLowerCase() })))
    const build = () => [...rows.slice(0, timersAt), ...timerLines(zone).map(escapeHtml), ...rows.slice(timersAt)].join('<br>')
    popupContents.set(zone.name, { timed: hasTimers(zone), build })
    // on hover: asleep, or why it is awake (the reason reaches the game master's view only)
    const marker = paint.zones.marker(`${zone.name}:marker`, {
      pos: [zone.lat, zone.lon],
      icon: icon(KIND_ICONS[zone.kind ?? ''] ?? 'fa-circle', color, zoneLabel(zone), '', asleep, false, !!priorityOf),
      tooltip: escapeHtml(zoneHover(zone)),
      tooltipOptions: { direction: 'top', offset: [0, -12] },
      onClick: pick,
    })
    const html = build()
    const popup = marker.getPopup()
    if (!popup)
      marker
        .bindPopup(html)
        .on('popupopen', (e: L.PopupEvent) => {
          openPopupKey = zone.name
          openPopup = e.popup
        })
        .on('popupclose', () => {
          if (openPopupKey === zone.name) {
            openPopupKey = null
            openPopup = null
          }
        })
    else if (popup.getContent() !== html) setContentInPlace(popup, html)
    zoneMarkers.set(zone.name, marker)
  })

  model.convoys.forEach((c) => {
    const key = `${c.side}|${c.fromName}|${c.toName}|${c.group ?? ''}`
    paint.convoys.path(`${key}:line`, { shape: 'polyline', at: [c.from, c.to], style: { color: sideColor(c.side), weight: 4, opacity: 0.9 } })
    // its axis, when the players' side knows of it (FEAT-CAMPAIGN-SITAC-ENEMY-VISIBILITY): thin and dashed
    if (c.route.length >= 2)
      paint.convoys.path(`${key}:axis`, {
        shape: 'polyline',
        at: c.route,
        style: { color: sideColor(c.side), weight: 2, opacity: 0.8, dashArray: '6, 6', interactive: false },
      })
    // the truck sits at the convoy's progress when the view carries its vehicles (`units`), else two thirds of
    // the way, and its tooltip then says that place is a stand-in
    const lines = [
      t('convoy', { side: t(`side.${c.side}`, {}, c.side), from: c.fromName, to: c.toName, n: c.units }),
      c.ambiguous ? t('convoyPlaceUnknown') : '',
      c.informed && c.side !== playerSide(props.sitac) ? t('convoyInformed') : '',
    ]
    paint.convoys.marker(`${key}:truck`, {
      pos: c.pos,
      icon: icon('fa-truck-moving', sideColor(c.side)),
      tooltip: lines.filter(Boolean).map(escapeHtml).join('<br>'),
    })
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
      const key = `${side.side}|${d.source ?? ''}|${d.zone ?? ''}|${d.how ?? ''}`
      if (d.path.length >= 2)
        paint.supply.path(`${key}:line`, {
          shape: 'polyline',
          at: d.path,
          style: { color, weight: timer ? 2 : 3, opacity: timer ? 0.6 : 0.8, dashArray: timer ? '1, 8' : '10, 6' },
          tooltip,
        })
      // a path's ends are not where the vehicle is: only a single point gets a marker
      else if (d.path.length === 1)
        paint.supply.marker(`${key}:vehicle`, { pos: d.path[0], icon: icon(DELIVERY_ICONS[d.how ?? ''] ?? 'fa-box', color), tooltip })
    }),
  )

  // an enemy is named by its type on the map; its name is in the game master's card alone, opened by a click
  // (VMCT FEAT-SITAC-LIVE-FEEDBACK): a group called « SA-6 nord » tells what no radar sees
  const own = playerSide(props.sitac)
  const onMap = (side: string, name: string) => (side === own ? name : '')
  const inCard = (side: string, name: string | undefined) => (side === own || !props.ownSideOnly ? (name ?? '') : '')

  hasAged.value = model.losses.length > 0 || model.impacts.length > 0
  const frozen = props.frozenAt != null
  const nowSeconds = (props.frozenAt ?? Date.now()) / 1000
  const sinceSave = frozen || props.savedAt == null ? 0 : (Date.now() - props.savedAt) / 1000
  nextTooOld = Infinity
  // whether the timeline's slider keeps a loss or an impact of this age, noting when the next one grows too old for it
  const inWindow = (item: { time?: number }, age: number | null) => {
    if (frozen) return true
    const window = lossWindow.value
    if (!withinLossWindow(age, window)) return false
    // an age in mission time stands still until the next save when nobody says how old this one is
    if (window !== 'always' && age != null && (item.time != null || props.savedAt != null))
      nextTooOld = Math.min(nextTooOld, Date.now() + (window * 60 - age) * 1000)
    return true
  }
  model.losses.forEach((u) => {
    const age = lossAgeOf(u, model.updated, sinceSave, nowSeconds)
    if (!inWindow(u, age)) return
    const family = u.role ? t(`role.${u.role}`, {}, u.role) : ''
    const named = typeLabel(u.type, unitNames, t)
    const label = [named.name, inCard(u.side, u.group)].filter(Boolean).join(' · ')
    const by = u.by === 'ai' ? t('lossByAi') : u.by ? t('lossBy', { by: u.by }) : ''
    paint.losses.marker(`${u.side}|${u.type}|${u.group}|${u.pos}`, {
      pos: u.pos,
      icon: lossIcon(lossGlyph(u.role, u.kind), ''),
      options: { pane: 'campaignLossesPane' },
      tooltip: [typeHtml(named, onMap(u.side, u.group)) || escapeHtml(u.kind), escapeHtml(t('lossDestroyed'))].filter(Boolean).join(' — '),
      onClick: () =>
        select(
          label || u.kind,
          [
            t(`side.${u.side}`, {}, u.side),
            family,
            t('lossDestroyed'),
            agoText(age),
            by,
            u.zone ? t('unitIn', { zone: u.zone }) : '',
          ]
            .filter(Boolean)
            .join(' · '),
          u.pos[0],
          u.pos[1],
          u.mgrs,
          null,
          [],
          { kind: 'elevation', meters: u.elevation },
          named.note,
        ),
    })
  })

  model.impacts.forEach((i) => {
    const what = i.name || i.type || t(`weapon.${i.category}`, {}, i.category)
    const age = lossAgeOf(i, model.updated, sinceSave, nowSeconds)
    if (!inWindow(i, age)) return
    const shooter = i.shooter ? t('weaponShooter', { by: shooterOf(i.shooter, i.shooterType) }) : ''
    const target = typeText(i.target?.type, unitNames)
    const hit = target ? t('impactHit', { target: i.target?.player ? `${target} (${i.target.player})` : target }) : ''
    const kind = i.count > 1 ? t('weaponSalvo', { n: i.count }) : t(`weapon.${i.category}`, {}, i.category)
    paint.impacts.marker(`${i.side}|${i.type}|${i.time ?? i.at ?? ''}|${i.pos}`, {
      pos: i.pos,
      icon: impactIcon(i.category, sideColor(i.side)),
      options: { pane: 'campaignImpactsPane' },
      tooltip: [what, hit].filter(Boolean).map(escapeHtml).join(' — '),
      onClick: () =>
        select(
          what,
          [t(`side.${i.side}`, {}, i.side), kind === what ? '' : kind, shooter, hit, agoText(age)].filter(Boolean).join(' · '),
          i.pos[0],
          i.pos[1],
          i.mgrs,
          null,
          [],
          { kind: 'elevation', meters: i.elevation },
        ),
    })
  })

  // the radar's filters (FEAT-CAMPAIGN-SITAC-CONTROLLER) fade or hide the ground units too, while it is on
  const scopeOn = scope.on.value
  model.units.forEach((u) => {
    const verdict = scopeOn ? filterVerdict({ kind: 'ground', side: u.side, speed: u.speed }, scope.settings.value.filters) : 'show'
    if (verdict === 'hide') return
    // a target lost from sight fades with the time it has left (VEAF/website-2026#362)
    const opacity = (verdict === 'fade' ? scope.settings.value.filters.opacity : 1) * (u.lost?.opacity ?? 1)
    const lost = u.lost ? t('unitLost', { ago: agoText(u.lost.age) }) : ''
    const color = sideColor(u.side)
    // its name when the view carries it; else its group and type, told apart by their rank
    const key = u.name ? `name:${u.name}` : `${u.side}|${u.groupKey || u.group}|${u.type}`
    if (u.route.length >= 2)
      paint.units.path(`${key}:route`, {
        shape: 'polyline',
        at: u.route,
        style: { color, weight: 3, opacity: 0.7 * opacity, dashArray: '4, 8', interactive: false },
      })
    const named = typeLabel(u.type, unitNames, t)
    const label = [named.name, inCard(u.side, u.group)].filter(Boolean).join(' · ')
    const glyph = unitGlyph(u.role, u.kind)
    const family = u.role ? t(`role.${u.role}`, {}, u.role) : ''
    // its name, ground speed and heading (FEAT-CAMPAIGN-SITAC-CONTROLLER), each when the view carries it
    const lines = [
      lost,
      inCard(u.side, u.name),
      u.speed != null ? t('unitSpeed', { v: formatSpeed(u.speed, props.unit) }) : '',
      u.heading != null ? t('unitHeading', { h: `${formatHeading(u.heading)}°` }) : '',
    ].filter(Boolean)
    paint.units.marker(key, {
      pos: u.pos,
      icon: icon(glyph.svg ?? glyph.fa ?? 'fa-crosshairs', color),
      opacity,
      tooltip:
        [escapeHtml(family), typeHtml(named, onMap(u.side, u.group)) || escapeHtml(u.kind)].filter(Boolean).join(' — ') +
        (lost && `<br>${escapeHtml(lost)}`),
      onClick: () =>
        select(
          label || u.kind,
          [t(`side.${u.side}`, {}, u.side), family, u.zone ? t('unitIn', { zone: u.zone }) : '', u.detected === false ? t('unitDetected') : '']
            .filter(Boolean)
            .join(' · '),
          u.pos[0],
          u.pos[1],
          u.mgrs,
          null,
          lines,
          { kind: 'elevation', meters: u.elevation },
          named.note,
        ),
    })
  })

  // threat circles (FEAT-CAMPAIGN-SITAC-CONTROLLER): one per air defence site, at its widest reach, in its side's
  // colour; only the units the view carries, so an enemy site the players' side has not found draws none
  // the radar's filters drop or fade a circle as they do its units
  const circleOpacity = (side: string) => {
    const v = scopeOn ? filterVerdict({ kind: 'ground', side }, scope.settings.value.filters) : 'show'
    return v === 'hide' ? 0 : v === 'fade' ? scope.settings.value.filters.opacity : 1
  }
  threatCircles(
    model.units.map((u) => ({ side: u.side, group: u.groupKey || u.zone || u.type, pos: u.pos, threat: u.threat, opacity: u.lost?.opacity })),
  )
    .filter((c) => circleOpacity(c.side) > 0)
    .forEach((c) =>
      paint.threats.path(`${c.side}|${c.group}`, {
        shape: 'circle',
        at: c.pos,
        radius: c.radius,
        style: {
          color: sideColor(c.side),
          weight: 1,
          fillOpacity: 0.12 * circleOpacity(c.side) * c.opacity,
          opacity: 0.6 * circleOpacity(c.side) * c.opacity,
          interactive: false,
        },
      }),
    )

  // enemy AI aircraft: a plane pointed along its heading, in the side's colour; what it says on hover is what a
  // controller reads (type, group, altitude, speed, heading), and « Non détecté » when no radar of ours sees it
  // with the radar on, the scope draws the aircraft and the players (`CampaignScopeLayer`)
  flying = []
  if (!scopeOn) model.aircraft.forEach((a) => {
    const color = sideColor(a.side)
    const label = [a.type, onMap(a.side, a.group)].filter(Boolean).join(' · ')
    const card = [a.type, inCard(a.side, a.group)].filter(Boolean).join(' · ')
    const family = a.role ? t(`role.${a.role}`, {}, a.role) : ''
    const ft = a.altitude == null ? '' : t('aircraftAltitude', { ft: Math.round((a.altitude * 3.28084) / 100) * 100 })
    const kt = a.speed == null ? '' : t('aircraftSpeed', { kt: Math.round(a.speed * 1.943844) })
    const deg = a.heading == null ? '' : t('aircraftHeading', { deg: Math.round(a.heading) })
    const flight = [ft, kt, deg].filter(Boolean).join(' · ')
    const marker = paint.aircraft.marker(`${a.side}|${a.group}|${a.type}`, {
      pos: a.pos,
      icon: aircraftIcon(color, a.heading, a.type),
      tooltip: [`<b>${escapeHtml(label || family)}</b>`, escapeHtml(family), escapeHtml(flight), a.detected === false ? escapeHtml(t('unitDetected')) : '']
        .filter(Boolean)
        .join('<br>'),
      onClick: () =>
        select(
          card || family,
          [t(`side.${a.side}`, {}, a.side), family, flight, a.detected === false ? t('unitDetected') : '']
            .filter(Boolean)
            .join(' · '),
          a.pos[0],
          a.pos[1],
          a.mgrs,
          null,
          [],
          { kind: 'altitude', meters: a.altitude },
        ),
    })
    flying.push({ marker, pos: a.pos, heading: a.heading })
  })

  // the weapons in flight (live only), each with a short trail of its last positions
  weaponTrails = followTrails(weaponTrails, props.sitac?.weapons ?? [])
  const pilots = new Set(model.players.map((p) => p.name))
  model.weapons.forEach((w) => {
    const color = sideColor(w.side)
    const trail = weaponTrails.get(w.id) ?? []
    if (trail.length >= 2)
      paint.weapons.path(`${w.id}:trail`, {
        shape: 'polyline',
        at: trail,
        style: { color, weight: 2, opacity: 0.7, interactive: false, className: 'campaign-weapon-trail' },
      })
    const what = w.name || w.type || t(`weapon.${w.category}`, {}, w.category)
    const kind = w.count > 1 ? t('weaponSalvo', { n: w.count }) : t(`weapon.${w.category}`, {}, w.category)
    const shooter = w.shooter ? t('weaponShooter', { by: shooterOf(w.shooter, w.shooterType) }) : ''
    // on hover, an enemy's shooter by his type, unless he is a pilot
    const named = !w.shooter || w.side === own || pilots.has(w.shooter) || !w.shooterType
    const hover = named ? shooter : t('weaponShooter', { by: typeText(w.shooterType, unitNames) || w.shooterType! })
    const ft = w.altitude == null ? '' : t('aircraftAltitude', { ft: Math.round((w.altitude * 3.28084) / 100) * 100 })
    const kt = w.speed == null ? '' : t('aircraftSpeed', { kt: Math.round(w.speed * 1.943844) })
    paint.weapons.marker(`${w.id}`, {
      pos: w.pos,
      icon: weaponIcon(w.category, color, w.heading, w.count),
      tooltip: [`<b>${escapeHtml(what)}</b>`, escapeHtml(hover)].filter(Boolean).join('<br>'),
      onClick: () =>
        select(
          what,
          [t(`side.${w.side}`, {}, w.side), kind, shooter, [ft, kt].filter(Boolean).join(' · ')].filter(Boolean).join(' · '),
          w.pos[0],
          w.pos[1],
          null,
          null,
          [],
          { kind: 'altitude', meters: w.altitude },
        ),
    })
  })

  model.support.forEach((s) => {
    if (s.route.length >= 2)
      paint.support.path(`${s.name}:route`, {
        shape: 'polyline',
        at: s.route,
        style: { color: s.color, weight: 2, opacity: 0.6, dashArray: '2, 8', interactive: false },
      })
    if (s.orbit.length >= 2)
      paint.support.path(`${s.name}:orbit`, {
        shape: 'polyline',
        at: s.orbit,
        style: { color: s.color, weight: 4, opacity: 0.85, interactive: false },
      })
    else if (s.orbit.length === 1)
      // a Circle orbit: its radius is not in the block, so a fixed 5 nm ring marks the pattern
      paint.support.path(`${s.name}:orbit`, {
        shape: 'circle',
        at: s.orbit[0],
        radius: 9260,
        style: { color: s.color, weight: 3, opacity: 0.85, fill: false, interactive: false },
      })
    if (!s.pos) return
    const radio = [s.frequency != null ? `${s.frequency.toFixed(2)} MHz` : '', s.tacan ? `TACAN ${s.tacan}` : '']
      .filter(Boolean)
      .join(' · ')
    const pos = s.pos
    paint.support.marker(s.name, {
      pos,
      icon: icon(s.kind === 'awacs' ? 'fa-satellite-dish' : 'fa-gas-pump', s.color, s.name),
      tooltip: [`<b>${escapeHtml(s.name)}</b> — ${escapeHtml(t(`support.${s.kind}`, {}, t('support.tanker')))}`, radio, feet(s.altitude)]
        .filter(Boolean)
        .map((line, i) => (i === 0 ? line : escapeHtml(line)))
        .join('<br>'),
      onClick: () =>
        select(
          s.name,
          [t(`support.${s.kind}`, {}, t('support.tanker')), radio].filter(Boolean).join(' · '),
          pos[0],
          pos[1],
          undefined,
          s.frequency != null ? { kind: 'support', name: s.name, frequency: s.frequency } : null,
          [],
          { kind: 'altitude', meters: s.altitude },
        ),
    })
  })

  playerMarkers.clear()
  const cards = campaignControl.cards.value
  if (!scopeOn) model.players.forEach((p) => {
    // the callsign of the pilot's contact card in place of his name, his name smaller and in the tooltip
    const callsign = callsignOf(cards, p.name, p.spawnedAt)
    const marker = paint.players.marker(p.name, {
      pos: p.pos,
      icon: icon('fa-plane', p.color, callsign ?? p.name, callsign ? p.name : p.unit, false, true),
      tooltip: [callsign ? `<b>${escapeHtml(callsign)}</b>` : '', escapeHtml(p.name), escapeHtml(p.unit), escapeHtml(feet(p.altitude))]
        .filter(Boolean)
        .join('<br>'),
      onClick: () =>
        select(
          p.name,
          [p.unit, inCard(p.side ?? '', p.unitName ?? undefined)].filter(Boolean).join(' · '),
          p.pos[0],
          p.pos[1],
          undefined,
          { kind: 'aircraft', player: p.name, unitName: p.unitName, side: p.side },
          [],
          { kind: 'altitude', meters: p.altitude },
        ),
    })
    playerMarkers.set(p.name, marker)
    flying.push({ marker, pos: p.pos })
  })
  placeFlying()

  // an ejected pilot on the ground: the terrain under him, when the block carries it (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION);
  // he keeps his pilot's callsign
  model.ejected.forEach((p) => {
    const callsign = callsignOf(cards, p.name, undefined)
    paint.ejected.marker(p.name, {
      pos: p.pos,
      icon: icon('fa-parachute-box', '#f59e0b', callsign ?? p.name),
      tooltip: [
        callsign ? `<b>${escapeHtml(callsign)}</b>` : '',
        escapeHtml(p.name),
        escapeHtml(t('ejected', { alt: Math.round(p.altitude ?? 0) })),
        typeof p.elevation === 'number' ? escapeHtml(t('heightLine.elevation', { h: formatHeight(p.elevation) })) : '',
      ]
        .filter(Boolean)
        .join('<br>'),
      onClick: () =>
        select(p.name, t('ejectedPilot'), p.pos[0], p.pos[1], undefined, null, [], { kind: 'elevation', meters: p.elevation }),
    })
  })

  // the controllers' zones: a circle or a polygon and its name; a click selects it for the zones tool
  for (const z of campaignControl.zones.value) {
    const geometry = z.geometry as { center?: LatLon; radius_m?: number; points?: LatLon[] }
    const shape =
      z.shape === 'circle' && geometry.center && geometry.radius_m
        ? { shape: 'circle' as const, at: geometry.center, radius: geometry.radius_m }
        : geometry.points && geometry.points.length >= 3
          ? { shape: 'polygon' as const, at: geometry.points }
          : null
    if (!shape) continue
    paint.controlZones.path(`${z.id}`, {
      ...shape,
      style: { color: '#a855f7', weight: 2, dashArray: '8, 4', fillOpacity: 0.06 },
      tooltip: escapeHtml(z.name),
      tooltipOptions: { permanent: true, direction: 'center', className: 'campaign-control-zone-label' },
      onClick: (e) => {
        if (!campaignControl.binding.value?.controller || campaignControl.zoneTool.value) return
        L.DomEvent.stopPropagation(e)
        campaignControl.selectedZone.value = z.id
      },
    })
  }

  // the tactical notes of a server's map, at their point: the kind's icon and the text
  for (const n of campaignControl.notes.value)
    paint.notes.marker(`${n.id}`, {
      pos: [n.lat, n.lon],
      icon: {
        className: 'campaign-mission campaign-note',
        html: `<i class="fa-solid ${safeFa(MISSION_ICONS[n.kind], 'fa-scroll')}" data-note="${escapeHtml(n.id)}"></i><span>${escapeHtml(n.text)}</span>`,
        iconSize: [0, 0],
        iconAnchor: [10, 10],
      },
      options: { bubblingMouseEvents: false },
      tooltip: [t(`note.${n.kind}`), n.text, t('note.by', { name: n.author_nickname })].map(escapeHtml).join('<br>'),
      onClick: () => emit('noteClick', n.id),
    })

  // missions on their zone: the kind's icon and the reward, offset so the zone's own marker stays readable
  // a game master's task tells its order, who posted it and, for a defence, its time left (FEAT-CAMPAIGN-SITAC-GAME-MASTER)
  const missionClock = missionNow(props.sitac.updated, props.clock, Date.now())
  missionsOnMap(props.sitac, model).forEach((m) => {
    if (!m.pos) return
    const id = m.id
    const closing = id != null && props.closingMissions.includes(id)
    const reward = m.reward ? `<span>${escapeHtml(t('reward', { n: m.reward }))}</span>` : ''
    paint.missions.marker(`${id ?? m.title}`, {
      pos: m.pos,
      icon: {
        className: closing ? 'campaign-mission campaign-mission-closing' : 'campaign-mission',
        html: `<i class="fa-solid ${safeFa(MISSION_ICONS[m.kind ?? ''], 'fa-crosshairs')}" data-mission="${escapeHtml(id)}"></i>${reward}`,
        iconSize: [0, 0],
        iconAnchor: [-14, 30],
      },
      tooltip: [
        m.title,
        m.kind ? t(`mission.${m.kind}`, {}, m.kind) : '',
        m.text && m.text !== m.title ? m.text : '',
        m.ends != null && missionClock != null ? t('missionEnds', { time: timeLeftText(m.ends - missionClock) }) : '',
        missionAuthor(m.by, t),
        closing ? t('task.closing') : '',
      ]
        .filter(Boolean)
        .map(escapeHtml)
        .join('<br>'),
      onClick: id != null && props.closableMissions.includes(id) ? () => emit('missionClick', id) : undefined,
    })
  })

  model.bullseyes.forEach((b) =>
    paint.bullseye.marker(b.side, {
      pos: b.pos,
      icon: icon('fa-bullseye', sideColor(b.side)),
      tooltip: escapeHtml(t('bullseyeOf', { side: t(`side.${b.side}`, {}, b.side) })),
    }),
  )

  for (const layer of Object.values(paint)) if (layer.end()) unsettled = true
  applySpeaking()

  // only the layers that carry something show in the control
  for (const name of LAYERS) {
    const group = groups[name]
    const has = paint[name].size > 0
    if (has && !inControl.has(name)) {
      control.addOverlay(group, t(`layer.${name}`))
      inControl.add(name)
    } else if (!has && inControl.has(name)) {
      control.removeLayer(group)
      inControl.delete(name)
    }
    if (!has && map.hasLayer(group)) map.removeLayer(group)
    if (has && !hidden.has(name)) switchByDefault(() => setShown(group, true))
  }

  drawTools()
  // above the airfields, which were drawn on a zoom or a move, and under the user's own drawings
  if (unsettled)
    settleOrder([...airfieldsGroup.getLayers(), ...DRAW_ORDER.flatMap((name) => paint[name].layers()), ...tools.layers()])
  unsettled = false
  // the airfields the players' side holds: a capture, the airfield file arriving or a change of view cuts the two
  // layers again (FEAT-SITAC-ATC-OWN-SIDE)
  fieldSides = airfieldSides(props.sitac.airfields)
  if (fieldSides) heldAirfields = new Set([...fieldSides].filter(([, side]) => side === own).map(([id]) => id))
  else heldAirfields = airfieldFile ? heldAirfieldIds(airfieldFile.airfields, model.zones, own) : new Set()
  // the fields' colours follow their sides too
  const sides = fieldSides ? [...fieldSides].sort(([a], [b]) => a - b).join(';') : ''
  const nextOwnSideKey = `${cutToOwnSide() ? own + [...heldAirfields].sort((a, b) => a - b).join() : 'all'}|${sides}`
  const ownSideChanged = nextOwnSideKey !== ownSideKey
  ownSideKey = nextOwnSideKey
  if (ownSideChanged) redrawAirspaces()
  // which zone names which airfield changed (a zone appeared, or the file arrived): the labels follow
  if (ownSideChanged || [...zoneAirfields].join() !== previousZoneAirfields) redrawAirfields()
  updatePlaces()

  if (!fitted && model.zones.length) {
    map.fitBounds(L.latLngBounds(model.zones.map((z) => [z.lat, z.lon] as [number, number])).pad(0.15))
    fitted = true
  }
}

/** A markpoint's height line: DCS's terrain elevation, « altitude indisponible » when DCS could not answer, nothing
 * while it is asked (or on a markpoint kept from before the elevation). */
function markpointHeight(m: Markpoint): string {
  if (m.source === 'dcs' && typeof m.elevation === 'number') return t('heightLine.elevation', { h: formatHeight(m.elevation) })
  return m.source === 'site' ? t('heightUnavailable') : ''
}

// The user's own drawings (ruler, markpoints): a layer of their own, outside the layer control
const tools = new KeyedLayer()

function drawTools() {
  tools.begin()
  props.markpoints.forEach((m, index) =>
    tools.marker(`markpoint:${index}`, {
      pos: [m.lat, m.lon],
      icon: icon('fa-location-pin', '#a855f7', m.label),
      tooltip: [formatCoordinates(m.lat, m.lon, props.coordFormat), markpointHeight(m)].filter(Boolean).map(escapeHtml).join('<br>'),
      onClick: () => emit('markpointClick', index),
    }),
  )
  const points = props.rulerPoints
  if (points.length >= 2) {
    const line = { shape: 'polyline' as const, at: points }
    tools.path('ruler:halo', { ...line, style: { color: '#ffffff', weight: 6, opacity: 0.8, interactive: false } })
    tools.path('ruler:line', { ...line, style: { color: '#f59e0b', weight: 3, dashArray: '10, 6', interactive: false } })
  }
  points.forEach((p, i) => {
    tools.path(`ruler:${i}`, {
      shape: 'circleMarker',
      at: p,
      radius: 5,
      style: { color: '#ffffff', weight: 2, fillColor: '#f59e0b', fillOpacity: 1, interactive: false },
    })
    if (i === 0) return
    // the leg's length, in the unit chosen first, at its middle
    const mid: LatLon = [(points[i - 1][0] + p[0]) / 2, (points[i - 1][1] + p[1]) / 2]
    const length = formatDistance(distanceMeters(points[i - 1], p), props.unit).split(' · ')[0]
    tools.marker(`ruler:${i}:length`, {
      pos: mid,
      icon: { className: 'campaign-ruler-label', html: `<span>${escapeHtml(length)}</span>`, iconSize: [0, 0] },
      options: { interactive: false },
    })
  })
  if (tools.end()) settleOrder(tools.layers())
}

watch(() => [props.rulerPoints, props.markpoints, props.coordFormat, props.unit], drawTools, { deep: true })
watch(() => props.markpoints, updatePlaces, { deep: true })

// The zoom decides how much a marker says (`labelLevel`): a class on the map, read by the label styles
const level = ref<'icon' | 'name' | 'detail'>('name')

// layers the user switched off stay off across refreshes and reloads (browser `localStorage`, every campaign)
const hidden = new Set<string>()
// the set `hidden` was read for: the controller's, or the one the other profiles share
let hiddenOf = props.controllerLayers
function readHidden() {
  hiddenOf = props.controllerLayers
  hidden.clear()
  for (const name of readLayerPrefs(props.controllerLayers).hidden) if (LAYERS.includes(name)) hidden.add(name)
}
readHidden()
/** Keeps what the user switched on or off; a layer the map switches by itself (`byDefault`, `closing`) is no choice. */
function keepLayers(patch: LayerPrefs) {
  if (!closing && !byDefault) writeLayerPrefs(props.controllerLayers, patch)
}
/** Runs *change*, which switches layers by the map's own doing. */
function switchByDefault(change: () => void) {
  byDefault = true
  change()
  byDefault = false
}
const setShown = (layer: L.Layer, shown: boolean) => {
  if (!map || map.hasLayer(layer) === shown) return
  if (shown) map.addLayer(layer)
  else map.removeLayer(layer)
}
/** Another profile, another set of layers: called as the map is drawn, so no layer is switched on or kept for the profile
 * left. */
function followLayerSet() {
  if (hiddenOf === props.controllerLayers) return
  readHidden()
  switchByDefault(() => {
    for (const name of LAYERS) if (inControl.has(name)) setShown(groups[name], !hidden.has(name))
  })
  showAirfields()
  showAirspaces()
}
/** The airfields, as the user left them, else on on a server's map and under Contrôleur. */
function showAirfields() {
  const { airfields } = readLayerPrefs(props.controllerLayers)
  if (airfieldFile) switchByDefault(() => setShown(airfieldsGroup, airfields ?? props.sitac.live_only === true))
}
/** The airspaces, as the user left them, else off. */
function showAirspaces() {
  const { airspaces } = readLayerPrefs(props.controllerLayers)
  if (airspaceFile) switchByDefault(() => setShown(airspacesGroup, airspaces === true))
}

// the losses timeline (FEAT-CAMPAIGN-SITAC-LOSSES, PRD decision 4): a slider from « aucune » to « toujours » (every
// loss the save still carries, the default), its position kept with the other map preferences; the impacts follow it too
const lossWindowIndex = ref(Math.max(0, (LOSS_WINDOWS as readonly LossWindow[]).indexOf(readPrefs().lossesSince ?? 'always')))
const lossWindow = computed<LossWindow>(() => LOSS_WINDOWS[lossWindowIndex.value] ?? 'always')
// the view carries a loss or an impact: the slider shows, even when its window keeps none of them
const hasAged = ref(false)
// when the next loss or impact drawn grows too old for the window (ms since the epoch): the map is then drawn again
let nextTooOld = Infinity
function lossWindowText(window: LossWindow): string {
  if (window === 'always') return t('lossesAlways')
  if (window === 0) return t('lossesNone')
  return window < 60 ? `${window} min` : `${window / 60} h`
}
watch(lossWindowIndex, () => {
  writePrefs({ lossesSince: lossWindow.value })
  draw()
})
// set while the map closes: Leaflet then removes every layer, which is not the user switching them off
let closing = false
// the map itself is switching layers: the airfields at their default, another profile's set of layers
let byDefault = false
// the workspace changes size (page width / whole page) without a window resize: Leaflet must measure again, or
// it leaves the new area without tiles
let resizeObserver: ResizeObserver | null = null
// how often a pan asks for the tiles it uncovers (Leaflet: 200 ms)
const TILE_UPDATE_MS = 50

onMounted(() => {
  if (!container.value) return
  // the tiles show without their fade (`.leaflet-tile-loaded` in the style below)
  map = L.map(container.value, { center: [35, 38], zoom: 7 })
  leaflet.value = map
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => map?.invalidateSize())
    resizeObserver.observe(container.value)
  }
  // A tile that fails shows the one above it, enlarged (`utils/fallbackTiles.ts`): Olympus' server may not answer.
  // OpenStreetMap and OpenTopoMap go through the site's tile cache (deploy/nginx-tiles.conf); Esri stays direct, its
  // terms grant no caching or proxying of its tiles (utils/esriImagery.ts)
  const siteInfo = knownSiteInfo()
  const imageryUrl = esriImageryUrl(siteInfo?.esri_api_key)
  const imagery = fallbackTileLayer(imageryUrl, {
    maxZoom: 18,
    updateInterval: TILE_UPDATE_MS,
    attribution: ESRI_IMAGERY_ATTRIBUTION,
  })
  // the server's Esri key, when GET /api (asked by the header at page load) has not answered yet
  if (!siteInfo) {
    void getSiteInfo().then((info) => {
      const url = esriImageryUrl(info.esri_api_key)
      if (map && url !== imageryUrl) imagery.setUrl(url)
    })
  }
  const streets = fallbackTileLayer('/tiles/osm/{z}/{x}/{y}.png', {
    maxZoom: 19,
    updateInterval: TILE_UPDATE_MS,
    attribution: '&copy; OpenStreetMap',
  })
  const topo = fallbackTileLayer('/tiles/otm/{z}/{x}/{y}.png', {
    maxZoom: 18,
    maxNativeZoom: 17,
    updateInterval: TILE_UPDATE_MS,
    attribution: '&copy; OpenStreetMap, SRTM | &copy; OpenTopoMap (CC-BY-SA)',
  })
  // base maps by stable key (what is remembered), shown under their label
  const baseLayers: Record<string, L.TileLayer> = { imagery, streets, topo }
  // the Olympus tiles of this campaign's theatre, when we know some
  const olympus = olympusBasemap(props.sitac.theatre)
  if (olympus) {
    baseLayers.olympus = fallbackTileLayer(olympus.url, {
      maxZoom: 18,
      minNativeZoom: olympus.minNativeZoom,
      maxNativeZoom: olympus.maxNativeZoom,
      // no request for the tiles around the set: they do not exist (404)
      bounds: olympus.bounds,
      updateInterval: TILE_UPDATE_MS,
      attribution: olympus.attribution,
    })
  }
  // the remembered base map, unless it does not exist here (Olympus of another theatre, a removed one)
  const remembered = readPrefs().base
  const shown = remembered && baseLayers[remembered] ? remembered : 'imagery'
  baseLayers[shown].addTo(map)
  // The tiles around the view and one zoom away, preloaded for the base maps whose terms allow it (read 2026-12-15):
  // - Olympus: no published terms. OpenTopoMap: free to use as long as its server is not overloaded, « sofern unser
  //   Server z.B. durch Massendownloads nicht zu stark beansprucht wird » (opentopomap.org/about). A preload only reads
  //   the site's own cache, so neither of them gets a single request more.
  // - OpenStreetMap: no. Its tile policy forbids « any pre-emptive fetching of tiles other than those a user is
  //   actively viewing » (operations.osmfoundation.org/policies/tiles, section 4).
  // - Esri: no. Its Master Agreement (E204, 3.2.c) says a customer « may not otherwise scrape, download, or store
  //   Data », with no exception for a preload, and the site holds no cache of its tiles.
  const preloadSources: Record<string, PreloadSource | null> = {
    topo: { url: '/tiles/otm/{z}/{x}/{y}.png', minNativeZoom: 0, maxNativeZoom: 17 },
    olympus,
  }
  const preloader = new TilePreloader(map)
  preloader.setLayer(baseLayers[shown], preloadSources[shown] ?? null)
  // the control names its layers in the page language: rebuilt (empty) when it changes, `draw` refills it
  buildControl = () => {
    if (!map) return
    control?.remove()
    inControl.clear()
    const bases = Object.fromEntries(Object.entries(baseLayers).map(([key, layer]) => [t(`layer.${key}`), layer]))
    // the overlays in the order of LAYERS, whichever came last (the base maps keep theirs: all equal here)
    const rank = (layer: L.Layer) =>
      layer === airfieldsGroup
        ? LAYERS.length
        : layer === airspacesGroup
          ? LAYERS.length + 1
          : LAYERS.findIndex((name) => groups[name] === layer)
    control = new QuietLayers(bases, {}, { sortLayers: true, sortFunction: (a, b) => rank(a) - rank(b) }).addTo(map)
    legend = null
    drawLegend()
    airfieldsInControl = false
    offerAirfields()
    airspacesInControl = false
    offerAirspaces()
  }
  buildControl()

  map.createPane('territoryPane').style.zIndex = '350'
  // the airspaces, above the territory and under every other shape and marker
  map.createPane('airspacePane').style.zIndex = '360'
  map.createPane('frontPane').style.zIndex = '450'
  // the wrecks, under the markers' pane (600): a living unit is always drawn above a wreck
  map.createPane('campaignLossesPane').style.zIndex = '590'
  // the impacts, above the wrecks and under the living units
  map.createPane('campaignImpactsPane').style.zIndex = '595'
  paint = Object.fromEntries(LAYERS.map((name) => [name, new KeyedLayer(() => opacityOf(name))]))
  groups = Object.fromEntries(LAYERS.map((name) => [name, paint[name].group]))
  map.on('overlayremove', (e: L.LayersControlEvent) => {
    if (e.layer === airfieldsGroup) {
      redrawAirfields()
      keepLayers({ airfields: false })
      return
    }
    if (e.layer === airspacesGroup) {
      keepLayers({ airspaces: false })
      redrawAirspaces()
      return
    }
    // The airfields' labels and clicks depend on whether the zones are shown.
    if (e.layer === groups.zones) redrawAirfields()
    const name = LAYERS.find((n) => groups[n] === e.layer)
    if (!name || closing || byDefault) return
    hidden.add(name)
    keepLayers({ hidden: [...hidden] })
  })
  map.on('overlayadd', (e: L.LayersControlEvent) => {
    if (e.layer === airfieldsGroup) {
      keepLayers({ airfields: true })
      redrawAirfields()
      return
    }
    if (e.layer === airspacesGroup) {
      keepLayers({ airspaces: true })
      redrawAirspaces()
      return
    }
    // The airfields' labels and clicks depend on whether the zones are shown.
    if (e.layer === groups.zones) redrawAirfields()
    // the pilots' icons are new on the page: the one who talks is lit again
    if (e.layer === groups.players) applySpeaking()
    const name = LAYERS.find((n) => groups[n] === e.layer)
    if (!name || closing || byDefault) return
    hidden.delete(name)
    keepLayers({ hidden: [...hidden] })
  })
  map.on('layeradd', (e: L.LayerEvent) => {
    const key = ownerKey(e.layer)
    if (!key) return
    unsettled = true
    setLayerOpacity(e.layer, opacityOf(key))
  })
  map.on('baselayerchange', (e: L.LayersControlEvent) => {
    const key = Object.keys(baseLayers).find((k) => baseLayers[k] === e.layer)
    if (key && !closing) {
      writePrefs({ base: key })
      preloader.setLayer(baseLayers[key], preloadSources[key] ?? null)
    }
  })
  map.on('mousemove', (e: L.LeafletMouseEvent) => emit('cursor', [e.latlng.lat, e.latlng.lng]))
  map.on('mouseout', () => emit('cursor', null))
  map.on('click', (e: L.LeafletMouseEvent) => {
    // with no tool on, the workspace only closes the menu of a point
    emit('mapClick', [e.latlng.lat, e.latlng.lng])
  })
  map.on('contextmenu', (e: L.LeafletMouseEvent) => {
    if (props.tool) return
    e.originalEvent?.preventDefault()
    emit('mapMenu', [e.latlng.lat, e.latlng.lng], { x: e.containerPoint.x, y: e.containerPoint.y })
  })
  tools.group.addTo(map)
  level.value = labelLevel(map.getZoom())
  map.on('zoomend', () => {
    if (map) level.value = labelLevel(map.getZoom())
  })
  map.on('moveend', redrawAirfields)
  // what a BRAA line can take follows the layers switched on and the zoom
  map.on('moveend overlayadd overlayremove', updatePlaces)
  draw()
  loadAirfields(props.sitac.theatre).then((file) => {
    if (!map || !file) return
    airfieldFile = file
    offerAirfields()
    showAirfields()
    draw()
    // a block with no zone (a server's live map, VMCT FEAT-SITAC-LIVE-ANY-MISSION) is framed on its theatre's airfields
    if (!fitted && file.airfields.length) {
      map.fitBounds(L.latLngBounds(file.airfields.map((a) => [a.lat, a.lon] as [number, number])).pad(0.05))
      fitted = true
    }
  })
  loadUnitNames().then((file) => {
    if (!map || !file) return
    unitNames = file
    draw()
  })
  loadAirspaces(props.sitac.theatre).then((file) => {
    if (!map || !file) return
    airspaceFile = file
    offerAirspaces()
    showAirspaces()
  })
  timerTick = setInterval(() => {
    if (Date.now() > nextTooOld) draw()
    tickOpenPopup()
  }, TIMER_TICK_MS)
})
// after the map is made: it listens to it
useReplayGlide(() => map, placeFlying)

watch(() => [props.sitac, props.controllerLayers, props.ownSideOnly, props.closableMissions.join(), props.closingMissions.join()], draw)
// a server's map that changes side (VMCT FEAT-SITAC-PILOT-SIDE-BY-SLOT): the open panel tells what the side left saw
watch(
  () => playerSide(props.sitac),
  () => (selected.value = null),
  { flush: 'sync' },
)
watch([campaignControl.cards, campaignControl.zones, campaignControl.notes], draw)
// the radar switched on or off, or its filters changed: the aircraft, players and ground units drawn again
watch(() => [scope.on.value, scope.settings.value.filters], draw, { deep: true })
// the popups write the wind speed in the unit of the distance setting
watch(() => props.unit, draw)
watch(() => props.speakers, applySpeaking, { deep: true })
watch(locale, () => {
  buildControl()
  draw()
})
// a tool takes the clicks: no selection panel stays open under it
watch(
  () => props.tool,
  (tool) => {
    if (tool) selected.value = null
  },
)

/** Centres the map on `pos`, zooming in to at least `minZoom` (a panel's click on a zone, a mission, a pilot). */
function focus(pos: [number, number], minZoom = 10) {
  map?.setView(pos, Math.max(map.getZoom(), minZoom))
}
defineExpose({ focus, showPoint, showSitePoint })

onBeforeUnmount(() => {
  if (timerTick) clearInterval(timerTick)
  resizeObserver?.disconnect()
  if (copiedTimer) clearTimeout(copiedTimer)
  closing = true
  leaflet.value = null
  map?.remove()
  map = null
})
</script>

<template>
  <!-- the classes that change (zoom, tool, size) sit on this wrapper, never on the Leaflet container below: Vue
       rewrites a bound `class` attribute whole, which would wipe the `leaflet-container` class Leaflet adds (and with
       it `max-width: none` on the tiles, which Tailwind's `img { max-width: 100% }` then crushes to 0px) -->
  <div
    class="relative"
    :class="[`campaign-labels-${level}`, { 'h-full campaign-map-fullscreen': fullscreen, 'campaign-map-tool': tool }]"
    data-testid="campaign-map-wrapper"
  >
    <div ref="container" class="campaign-map" :data-label-level="level"></div>
    <!-- the bottom centre of the map, one stack: the page's status line (the workspace's cursor coordinates) sits on
         top of the controllers' zones tool, whatever the tool's height while drawing; nothing overlaps -->
    <div
      class="pointer-events-none absolute inset-x-0 bottom-3 z-1000 flex flex-col items-center gap-2"
      data-testid="map-bottom-stack"
    >
      <slot name="status" />
      <CampaignZonesTool
        v-if="leaflet && campaignControl.binding.value?.controller"
        class="pointer-events-auto"
        :map="leaflet"
      />
    </div>
    <!-- above the bottom stack where the map is too narrow for both side by side; a click beside them is the map's -->
    <div
      class="pointer-events-none absolute bottom-28 left-3 z-999 flex flex-col items-start gap-2 lg:bottom-3"
      data-testid="map-legends"
    >
      <AirfieldLegend :sides="airfieldSidesShown" />
      <AirspaceLegend :shown="airspacesOn" />
    </div>
    <CampaignScopeLayer
      v-if="scope.on.value && leaflet"
      :map="leaflet"
      :sitac="sitac"
      :unit="unit"
      :speakers="speakers"
      :radio-ready="radioReady"
      @radio-target="emit('radioTarget', $event)"
    />
    <div
      v-if="selected"
      class="absolute left-3 bottom-3 z-1000 w-72 rounded-lg bg-white shadow-lg p-3 text-sm"
      data-testid="coordinate-panel"
    >
      <button class="absolute right-2 top-1 text-gray-400 hover:text-gray-700" :title="t('closePanel')" @click="selected = null">
        <i class="fa-solid fa-xmark"></i>
      </button>
      <div class="font-semibold pr-5">{{ selected.title }}</div>
      <div v-if="selected.note" class="text-xs text-gray-500" data-testid="panel-note">{{ selected.note }}</div>
      <div v-if="selected.subtitle" class="text-xs text-gray-500 mb-2">{{ selected.subtitle }}</div>
      <div v-for="(line, i) in selected.lines" :key="i" class="text-xs text-gray-700" data-testid="panel-line">{{ line }}</div>
      <button class="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1 text-left hover:bg-gray-100" :title="t('copy')" @click="copy('coords')">
        <span><span class="text-xs text-gray-500 mr-1">{{ t(`coordFormat.${coordFormat}`) }}</span><span class="font-mono text-xs">{{ selected.coords }}</span></span>
        <i :class="['fa-solid text-xs', copiedField === 'coords' ? 'fa-check text-green-600' : 'fa-copy text-gray-400']"></i>
      </button>
      <button v-if="selected.mgrs" class="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1 text-left hover:bg-gray-100" :title="t('copy')" @click="copy('mgrs')">
        <span><span class="text-xs text-gray-500 mr-1">{{ t('coordMgrs') }}</span><span class="font-mono text-xs">{{ selected.mgrs }}</span></span>
        <i :class="['fa-solid text-xs', copiedField === 'mgrs' ? 'fa-check text-green-600' : 'fa-copy text-gray-400']"></i>
      </button>
      <button
        v-if="selected.height?.text"
        class="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1 text-left hover:bg-gray-100"
        :title="t('copy')"
        data-testid="panel-height"
        @click="copy('height')"
      >
        <span><span class="text-xs text-gray-500 mr-1">{{ t(`height.${selected.height.kind}`) }}</span><span class="font-mono text-xs">{{ selected.height.text }}</span></span>
        <i :class="['fa-solid text-xs', copiedField === 'height' ? 'fa-check text-green-600' : 'fa-copy text-gray-400']"></i>
      </button>
      <div v-else-if="selected.height" class="px-2 py-1 text-xs text-gray-500" data-testid="panel-height">
        <span class="mr-1">{{ t(`height.${selected.height.kind}`) }}</span>{{ selected.height.pending ? t('heightPending') : t('heightUnavailable') }}
      </div>
      <div v-if="selected.siteCoords" class="px-2 text-xs italic text-gray-500" data-testid="panel-site-coords">{{ t('coordsBySite') }}</div>
      <button
        v-if="radioReady && selected.radio"
        class="btn-secondary mt-2 w-full text-xs"
        :title="t(`radio.${selected.radio.kind}Hint`)"
        data-testid="panel-radio"
        @click="emit('radioTarget', selected.radio)"
      >
        <i class="fa-solid fa-headset mr-1"></i>{{ t(`radio.${selected.radio.kind}`) }}
      </button>
    </div>
    <div
      v-if="hasAged && frozenAt == null"
      class="absolute right-3 bottom-8 z-1000 rounded-lg bg-white/90 px-3 py-2 text-xs shadow-sm"
      :title="t('lossesAlwaysHint')"
      data-testid="losses-timeline"
    >
      <label class="flex items-center gap-2">
        <span>{{ t('lossesSince') }}</span>
        <input
          v-model.number="lossWindowIndex"
          type="range"
          min="0"
          :max="LOSS_WINDOWS.length - 1"
          step="1"
          class="w-32"
          autocomplete="off"
          data-1p-ignore
          :aria-valuetext="lossWindowText(lossWindow)"
        />
        <span class="w-14 font-semibold" data-testid="losses-timeline-value">{{ lossWindowText(lossWindow) }}</span>
      </label>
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
.campaign-map-fullscreen > .campaign-map {
  height: 100%;
  min-height: 0;
  border-radius: 0;
}
/* A tile shows as soon as it is there, 200 ms sooner than with Leaflet's fade. Not the map's option
   `fadeAnimation: false`: without it Leaflet removes the old tiles as soon as a new one loads, and the edges of the map
   go blank during a zoom in (measured 2026-12-15: 60 to 69 % of the map still covered). */
.campaign-map .leaflet-tile-loaded {
  opacity: 1 !important;
}
.campaign-icon {
  background: none;
  border: none;
  text-align: center;
  font-size: 18px;
  text-shadow: 0 0 3px #000, 0 0 3px #000;
}
/* the inline pictograms of `unitGlyph`: sat on the text line like a Font Awesome glyph, with the same dark halo */
.campaign-icon .campaign-glyph {
  display: inline-block;
  vertical-align: -0.125em;
  filter: drop-shadow(0 0 1.5px #000) drop-shadow(0 0 1.5px #000);
}
/* the layer control's line of a data layer: its box and name, then its opacity slider */
.campaign-layer-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.campaign-layer-row > label {
  flex: 1;
}
.campaign-layer-opacity {
  display: inline-flex;
}
.campaign-layer-opacity input {
  width: 4.5rem;
  height: 1rem;
  cursor: pointer;
}
/* beats Leaflet's `.leaflet-grab` (the hand) on the container */
.campaign-legend-asleep {
  max-width: 14rem;
  margin-top: 0.4rem;
  padding-top: 0.4rem;
  border-top: 1px solid #ddd;
  font-size: 0.75rem;
  color: #4b5563;
}
.campaign-map-tool > .campaign-map {
  cursor: crosshair;
}
.campaign-priority-badge {
  position: absolute;
  bottom: -4px;
  right: -4px;
  font-size: 10px;
  color: #b45309;
  background: #fff;
  border-radius: 9999px;
  padding: 2px;
  box-shadow: 0 0 2px rgb(0 0 0 / 0.5);
}
.campaign-sleep-badge {
  position: absolute;
  top: -4px;
  right: -4px;
  font-size: 10px;
  color: #6366f1;
  background: #fff;
  border-radius: 9999px;
  padding: 2px;
  box-shadow: 0 0 2px rgb(0 0 0 / 0.5);
}
/* while a tool is on, a click on an icon or a zone goes through to the map: it drops the point there instead of
   opening a popup (a marker's click never reaches the map otherwise) */
.campaign-map-tool .leaflet-marker-icon.leaflet-interactive,
.campaign-map-tool .leaflet-pane > svg path.leaflet-interactive {
  pointer-events: none;
}
/* an air defence unit's role, radar and DCS type after its NATO name, smaller (FEAT-SITAC-NATO-NAMES): in em, since a
   tooltip's own text is already 12 px */
.campaign-type-note {
  font-size: 0.85em;
  color: #6b7280;
}
/* labels that follow the zoom (`labelLevel`): icons alone from afar, details up close
   (as specific as needed to beat `.campaign-icon .campaign-label`, declared below) */
.campaign-labels-icon .campaign-icon .campaign-label,
.campaign-labels-icon .campaign-mission span,
.campaign-labels-icon .campaign-airfield-name,
.campaign-labels-name .campaign-label-detail {
  display: none;
}
.campaign-mission {
  white-space: nowrap;
  font-size: 12px;
  color: #fff;
}
.campaign-mission i {
  background: #b45309;
  border: 2px solid #fff;
  border-radius: 9999px;
  padding: 3px;
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.5);
}
.campaign-mission span {
  margin-left: 3px;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgb(180 83 9 / 0.9);
  font-weight: 600;
}
/* a task the game master ended, until a save without it is read */
.campaign-mission-closing i,
.campaign-mission-closing span {
  opacity: 0.45;
}
/* a tactical note: neither a side's colour nor a campaign task's */
.campaign-note i {
  background: #0f766e;
}
.campaign-note span {
  display: inline-block;
  max-width: 16rem;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: middle;
  background: rgb(15 118 110 / 0.9);
}
.campaign-runway-number {
  white-space: nowrap;
  font-size: 11px;
  font-weight: 700;
  color: #fff;
  text-shadow: 0 0 3px #000, 0 0 3px #000;
}
.campaign-runway-number > span {
  display: inline-block;
  transform: translate(-50%, -50%);
}
.campaign-airfield-label {
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
  color: #fff;
  text-shadow: 0 0 3px #000, 0 0 3px #000;
  cursor: pointer;
}
.campaign-airfield-label > span {
  display: inline-block;
  transform: translate(-50%, -160%);
}
.campaign-ruler-label {
  white-space: nowrap;
  font-size: 11px;
  font-weight: 700;
  color: #fff;
  text-shadow: 0 0 3px #000, 0 0 3px #000;
}
.campaign-ruler-label > span {
  display: inline-block;
  transform: translate(-50%, -150%);
}
.campaign-mic-badge {
  display: none;
  position: absolute;
  top: -6px;
  left: -6px;
  font-size: 10px;
  color: #fff;
  background: #16a34a;
  border-radius: 9999px;
  padding: 2px 3px;
}
.campaign-speaking .campaign-mic-badge {
  display: block;
  background: rgb(var(--speaking));
}
/* a halo while the pilot talks on the radio, in the colour of the radio that hears him, red on the guard
   (FEAT-SITAC-CARD-CONTENT 03): `--speaking` and `--speaking-2` are set on the marker, the same twice for one radio,
   two rings one inside the other for two */
.campaign-speaking > i,
.campaign-speaking > span:first-child {
  border-radius: 9999px;
  animation: campaign-speaking-pulse 0.8s ease-in-out infinite;
}
@keyframes campaign-speaking-pulse {
  0%,
  100% {
    box-shadow:
      0 0 0 2px rgba(var(--speaking, 34, 197, 94), 0.9),
      0 0 0 4px rgba(var(--speaking-2, 34, 197, 94), 0.9),
      0 0 8px 5px rgba(var(--speaking-2, 34, 197, 94), 0.45);
  }
  50% {
    box-shadow:
      0 0 0 3px rgba(var(--speaking, 34, 197, 94), 0.7),
      0 0 0 6px rgba(var(--speaking-2, 34, 197, 94), 0.6),
      0 0 14px 9px rgba(var(--speaking-2, 34, 197, 94), 0.25);
  }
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
