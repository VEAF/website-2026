<script setup lang="ts">
// Missions offered to the players: kind, zone and reward; a click centres the map on the mission's zone. The game master
// ends there the tasks he posted (`closable`): deleted, or paid. One he ended (`closing`) says so until a save without it
// is read.
import { computed, ref, watch } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { MISSION_ICONS, missionAuthor, missionsOnMap, type MapMission, type MapModel } from '@/utils/campaign'
import type { TaskEnd, TaskFate } from '@/utils/campaignActions'
import { missionNow, timeLeftText, type MissionClock } from '@/utils/campaignTimers'
import type { CampaignSitac } from '@/types/campaign'

// `clock`: the mission's clock, for the time left of a game master's defence task (FEAT-CAMPAIGN-SITAC-GAME-MASTER)
const props = withDefaults(
  defineProps<{
    sitac: CampaignSitac
    model: MapModel
    clock?: MissionClock
    closable?: number[]
    closing?: Record<number, TaskFate>
    highlight?: number | null
    busy?: boolean
  }>(),
  { clock: undefined, closable: () => [], closing: () => ({}), highlight: null },
)
const emit = defineEmits<{ focus: [pos: [number, number]]; end: [mission: MapMission, how: TaskEnd] }>()
const { t } = useCampaignMessages()

const missions = computed(() => missionsOnMap(props.sitac, props.model))
// a visitor gets a game master's free task without its title, which says its order: its kind names it
const kindLabel = (kind: string) => (kind ? t(`mission.${kind}`, {}, kind) : '')
// a task clicked on the map is brought into view
const rows = ref<HTMLElement | null>(null)
watch(
  () => props.highlight,
  (id) => {
    if (id != null) rows.value?.querySelector(`[data-testid="mission-row-${id}"]`)?.scrollIntoView?.({ block: 'nearest' })
  },
  { immediate: true, flush: 'post' },
)
// read when the panel draws (a refresh of the block draws it again)
function timeLeft(ends: number): string | null {
  const now = missionNow(props.sitac.updated, props.clock ?? {}, Date.now())
  return now == null ? null : timeLeftText(ends - now)
}
</script>

<template>
  <section data-testid="panel-missions">
    <p v-if="missions.length === 0" class="text-sm text-gray-500">{{ t('noMission') }}</p>
    <ul ref="rows" class="space-y-2">
      <li
        v-for="(m, i) in missions"
        :key="i"
        class="overflow-hidden rounded-lg border border-gray-200"
        :class="{ 'bg-veaf-50': m.id != null && m.id === highlight, 'hover:border-veaf-300': m.pos }"
        :data-testid="`mission-row-${m.id ?? i}`"
      >
        <button
          class="flex w-full items-start gap-3 p-3 text-left hover:bg-veaf-50 disabled:cursor-default disabled:hover:bg-transparent"
          :class="{ 'opacity-50': m.id != null && closing[m.id] }"
          :disabled="!m.pos"
          data-testid="mission-item"
          @click="m.pos && emit('focus', m.pos)"
        >
          <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-veaf-100 text-veaf-700">
            <i :class="['fa-solid text-sm', MISSION_ICONS[m.kind] ?? 'fa-crosshairs']"></i>
          </span>
          <span class="min-w-0 flex-1">
            <span class="block font-medium text-gray-900" data-testid="mission-title">{{ m.title || kindLabel(m.kind) }}</span>
            <span class="mt-0.5 flex flex-wrap gap-x-3 text-xs text-gray-500">
              <span v-if="m.title && m.kind">{{ kindLabel(m.kind) }}</span>
              <span v-if="m.zone"><i class="fa-solid fa-location-dot mr-1"></i>{{ m.zone }}</span>
              <span v-if="m.ends != null && timeLeft(m.ends)" data-testid="mission-ends"
                ><i class="fa-solid fa-hourglass-half mr-1"></i>{{ t('missionEnds', { time: timeLeft(m.ends) ?? '' }) }}</span
              >
              <span v-if="m.by">{{ missionAuthor(m.by, t) }}</span>
            </span>
            <span v-if="m.text && m.text !== m.title" class="mt-1 block text-sm text-gray-700" data-testid="mission-text">{{
              m.text
            }}</span>
          </span>
          <span
            v-if="m.reward"
            class="shrink-0 rounded-sm bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800"
            >{{ t('reward', { n: m.reward }) }}</span
          >
        </button>
        <p
          v-if="m.id != null && closing[m.id]"
          class="px-3 pb-2 text-xs text-gray-600"
          role="status"
          :data-testid="`task-closing-${m.id}`"
        >
          <i class="fa-solid fa-spinner fa-spin mr-1"></i>{{ t(`task.closing.${closing[m.id]}`) }}
          {{ t(clock?.running ? 'task.closing.soon' : 'task.closing.stopped') }}
        </p>
        <div v-else-if="m.id != null && closable.includes(m.id)" class="flex flex-wrap justify-end gap-2 px-3 pb-2">
          <button
            type="button"
            class="rounded-sm px-2 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
            :disabled="busy"
            :data-testid="`task-delete-${m.id}`"
            @click="emit('end', m, 'cancel')"
          >
            <i class="fa-solid fa-trash mr-1"></i>{{ t('task.cancel') }}
          </button>
          <button
            type="button"
            class="rounded-sm px-2 py-1 text-xs text-veaf-700 hover:bg-veaf-50 disabled:opacity-50"
            :disabled="busy"
            :data-testid="`task-pay-${m.id}`"
            @click="emit('end', m, 'paid')"
          >
            <i class="fa-solid fa-coins mr-1"></i>{{ t('task.paid') }}<template v-if="m.reward"> ({{ t('reward', { n: m.reward }) }})</template>
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>
