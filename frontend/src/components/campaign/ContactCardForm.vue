<script setup lang="ts">
// A players' side pilot's contact card (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER 19), in his radar sheet, for a controller
// or the game master: callsign (a VEAF flight and its number, or free text), mission, zone, report distance and
// coordinate format, the report circle, and the reader's own notes. A setting is saved on the card only once set by hand
// there: else the form shows the reader's common setting, or the aircraft type's value. When the pilot spawned again, the card first asks
// whether to take his old card back or start afresh. The fields the reader hides on his sheets (FEAT-SITAC-CARD-CONTENT)
// are not shown, and a save leaves them out: the card keeps what another controller wrote there.
import { computed, ref, watch } from 'vue'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useCampaignScope } from '@/composables/useCampaignScope'
import { useToast } from '@/composables/useToast'
import {
  CARD_MISSIONS,
  cardOf,
  cardSettings,
  flightsFor,
  formatCardPosition,
  MAX_REPORT_DISTANCE,
  mode3Of,
  respawnQuestion,
} from '@/utils/campaignControl'
import type { ScopeContact, SheetField } from '@/utils/campaignScope'
import { COORD_FORMATS, type ContactCardIn, type CoordFormat } from '@/types/campaignControl'
import CardSettingSource from './CardSettingSource.vue'

const props = defineProps<{ contact: ScopeContact; identing?: boolean; hidden?: ReadonlySet<SheetField> }>()
const { t } = useCampaignMessages()
const toast = useToast()
const control = useCampaignControl()
const scope = useCampaignScope()

const FREE = ''
const shows = (field: SheetField) => !props.hidden?.has(field)

const player = computed(() => props.contact.name)
const spawnedAt = computed(() => props.contact.spawnedAt)
const card = computed(() => cardOf(control.cards.value, player.value, spawnedAt.value))
const question = computed(() => respawnQuestion(control.cards.value, player.value, spawnedAt.value))
const flights = computed(() => flightsFor(control.flights.value, props.contact.type))
const noRun = computed(() => control.binding.value?.started == null || spawnedAt.value == null)

// the form, filled from the card (or the slot callsign) when the pilot or his card changes
const flight = ref(FREE)
const number = ref('')
const freeCallsign = ref('')
const mission = ref('')
const zone = ref('')
// the settings changed here over the card's (null: given back), the only ones a save writes
type ByHand = Pick<ContactCardIn, 'report_distance' | 'coord_format' | 'show_circle'>
const changed = ref<ByHand>({})
const settings = computed(() => cardSettings({ ...card.value, ...changed.value }, scope.settings.value.cards, props.contact.type))
// the distance as it is typed: cleared for another, it does not fill up again at once
const typedDistance = ref<string | null>(null)
const notes = ref('')
const saving = ref(false)

function splitCallsign(callsign: string) {
  const known = control.flights.value
    .map((f) => f.name)
    .sort((a, b) => b.length - a.length)
    .find((name) => callsign === name || callsign.startsWith(`${name} `))
  if (known) {
    flight.value = known
    number.value = callsign.slice(known.length).trim()
    freeCallsign.value = ''
  } else {
    flight.value = FREE
    number.value = ''
    freeCallsign.value = callsign
  }
}

function fill() {
  const c = card.value
  splitCallsign(c?.callsign ?? props.contact.slotCallsign ?? '')
  mission.value = c?.mission ?? ''
  zone.value = c?.zone ?? ''
  changed.value = {}
  typedDistance.value = null
  notes.value = c?.note ?? ''
}

// refilled for another pilot or spawn, and when the card itself changes (another controller saved it); not on each
// live tick, which would wipe what is being typed
watch(
  () => [player.value, spawnedAt.value, JSON.stringify(card.value ?? null), control.flights.value.length],
  fill,
  { immediate: true },
)

const callsign = computed(() =>
  flight.value === FREE ? freeCallsign.value.trim() : [flight.value, number.value.trim()].filter(Boolean).join(' '),
)
const position = computed(() => formatCardPosition(props.contact.pos, settings.value.coordFormat.value))
const mode3 = computed(() => mode3Of(props.contact.iff))

/** True once saved; a failure is told. */
async function save(): Promise<boolean> {
  if (spawnedAt.value == null) return false
  saving.value = true
  // read before the card comes back changed, which fills the form again
  const typed = notes.value
  const noteToSave = shows('notes') && typed.trim() !== (card.value?.note ?? '')
  try {
    // a hidden field is left out: the card keeps its value (FEAT-SITAC-CARD-CONTENT, D7)
    await control.saveCard(player.value, spawnedAt.value, {
      callsign: callsign.value || null,
      ...(shows('mission') ? { mission: mission.value.trim() || null } : {}),
      ...(shows('zone') ? { zone: zone.value.trim() || null } : {}),
      ...(shows('report') ? changed.value : {}),
    })
    changed.value = {}
    if (noteToSave) await control.saveNote(player.value, spawnedAt.value, typed)
    toast.success(t('card.saved'))
    return true
  } catch (e) {
    toast.error(e)
    return false
  } finally {
    saving.value = false
  }
}

async function answer(keep: boolean) {
  const old = question.value
  if (!old || spawnedAt.value == null) return
  try {
    await control.respawn(player.value, old.spawned_at, spawnedAt.value, keep)
  } catch (e) {
    toast.error(e)
  }
}

function set(patch: ByHand) {
  changed.value = { ...changed.value, ...patch }
}

/** Forget a change made here: the card's own value shows again. */
function forget(name: keyof ByHand) {
  const { [name]: _, ...others } = changed.value
  changed.value = others
}

function typeDistance(event: Event) {
  const raw = (event.target as HTMLInputElement).value
  typedDistance.value = raw
  set({ report_distance: raw === '' ? null : Number(raw) })
}

// the circle shows at once
async function toggleCircle() {
  set({ show_circle: !settings.value.showCircle.value })
  if (!(await save())) forget('show_circle')
}

/** Give a setting back to the common one, or to the type's: saved at once, when the card holds it. */
async function unset(name: keyof ByHand) {
  if (name === 'report_distance') typedDistance.value = null
  if (card.value?.[name] == null) return forget(name)
  set({ [name]: null })
  if (!(await save())) forget(name)
}
</script>

<template>
  <div class="mt-2 border-t pt-2 text-xs" data-testid="contact-card">
    <div class="mb-1 font-semibold text-gray-700">{{ t('card.title') }}</div>
    <div v-if="shows('transponder')" :class="['mb-1', identing ? 'font-semibold text-amber-600' : 'text-gray-600']" data-testid="card-transponder">
      {{ mode3 ? t('card.transponder', { code: mode3 }) : t('card.transponderOff') }}
      <span v-if="identing" class="ml-1 rounded-sm bg-amber-100 px-1">{{ t('scope.ident') }}</span>
    </div>
    <div v-if="shows('position')" class="mb-1 font-mono text-gray-700" data-testid="card-position">{{ position }}</div>

    <p v-if="noRun" class="text-gray-500" data-testid="card-no-run">{{ t('card.noRun') }}</p>
    <template v-else>
      <div v-if="question" class="mb-2 rounded-sm bg-amber-50 p-2 text-amber-900" data-testid="card-respawn">
        <div>{{ t('card.respawn', { callsign: question.callsign || player }) }}</div>
        <div class="mt-1 flex gap-1">
          <button class="btn-primary px-2 py-0.5 text-xs" data-testid="card-keep" @click="answer(true)">
            {{ t('card.keep') }}
          </button>
          <button class="btn-secondary px-2 py-0.5 text-xs" data-testid="card-fresh" @click="answer(false)">
            {{ t('card.fresh') }}
          </button>
        </div>
      </div>

      <label class="block text-gray-500">{{ t('card.callsign') }}</label>
      <div class="flex gap-1">
        <select v-model="flight" :aria-label="t('card.callsign')" class="input py-0.5 text-xs" autocomplete="off" data-1p-ignore data-testid="card-flight">
          <option :value="FREE">{{ t('card.freeText') }}</option>
          <option v-for="f in flights" :key="f.id" :value="f.name">{{ f.name }}</option>
        </select>
        <input
          v-if="flight !== FREE"
          v-model="number"
          class="input w-16 py-0.5 text-xs"
          :placeholder="t('card.number')"
          maxlength="8"
          autocomplete="off"
          data-1p-ignore
          data-testid="card-number"
        />
        <input
          v-else
          v-model="freeCallsign"
          :aria-label="t('card.callsign')"
          class="input w-full py-0.5 text-xs"
          maxlength="64"
          autocomplete="off"
          data-1p-ignore
          data-testid="card-free-callsign"
        />
      </div>
      <div v-if="contact.slotCallsign" class="text-gray-400">{{ t('card.slotCallsign', { callsign: contact.slotCallsign }) }}</div>

      <div class="mt-1 grid grid-cols-2 gap-1">
        <label v-if="shows('mission')" class="flex flex-col text-gray-500">
          {{ t('card.mission') }}
          <input
            v-model="mission"
            :list="`card-missions-${contact.id}`"
            class="input py-0.5 text-xs text-gray-900"
            maxlength="64"
            autocomplete="off"
            data-1p-ignore
            data-testid="card-mission"
          />
          <datalist :id="`card-missions-${contact.id}`">
            <option v-for="m in CARD_MISSIONS" :key="m" :value="m"></option>
          </datalist>
        </label>
        <label v-if="shows('zone')" class="flex flex-col text-gray-500">
          {{ t('card.zone') }}
          <input
            v-model="zone"
            :list="`card-zones-${contact.id}`"
            class="input py-0.5 text-xs text-gray-900"
            maxlength="64"
            autocomplete="off"
            data-1p-ignore
            data-testid="card-zone"
          />
          <datalist :id="`card-zones-${contact.id}`">
            <option v-for="z in control.zones.value" :key="z.id" :value="z.name"></option>
          </datalist>
        </label>
        <div v-if="shows('report')" class="flex flex-col justify-end">
          <label class="flex flex-col text-gray-500">
            {{ t('card.reportDistance') }}
            <input
              :value="typedDistance ?? settings.reportDistance.value"
              type="number"
              min="1"
              :max="MAX_REPORT_DISTANCE"
              class="input py-0.5 text-xs text-gray-900"
              autocomplete="off"
              data-1p-ignore
              data-testid="card-distance"
              @input="typeDistance"
              @change="typedDistance = null"
            />
          </label>
          <CardSettingSource :from="settings.reportDistance.from" name="distance" @unset="unset('report_distance')" />
        </div>
        <div v-if="shows('report')" class="flex flex-col justify-end">
          <label class="flex flex-col text-gray-500">
            {{ t('card.coordFormat') }}
            <select
              :value="settings.coordFormat.value"
              class="input py-0.5 text-xs text-gray-900"
              autocomplete="off"
              data-1p-ignore
              data-testid="card-format"
              @change="set({ coord_format: ($event.target as HTMLSelectElement).value as CoordFormat })"
            >
              <option v-for="f in COORD_FORMATS" :key="f" :value="f">{{ t(`card.coord.${f}`) }}</option>
            </select>
          </label>
          <CardSettingSource :from="settings.coordFormat.from" name="format" @unset="unset('coord_format')" />
        </div>
      </div>
      <div v-if="shows('report')" class="mt-1 flex items-center justify-between gap-1">
        <label class="flex items-center gap-1">
          <input
            type="checkbox"
            :checked="settings.showCircle.value"
            autocomplete="off"
            data-1p-ignore
            data-testid="card-circle"
            @change="toggleCircle"
          />
          {{ t('card.circle') }}
        </label>
        <CardSettingSource :from="settings.showCircle.from" name="circle" @unset="unset('show_circle')" />
      </div>
      <template v-if="shows('notes')">
        <label class="mt-1 block text-gray-500">{{ t('card.notes') }}</label>
        <textarea
          v-model="notes"
          :aria-label="t('card.notes')"
          class="input w-full py-0.5 text-xs"
          rows="2"
          maxlength="4000"
          autocomplete="off"
          data-1p-ignore
          data-testid="card-notes"
        ></textarea>
      </template>
      <button class="btn-primary mt-1 px-2 py-0.5 text-xs" :disabled="saving" data-testid="card-save" @click="save">
        {{ t('card.save') }}
      </button>
    </template>
  </div>
</template>
