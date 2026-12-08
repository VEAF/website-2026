<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import axios from 'axios'
import { getCampaign } from '@/api/campaign'
import CampaignProfileMenu from '@/components/campaign/CampaignProfileMenu.vue'
import CampaignWorkspace from '@/components/campaign/CampaignWorkspace.vue'
import { useCampaignProfile } from '@/composables/useCampaignProfile'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { buildMapModel, freshnessState, applyProfile } from '@/utils/campaign'
import type { CampaignData } from '@/types/campaign'

// One workspace, two sizes: the width of a site page, or `wide`, the whole page under the site header (route
// `campaign-fullscreen`); both routes render this same view, so switching keeps the data and the refresh
const props = defineProps<{ campaignKey: string; wide?: boolean }>()

const REFRESH_MS = 30_000 // the bot saves every minute and the backend caches for 30 s

const { t, locale } = useCampaignMessages()

const data = ref<CampaignData | null>(null)
const loading = ref(true)
const refreshing = ref(false)
const error = ref<string | null>(null)
const fetchedAt = ref(Date.now()) // when `data` arrived, to age it between refreshes
const nextRefreshAt = ref(Date.now() + REFRESH_MS)
let timer: ReturnType<typeof setInterval> | null = null

function errorMessage(e: unknown): string {
  const reason = axios.isAxiosError(e) ? e.response?.data?.detail?.reason : null
  return t(typeof reason === 'string' ? reason : 'bot_error', {}, t('bot_error'))
}

async function load() {
  refreshing.value = true
  nextRefreshAt.value = Date.now() + REFRESH_MS
  try {
    data.value = await getCampaign(props.campaignKey)
    fetchedAt.value = Date.now()
    error.value = null
  } catch (e) {
    // keep the last map on screen when a refresh fails
    error.value = errorMessage(e)
  } finally {
    loading.value = false
    refreshing.value = false
  }
}

function startTimer() {
  if (timer) clearInterval(timer)
  timer = setInterval(load, REFRESH_MS)
}

/** A click on the freshness widget: load now, and count the next automatic refresh from now. */
function refreshNow() {
  startTimer()
  load()
}

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString(locale.value) : ''
}

function formatAge(seconds: number | null): string {
  const minutes = Math.round((seconds ?? 0) / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} j`
}

const state = computed(() => (data.value ? freshnessState(data.value) : null))
// The profile previewed (state of the page, kept in the browser, never on the account) only FILTERS the block the
// server sent for the user's real level: it can show less than that level, never more
const profiles = useCampaignProfile(computed(() => data.value?.view))
const { profile, allowed, capabilities, disabled } = profiles
const sitac = computed(() =>
  data.value
    ? allowed.value.length
      ? applyProfile(data.value.sitac, profile.value, disabled.value)
      : data.value.sitac
    : null,
)
const model = computed(() => buildMapModel(sitac.value))

onMounted(() => {
  load()
  startTimer()
})
onBeforeUnmount(() => timer && clearInterval(timer))
watch(
  () => props.campaignKey,
  () => {
    data.value = null
    loading.value = true
    load()
  },
)
</script>

<template>
  <div :class="wide ? 'h-full' : ''" data-testid="campaign-page">
    <CampaignWorkspace
      v-if="data && sitac"
      :data="data"
      :sitac="sitac"
      :model="model"
      :fetched-at="fetchedAt"
      :next-refresh-at="nextRefreshAt"
      :refreshing="refreshing"
      :wide="wide"
      @refresh="refreshNow"
    >
      <template #profile>
        <div v-if="allowed.length" class="ml-1 rounded-md bg-white px-2 py-1 text-gray-800">
          <CampaignProfileMenu
            :profile="profile"
            :allowed="allowed"
            :capabilities="capabilities"
            :disabled="disabled"
            @select="profiles.setProfile"
            @toggle="profiles.toggle"
          />
        </div>
      </template>
      <template #banners>
        <span v-if="allowed.length && profile !== data.view" class="rounded bg-amber-50 px-3 py-1 text-xs text-amber-800 shadow" data-testid="profile-preview">{{ t('profilePreview', { profile: t(`profile.${profile}`) }) }}</span>
        <div v-if="error" class="rounded bg-amber-50 px-3 py-1 text-amber-800 shadow" data-testid="refresh-error">
          {{ error }}<template v-if="data.updated_at"> · {{ t('updatedAt', { date: formatDate(data.updated_at) }) }}</template>
        </div>
        <div v-if="state === 'stopped'" class="rounded bg-amber-50 px-3 py-1 text-amber-800 shadow" data-testid="freshness">
          <i class="fa-solid fa-power-off mr-1"></i>{{ t('stopped', { date: formatDate(data.updated_at) }) }}
        </div>
        <div v-else-if="state === 'paused'" class="rounded bg-amber-50 px-3 py-1 text-amber-800 shadow" data-testid="freshness">
          <i class="fa-solid fa-pause mr-1"></i>{{ t('paused', { date: formatDate(data.updated_at) }) }}
        </div>
        <div v-else-if="state === 'stale'" class="rounded bg-amber-50 px-3 py-1 text-amber-800 shadow" data-testid="freshness">
          <i class="fa-solid fa-clock mr-1"></i>{{ t('stale', { age: formatAge(data.age_seconds) }) }}
        </div>
      </template>
    </CampaignWorkspace>
    <div v-else :class="['flex items-center justify-center', wide ? 'h-full' : 'h-64']">
      <span v-if="loading" class="text-gray-500">{{ t('loading') }}</span>
      <div v-else class="card bg-red-50 text-red-700" data-testid="load-error">
        {{ error }}
        <RouterLink :to="{ name: 'campaigns' }" class="ml-2 text-sm text-veaf-600 hover:underline">{{ t('back') }}</RouterLink>
      </div>
    </div>
  </div>
</template>
