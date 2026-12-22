// The controller's scope (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER part B): one state for the page, shared by the switch
// in the toolbar, the layer drawn on the map, its settings and its panel. The page shows one campaign map at a time,
// so the state is a module singleton; `resetCampaignScope` gives the tests a fresh one.
import { computed, ref, shallowRef } from 'vue'
import type { Place } from '@/utils/replayMotion'
import type { CampaignSitac } from '@/types/campaign'
import type { BraaLine, ContactBlock, ScopeContact, ScopePlace, ScopeRef } from '@/utils/campaignScope'
import { followAfter, refLabel } from '@/utils/campaignScope'
import { readPrefs, writeControllerPrefs } from '@/utils/campaignPrefs'
import {
  readContactBlocks,
  readScopeSettings,
  writeContactBlocks,
  writeScopeSettings,
  type ScopeSettings,
} from '@/utils/campaignScopePrefs'

/** A replay feeding the map (FEAT-SITAC-REPLAY-LIVE-TOOLS 01): the SITAC's player, or the live map's timeshift. Its
 * clock is the radar's time, the trails are built from the pictures of its recorded past, and its aircraft move
 * between two recorded frames. */
export interface ScopeReplay {
  /** the moment shown (ms) */
  now(): number
  /** the pictures at these times (ms, ascending); null for a time not read */
  past(times: number[]): (CampaignSitac | null)[]
  /** how many windows were read: a new one may hold a past the trail did not have when it was built */
  reads(): number
  /** whether its clock runs */
  playing(): boolean
  /** where the aircraft of the picture shown are at this very moment, by their recorded place (`placeKey`) */
  places(): Map<string, Place> | null
}

function createState() {
  // real time is on: the switch shows, and the scope draws when switched on
  const available = ref(false)
  const settings = ref<ScopeSettings>(readScopeSettings())
  // under the profile Contrôleur, the switch is another one, on until switched off; the other settings are shared
  const controller = ref(false)
  const controllerRadar = ref(readPrefs().controller?.radar ?? true)
  const radar = computed(() => (controller.value ? controllerRadar.value : settings.value.radar))
  const blocks = ref<Record<string, ContactBlock>>(readContactBlocks())
  // replaced whole at each live read, like `places`: not watched inside
  const contacts = shallowRef<ScopeContact[]>([])
  // the symbols of the ground a BRAA line can be attached to, written by the map as it draws them
  const places = shallowRef<ScopePlace[]>([])
  const selected = ref<string | null>(null)
  const pinned = ref<string[]>([])
  const following = ref<string | null>(null)
  const ringsOn = ref<string[]>([])
  const braaLines = ref<BraaLine[]>([])
  // a request of the panel for the map: centre on this contact once (the map clears it)
  const focusRequest = ref<string | null>(null)
  // a request of a sheet's « some fields are hidden » line: open where its fields are set (the workspace, then the
  // Radar panel when it opens on its « Fiches » tab, clear it)
  const sheetSettingsRequest = ref(false)
  // null live: the radar's time is the real one
  const replay = shallowRef<ScopeReplay | null>(null)
  let nextLine = 1
  return {
    replay,
    /** The radar's time (ms): the replay's clock, or now. */
    now(): number {
      return replay.value ? replay.value.now() : Date.now()
    },
    available,
    settings,
    blocks,
    contacts,
    places,
    selected,
    pinned,
    following,
    ringsOn,
    braaLines,
    focusRequest,
    sheetSettingsRequest,
    controller,
    radar,
    on: computed(() => available.value && radar.value),
    change(patch: Partial<ScopeSettings>) {
      settings.value = { ...settings.value, ...patch }
      writeScopeSettings(settings.value)
    },
    setRadar(on: boolean) {
      if (controller.value) {
        controllerRadar.value = on
        writeControllerPrefs({ radar: on })
        return
      }
      settings.value = { ...settings.value, radar: on }
      writeScopeSettings(settings.value)
    },
    /** A contact's own block choice; `null` sends it back to the global one. */
    setBlock(id: string, block: ContactBlock | null) {
      const next = { ...blocks.value }
      if (block) next[id] = block
      else delete next[id]
      blocks.value = next
      writeContactBlocks(next)
    },
    select(id: string | null) {
      selected.value = id
    },
    togglePin(id: string) {
      pinned.value = pinned.value.includes(id) ? pinned.value.filter((p) => p !== id) : [...pinned.value, id]
    },
    toggleRings(id: string) {
      ringsOn.value = ringsOn.value.includes(id) ? ringsOn.value.filter((p) => p !== id) : [...ringsOn.value, id]
    },
    follow(id: string | null) {
      following.value = followAfter(following.value, id ? { kind: 'follow', id } : { kind: 'unfollow' })
    },
    pan() {
      following.value = followAfter(following.value, { kind: 'pan' })
    },
    /** The live tick: keeps what still points at a contact of the feed. */
    feed(list: ScopeContact[]) {
      contacts.value = list
      const ids = list.map((c) => c.id)
      following.value = followAfter(following.value, { kind: 'feed', ids })
      if (selected.value && !ids.includes(selected.value)) selected.value = null
      // a new array only when something went: the layer redraws on these, and the feed ticks every second
      const keep = (list: string[]) => (list.every((p) => ids.includes(p)) ? list : list.filter((p) => ids.includes(p)))
      pinned.value = keep(pinned.value)
      ringsOn.value = keep(ringsOn.value)
    },
    addBraa(from: ScopeRef, to: ScopeRef) {
      const name = (ref: ScopeRef) => refLabel(ref, contacts.value, places.value, '')
      braaLines.value = [...braaLines.value, { id: nextLine++, from, to, lostAt: null, names: { from: name(from), to: name(to) } }]
    },
    /** Leaving the map (another campaign, another page): nothing points at its contacts or places any more. */
    clear() {
      contacts.value = []
      places.value = []
      selected.value = null
      pinned.value = []
      following.value = null
      ringsOn.value = []
      braaLines.value = []
    },
    removeBraa(id: number) {
      braaLines.value = braaLines.value.filter((l) => l.id !== id)
    },
  }
}

export type CampaignScope = ReturnType<typeof createState>
let state: CampaignScope | null = null

export function useCampaignScope(): CampaignScope {
  if (!state) state = createState()
  return state
}

export function resetCampaignScope(): void {
  state = null
}
