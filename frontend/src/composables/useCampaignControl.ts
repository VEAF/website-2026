// The controller's part C on the campaign map (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER 19 to 21): the contact cards of the
// mission run, the VEAF flights list they offer, the campaign's zones and, on a server's map, the tactical notes. One state for the page (it shows one
// campaign map at a time), shared by the map, the radar's sheets and the zones layer; `resetCampaignControl` gives
// the tests a fresh one. The cards are read again every 10 s, so what another controller writes shows up.
import { ref } from 'vue'
import axios from 'axios'
import {
  answerRespawn,
  createCampaignZone,
  createMapNote,
  deleteCampaignZone,
  deleteMapNote,
  getCampaignZones,
  getContactCards,
  getMapNotes,
  getVeafFlights,
  saveContactCard,
  saveContactNote,
  updateCampaignZone,
  updateMapNote,
} from '@/api/campaignControl'
import type {
  CampaignZone,
  CampaignZoneIn,
  ContactCard,
  ContactCardIn,
  ContactCardKey,
  MapNote,
  MapNoteIn,
  MapNoteList,
  Side,
  VeafFlight,
} from '@/types/campaignControl'
import { ActionRefused } from '@/utils/campaignActions'

export const CARDS_POLL_MS = 10_000

export interface ControlBinding {
  key: string
  started: number | null // the sitac's `started`; null: a mission too old to say it, no card
  controller: boolean // controller or game master, under a profile that has his tools: writes the cards and the zones
  advanced: boolean // advanced pilot and up: reads the zones
  // a server's map only (VMCT FEAT-SITAC-LIVE-FEEDBACK): the side its zones and tactical notes are read and written
  // for, and the theatre the notes belong to; a campaign has neither
  side?: Side | null
  theatre?: string | null
  // a recording shown under a controller's profile (VMCT FEAT-SITAC-REPLAY-LIVE-TOOLS 04): what his profile shows, the
  // Radar panel's « Fiches » tab among it, but never a tool (`controller` stays false)
  reviews?: boolean
}

function createState() {
  const binding = ref<ControlBinding | null>(null)
  const cards = ref<ContactCard[]>([])
  const flights = ref<VeafFlight[]>([])
  const zones = ref<CampaignZone[]>([])
  const notes = ref<MapNote[]>([])
  const zonesShown = ref(true)
  // the zones layer's tool: drawing a circle or a polygon, or moving a zone (its id)
  const zoneTool = ref<{ kind: 'circle' | 'polygon' } | { kind: 'move'; id: number } | null>(null)
  // the zone a controller clicked, which the zones tool renames, moves or deletes
  const selectedZone = ref<number | null>(null)
  // counts the reads refused for their side: a pilot who changed slot (VMCT FEAT-SITAC-PILOT-SIDE-BY-SLOT). The page
  // then asks which side is his
  const sideRefused = ref(0)
  // the zones on the map are not those of the binding: their last read failed, or their side was refused
  let zonesMissing = false
  let timer: ReturnType<typeof setInterval> | null = null
  let flightsRead = false

  async function loadCards() {
    const b = binding.value
    if (!b || b.started == null) {
      cards.value = []
      return
    }
    const read = await getContactCards(b.key, b.started)
    // a binding changed while the answer travelled: the answer is the old campaign's or run's
    if (binding.value === b) cards.value = read
  }

  async function loadZones() {
    const b = binding.value
    if (!b?.advanced) {
      zones.value = []
      return
    }
    zonesMissing = true
    const read = await orRefused(b, getCampaignZones(b.key, b.side))
    if (binding.value === b) {
      zones.value = read
      zonesMissing = false
    }
  }

  /** A read whose side the backend refuses takes the notes and the zones of that side off the map; any other failure
   * keeps them. */
  async function orRefused<T>(b: ControlBinding | null, read: Promise<T>): Promise<T> {
    try {
      return await read
    } catch (e) {
      if (binding.value === b && axios.isAxiosError(e) && e.response?.data?.detail?.reason === 'side_forbidden') {
        notes.value = []
        zones.value = []
        zonesMissing = true
        sideRefused.value++
      }
      throw e
    }
  }

  // each read and write of the notes answers the whole list: the last one asked is the one shown
  let notesAsked = 0
  type NotesBinding = ControlBinding & { side: Side; theatre: string }
  function notesBinding(): NotesBinding | null {
    const b = binding.value
    return b?.advanced && b.side && b.theatre ? { ...b, side: b.side, theatre: b.theatre } : null
  }
  async function takeNotes(target: NotesBinding, asked: (b: NotesBinding) => Promise<MapNoteList>) {
    const b = binding.value
    const turn = ++notesAsked
    const read = await asked(target)
    if (binding.value === b && turn === notesAsked) notes.value = read.notes
    return read.drawn
  }
  async function loadNotes() {
    const target = notesBinding()
    if (target) await orRefused(binding.value, takeNotes(target, (b) => getMapNotes(b.key, b.theatre, b.side)))
    else notes.value = []
  }
  /** A write with nowhere to go is refused, never taken for done: the theatre is unknown until a mission runs. */
  async function writeNotes(asked: (b: NotesBinding) => Promise<MapNoteList>) {
    const target = notesBinding()
    if (!target) throw new ActionRefused('no_theatre')
    return takeNotes(target, asked)
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  /** Follow a campaign and a mission run; a call with the same values changes nothing. */
  async function bind(next: ControlBinding | null) {
    const b = binding.value
    if (
      b &&
      next &&
      b.key === next.key &&
      b.started === next.started &&
      b.controller === next.controller &&
      b.advanced === next.advanced &&
      b.side === next.side &&
      b.theatre === next.theatre
    )
      return
    stop()
    binding.value = next
    zonesMissing = false
    cards.value = []
    if (!next) {
      zones.value = []
      notes.value = []
      selectedZone.value = null
      zoneTool.value = null
      return
    }
    if (b?.key !== next.key || b.side !== next.side || b.theatre !== next.theatre) {
      zones.value = []
      notes.value = []
      selectedZone.value = null
      zoneTool.value = null
    }
    // the tools go with the controller's profiles: none stays in hand under another
    if (!next.controller) {
      selectedZone.value = null
      zoneTool.value = null
    }
    timer = setInterval(() => {
      loadCards().catch(() => {})
      loadNotes().catch(() => {})
      if (zonesMissing) loadZones().catch(() => {})
    }, CARDS_POLL_MS)
    if (next.controller && !flightsRead) {
      flightsRead = true
      getVeafFlights()
        .then((read) => (flights.value = read))
        .catch(() => (flightsRead = false))
    }
    await Promise.all([loadCards().catch(() => {}), loadZones().catch(() => {}), loadNotes().catch(() => {})])
  }

  /** The SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03): the objects as a recording kept them, read by the map
   * as the live ones, with nothing read from the site nor written to it. A binding never controller: no tool. */
  function showRecorded(
    next: ControlBinding,
    objects: { zones: CampaignZone[]; notes: MapNote[]; cards: ContactCard[] },
  ) {
    stop()
    binding.value = { ...next, controller: false, reviews: next.controller }
    zones.value = objects.zones
    notes.value = objects.notes
    cards.value = objects.cards
    zonesMissing = false
    selectedZone.value = null
    zoneTool.value = null
  }

  function cardKey(player: string, spawnedAt: number): ContactCardKey | null {
    const b = binding.value
    return b && b.started != null ? { key: b.key, started: b.started, player_name: player, spawned_at: spawnedAt } : null
  }

  async function saveCard(player: string, spawnedAt: number, fields: Omit<ContactCardIn, keyof ContactCardKey>) {
    const key = cardKey(player, spawnedAt)
    if (!key) return
    await saveContactCard({ ...key, ...fields })
    await loadCards()
  }

  async function saveNote(player: string, spawnedAt: number, text: string) {
    const key = cardKey(player, spawnedAt)
    if (!key) return
    await saveContactNote(key, text)
    await loadCards()
  }

  async function respawn(player: string, fromSpawnedAt: number, toSpawnedAt: number, keep: boolean) {
    const b = binding.value
    if (!b || b.started == null) return
    await answerRespawn({
      key: b.key,
      started: b.started,
      player_name: player,
      from_spawned_at: fromSpawnedAt,
      to_spawned_at: toSpawnedAt,
      keep,
    })
    await loadCards()
  }

  async function saveZone(zone: Omit<CampaignZoneIn, 'key'>, id?: number) {
    const b = binding.value
    if (!b) return
    const body = { ...zone, key: b.key, ...(b.side ? { side: b.side } : {}) }
    if (id == null) await createCampaignZone(body)
    else await updateCampaignZone(id, body)
    await loadZones()
  }

  async function removeZone(id: number) {
    const b = binding.value
    if (!b) return
    await deleteCampaignZone(id, b.key)
    if (selectedZone.value === id) selectedZone.value = null
    await loadZones()
  }

  /** Write a tactical note, or change one (`id`); true when the running mission got it for its F10 map. Throws when it
   * is not stored. */
  async function saveMapNote(note: Pick<MapNoteIn, 'kind' | 'text' | 'lat' | 'lon'>, id?: number): Promise<boolean> {
    const drawn = await writeNotes((b) => {
      const body = { ...note, key: b.key, theatre: b.theatre, side: b.side }
      return id == null ? createMapNote(body) : updateMapNote(id, body)
    })
    return drawn === true
  }

  async function removeMapNote(id: number): Promise<void> {
    await writeNotes((b) => deleteMapNote(id, b.key))
  }

  return {
    binding,
    cards,
    flights,
    zones,
    notes,
    zonesShown,
    zoneTool,
    selectedZone,
    sideRefused,
    bind,
    showRecorded,
    stop,
    loadCards,
    saveCard,
    saveNote,
    respawn,
    saveZone,
    removeZone,
    loadNotes,
    saveMapNote,
    removeMapNote,
  }
}

let state: ReturnType<typeof createState> | null = null

export function useCampaignControl() {
  if (!state) state = createState()
  return state
}

export function resetCampaignControl() {
  state?.stop()
  state = null
}
