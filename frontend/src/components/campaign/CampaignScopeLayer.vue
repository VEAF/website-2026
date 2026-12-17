<script setup lang="ts">
// The controller's scope on the campaign map (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER part B, after LotATC): while real
// time and the « Radar » switch are on, each aircraft of the live table gets its icon turned along its heading, its
// speed vector with minute marks, its trail and its data block; a selected contact gets a sheet (pinned, followed,
// range rings); a Ctrl + right-drag (a long press on touch) draws a BRAA line between two references. Its markers
// live across the live ticks (moved, not rebuilt), so a click, a hover or a drag survives the next second.
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import L from 'leaflet'
import type { CampaignSitac, LatLon } from '@/types/campaign'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useCampaignScope } from '@/composables/useCampaignScope'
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
  magneticVariation,
  minuteMarks,
  nearestRef,
  NAUTICAL_MILE,
  ownBullseye,
  RANGE_RINGS_NM,
  refLabel,
  resolveRef,
  sameRef,
  scopeContacts,
  updateTrails,
  vectorEnd,
  winchester,
  BLOCK_FIELDS,
  type BlockField,
  type BlockLevel,
  type ScopeContact,
  type ScopeRef,
  type TrailPoint,
} from '@/utils/campaignScope'
import type { DistanceUnit } from '@/utils/mapTools'
import type { MapRadioTarget } from '@/utils/radioShortcut'
import { speakingPlayers, type Speaker } from '@/utils/campaignSpeaking'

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
const braaGroup = L.layerGroup()
const dragGroup = L.layerGroup()
const SNAP_PX = 30
const DEFAULT_OFFSET = L.point(18, -34)

interface Entry {
  kind: string
  side: string
  icon: L.Marker
  block: L.Marker
  vector: L.Polyline
  marks: L.LayerGroup
  trail: L.Polyline
  leader: L.Polyline
  rings: L.LayerGroup
  report: L.LayerGroup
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

const layersOf = (e: Entry): L.Layer[] => [e.icon, e.block, e.vector, e.marks, e.trail, e.leader, e.rings, e.report]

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
      const contact = byId(c.id)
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
    marks: L.layerGroup(),
    trail: L.polyline([], { color, weight: 2, opacity: 0.5, dashArray: '2, 4', interactive: false }),
    leader: L.polyline([], { color, weight: 1, opacity: 0.8, interactive: false }),
    rings: L.layerGroup(),
    report: L.layerGroup(),
  }
  for (const layer of layersOf(entry)) group.addLayer(layer)
  return entry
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
    el.classList.toggle('campaign-speaking', talking.has(c.name))
    el.classList.toggle('campaign-speaking-guard', talking.get(c.name) === true)
  }
}

function radioOf(c: ScopeContact): MapRadioTarget {
  return { kind: 'aircraft', player: c.name, unitName: c.id.startsWith('player:') ? null : c.id, side: c.side }
}

function setHover(id: string | null) {
  hovered = id
  for (const [key, e] of entries) e.block.getElement()?.classList.toggle('scope-block-hover', key === id)
}

function draw() {
  const s = scope.settings.value
  const contacts = scope.contacts.value
  const now = Date.now()
  updateTrails(trails, contacts, now, s.trailSeconds, s.trailInterval)
  const lit = identLit(identSeen, contacts, now)
  const placed: L.Bounds[] = []
  const present = new Set<string>()
  for (const c of contacts) {
    const opacity = opacityOf(c)
    if (opacity == null) continue
    present.add(c.id)
    // a pilot who changed aircraft or side under the same id gets a new icon
    const known = entries.get(c.id)
    if (known && (known.kind !== c.kind || known.side !== c.side)) remove(c.id)
    const e = entries.get(c.id) ?? create(c)
    entries.set(c.id, e)
    // the icon: moved, turned, faded, ringed when selected
    e.icon.setLatLng(c.pos)
    const glyph = e.icon.getElement()?.querySelector('i')
    if (glyph) glyph.style.transform = `rotate(${turnOf(c)}deg)`
    e.icon.setOpacity(opacity)
    e.icon.getElement()?.classList.toggle('scope-selected', scope.selected.value === c.id)
    // IDENT: the icon pulses while the pilot squawks it, and 5 s at least
    e.icon.getElement()?.classList.toggle('scope-ident', lit.has(c.id))
    // the speed vector, its minute marks and the trail
    const end = vectorEnd(c.pos, c.heading, c.speed, s.vectorSeconds)
    e.vector.setLatLngs(end ? [c.pos, end] : []).setStyle({ opacity })
    e.marks.clearLayers()
    if (s.minuteMarks)
      for (const m of minuteMarks(c.pos, c.heading, c.speed, s.vectorSeconds))
        e.marks.addLayer(L.circleMarker(m, { radius: 2, color: sideColor(c.side), opacity, fillOpacity: opacity, interactive: false }))
    const trail = s.trailSeconds ? (trails.get(c.id) ?? []).map((p) => p.pos) : []
    e.trail.setLatLngs(trail.length ? [...trail, c.pos] : []).setStyle({ opacity: opacity * 0.5 })
    // range rings
    e.rings.clearLayers()
    if (scope.ringsOn.value.includes(c.id))
      for (const nm of RANGE_RINGS_NM)
        e.rings.addLayer(
          L.circle(c.pos, { radius: nm * NAUTICAL_MILE, color: sideColor(c.side), weight: 1, dashArray: '4, 6', fill: false, interactive: false }),
        )
    // the report circle of the pilot's contact card (part C), saved or not: where the reader can open one, and so hide it
    e.report.clearLayers()
    const opens = hasCard(c) && control.binding.value?.started != null && c.spawnedAt != null
    const card = opens ? cardSettings(cardOf(control.cards.value, c.name, c.spawnedAt), s.cards, c.type) : null
    if (card?.showCircle.value)
      e.report.addLayer(
        L.circle(c.pos, {
          radius: card.reportDistance.value * NAUTICAL_MILE,
          color: '#facc15',
          weight: 1,
          dashArray: '2, 6',
          fill: false,
          opacity,
          interactive: false,
        }),
      )
    // the block, beside its icon and never over it; pushed further out (with a leader line) when it would cover
    // another block
    const html = blockHtml(c)
    const blockEl = e.block.getElement()
    if (html == null) {
      e.block.setOpacity(0)
      if (blockEl) blockEl.style.pointerEvents = 'none'
      e.leader.setLatLngs([])
      continue
    }
    e.block.setOpacity(opacity)
    if (blockEl) {
      blockEl.style.pointerEvents = ''
      if (blockEl.innerHTML !== html) blockEl.innerHTML = html
      blockEl.classList.toggle('scope-block-hover', hovered === c.id)
    }
    if (dragging === c.id) continue
    const origin = props.map.latLngToContainerPoint(c.pos)
    const dragged = offsets.get(c.id)
    let offset = dragged ?? DEFAULT_OFFSET
    const size = blockEl ? L.point(blockEl.offsetWidth || 60, blockEl.offsetHeight || 16) : L.point(60, 16)
    let box = L.bounds(origin.add(offset), origin.add(offset).add(size))
    for (let tries = 0; !dragged && tries < 6 && placed.some((b) => b.intersects(box)); tries++) {
      offset = offset.multiplyBy(1.5)
      box = L.bounds(origin.add(offset), origin.add(offset).add(size))
    }
    placed.push(box)
    const at = props.map.containerPointToLatLng(origin.add(offset))
    e.block.setLatLng(at)
    e.leader.setLatLngs(offset === DEFAULT_OFFSET ? [] : [c.pos, at]).setStyle({ opacity: opacity * 0.8 })
  }
  for (const id of [...entries.keys()]) if (!present.has(id)) remove(id)
  for (const id of [...offsets.keys()]) if (!contacts.some((c) => c.id === id)) offsets.delete(id)
  drawBraa()
  applySpeaking()
  const followed = scope.following.value ? byId(scope.following.value) : null
  if (followed) props.map.panTo(followed.pos, { animate: false })
}

// --- BRAA

function refPos(ref: ScopeRef) {
  return resolveRef(ref, scope.contacts.value, scope.places.value)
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
  if (age) scope.braaLines.value = ageBraaLines(scope.braaLines.value, scope.contacts.value, scope.places.value, Date.now())
  braaGroup.clearLayers()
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
    L.polyline([ends.a, ends.b], { color: '#facc15', weight: 2, dashArray: lost ? '4, 8' : undefined, opacity: lost ? 0.6 : 1, interactive: false }).addTo(braaGroup)
    const mid = L.latLng((ends.a[0] + ends.b[0]) / 2, (ends.a[1] + ends.b[1]) / 2)
    L.marker(mid, {
      icon: L.divIcon({ className: 'scope-braa-label', html: `<span>${escapeHtml(lost ? t('scope.lost') : ends.text)}</span>`, iconSize: undefined }),
      interactive: false,
      pane: 'scopeBlockPane',
    }).addTo(braaGroup)
  }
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
    ...scope.contacts.value.filter((c) => opacityOf(c) != null).map((c) => ({ ref: { kind: 'contact', id: c.id } as ScopeRef, pos: c.pos })),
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
// A finger's events go to the element it first touched, even once the live tick drew the ground's symbols again and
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
  braaGroup.addTo(props.map)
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
  braaGroup.remove()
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
watch(() => [scope.settings.value, scope.blocks.value, scope.selected.value, scope.ringsOn.value, props.unit], draw, { deep: true })
watch(scope.focusRequest, (id) => {
  const c = id ? byId(id) : null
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

function sheetLines(c: ScopeContact): string[] {
  const bull = ownBullseye(props.sitac)
  return [
    [c.type, t(`side.${c.side}`, {}, c.side)].filter(Boolean).join(' · '),
    [
      c.altitude != null ? formatFlightLevel(c.altitude, props.unit, c.pressureAltitude) : '',
      c.speed != null ? formatSpeed(c.speed, props.unit) : '',
      c.heading != null ? `${formatHeading(c.heading)}°` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    c.group ? t('unitGroup', { name: c.group }) : '',
    c.detected === false ? t('unitDetected') : '',
    c.fuel != null ? `${t('scope.field.fuel')} ${formatFuel(c.fuel)}` : '',
    c.weapons ? `${t('scope.field.weapons')} ${formatWeapons(c.weapons)}` : '',
    bullseyeReadout(bull, c.pos, props.unit, variation.value, scope.settings.value.magnetic) ?? '',
  ].filter(Boolean)
}

/** The BRAA lines of a contact, for its sheet: the other end, the line's reading, whether its contact was lost. */
function sheetBraa(c: ScopeContact) {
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
      <ContactCardForm v-if="hasCard(c)" :contact="c" :identing="identNow.has(c.id)" />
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
