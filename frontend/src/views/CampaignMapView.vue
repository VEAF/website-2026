<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import axios from 'axios'
import { useRouter } from 'vue-router'
import { getCampaign } from '@/api/campaign'
import CampaignMap from '@/components/campaign/CampaignMap.vue'
import CampaignProfileMenu from '@/components/campaign/CampaignProfileMenu.vue'
import CampaignWorkspace from '@/components/campaign/CampaignWorkspace.vue'
import { useCampaignProfile } from '@/composables/useCampaignProfile'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { buildMapModel, freshnessState, applyProfile, sideColor } from '@/utils/campaign'
import type { CampaignData } from '@/types/campaign'

// `fullscreen`: the map alone filling its tab (route `campaign-fullscreen`); same data, same refresh
const props = defineProps<{ campaignKey: string; fullscreen?: boolean }>()

const router = useRouter()
const fullscreenHref = computed(
  () => router.resolve({ name: 'campaign-fullscreen', params: { campaignKey: props.campaignKey } }).href,
)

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
// The players' side first (`player_side`, blue when absent), then the enemy's when the view carries it
const sides = computed(() =>
  Object.entries(sitac.value?.sides ?? {}).sort(([a], [b]) =>
    a === model.value.playerSide ? -1 : b === model.value.playerSide ? 1 : a.localeCompare(b),
  ),
)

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
  <CampaignWorkspace
    v-if="fullscreen && data && sitac"
    :data="data"
    :sitac="sitac"
    :model="model"
    :fetched-at="fetchedAt"
    :next-refresh-at="nextRefreshAt"
    :refreshing="refreshing"
    data-testid="campaign-fullscreen"
    @refresh="refreshNow"
  >
    <template #profile>
      <CampaignProfileMenu
        v-if="allowed.length"
        :profile="profile"
        :allowed="allowed"
        :capabilities="capabilities"
        :disabled="disabled"
        @select="profiles.setProfile"
        @toggle="profiles.toggle"
      />
      <span v-else class="text-xs text-gray-600">{{ t(`level.${data.view}`, {}, data.view) }}</span>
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
  <div v-else-if="fullscreen" class="flex h-screen w-screen items-center justify-center text-gray-500" data-testid="campaign-fullscreen">
    {{ loading ? t('loading') : error }}
  </div>
  <div v-else>
    <RouterLink :to="{ name: 'campaigns' }" class="text-sm text-veaf-600 hover:underline">
      <i class="fa-solid fa-arrow-left mr-1"></i>{{ t('back') }}
    </RouterLink>
    <h1 class="text-2xl font-bold mt-1 mb-4">{{ data?.campaign || t('title') }}</h1>

    <div v-if="loading" class="text-gray-500">{{ t('loading') }}</div>
    <div v-else-if="!data" class="card text-red-700 bg-red-50">{{ error }}</div>
    <template v-else>
      <div v-if="error" class="card text-amber-800 bg-amber-50 mb-3 py-2 text-sm">{{ error }}</div>
      <div v-if="state === 'stopped'" class="card text-amber-800 bg-amber-50 mb-3 py-2 text-sm" data-testid="freshness">
        <i class="fa-solid fa-power-off mr-1"></i>{{ t('stopped', { date: formatDate(data.updated_at) }) }}
      </div>
      <div v-else-if="state === 'paused'" class="card text-amber-800 bg-amber-50 mb-3 py-2 text-sm" data-testid="freshness">
        <i class="fa-solid fa-pause mr-1"></i>{{ t('paused', { date: formatDate(data.updated_at) }) }}
      </div>
      <div v-else-if="state === 'stale'" class="card text-amber-800 bg-amber-50 mb-3 py-2 text-sm" data-testid="freshness">
        <i class="fa-solid fa-clock mr-1"></i>{{ t('stale', { age: formatAge(data.age_seconds) }) }}
      </div>

      <div class="flex flex-wrap items-center gap-3 text-sm text-gray-600 mb-3">
        <span v-if="data.updated_at"><i class="fa-solid fa-floppy-disk mr-1"></i>{{ t('updatedAt', { date: formatDate(data.updated_at) }) }}</span>
        <span v-if="data.server_status"><i class="fa-solid fa-server mr-1"></i>{{ t('status') }} {{ data.server_status }}</span>
        <span v-for="[side, values] in sides" :key="side" class="inline-flex items-center gap-2" data-testid="side-stock">
          <span class="inline-block w-3 h-3 rounded-full" :style="{ background: sideColor(side) }"></span>
          <span class="font-medium">{{ t(side === model.playerSide ? 'ownSide' : 'enemySide') }}</span>
          <span v-if="values.credits != null">{{ t('credits') }} {{ Math.round(values.credits) }}</span>
          <span v-if="values.resources != null">{{ t('stock') }} {{ Math.round(values.resources) }}</span>
        </span>
      </div>

      <div v-if="allowed.length" class="flex flex-wrap items-center gap-3 mb-2">
        <CampaignProfileMenu
          :profile="profile"
          :allowed="allowed"
          :capabilities="capabilities"
          :disabled="disabled"
          @select="profiles.setProfile"
          @toggle="profiles.toggle"
        />
        <span v-if="data && allowed.length && profile !== data.view" class="text-xs text-amber-700" data-testid="profile-preview">{{ t('profilePreview', { profile: t(`profile.${profile}`) }) }}</span>
      </div>

      <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span class="text-sm text-gray-500">{{ t('openFullscreenHint') }}</span>
        <a :href="fullscreenHref" target="_blank" rel="noopener" class="btn-primary btn-sm" data-testid="open-fullscreen">
          <i class="fa-solid fa-expand mr-1"></i>{{ t('openFullscreen') }}
        </a>
      </div>
      <CampaignMap v-if="sitac" :sitac="sitac" :fullscreen-href="fullscreenHref" />

      <p class="text-xs text-gray-500 mt-2" data-testid="view-level">
        <i class="fa-solid fa-lock mr-1"></i>{{ t(data.view === 'public' ? 'publicView' : data.view === 'advanced' ? 'advancedView' : 'fullView') }}
      </p>
    </template>
  </div>
</template>
