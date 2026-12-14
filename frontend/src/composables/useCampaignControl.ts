// The controller's part C on the campaign map (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER 19 to 21): the contact cards of the
// mission run, the VEAF flights list they offer and the campaign's zones. One state for the page (it shows one
// campaign map at a time), shared by the map, the radar's sheets and the zones layer; `resetCampaignControl` gives
// the tests a fresh one. The cards are read again every 10 s, so what another controller writes shows up.
import { ref } from 'vue'
import {
  answerRespawn,
  createCampaignZone,
  deleteCampaignZone,
  getCampaignZones,
  getContactCards,
  getVeafFlights,
  saveContactCard,
  saveContactNote,
  updateCampaignZone,
} from '@/api/campaignControl'
import type {
  CampaignZone,
  CampaignZoneIn,
  ContactCard,
  ContactCardIn,
  ContactCardKey,
  VeafFlight,
} from '@/types/campaignControl'

export const CARDS_POLL_MS = 10_000

export interface ControlBinding {
  key: string
  started: number | null // the sitac's `started`; null: a mission too old to say it, no card
  controller: boolean // controller or game master: writes the cards and the zones
  advanced: boolean // advanced pilot and up: reads the zones
}

function createState() {
  const binding = ref<ControlBinding | null>(null)
  const cards = ref<ContactCard[]>([])
  const flights = ref<VeafFlight[]>([])
  const zones = ref<CampaignZone[]>([])
  const zonesShown = ref(true)
  // the zones layer's tool: drawing a circle or a polygon, or moving a zone (its id)
  const zoneTool = ref<{ kind: 'circle' | 'polygon' } | { kind: 'move'; id: number } | null>(null)
  // the zone a controller clicked, which the zones tool renames, moves or deletes
  const selectedZone = ref<number | null>(null)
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
    const read = await getCampaignZones(b.key)
    if (binding.value === b) zones.value = read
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
      b.advanced === next.advanced
    )
      return
    stop()
    binding.value = next
    cards.value = []
    if (!next) {
      zones.value = []
      selectedZone.value = null
      zoneTool.value = null
      return
    }
    if (b?.key !== next.key) {
      zones.value = []
      selectedZone.value = null
      zoneTool.value = null
    }
    timer = setInterval(() => loadCards().catch(() => {}), CARDS_POLL_MS)
    if (next.controller && !flightsRead) {
      flightsRead = true
      getVeafFlights()
        .then((read) => (flights.value = read))
        .catch(() => (flightsRead = false))
    }
    await Promise.all([loadCards().catch(() => {}), loadZones().catch(() => {})])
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
    if (id == null) await createCampaignZone({ ...zone, key: b.key })
    else await updateCampaignZone(id, { ...zone, key: b.key })
    await loadZones()
  }

  async function removeZone(id: number) {
    const b = binding.value
    if (!b) return
    await deleteCampaignZone(id, b.key)
    if (selectedZone.value === id) selectedZone.value = null
    await loadZones()
  }

  return {
    binding,
    cards,
    flights,
    zones,
    zonesShown,
    zoneTool,
    selectedZone,
    bind,
    stop,
    loadCards,
    saveCard,
    saveNote,
    respawn,
    saveZone,
    removeZone,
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
