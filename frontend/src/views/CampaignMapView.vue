<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import axios from 'axios'
import { useRouter } from 'vue-router'
import { getCampaign } from '@/api/campaign'
import CampaignMap from '@/components/campaign/CampaignMap.vue'
import CampaignProfileMenu from '@/components/campaign/CampaignProfileMenu.vue'
import { useCampaignProfile } from '@/composables/useCampaignProfile'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import {
  DELIVERY_ICONS,
  buildMapModel,
  etaIsEstimate,
  formatDuration,
  freshnessState,
  applyProfile,
  isCutOff,
  sideColor,
} from '@/utils/campaign'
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
const error = ref<string | null>(null)
let timer: ReturnType<typeof setInterval> | null = null

function errorMessage(e: unknown): string {
  const reason = axios.isAxiosError(e) ? e.response?.data?.detail?.reason : null
  return t(typeof reason === 'string' ? reason : 'bot_error', {}, t('bot_error'))
}

async function load() {
  try {
    data.value = await getCampaign(props.campaignKey)
    error.value = null
  } catch (e) {
    // keep the last map on screen when a refresh fails
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString(locale) : ''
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
const missions = computed(() => (Array.isArray(data.value?.sitac.missions) ? data.value!.sitac.missions : []))

onMounted(() => {
  load()
  timer = setInterval(load, REFRESH_MS)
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
  <div v-if="fullscreen" class="relative h-screen w-screen" data-testid="campaign-fullscreen">
    <CampaignMap v-if="data && sitac" :sitac="sitac" fullscreen />
    <div v-if="loading" class="absolute inset-0 flex items-center justify-center text-gray-500">{{ t('loading') }}</div>
    <!-- the level the server granted, and the same freshness lines as the page, over the map -->
    <div v-else class="absolute left-1/2 top-3 z-[1000] -translate-x-1/2 flex flex-col items-center gap-1 text-sm">
      <span v-if="data" class="rounded bg-white/90 px-2 py-0.5 text-xs text-gray-700 shadow" data-testid="view-level">
        <i class="fa-solid fa-lock mr-1"></i>{{ t(`level.${data.view}`, {}, data.view) }}
      </span>
      <div v-if="data" class="rounded bg-white/90 px-2 py-0.5 shadow">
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
      <div v-if="error" class="rounded bg-amber-50 px-3 py-1 text-amber-800 shadow" data-testid="refresh-error">
        {{ error }}<template v-if="data?.updated_at"> · {{ t('updatedAt', { date: formatDate(data.updated_at) }) }}</template>
      </div>
      <div v-if="data && state === 'stopped'" class="rounded bg-amber-50 px-3 py-1 text-amber-800 shadow" data-testid="freshness">
        <i class="fa-solid fa-power-off mr-1"></i>{{ t('stopped', { date: formatDate(data.updated_at) }) }}
      </div>
      <div v-else-if="data && state === 'paused'" class="rounded bg-amber-50 px-3 py-1 text-amber-800 shadow" data-testid="freshness">
        <i class="fa-solid fa-pause mr-1"></i>{{ t('paused', { date: formatDate(data.updated_at) }) }}
      </div>
      <div v-else-if="data && state === 'stale'" class="rounded bg-amber-50 px-3 py-1 text-amber-800 shadow" data-testid="freshness">
        <i class="fa-solid fa-clock mr-1"></i>{{ t('stale', { age: formatAge(data.age_seconds) }) }}
      </div>
    </div>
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

      <CampaignMap v-if="sitac" :sitac="sitac" :fullscreen-href="fullscreenHref" />

      <p class="text-xs text-gray-500 mt-2" data-testid="view-level">
        <i class="fa-solid fa-lock mr-1"></i>{{ t(data.view === 'public' ? 'publicView' : data.view === 'advanced' ? 'advancedView' : 'fullView') }}
      </p>

      <div v-if="data.view !== 'public' && model.supply.length" class="grid gap-4 md:grid-cols-2 mt-4" data-testid="supply-panel">
        <div v-for="s in model.supply" :key="s.side" class="card">
          <h2 class="font-semibold mb-1 flex items-center gap-2">
            <span class="inline-block w-3 h-3 rounded-full" :style="{ background: sideColor(s.side) }"></span>
            {{ t(s.own ? 'supplyOwn' : 'supplyEnemy', { side: t(`side.${s.side}`, {}, s.side) }) }}
          </h2>
          <p class="text-xs text-gray-500 mb-2">
            <span v-if="s.stock != null">{{ t('supplyStock', { n: Math.round(s.stock) }) }}</span>
            <span v-if="s.perHour != null"> · {{ t('supplyPerHour', { n: Math.round(s.perHour * 10) / 10 }) }}</span>
          </p>
          <h3 class="text-sm font-semibold">{{ t('supplyRoutes') }}</h3>
          <p v-if="s.routes.length === 0" class="text-sm text-gray-500 mb-2">{{ t('noRoute') }}</p>
          <ul v-else class="text-sm space-y-1 mb-2">
            <li v-for="(r, i) in s.routes" :key="i">
              <template v-if="isCutOff(r)">
                {{ r.zone }}
                <span class="text-red-700"><i class="fa-solid fa-link-slash mx-1"></i>{{ t('cutOff') }}</span>
              </template>
              <template v-else>
                {{ [r.source, r.zone].filter(Boolean).join(' → ') }}
                <span v-if="r.kind" class="text-gray-500">({{ t(`kind.${r.kind}`, {}, r.kind) }})</span>
                <span v-if="r.delay != null" class="text-gray-500"> · {{ t('delay', { t: formatDuration(r.delay) }) }}</span>
              </template>
            </li>
          </ul>
          <h3 class="text-sm font-semibold">{{ t('supplyDeliveries') }}</h3>
          <p v-if="s.deliveries.length === 0" class="text-sm text-gray-500">{{ t('noDelivery') }}</p>
          <ul v-else class="text-sm space-y-1">
            <li v-for="(d, i) in s.deliveries" :key="i">
              <i v-if="d.how" :class="['fa-solid mr-1 text-gray-500', DELIVERY_ICONS[d.how] ?? 'fa-box']"></i>
              {{ [d.source, d.zone].filter(Boolean).join(' → ') }}
              <span v-if="d.how" class="text-gray-500">({{ t(`how.${d.how}`, {}, d.how) }})</span>
              <span v-if="d.phase" class="text-gray-500"> · {{ t(`phase.${d.phase}`, {}, d.phase) }}</span>
              <span v-if="d.cost != null" class="text-gray-500"> · {{ t('cost', { n: Math.round(d.cost) }) }}</span>
              <span v-if="d.eta != null" class="text-gray-500">
                · {{ t(etaIsEstimate(d) ? 'etaAbout' : 'eta', { t: formatDuration(d.eta) }) }}</span
              >
            </li>
          </ul>
        </div>
      </div>

      <div v-if="missions.length || model.players.length" class="grid gap-4 md:grid-cols-2 mt-4">
        <div class="card">
          <h2 class="font-semibold mb-2">{{ t('missions') }}</h2>
          <ul class="text-sm space-y-1">
            <li v-for="(m, i) in missions" :key="i">
              {{ m.title }}
              <span v-if="m.reward" class="text-gray-500">({{ t('reward', { n: m.reward }) }})</span>
            </li>
          </ul>
        </div>
        <div class="card">
          <h2 class="font-semibold mb-2">{{ t('players') }}</h2>
          <p v-if="model.players.length === 0" class="text-sm text-gray-500">{{ t('noPlayer') }}</p>
          <ul v-else class="text-sm space-y-1">
            <li v-for="(p, i) in model.players" :key="i">
              <span class="inline-block w-2 h-2 rounded-full mr-1" :style="{ background: p.color }"></span>
              {{ p.name }} <span class="text-gray-500">{{ p.unit }}</span>
            </li>
          </ul>
        </div>
      </div>
    </template>
  </div>
</template>
