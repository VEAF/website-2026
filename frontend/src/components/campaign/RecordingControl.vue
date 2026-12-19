<script setup lang="ts">
// The SITAC's recording of a server (VMCT FEAT-SITAC-FLIGHT-RECORDING 02), in the map's bar.
// Everyone sees the red dot while the recorder or a schedule records. ROLE_SITAC_RECORDER opens the panel: the master
// switch (D3), keep all or part of the memory of the last two hours (D4), the recorder with an optional head (D5), the
// schedules (D6). ROLE_SITAC_BUFFER sees what the memory holds. The backend checks every role again.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import axios from 'axios'
import {
  addRecordingSchedule,
  deleteRecordingSchedule,
  getRecordingStatus,
  saveRecordingBuffer,
  setRecordingOff,
  startRecorder,
  stopRecording,
} from '@/api/sitacRecording'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useConfirm } from '@/composables/useConfirm'
import { useToast } from '@/composables/useToast'
import type { RecordingStatus } from '@/types/sitacRecording'

const props = defineProps<{ campaignKey: string }>()

const REFRESH_MS = 15_000
const SAVE_CHOICES = [15, 30, 60, 0] // 0 = all the memory
const HEAD_CHOICES = [0, 5, 15, 30, 60, 120]

const { t, locale } = useCampaignMessages()
const toast = useToast()
const { confirm } = useConfirm()

const status = ref<RecordingStatus | null>(null)
const open = ref(false)
const busy = ref(false)
const saveMinutes = ref(15)
const headMinutes = ref(0)
const newDays = ref<number[]>([])
const newStart = ref('20:30')
const newEnd = ref('23:30')
const newLabel = ref('')
let timer: ReturnType<typeof setInterval> | null = null

const hasPanel = computed(() => !!status.value && (status.value.can_record || status.value.can_watch_buffer))
const dayLetters = computed(() => t('rec.days').split(','))

async function load() {
  try {
    status.value = await getRecordingStatus(props.campaignKey)
  } catch {
    // the map works without it: the next read says it again
  }
}

function reasonOf(e: unknown): string {
  const reason = axios.isAxiosError(e) ? e.response?.data?.detail?.reason : null
  return t(typeof reason === 'string' ? reason : 'bot_error', {}, t('bot_error'))
}

async function act(run: () => Promise<unknown>, done?: string) {
  busy.value = true
  try {
    await run()
    if (done) toast.success(t(done))
  } catch (e) {
    toast.error(reasonOf(e))
  } finally {
    busy.value = false
    await load()
  }
}

function time(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit' }) : ''
}

const autoStopAt = computed(() => {
  const run = status.value?.recorder
  if (!run?.auto_stop_from || !status.value?.auto_stop_minutes) return ''
  return time(new Date(new Date(run.auto_stop_from).getTime() + status.value.auto_stop_minutes * 60_000).toISOString())
})

function days(list: number[]): string {
  return list.map((d) => dayLetters.value[d]).join(' ')
}

function toggleDay(day: number) {
  newDays.value = newDays.value.includes(day) ? newDays.value.filter((d) => d !== day) : [...newDays.value, day]
}

async function switchOff() {
  if (!(await confirm(t('rec.switchOffConfirm')))) return
  await act(() => setRecordingOff(props.campaignKey, true))
}

function addSchedule() {
  act(async () => {
    await addRecordingSchedule(props.campaignKey, {
      days: newDays.value,
      start: newStart.value,
      end: newEnd.value,
      label: newLabel.value.trim() || null,
    })
    newDays.value = []
    newLabel.value = ''
  })
}

function startTimer() {
  if (timer) clearInterval(timer)
  timer = setInterval(load, REFRESH_MS)
}

onMounted(() => {
  load()
  startTimer()
})
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
watch(
  () => props.campaignKey,
  () => {
    status.value = null
    open.value = false
    load()
  },
)
</script>

<template>
  <div v-if="status?.available && (status.recording || hasPanel)" class="relative ml-2" data-testid="recording-control">
    <button
      v-if="hasPanel"
      :class="[
        'flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-sm',
        open ? 'bg-white text-veaf-900' : 'bg-black/20 text-white/80 hover:bg-white/15 hover:text-white',
      ]"
      :title="status.recording ? t('rec.dotHint') : t('rec.button')"
      :aria-label="t('rec.button')"
      :aria-expanded="open"
      data-testid="recording-toggle"
      @click="open = !open"
    >
      <i
        :class="['fa-solid fa-circle', status.recording ? 'animate-pulse text-red-600' : status.off ? 'text-gray-400' : 'text-white/60']"
        data-testid="recording-dot"
        :data-recording="status.recording"
      ></i>
      <span class="bar-label">{{ status.recording ? t('rec.recording') : t('rec.button') }}</span>
    </button>
    <span
      v-else
      class="flex h-8 items-center gap-1.5 whitespace-nowrap px-2 text-sm text-white"
      :title="t('rec.dotHint')"
      data-testid="recording-dot"
      data-recording="true"
    >
      <i class="fa-solid fa-circle animate-pulse text-red-600"></i>
      <span class="bar-label">{{ t('rec.recording') }}</span>
    </span>

    <div
      v-if="open && hasPanel"
      class="absolute right-0 top-9 z-[1100] w-80 space-y-3 rounded-md bg-white p-3 text-sm text-gray-800 shadow-lg"
      data-testid="recording-panel"
    >
      <div v-if="status.off" class="space-y-2">
        <p class="text-amber-800" data-testid="recording-off">{{ t('rec.off') }}</p>
        <button
          v-if="status.can_record"
          class="btn-primary btn-sm"
          :disabled="busy"
          data-testid="recording-switch-on"
          @click="act(() => setRecordingOff(campaignKey, false))"
        >
          {{ t('rec.switchOn') }}
        </button>
      </div>
      <template v-else>
        <!-- the memory of the last two hours (D2, D4) -->
        <section>
          <h3 class="font-semibold">{{ t('rec.buffer', { minutes: status.buffer_minutes ?? 120 }) }}</h3>
          <p v-if="status.buffer" class="text-gray-600" data-testid="recording-buffer">
            {{ t('rec.bufferSpan', { since: time(status.buffer.since), until: time(status.buffer.until) }) }}
          </p>
          <p v-else class="text-gray-600">{{ t('rec.bufferEmpty') }}</p>
          <p v-if="status.buffering" class="text-gray-500">{{ t('rec.buffering') }}</p>
          <p v-if="status.can_watch_buffer && !status.can_record" class="text-gray-500">{{ t('rec.roleBuffer') }}</p>
          <div v-if="status.can_record && status.buffer" class="mt-1 flex items-center gap-2">
            <select v-model.number="saveMinutes" class="input py-1 text-sm" autocomplete="off" data-1p-ignore data-testid="recording-save-minutes">
              <option v-for="m in SAVE_CHOICES" :key="m" :value="m">
                {{ m ? t('rec.saveLast', { minutes: m }) : t('rec.saveAll') }}
              </option>
            </select>
            <button
              class="btn-primary btn-sm"
              :disabled="busy"
              data-testid="recording-save"
              @click="act(() => saveRecordingBuffer(campaignKey, saveMinutes), 'rec.saved')"
            >
              {{ t('rec.save') }}
            </button>
          </div>
        </section>

        <!-- the recorder (D5) -->
        <section v-if="status.can_record">
          <h3 class="font-semibold">{{ t('rec.recorder') }}</h3>
          <template v-if="status.recorder">
            <p class="text-gray-600" data-testid="recorder-running">
              {{ t('rec.running', { time: time(status.recorder.started_at), by: status.recorder.by ?? '' }) }}
            </p>
            <p class="text-gray-500">
              {{ t('rec.autoStop', { minutes: status.auto_stop_minutes ?? 30, by: status.recorder.by ?? '', time: autoStopAt }) }}
            </p>
            <button
              class="btn-danger btn-sm mt-1"
              :disabled="busy"
              data-testid="recorder-stop"
              @click="act(() => stopRecording(campaignKey, 'recorder'), 'rec.stopped')"
            >
              <i class="fa-solid fa-stop mr-1"></i>{{ t('rec.stop') }}
            </button>
          </template>
          <div v-else class="mt-1 flex items-center gap-2">
            <select v-model.number="headMinutes" class="input py-1 text-sm" autocomplete="off" data-1p-ignore data-testid="recorder-head">
              <option v-for="m in HEAD_CHOICES" :key="m" :value="m">
                {{ m ? t('rec.head', { minutes: m }) : t('rec.headNone') }}
              </option>
            </select>
            <button
              class="btn-primary btn-sm"
              :disabled="busy"
              data-testid="recorder-start"
              @click="act(() => startRecorder(campaignKey, headMinutes), 'rec.started')"
            >
              <i class="fa-solid fa-circle mr-1 text-red-300"></i>{{ t('rec.start') }}
            </button>
          </div>
        </section>

        <!-- the schedules (D6) -->
        <section v-if="status.can_record">
          <h3 class="font-semibold">{{ t('rec.schedules') }}</h3>
          <div v-if="status.schedule" class="flex items-center justify-between gap-2" data-testid="schedule-running">
            <span class="text-gray-600">{{ t('rec.scheduleRunning', { time: time(status.schedule.started_at) }) }}</span>
            <button
              class="btn-danger btn-sm"
              :disabled="busy"
              data-testid="schedule-stop"
              @click="act(() => stopRecording(campaignKey, 'schedule'), 'rec.stopped')"
            >
              {{ t('rec.scheduleStop') }}
            </button>
          </div>
          <ul class="mt-1 space-y-1">
            <li
              v-for="s in status.schedules ?? []"
              :key="s.id"
              class="flex items-center justify-between gap-2"
              data-testid="schedule-row"
            >
              <span>
                <span v-if="s.label" class="font-medium">{{ s.label }} · </span>{{ days(s.days) }}, {{ t('rec.from') }}
                {{ s.start }} {{ t('rec.to') }} {{ s.end }}<template v-if="s.end <= s.start"> {{ t('rec.overnight') }}</template>
              </span>
              <button
                class="text-red-600 hover:text-red-800"
                :title="t('rec.delete')"
                :aria-label="t('rec.delete')"
                :disabled="busy"
                @click="act(() => deleteRecordingSchedule(campaignKey, s.id))"
              >
                <i class="fa-solid fa-trash"></i>
              </button>
            </li>
            <li v-if="!status.schedules?.length" class="text-gray-500">{{ t('rec.noSchedule') }}</li>
          </ul>
          <div class="mt-2 space-y-1 border-t pt-2">
            <div class="flex gap-1" :aria-label="t('rec.scheduleDays')">
              <button
                v-for="(letter, day) in dayLetters"
                :key="day"
                :class="[
                  'h-7 w-7 rounded-full text-xs',
                  newDays.includes(day) ? 'bg-veaf-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200',
                ]"
                :aria-pressed="newDays.includes(day)"
                :data-testid="`schedule-day-${day}`"
                @click="toggleDay(day)"
              >
                {{ letter }}
              </button>
            </div>
            <div class="flex items-center gap-1">
              {{ t('rec.from') }}
              <input v-model="newStart" type="time" class="input py-1 text-sm" autocomplete="off" data-1p-ignore data-testid="schedule-start" />
              {{ t('rec.to') }}
              <input v-model="newEnd" type="time" class="input py-1 text-sm" autocomplete="off" data-1p-ignore data-testid="schedule-end" />
            </div>
            <div class="flex items-center gap-1">
              <input
                v-model="newLabel"
                type="text"
                maxlength="64"
                class="input py-1 text-sm"
                :placeholder="t('rec.scheduleLabel')"
                autocomplete="off"
                data-1p-ignore
              />
              <button
                class="btn-primary btn-sm"
                :disabled="busy || !newDays.length || !newStart || !newEnd"
                data-testid="schedule-add"
                @click="addSchedule"
              >
                {{ t('rec.addSchedule') }}
              </button>
            </div>
          </div>
        </section>

        <!-- the master switch (D3) -->
        <section v-if="status.can_record" class="border-t pt-2">
          <button class="btn-secondary btn-sm" :disabled="busy" data-testid="recording-switch-off" @click="switchOff">
            <i class="fa-solid fa-power-off mr-1"></i>{{ t('rec.switchOff') }}
          </button>
        </section>
      </template>
    </div>
  </div>
</template>
