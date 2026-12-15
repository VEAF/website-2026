<script setup lang="ts">
// A players' side pilot's contact card (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER 19), in his radar sheet, for a controller
// or the game master: callsign (a VEAF flight and its number, or free text), mission, zone, report distance and
// coordinate format, the report circle, and the reader's own notes. When the pilot spawned again, the card first asks
// whether to take his old card back or start afresh.
import { computed, ref, watch } from 'vue'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useToast } from '@/composables/useToast'
import {
  CARD_MISSIONS,
  cardOf,
  defaultParams,
  flightsFor,
  formatCardPosition,
  mode3Of,
  respawnQuestion,
} from '@/utils/campaignControl'
import type { ScopeContact } from '@/utils/campaignScope'
import type { CoordFormat } from '@/types/campaignControl'

const props = defineProps<{ contact: ScopeContact; identing?: boolean }>()
const { t } = useCampaignMessages()
const toast = useToast()
const control = useCampaignControl()

const FREE = ''
const COORD_FORMATS: CoordFormat[] = ['mgrs', 'ddm', 'dms']

const player = computed(() => props.contact.name)
const spawnedAt = computed(() => props.contact.spawnedAt)
const card = computed(() => cardOf(control.cards.value, player.value, spawnedAt.value))
const question = computed(() => respawnQuestion(control.cards.value, player.value, spawnedAt.value))
const flights = computed(() => flightsFor(control.flights.value, props.contact.type))
const defaults = computed(() => defaultParams(props.contact.type))
const noRun = computed(() => control.binding.value?.started == null || spawnedAt.value == null)

// the form, filled from the card (or the slot callsign and the type's defaults) when the pilot or his card changes
const flight = ref(FREE)
const number = ref('')
const freeCallsign = ref('')
const mission = ref('')
const zone = ref('')
const reportDistance = ref<number | null>(null)
const coordFormat = ref<CoordFormat>('dms')
const showCircle = ref(false)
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
  reportDistance.value = c?.report_distance ?? defaults.value.reportDistance
  coordFormat.value = c?.coord_format ?? defaults.value.coordFormat
  showCircle.value = c?.show_circle ?? false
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
const position = computed(() => formatCardPosition(props.contact.pos, coordFormat.value))
const mode3 = computed(() => mode3Of(props.contact.iff))

async function save() {
  if (spawnedAt.value == null) return
  saving.value = true
  try {
    await control.saveCard(player.value, spawnedAt.value, {
      callsign: callsign.value || null,
      mission: mission.value.trim() || null,
      zone: zone.value.trim() || null,
      report_distance: reportDistance.value,
      coord_format: coordFormat.value,
      show_circle: showCircle.value,
    })
    if (notes.value.trim() !== (card.value?.note ?? '')) await control.saveNote(player.value, spawnedAt.value, notes.value)
    toast.success(t('card.saved'))
  } catch (e) {
    toast.error(e)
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

// the circle shows at once, without saving the rest of the form
async function toggleCircle() {
  showCircle.value = !showCircle.value
  await save()
}
</script>

<template>
  <div class="mt-2 border-t pt-2 text-xs" data-testid="contact-card">
    <div class="mb-1 font-semibold text-gray-700">{{ t('card.title') }}</div>
    <div :class="['mb-1', identing ? 'font-semibold text-amber-600' : 'text-gray-600']" data-testid="card-transponder">
      {{ mode3 ? t('card.transponder', { code: mode3 }) : t('card.transponderOff') }}
      <span v-if="identing" class="ml-1 rounded-sm bg-amber-100 px-1">{{ t('scope.ident') }}</span>
    </div>
    <div class="mb-1 font-mono text-gray-700" data-testid="card-position">{{ position }}</div>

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
        <select v-model="flight" class="input py-0.5 text-xs" autocomplete="off" data-1p-ignore data-testid="card-flight">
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
          class="input w-full py-0.5 text-xs"
          maxlength="64"
          autocomplete="off"
          data-1p-ignore
          data-testid="card-free-callsign"
        />
      </div>
      <div v-if="contact.slotCallsign" class="text-gray-400">{{ t('card.slotCallsign', { callsign: contact.slotCallsign }) }}</div>

      <div class="mt-1 grid grid-cols-2 gap-1">
        <label class="flex flex-col text-gray-500">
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
        <label class="flex flex-col text-gray-500">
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
        <label class="flex flex-col text-gray-500">
          {{ t('card.reportDistance') }}
          <input
            v-model.number="reportDistance"
            type="number"
            min="1"
            max="500"
            class="input py-0.5 text-xs text-gray-900"
            autocomplete="off"
            data-1p-ignore
            data-testid="card-distance"
          />
        </label>
        <label class="flex flex-col text-gray-500">
          {{ t('card.coordFormat') }}
          <select v-model="coordFormat" class="input py-0.5 text-xs text-gray-900" autocomplete="off" data-1p-ignore data-testid="card-format">
            <option v-for="f in COORD_FORMATS" :key="f" :value="f">{{ t(`card.coord.${f}`) }}</option>
          </select>
        </label>
      </div>
      <label class="mt-1 flex items-center gap-1">
        <input type="checkbox" :checked="showCircle" autocomplete="off" data-1p-ignore data-testid="card-circle" @change="toggleCircle" />
        {{ t('card.circle') }}
      </label>
      <label class="mt-1 block text-gray-500">{{ t('card.notes') }}</label>
      <textarea
        v-model="notes"
        class="input w-full py-0.5 text-xs"
        rows="2"
        maxlength="4000"
        autocomplete="off"
        data-1p-ignore
        data-testid="card-notes"
      ></textarea>
      <button class="btn-primary mt-1 px-2 py-0.5 text-xs" :disabled="saving" data-testid="card-save" @click="save">
        {{ t('card.save') }}
      </button>
    </template>
  </div>
</template>
