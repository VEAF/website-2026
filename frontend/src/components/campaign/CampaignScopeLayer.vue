<script setup lang="ts">
// The controller's scope on the campaign map (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER part B, after LotATC): while real
// time and the « Radar » switch are on, each aircraft of the live table gets its icon turned along its heading, its
// speed vector with minute marks, its trail and its data block; a selected contact gets a sheet (pinned, followed,
// range rings); a Ctrl + right-drag (a long press on touch) draws a BRAA line between two references. Its markers
// live across the live ticks (moved, not rebuilt), so a click, a hover or a drag survives the next second, and a tick
// writes to the page what changed alone.
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import L from 'leaflet'
import type { CampaignSitac, LatLon } from '@/types/campaign'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useCampaignScope } from '@/composables/useCampaignScope'
import { useReplayGlide } from '@/composables/useReplayGlide'
import { placeKey } from '@/utils/replayMotion'
import { playerSide, sideColor } from '@/utils/campaign'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { absentCards, callsignOf, cardOf, cardSettings, identLit } from '@/utils/campaignControl'
import ContactCardForm from './ContactCardForm.vue'
import {
  ageBraaLines,
  blockFields,
  blockRows,
  braa,
  braaLinesOf,
  bullseyeReadout,
  filterVerdict,
  formatAltitude,
  formatFlightLevel,
  formatFuel,
  formatHeading,
  formatRange,
  formatSpeed,
  formatWeapons,
  fuelLow,
  hiddenOn,
  magneticVariation,
  minuteMarks,
  missilesOf,
  nearestRef,
  NAUTICAL_MILE,
  ownBullseye,
  PLAIN_SHEET_FIELDS,
  RANGE_RINGS_NM,
  refLabel,
  resolveRef,
  sameRef,
  trailJumped,
  trailsFrom,
  trailTimes,
  scopeContacts,
  SHEET_FIELDS,
  updateTrails,
  vectorEnd,
  winchester,
  BLOCK_FIELDS,
  type BlockField,
  type BlockLevel,
  type ScopeContact,
  type ScopeRef,
  type SheetField,
  type TrailPoint,
} from '@/utils/campaignScope'
import type { DistanceUnit } from '@/utils/mapTools'
import type { MapRadioTarget } from '@/utils/radioShortcut'
import { applyHalo, speakingPlayers, type Speaker } from '@/utils/campaignSpeaking'
import { KeyedLayer, keepOnTop } from '@/utils/keyedLayer'

// `speakers` and `radioReady`: what the map does for its own pilot markers, which the radar replaces (#270, #261)
const props = withDefaults(
  defineProps<{ map: L.Map; sitac: CampaignSitac; unit: DistanceUnit; speakers?: Speaker[]; radioReady?: boolean }>(),
  { speakers: () => [], radioReady: false },
)
const emit = defineEmits<{ radioTarget: [target: MapRadioTarget] }>()
const { t } = useCampaignMessages()
const scope = useCampaignScope()
const control = useCampaignControl()
// part C: the controller and the game master see the contact cards of the players' side's pilots
const editsCards = computed(() => !!control.binding.value?.controller)

const group = L.layerGroup()
// the minute marks, the range rings and the report circles, then the BRAA lines
const shapes = new KeyedLayer()
const braaLayer = new KeyedLayer()
const dragGroup = L.layerGroup()
const SNAP_PX = 30
const DEFAULT_OFFSET = L.point(18, -34)

interface Entry {
  kind: string
  side: string
  icon: L.Marker
  block: L.Marker
  vector: L.Polyline
  trail: L.Polyline
  leader: L.Polyline
  turn: number // degrees the icon is turned by, NaN before the first draw
  html: string // what the block says
  opacity: number
  talks: boolean
  size: { of: string; at: L.Point } | null // what the block measured, and what it said then
}
const entries = new Map<string, Entry>()
const trails = new Map<string, TrailPoint[]>()
const offsets = new Map<string, L.Point>() // a block dragged aside keeps its offset (pixels) for this page
const hadMissiles = new Set<string>()
const identSeen = new Map<string, number>() // when each contact was last seen squawking IDENT
let hovered: string | null = null
let dragging: string | null = null

const variation = computed(() => magneticVariation(props.sitac))

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

const byId = (id: string) => scope.contacts.value.find((c) => c.id === id)

// the contacts where they are drawn: a replay's move between two recorded frames, the live ones are where the feed says
let shown: ScopeContact[] = []
const shownById = (id: string) => shown.find((c) => c.id === id)
function takePlaces() {
  const places = scope.replay.value?.places()
  shown = scope.contacts.value
  if (!places?.size) return
  shown = shown.map((c) => {
    const place = places.get(placeKey(c.pos))
    return place ? { ...c, pos: place.pos, heading: place.heading ?? c.heading, altitude: place.altitude ?? c.altitude } : c
  })
}

// --- the icon and the block

function turnOf(c: ScopeContact): number {
  // Font Awesome's plane points east; the helicopter is drawn as it is
  return c.kind === 'aircraft' && c.heading != null ? c.heading - 90 : 0
}

function iconFor(c: ScopeContact): L.DivIcon {
  return L.divIcon({
    className: 'campaign-icon scope-contact',
    html: `<i class="fa-solid ${c.kind === 'helicopter' ? 'fa-helicopter' : 'fa-plane'}" style="color:${sideColor(c.side)};display:inline-block"></i>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  })
}

function lineHtml(c: ScopeContact, fields: BlockField[]): string {
  const low = fuelLow(c.fuel, scope.settings.value.fuelPercent)
  const dry = winchester(c, hadMissiles)
  return blockRows(c, fields, props.unit)
    .map((row) => {
      const title =
        low && row.fields.includes('fuel') ? t('scope.lowFuel') : dry && row.fields.includes('weapons') ? t('scope.winchester') : ''
      return title
        ? `<div class="scope-alert" title="${escapeHtml(title)}">${escapeHtml(row.text)}</div>`
        : `<div>${escapeHtml(row.text)}</div>`
    })
    .join('')
}

function blockHtml(c: ScopeContact): string | null {
  const own = scope.blocks.value[c.id]
  const level = (l: BlockLevel) => blockFields(scope.settings.value.block, own, l)
  const short = level('short')
  const full = level('full')
  if (!short || !full) return null
  return `<div class="scope-block-short">${lineHtml(c, short)}</div><div class="scope-block-full">${lineHtml(c, full)}</div>`
}

// --- the live tick

function opacityOf(c: ScopeContact): number | null {
  const verdict = filterVerdict(c, scope.settings.value.filters)
  if (verdict === 'hide') return null
  // an aircraft no radar of ours sees (the game master's view): faded, as the filters fade
  return verdict === 'fade' || c.detected === false ? scope.settings.value.filters.opacity : 1
}

const layersOf = (e: Entry): L.Layer[] => [e.icon, e.block, e.vector, e.trail, e.leader]

function remove(id: string) {
  const e = entries.get(id)
  if (!e) return
  for (const layer of layersOf(e)) group.removeLayer(layer)
  entries.delete(id)
}

function create(c: ScopeContact): Entry {
  const color = sideColor(c.side)
  const icon = L.marker(c.pos, { icon: iconFor(c), pane: 'scopePane', zIndexOffset: 500 })
    .on('click', () => scope.select(c.id))
    .on('mouseover', () => setHover(c.id))
    .on('mouseout', () => setHover(null))
  const block = L.marker(c.pos, {
    icon: L.divIcon({ className: 'scope-block', html: '', iconSize: undefined, iconAnchor: [0, 0] }),
    pane: 'scopeBlockPane',
    draggable: true,
  })
    .on('click', () => scope.select(c.id))
    .on('mouseover', () => setHover(c.id))
    .on('mouseout', () => setHover(null))
    .on('dragstart', () => (dragging = c.id))
    .on('dragend', (ev) => {
      dragging = null
      const contact = shownById(c.id)
      if (!contact) return
      const at = props.map.latLngToContainerPoint((ev.target as L.Marker).getLatLng())
      offsets.set(c.id, at.subtract(props.map.latLngToContainerPoint(contact.pos)))
      draw()
    })
  const entry: Entry = {
    kind: c.kind,
    side: c.side,
    icon,
    block,
    vector: L.polyline([], { color, weight: 2, interactive: false }),
    trail: L.polyline([], { color, weight: 2, opacity: 0.5, dashArray: '2, 4', interactive: false }),
    leader: L.polyline([], { color, weight: 1, opacity: 0.8, interactive: false }),
    turn: NaN,
    html: '',
    opacity: 1,
    talks: false,
    size: null,
  }
  for (const layer of layersOf(entry)) group.addLayer(layer)
  return entry
}

/** The vectors, trails and leader lines under the zones and the circles of the map, in the order the contacts came. */
function linesUnder() {
  for (const e of [...entries.values()].reverse()) for (const line of [e.leader, e.trail, e.vector]) line.bringToBack()
}

// what is already so is not written again: each write costs the page a style, a path or a layout
function moveTo(marker: L.Marker, pos: LatLon | L.LatLng) {
  if (!marker.getLatLng().equals(pos, 0)) marker.setLatLng(pos)
}
function fade(layer: L.Marker | L.Polyline, opacity: number) {
  if (layer.options.opacity === opacity) return
  if (layer instanceof L.Marker) layer.setOpacity(opacity)
  else layer.setStyle({ opacity })
}
function drawLine(line: L.Polyline, points: (LatLon | L.LatLng)[], opacity: number) {
  fade(line, opacity)
  const drawn = line.getLatLngs() as L.LatLng[]
  if (drawn.length !== points.length || points.some((p, i) => !drawn[i].equals(p, 0))) line.setLatLngs(points)
}

// the pilot who talks on the live radio, lit as the map lights its own pilot markers
function applySpeaking() {
  const pilots = scope.contacts.value.filter((c) => c.player)
  const talking = speakingPlayers(
    pilots.map((c) => c.name),
    props.speakers,
  )
  for (const c of pilots) {
    const el = entries.get(c.id)?.icon.getElement()
    if (!el) continue
    applyHalo(el, talking.get(c.name))
  }
}

function radioOf(c: ScopeContact): MapRadioTarget {
  return { kind: 'aircraft', player: c.name, unitName: c.id.startsWith('player:') ? null : c.id, side: c.side }
}

function setHover(id: string | null) {
  hovered = id
  for (const [key, e] of entries) e.block.getElement()?.classList.toggle('scope-block-hover', key === id)
}

/** The room a block takes. Read from the page once for a text: the browser lays the page out again to answer. */
function sizeOf(e: Entry, unfolded: boolean): L.Point {
  const of = `${unfolded}${e.html}`
  if (e.size?.of === of) return e.size.at
  const el = e.block.getElement()
  const width = el?.offsetWidth
  const at = L.point(width || 60, (width && el.offsetHeight) || 16)
  // a map not shown measures nothing: asked again at the next draw
  e.size = width ? { of, at } : null
  return at
}

/**
 * Each block beside its icon and never over it; pushed further out (with a leader line) when it would cover another
 * block. All are measured before the first one moves: a read after each write would lay the page out for each block.
 */
function placeBlocks(blocks: { c: ScopeContact; e: Entry; opacity: number }[]) {
  const sizes = blocks.map(({ c, e }) => sizeOf(e, hovered === c.id))
  const placed: L.Bounds[] = []
  blocks.forEach(({ c, e, opacity }, i) => {
    const origin = props.map.latLngToContainerPoint(c.pos)
    const dragged = offsets.get(c.id)
    let offset = dragged ?? DEFAULT_OFFSET
    let box = L.bounds(origin.add(offset), origin.add(offset).add(sizes[i]))
    for (let tries = 0; !dragged && tries < 6 && placed.some((b) => b.intersects(box)); tries++) {
      offset = offset.multiplyBy(1.5)
      box = L.bounds(origin.add(offset), origin.add(offset).add(sizes[i]))
    }
    placed.push(box)
    const at = props.map.containerPointToLatLng(origin.add(offset))
    moveTo(e.block, at)
    drawLine(e.leader, offset === DEFAULT_OFFSET ? [] : [c.pos, at], opacity * 0.8)
  })
}

// --- the replay (FEAT-SITAC-REPLAY-LIVE-TOOLS 01): the radar's time is the replay's clock. Played, the trails grow as
// live; after a seek or a step back they are built again from the recorded pictures before the moment shown, and again
// when a window read lands: the one read with the radar on starts as far back as the trail, and lands after the jump
let drawnAt: number | null = null
let readsAt = -1
function pastTrails(now: number) {
  const replay = scope.replay.value
  if (!replay) {
    drawnAt = null
    return
  }
  const s = scope.settings.value
  const before = drawnAt
  const landed = replay.reads() !== readsAt
  const jumped = trailJumped(drawnAt, now, s.trailInterval)
  drawnAt = now
  readsAt = replay.reads()
  if (!jumped && !landed) return
  const times = trailTimes(now, s.trailSeconds, s.trailInterval)
  const pictures = replay.past(times)
  const samples = times.flatMap((at, i) => (pictures[i] ? [{ at, contacts: scopeContacts(pictures[i]) }] : []))
  trails.clear()
  for (const [id, trail] of trailsFrom(samples)) trails.set(id, trail)
  identSeen.clear()
  // Winchester is « carried missiles once »: back in time, what was carried later is forgotten; the recorded past read
  // for the trail says who carried some then (ticket 05)
  if (before === null || now < before) hadMissiles.clear()
  for (const { contacts } of samples) for (const c of contacts) if ((missilesOf(c) ?? 0) > 0) hadMissiles.add(c.id)
}

/** What moves with a contact: its icon, vector, trail, rings and report circle. */
function drawMoving(c: ScopeContact, e: Entry) {
  const s = scope.settings.value
  const opacity = e.opacity
  // the icon: moved and turned
  moveTo(e.icon, c.pos)
  const turn = turnOf(c)
  const glyph = e.turn === turn ? null : e.icon.getElement()?.querySelector('i')
  if (glyph) {
    glyph.style.transform = `rotate(${turn}deg)`
    e.turn = turn
  }
  // the speed vector, its minute marks and the trail
  const color = sideColor(c.side)
  const end = vectorEnd(c.pos, c.heading, c.speed, s.vectorSeconds)
  drawLine(e.vector, end ? [c.pos, end] : [], opacity)
  if (s.minuteMarks)
    minuteMarks(c.pos, c.heading, c.speed, s.vectorSeconds).forEach((at, i) =>
      shapes.path(`${c.id}:minute ${i}`, {
        shape: 'circleMarker',
        at,
        radius: 2,
        style: { color, opacity, fillOpacity: opacity, interactive: false },
      }),
    )
  const trail = s.trailSeconds ? (trails.get(c.id) ?? []).map((p) => p.pos) : []
  drawLine(e.trail, trail.length ? [...trail, c.pos] : [], opacity * 0.5)
  // range rings
  if (scope.ringsOn.value.includes(c.id))
    for (const nm of RANGE_RINGS_NM)
      shapes.path(`${c.id}:ring ${nm}`, {
        shape: 'circle',
        at: c.pos,
        radius: nm * NAUTICAL_MILE,
        style: { color, weight: 1, dashArray: '4, 6', fill: false, interactive: false },
      })
  // the report circle of the pilot's contact card (part C), saved or not: where the reader can open one, and so hide it
  const opens = hasCard(c) && control.binding.value?.started != null && c.spawnedAt != null
  const card = opens ? cardSettings(cardOf(control.cards.value, c.name, c.spawnedAt), s.cards, c.type) : null
  if (card?.showCircle.value)
    shapes.path(`${c.id}:report`, {
      shape: 'circle',
      at: c.pos,
      radius: card.reportDistance.value * NAUTICAL_MILE,
      style: { color: '#facc15', weight: 1, dashArray: '2, 6', fill: false, opacity, interactive: false },
    })
}

/** A replay between two recorded frames: what moves only, the blocks keep their text. */
function glide() {
  takePlaces()
  const blocks: { c: ScopeContact; e: Entry; opacity: number }[] = []
  shapes.begin()
  for (const c of shown) {
    const e = entries.get(c.id)
    if (!e) continue
    drawMoving(c, e)
    if (e.talks && dragging !== c.id) blocks.push({ c, e, opacity: e.opacity })
  }
  shapes.end()
  placeBlocks(blocks)
  drawBraa(false)
  followContact()
}
useReplayGlide(() => props.map, glide)

/** The map centred on the contact followed; not for less than a pixel, each move of the map draws it again. */
function followContact() {
  const c = scope.following.value ? shownById(scope.following.value) : null
  if (!c) return
  const off = props.map.latLngToContainerPoint(c.pos).subtract(props.map.getSize().divideBy(2))
  if (Math.abs(off.x) >= 1 || Math.abs(off.y) >= 1) props.map.panTo(c.pos, { animate: false })
}

function draw() {
  const s = scope.settings.value
  takePlaces()
  const contacts = shown
  const now = scope.now()
  pastTrails(now)
  updateTrails(trails, contacts, now, s.trailSeconds, s.trailInterval)
  const lit = identLit(identSeen, contacts, now)
  const present = new Set<string>()
  const blocks: { c: ScopeContact; e: Entry; opacity: number }[] = []
  let arrived = false
  shapes.begin()
  for (const c of contacts) {
    const opacity = opacityOf(c)
    if (opacity == null) continue
    present.add(c.id)
    // a pilot who changed aircraft or side under the same id gets a new icon
    const known = entries.get(c.id)
    if (known && (known.kind !== c.kind || known.side !== c.side)) remove(c.id)
    let e = entries.get(c.id)
    if (!e) {
      e = create(c)
      entries.set(c.id, e)
      arrived = true
    }
    e.opacity = opacity
    drawMoving(c, e)
    // the icon faded, ringed when selected
    fade(e.icon, opacity)
    e.icon.getElement()?.classList.toggle('scope-selected', scope.selected.value === c.id)
    // IDENT: the icon pulses while the pilot squawks it, and 5 s at least
    e.icon.getElement()?.classList.toggle('scope-ident', lit.has(c.id))
    // the block's text
    const html = blockHtml(c)
    const blockEl = e.block.getElement()
    fade(e.block, html == null ? 0 : opacity)
    if (blockEl) blockEl.style.pointerEvents = html == null ? 'none' : ''
    e.talks = html != null
    if (html == null) {
      drawLine(e.leader, [], opacity * 0.8)
      continue
    }
    if (blockEl) {
      if (e.html !== html) blockEl.innerHTML = html
      e.html = html
      blockEl.classList.toggle('scope-block-hover', hovered === c.id)
    }
    if (dragging !== c.id) blocks.push({ c, e, opacity })
  }
  shapes.end()
  if (arrived) linesUnder()
  placeBlocks(blocks)
  for (const id of [...entries.keys()]) if (!present.has(id)) remove(id)
  for (const id of [...offsets.keys()]) if (!contacts.some((c) => c.id === id)) offsets.delete(id)
  drawBraa()
  applySpeaking()
  followContact()
}

// --- BRAA

function refPos(ref: ScopeRef) {
  return resolveRef(ref, shown, scope.places.value)
}

function refName(ref: ScopeRef, had?: string): string {
  return refLabel(ref, scope.contacts.value, scope.places.value, t('scope.bullseye'), had)
}

function minutes(seconds: number): string {
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function braaText(from: ScopeRef, to: ScopeRef): string | null {
  const a = refPos(from)
  const b = refPos(to)
  if (!a || !b) return null
  const r = braa(a, b, variation.value, scope.settings.value.magnetic)
  const suffix = scope.settings.value.magnetic && variation.value != null ? t('scope.magSuffix') : t('scope.trueSuffix')
  return [
    `${String(Math.round(r.bearing) % 360).padStart(3, '0')}° ${suffix}`,
    formatRange(r.range, props.unit, a.ground || b.ground),
    r.altitude != null ? formatAltitude(r.altitude, props.unit) : '',
    r.intercept != null ? t(b.ground ? 'scope.arrival' : 'scope.intercept', { t: minutes(r.intercept) }) : '',
  ]
    .filter(Boolean)
    .join(' / ')
}

// each line's ends where they were last seen: a line whose contact left the feed stays there, dashed, for a minute
const lastEnds = new Map<number, { a: LatLon; b: LatLon; text: string }>()

function drawBraa(age = true) {
  if (age) scope.braaLines.value = ageBraaLines(scope.braaLines.value, scope.contacts.value, scope.places.value, scope.now())
  braaLayer.begin()
  const kept = new Set<number>()
  for (const line of scope.braaLines.value) {
    kept.add(line.id)
    const a = refPos(line.from)
    const b = refPos(line.to)
    const text = a && b ? braaText(line.from, line.to) : null
    if (a && b && text) lastEnds.set(line.id, { a: a.pos, b: b.pos, text })
    const ends = lastEnds.get(line.id)
    if (!ends) continue
    const lost = line.lostAt != null
    braaLayer.path(`${line.id}:line`, {
      shape: 'polyline',
      at: [ends.a, ends.b],
      style: { color: '#facc15', weight: 2, dashArray: lost ? '4, 8' : undefined, opacity: lost ? 0.6 : 1, interactive: false },
    })
    braaLayer.marker(`${line.id}:label`, {
      pos: [(ends.a[0] + ends.b[0]) / 2, (ends.a[1] + ends.b[1]) / 2],
      icon: { className: 'scope-braa-label', html: `<span>${escapeHtml(lost ? t('scope.lost') : ends.text)}</span>`, iconSize: undefined },
      options: { interactive: false, pane: 'scopeBlockPane' },
    })
  }
  braaLayer.end()
  // over the zones and the circles of the map, the line being drawn last
  keepOnTop([...shapes.layers(), ...braaLayer.layers()])
  for (const id of [...lastEnds.keys()]) if (!kept.has(id)) lastEnds.delete(id)
  drawDrag()
}

/** The line being drawn, and a named ring on the symbols it takes: its start, and the one under the pointer. */
function drawDrag() {
  dragGroup.clearLayers()
  if (!pointer) return
  const start = drag.from && refPos(drag.from)
  if (start) {
    const to = props.map.containerPointToLatLng(pointer)
    L.polyline([start.pos, to], { color: '#facc15', weight: 2, dashArray: '6, 6', interactive: false }).addTo(dragGroup)
    ring(drag.from!, start.pos)
  }
  const under = snap(pointer)
  if (under && !(drag.from && sameRef(under.ref, drag.from))) ring(under.ref, under.pos)
}

function ring(ref: ScopeRef, pos: LatLon) {
  L.marker(pos, {
    icon: L.divIcon({ className: 'scope-braa-target', html: `<span>${escapeHtml(refName(ref))}</span>`, iconSize: [36, 36], iconAnchor: [18, 18] }),
    interactive: false,
    pane: 'scopeBlockPane',
  }).addTo(dragGroup)
}

/** The symbol a BRAA line takes at `at`, among those drawn now: the rule is `nearestRef`'s. */
function snap(at: L.Point): { ref: ScopeRef; pos: LatLon } | null {
  const drawn: { ref: ScopeRef; pos: LatLon }[] = [
    ...shown.filter((c) => opacityOf(c) != null).map((c) => ({ ref: { kind: 'contact', id: c.id } as ScopeRef, pos: c.pos })),
    ...scope.places.value.filter((p) => p.shown),
  ]
  return nearestRef(
    drawn.map(({ ref, pos }) => ({ ref, pos, distance: props.map.latLngToContainerPoint(pos).distanceTo(at) })),
    SNAP_PX,
  )
}

const drag: { from: ScopeRef | null } = { from: null }
// where the pointer is while a line is drawn, or Ctrl held over the map: the symbol it would take is ringed
let pointer: L.Point | null = null

function startBraa(point: L.Point): boolean {
  const start = snap(point)
  if (!start) return false
  drag.from = start.ref
  pointer = point
  props.map.dragging.disable()
  drawDrag()
  return true
}

function moveBraa(point: L.Point) {
  if (!drag.from) return
  pointer = point
  drawDrag()
}

function endBraa(point: L.Point) {
  if (!drag.from) return
  const from = drag.from
  const end = snap(point)
  stopDrag()
  // its start may have left the view during the drag
  if (end && !sameRef(end.ref, from) && refPos(from)) scope.addBraa(from, end.ref)
  drawBraa()
}

function stopDrag() {
  if (drag.from) props.map.dragging.enable()
  drag.from = pointer = null
  drawDrag()
}

// Ctrl held, before the drag: the symbol under the mouse is ringed
function onHover(e: MouseEvent) {
  if (drag.from || (!e.ctrlKey && !pointer)) return
  pointer = e.ctrlKey ? pointOf(e) : null
  drawDrag()
}
function endHover() {
  if (drag.from || !pointer) return
  pointer = null
  drawDrag()
}
const onKeyUp = (e: KeyboardEvent) => e.key === 'Control' && endHover()

const container = () => props.map.getContainer()
const pointOf = (e: MouseEvent | Touch) => props.map.mouseEventToContainerPoint(e as MouseEvent)

function onMouseDown(e: MouseEvent) {
  if (e.button !== 2 || !e.ctrlKey) return
  if (startBraa(pointOf(e))) {
    e.preventDefault()
    e.stopPropagation()
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
  }
}
const onMouseMove = (e: MouseEvent) => moveBraa(pointOf(e))
function onMouseUp(e: MouseEvent) {
  document.removeEventListener('mousemove', onMouseMove)
  document.removeEventListener('mouseup', onMouseUp)
  endBraa(pointOf(e))
}
// a Ctrl + right click, or the long press of a BRAA line on touch, is the radar's: neither the browser's menu nor the
// map's action menu opens (listened in the capture phase, before Leaflet's own `contextmenu`)
function onContextMenu(e: MouseEvent) {
  if (replaying) return
  // a finger pressed on a symbol: the menu waits for the finger to leave, a drag makes a line of it
  if (pressStart && !e.ctrlKey && (drag.from || snap(pressStart))) heldMenu = e
  else if (!e.ctrlKey && !drag.from) return
  e.preventDefault()
  e.stopPropagation()
}

// touch: a long press (600 ms, still) on a reference starts the line, the drag draws it; let go without a drag, it is
// the map menu's
const LONG_PRESS_MS = 600
const STILL_PX = 10
let pressTimer: ReturnType<typeof setTimeout> | null = null
let pressStart: L.Point | null = null
let heldMenu: MouseEvent | null = null
let replaying = false
function cancelPress() {
  if (pressTimer) clearTimeout(pressTimer)
  pressTimer = null
}
function releasePress() {
  cancelPress()
  pressStart = heldMenu = null
}
// A finger's events go to the element it first touched, even once its symbol is gone from the live table and
// that element left the page: listened to there, not on the map
let touched: EventTarget | null = null
function listenTouched(target: EventTarget | null) {
  touched?.removeEventListener('touchmove', onTouchMove as EventListener)
  touched?.removeEventListener('touchend', onTouchEnd as EventListener)
  touched?.removeEventListener('touchcancel', onTouchCancel)
  touched = target
  touched?.addEventListener('touchmove', onTouchMove as EventListener, { passive: false })
  touched?.addEventListener('touchend', onTouchEnd as EventListener)
  touched?.addEventListener('touchcancel', onTouchCancel)
}
function onTouchStart(e: TouchEvent) {
  // a second finger (a pinch) drops the line being drawn
  onTouchCancel()
  if (e.touches.length !== 1) return
  listenTouched(e.target)
  pressStart = pointOf(e.touches[0])
  pressTimer = setTimeout(() => {
    pressTimer = null
    if (pressStart) startBraa(pressStart)
  }, LONG_PRESS_MS)
}
function onTouchMove(e: TouchEvent) {
  const p = pointOf(e.touches[0])
  if (pressStart && p.distanceTo(pressStart) > STILL_PX) releasePress()
  if (!drag.from) return
  e.preventDefault()
  moveBraa(p)
}
// the system took the gesture (a notification, a system swipe): no line, and the map moves again
function onTouchCancel() {
  listenTouched(null)
  releasePress()
  if (drag.from) stopDrag()
}
function onTouchEnd(e: TouchEvent) {
  const menu = heldMenu
  listenTouched(null)
  releasePress()
  if (!menu) {
    if (drag.from) endBraa(pointOf(e.changedTouches[0]))
    return
  }
  if (drag.from) stopDrag()
  replaying = true
  const target = menu.target instanceof Node && menu.target.isConnected ? menu.target : container()
  target.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: menu.clientX, clientY: menu.clientY, button: 2 }),
  )
  replaying = false
}

// --- life

function feed() {
  // a pilot is named by his contact card's callsign, for everyone who sees him
  const cards = control.cards.value
  scope.feed(
    scopeContacts(props.sitac).map((c) => (c.player ? { ...c, callsign: callsignOf(cards, c.name, c.spawnedAt) } : c)),
  )
  draw()
}

function onDragStart() {
  scope.pan()
}

onMounted(() => {
  if (!props.map.getPane('scopePane')) props.map.createPane('scopePane').style.zIndex = '620'
  if (!props.map.getPane('scopeBlockPane')) props.map.createPane('scopeBlockPane').style.zIndex = '640'
  group.addTo(props.map)
  shapes.group.addTo(props.map)
  braaLayer.group.addTo(props.map)
  dragGroup.addTo(props.map)
  props.map.on('zoomend', draw)
  props.map.on('dragstart', onDragStart)
  const el = container()
  el.addEventListener('mousedown', onMouseDown, true)
  el.addEventListener('mousemove', onHover)
  el.addEventListener('mouseleave', endHover)
  document.addEventListener('keyup', onKeyUp)
  el.addEventListener('contextmenu', onContextMenu, true)
  el.addEventListener('touchstart', onTouchStart, { passive: true })
  feed()
})

onBeforeUnmount(() => {
  listenTouched(null)
  releasePress()
  props.map.off('zoomend', draw)
  props.map.off('dragstart', onDragStart)
  const el = container()
  el.removeEventListener('mousedown', onMouseDown, true)
  el.removeEventListener('mousemove', onHover)
  el.removeEventListener('mouseleave', endHover)
  document.removeEventListener('keyup', onKeyUp)
  el.removeEventListener('contextmenu', onContextMenu, true)
  el.removeEventListener('touchstart', onTouchStart)
  document.removeEventListener('mousemove', onMouseMove)
  document.removeEventListener('mouseup', onMouseUp)
  group.remove()
  shapes.group.remove()
  braaLayer.group.remove()
  dragGroup.remove()
  if (drag.from) props.map.dragging.enable()
})

// a server's map that changes side (VMCT FEAT-SITAC-PILOT-SIDE-BY-SLOT): the trail of an aircraft both sides see was
// drawn from what the side left saw. `sync`: before the new picture is fed
watch(
  () => playerSide(props.sitac),
  () => {
    trails.clear()
    hadMissiles.clear()
    identSeen.clear()
  },
  { flush: 'sync' },
)
watch(() => props.sitac, feed)
// a BRAA line added or deleted (on the map, a sheet or the Radar panel's BRAA tab): the map follows at once, without
// waiting for the next feed (a saved SITAC gets none)
watch(
  () => scope.braaLines.value.map((l) => l.id).join(),
  () => drawBraa(false),
)
// a symbol of the ground added, moved or gone between two feeds (a markpoint, a note)
watch(scope.places, () => drawBraa())
watch(control.cards, feed)
// the profile changes: the contact cards, and their circles, go or come back with it
watch(editsCards, draw)
watch(() => props.speakers, applySpeaking, { deep: true })
// a replay's trail of another length is read again from the recorded past, not grown from the one drawn
watch(
  () => [scope.settings.value.trailSeconds, scope.settings.value.trailInterval],
  () => (drawnAt = null),
  { flush: 'sync' },
)
watch(() => [scope.settings.value, scope.blocks.value, scope.selected.value, scope.ringsOn.value, props.unit], draw, { deep: true })
watch(scope.focusRequest, (id) => {
  const c = id ? shownById(id) : null
  if (c) props.map.setView(c.pos, Math.max(props.map.getZoom(), 9))
  scope.focusRequest.value = null
})

// --- the sheets: the selected contact's, and the pinned ones

// the cards of the pilots gone (despawned): greyed, until the mission restarts
const gone = computed(() =>
  editsCards.value
    ? absentCards(
        control.cards.value,
        scope.contacts.value.filter((c) => c.player).map((c) => ({ player: c.name, spawnedAt: c.spawnedAt })),
      )
    : [],
)

const identNow = computed(() => {
  // read again at each live tick (the contacts change): who is lit now
  void scope.contacts.value
  return new Set([...identSeen.keys()])
})

function hasCard(c: ScopeContact): boolean {
  return editsCards.value && c.player && c.side === playerSide(props.sitac)
}

const sheets = computed(() => {
  const ids = [...scope.pinned.value]
  if (scope.selected.value && !ids.includes(scope.selected.value)) ids.push(scope.selected.value)
  return ids.map(byId).filter((c): c is ScopeContact => !!c)
})

// the fields the user took off the sheets (FEAT-SITAC-CARD-CONTENT)
const sheetHidden = computed(() => new Set(scope.settings.value.sheetHidden))
const showsOnSheet = (field: SheetField) => !sheetHidden.value.has(field)

/** Whether some field this sheet would show is hidden: a line on the sheet says so. */
function hidesOnSheet(c: ScopeContact): boolean {
  return hiddenOn(scope.settings.value.sheetHidden, hasCard(c) ? SHEET_FIELDS : PLAIN_SHEET_FIELDS).length > 0
}

function sheetLines(c: ScopeContact): string[] {
  const bull = ownBullseye(props.sitac)
  const shows = showsOnSheet
  return [
    [c.type, t(`side.${c.side}`, {}, c.side)].filter(Boolean).join(' · '),
    [
      c.altitude != null ? formatFlightLevel(c.altitude, props.unit, c.pressureAltitude) : '',
      c.speed != null ? formatSpeed(c.speed, props.unit) : '',
      c.heading != null ? `${formatHeading(c.heading)}°` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    c.group && shows('group') ? t('unitGroup', { name: c.group }) : '',
    c.detected === false ? t('unitDetected') : '',
    c.fuel != null && shows('fuel') ? `${t('scope.field.fuel')} ${formatFuel(c.fuel)}` : '',
    c.weapons && shows('weapons') ? `${t('scope.field.weapons')} ${formatWeapons(c.weapons)}` : '',
    shows('bullseye') ? (bullseyeReadout(bull, c.pos, props.unit, variation.value, scope.settings.value.magnetic) ?? '') : '',
  ].filter(Boolean)
}

/** The BRAA lines of a contact, for its sheet: the other end, the line's reading, whether its contact was lost. */
function sheetBraa(c: ScopeContact) {
  if (!showsOnSheet('braa')) return []
  return braaLinesOf(scope.braaLines.value, c.id).map(({ line, other, outbound }) => ({
    id: line.id,
    other: refName(other, line.names?.[outbound ? 'to' : 'from']),
    outbound,
    lost: line.lostAt != null,
    text: line.lostAt != null ? null : braaText(line.from, line.to),
  }))
}

function blockMode(id: string): 'global' | 'hidden' | 'own' {
  return scope.blocks.value[id]?.mode ?? 'global'
}

function setMode(id: string, mode: 'global' | 'hidden' | 'own') {
  if (mode === 'global') scope.setBlock(id, null)
  else if (mode === 'hidden') scope.setBlock(id, { mode: 'hidden' })
  else {
    const block = scope.settings.value.block
    scope.setBlock(id, { mode: 'own', short: [...block.short], full: [...block.full] })
  }
}

function ownHas(id: string, level: BlockLevel, field: BlockField): boolean {
  const own = scope.blocks.value[id]
  return own?.mode === 'own' && own[level].includes(field)
}

function toggleOwn(id: string, level: BlockLevel, field: BlockField) {
  const own = scope.blocks.value[id]
  if (own?.mode !== 'own') return
  const list = own[level].includes(field) ? own[level].filter((f) => f !== field) : [...own[level], field]
  scope.setBlock(id, { ...own, [level]: list })
}
</script>

<template>
  <div class="pointer-events-none absolute left-14 top-3 z-1000 flex max-h-[calc(100%-6rem)] flex-col gap-2 overflow-y-auto" data-testid="scope-sheets">
    <div
      v-for="c in sheets"
      :key="c.id"
      class="pointer-events-auto w-64 rounded-lg bg-white p-3 text-sm shadow-lg"
      :data-testid="`scope-sheet-${c.id}`"
    >
      <div class="flex items-center gap-1">
        <i :class="['fa-solid', c.kind === 'helicopter' ? 'fa-helicopter' : 'fa-plane']" :style="{ color: sideColor(c.side) }"></i>
        <span class="font-semibold">{{ c.callsign || c.name }}</span>
        <span v-if="c.callsign" class="truncate text-xs text-gray-500">{{ c.name }}</span>
        <button
          class="ml-auto text-gray-400 hover:text-gray-700"
          :title="t(scope.pinned.value.includes(c.id) ? 'scope.unpin' : 'scope.pin')"
          data-testid="scope-pin"
          @click="scope.togglePin(c.id)"
        >
          <i :class="['fa-solid fa-thumbtack', scope.pinned.value.includes(c.id) ? 'text-veaf-600' : '']"></i>
        </button>
        <button
          class="text-gray-400 hover:text-gray-700"
          :title="t('closePanel')"
          @click="scope.pinned.value.includes(c.id) ? scope.togglePin(c.id) : scope.select(null)"
        >
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
      <div v-for="(line, i) in sheetLines(c)" :key="i" class="text-xs text-gray-600">{{ line }}</div>
      <!-- its BRAA lines, the same list as the Radar panel's BRAA tab (FEAT-SITAC-BRAA-ON-SHEET) -->
      <ul v-if="sheetBraa(c).length" class="mt-1 border-t border-gray-100 pt-1 text-xs" data-testid="scope-sheet-braa">
        <li
          v-for="b in sheetBraa(c)"
          :key="b.id"
          class="flex items-start gap-1 py-0.5"
          :class="{ 'text-gray-400': b.lost }"
          :data-braa-line="b.id"
        >
          <i class="fa-solid fa-ruler mt-0.5 text-yellow-500"></i>
          <span class="min-w-0">
            <span class="font-medium">{{ b.outbound ? '→' : '←' }} {{ b.other }}</span>
            <span v-if="b.lost"> ({{ t('scope.lost') }})</span>
            <span v-else-if="b.text" class="block text-gray-600">{{ b.text }}</span>
          </span>
          <button
            class="ml-auto text-gray-400 hover:text-red-600"
            :title="t('scope.delete')"
            :aria-label="t('scope.delete')"
            :data-braa="b.id"
            @click="scope.removeBraa(b.id)"
          >
            <i class="fa-solid fa-trash"></i>
          </button>
        </li>
      </ul>
      <div class="mt-2 flex flex-wrap gap-1">
        <button
          class="btn-secondary px-2 py-0.5 text-xs"
          :class="{ 'ring-1 ring-veaf-500': scope.following.value === c.id }"
          data-testid="scope-follow"
          @click="scope.follow(scope.following.value === c.id ? null : c.id)"
        >
          <i class="fa-solid fa-location-crosshairs mr-1"></i>{{ t(scope.following.value === c.id ? 'scope.unfollow' : 'scope.follow') }}
        </button>
        <button
          class="btn-secondary px-2 py-0.5 text-xs"
          :class="{ 'ring-1 ring-veaf-500': scope.ringsOn.value.includes(c.id) }"
          data-testid="scope-rings"
          @click="scope.toggleRings(c.id)"
        >
          <i class="fa-regular fa-circle-dot mr-1"></i>{{ t('scope.rings') }}
        </button>
        <button
          v-if="radioReady && c.player"
          class="btn-secondary px-2 py-0.5 text-xs"
          :title="t('radio.aircraftHint')"
          data-testid="scope-radio"
          @click="emit('radioTarget', radioOf(c))"
        >
          <i class="fa-solid fa-headset mr-1"></i>{{ t('radio.aircraft') }}
        </button>
      </div>
      <label class="mt-2 flex items-center gap-2 text-xs">
        <span class="text-gray-500">{{ t('scope.blockMode') }}</span>
        <select
          class="input py-0.5 text-xs"
          autocomplete="off"
          data-1p-ignore
          :value="blockMode(c.id)"
          data-testid="scope-block-mode"
          @change="setMode(c.id, ($event.target as HTMLSelectElement).value as 'global' | 'hidden' | 'own')"
        >
          <option v-for="m in ['global', 'hidden', 'own']" :key="m" :value="m">{{ t(`scope.blockMode.${m}`) }}</option>
        </select>
      </label>
      <ContactCardForm v-if="hasCard(c)" :contact="c" :identing="identNow.has(c.id)" :hidden="sheetHidden" />
      <button
        v-if="hidesOnSheet(c)"
        class="mt-1 text-[11px] text-gray-400 hover:text-veaf-600"
        :title="t('scope.sheet.someHiddenHint')"
        data-testid="scope-sheet-hidden"
        @click="scope.sheetSettingsRequest.value = true"
      >
        <i class="fa-solid fa-eye-slash mr-1"></i>{{ t('scope.sheet.someHidden') }}
      </button>
      <div v-if="blockMode(c.id) === 'own'" class="mt-1 grid grid-cols-[auto_1fr_1fr] gap-x-2 text-xs">
        <span></span><span class="text-gray-500">{{ t('scope.blockShort') }}</span><span class="text-gray-500">{{ t('scope.blockFull') }}</span>
        <template v-for="f in BLOCK_FIELDS" :key="f">
          <span>{{ t(`scope.field.${f}`) }}</span>
          <input type="checkbox" autocomplete="off" data-1p-ignore :checked="ownHas(c.id, 'short', f)" @change="toggleOwn(c.id, 'short', f)" />
          <input type="checkbox" autocomplete="off" data-1p-ignore :checked="ownHas(c.id, 'full', f)" @change="toggleOwn(c.id, 'full', f)" />
        </template>
      </div>
    </div>
    <div v-if="gone.length" class="pointer-events-auto w-64 rounded-lg bg-white/80 p-2 text-xs text-gray-500 shadow-sm" data-testid="cards-gone">
      <div class="font-semibold">{{ t('card.absent') }}</div>
      <div class="mb-1 text-[11px]">{{ t('card.absentHint') }}</div>
      <div v-for="g in gone" :key="`${g.player_name}:${g.spawned_at}`" data-testid="card-gone">
        {{ g.callsign || g.player_name }}<span v-if="g.callsign"> · {{ g.player_name }}</span><span v-if="g.mission"> · {{ g.mission }}</span>
      </div>
    </div>
  </div>
</template>

<style>
@keyframes scope-ident-pulse {
  0% {
    box-shadow: 0 0 0 0 rgba(250, 204, 21, 0.9);
  }
  100% {
    box-shadow: 0 0 0 14px rgba(250, 204, 21, 0);
  }
}
.scope-contact.scope-ident {
  border-radius: 9999px;
  animation: scope-ident-pulse 1s ease-out infinite;
}
.scope-contact.scope-selected i {
  filter: drop-shadow(0 0 3px #facc15) drop-shadow(0 0 2px #facc15);
}
.scope-block {
  background: rgba(17, 24, 39, 0.72);
  color: #f9fafb;
  font: 11px/13px ui-monospace, SFMono-Regular, Menlo, monospace;
  padding: 1px 4px;
  border-radius: 3px;
  white-space: nowrap;
  width: auto !important;
  height: auto !important;
  cursor: move;
}
.scope-block .scope-block-full,
.scope-block.scope-block-hover .scope-block-short,
.scope-block:hover .scope-block-short {
  display: none;
}
.scope-block.scope-block-hover .scope-block-full,
.scope-block:hover .scope-block-full {
  display: block;
}
.scope-block .scope-alert {
  color: #f87171;
  font-weight: 700;
}
.scope-braa-target {
  border: 3px solid #facc15;
  border-radius: 9999px;
  box-shadow: 0 0 0 2px rgba(17, 24, 39, 0.8), inset 0 0 0 2px rgba(17, 24, 39, 0.8);
}
.scope-braa-target > span {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 50%;
  transform: translateX(-50%);
  background: rgba(17, 24, 39, 0.8);
  color: #f9fafb;
  font: 11px/13px ui-monospace, SFMono-Regular, Menlo, monospace;
  padding: 1px 4px;
  border-radius: 3px;
  white-space: nowrap;
}
.scope-braa-label {
  width: auto !important;
  height: auto !important;
}
.scope-braa-label > span {
  display: inline-block;
  transform: translate(-50%, -50%);
  background: rgba(17, 24, 39, 0.8);
  color: #facc15;
  font: 11px/13px ui-monospace, SFMono-Regular, Menlo, monospace;
  padding: 1px 4px;
  border-radius: 3px;
  white-space: nowrap;
}
</style>
