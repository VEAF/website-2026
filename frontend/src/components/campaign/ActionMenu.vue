<script setup lang="ts">
// The map's menu at a point (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER): the marker commands the user's campaign role may
// run there, by group, a free task's order for the game master, and a field for any other VEAF command. It only
// chooses: the workspace confirms what costs or destroys, sends it and tells the answer.
import { computed, ref } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { freeTaskText, typedCommand, type MarkerCommand } from '@/utils/campaignActions'
import { formatCoordinates, type CoordFormat } from '@/utils/mapTools'
import type { LatLon } from '@/types/campaign'

const props = defineProps<{
  commands: MarkerCommand[]
  pos: LatLon
  at: { x: number; y: number } // where the menu opens, in the map's pixels
  coordFormat: CoordFormat
  busy?: boolean
}>()
const emit = defineEmits<{ run: [text: string, command: MarkerCommand | null]; close: [] }>()
const { t } = useCampaignMessages()

const GROUPS = ['smoke', 'signal', 'fire', 'task'] as const
const groups = computed(() =>
  GROUPS.map((g) => ({ id: g, commands: props.commands.filter((c) => c.group === g) })).filter((g) => g.commands.length),
)
// CSS colours of the swatches
const SWATCHES: Record<string, string> = {
  red: '#dc2626',
  green: '#16a34a',
  blue: '#2563eb',
  white: '#f9fafb',
  orange: '#f97316',
  yellow: '#facc15',
}

const asking = ref<MarkerCommand | null>(null)
const order = ref('')
const typed = ref('')

function pick(command: MarkerCommand) {
  if (command.asks) {
    asking.value = command
    return
  }
  if (command.text) emit('run', command.text, command)
}
function sendOrder() {
  const text = freeTaskText(order.value)
  if (text && asking.value) emit('run', text, asking.value)
}
function sendTyped() {
  const text = typedCommand(typed.value)
  if (text) emit('run', text, null)
}
</script>

<template>
  <div
    class="absolute z-1200 w-72 rounded-lg border border-gray-200 bg-white text-sm shadow-xl"
    :style="{ left: `${at.x}px`, top: `${at.y}px` }"
    role="menu"
    data-testid="action-menu"
    @contextmenu.prevent
  >
    <div class="flex items-center gap-2 border-b border-gray-200 px-3 py-2">
      <i class="fa-solid fa-location-crosshairs text-veaf-600"></i>
      <span class="min-w-0 flex-1">
        <span class="block font-semibold text-gray-900">{{ t('action.title') }}</span>
        <span class="block font-mono text-xs text-gray-500">{{ formatCoordinates(pos[0], pos[1], coordFormat) }}</span>
      </span>
      <button class="text-gray-400 hover:text-gray-700" :title="t('action.cancel')" @click="emit('close')">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </div>

    <form v-if="asking" class="space-y-2 px-3 py-2" data-testid="action-task-form" @submit.prevent="sendOrder">
      <label class="block text-xs font-medium text-gray-700" for="action-task-text">{{ t('action.taskText') }}</label>
      <textarea
        id="action-task-text"
        v-model="order"
        rows="3"
        maxlength="180"
        class="w-full rounded-sm border border-gray-300 px-2 py-1 text-sm"
        data-1p-ignore
        autocomplete="off"
      ></textarea>
      <div class="flex justify-end gap-2">
        <button type="button" class="rounded-sm px-2 py-1 text-gray-600 hover:bg-gray-100" @click="asking = null">
          {{ t('action.cancel') }}
        </button>
        <button
          type="submit"
          class="rounded-sm bg-veaf-600 px-3 py-1 font-medium text-white hover:bg-veaf-700 disabled:opacity-50"
          :disabled="busy || !freeTaskText(order)"
        >
          {{ t('action.send') }}
        </button>
      </div>
    </form>

    <template v-else>
      <div v-for="g in groups" :key="g.id" class="border-b border-gray-100 px-3 py-2" :data-testid="`action-group-${g.id}`">
        <div class="mb-1 text-xs font-medium uppercase tracking-wide text-gray-500">{{ t(`action.group.${g.id}`) }}</div>
        <div :class="g.id === 'smoke' || g.id === 'signal' ? 'flex flex-wrap gap-1' : 'space-y-0.5'">
          <button
            v-for="c in g.commands"
            :key="c.id"
            type="button"
            role="menuitem"
            class="flex items-center gap-1.5 rounded-sm px-2 py-1 text-left hover:bg-veaf-50 disabled:opacity-50"
            :class="{ 'w-full': !c.color }"
            :disabled="busy"
            :data-testid="`action-${c.id}`"
            @click="pick(c)"
          >
            <span
              v-if="c.color"
              class="inline-block h-3 w-3 rounded-full border border-gray-300"
              :style="{ background: SWATCHES[c.color] }"
            ></span>
            <i v-else-if="c.confirm" class="fa-solid fa-triangle-exclamation text-amber-500"></i>
            <span>{{ t(`action.${c.id}`) }}</span>
          </button>
        </div>
      </div>
      <form class="flex gap-1 px-3 py-2" data-testid="action-typed-form" @submit.prevent="sendTyped">
        <input
          v-model="typed"
          maxlength="200"
          class="min-w-0 flex-1 rounded-sm border border-gray-300 px-2 py-1 font-mono text-xs"
          :placeholder="t('action.typed')"
          :aria-label="t('action.typed')"
          data-1p-ignore
          autocomplete="off"
          data-testid="action-typed"
        />
        <button
          type="submit"
          class="rounded-sm bg-veaf-600 px-2 py-1 text-white hover:bg-veaf-700 disabled:opacity-50"
          :disabled="busy || !typedCommand(typed)"
          :title="t('action.send')"
        >
          <i class="fa-solid fa-paper-plane"></i>
        </button>
      </form>
    </template>
  </div>
</template>
