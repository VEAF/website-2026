<script setup lang="ts">
// The "Météo" panel (FEAT-CAMPAIGN-SITAC-WEATHER): the mission's weather of the campaign's server, as the bot gives it
// for the servers page, read when the panel opens;
// its clouds come from the sitac when it has them (the bot's are empty under a DCS cloud preset). Each airfield's own weather (its ATIS) is in its zone's popup.
import { computed, onMounted, ref } from 'vue'
import { getDcsBotServer } from '@/api/servers'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { missionWeatherRows } from '@/utils/campaignWeather'
import type { DistanceUnit } from '@/utils/mapTools'
import type { WeatherInfo } from '@/types/api'
import type { CampaignZoneClouds } from '@/types/campaign'

const props = defineProps<{
  serverName: string | null | undefined
  unit: DistanceUnit
  clouds?: CampaignZoneClouds | null // the mission's clouds from the sitac (a DCS preset leaves the bot's empty)
}>()
const { t } = useCampaignMessages()

const state = ref<'loading' | 'ready' | 'unavailable'>('loading')
const weather = ref<WeatherInfo | null>(null)
const rows = computed(() => (weather.value ? missionWeatherRows(weather.value, props.unit, t, props.clouds) : []))

onMounted(async () => {
  if (!props.serverName) return
  try {
    weather.value = (await getDcsBotServer(props.serverName)).server.weather
  } catch {
    // the bot down or the server unknown to it: the panel says the weather is unavailable, the map goes on
    weather.value = null
  }
  state.value = weather.value ? 'ready' : 'unavailable'
})
</script>

<template>
  <div class="text-sm text-gray-800">
    <p v-if="!serverName" class="text-gray-500" data-testid="weather-no-server">{{ t('weather.noServer') }}</p>
    <p v-else-if="state === 'loading'" class="text-gray-500" data-testid="weather-loading">
      <i class="fa-solid fa-spinner fa-spin mr-1"></i>{{ t('weather.loading') }}
    </p>
    <p v-else-if="state === 'unavailable' || !rows.length" class="text-gray-500" data-testid="weather-unavailable">
      {{ t('weather.unavailable') }}
    </p>
    <template v-else>
      <table class="w-full" data-testid="weather-rows">
        <tbody>
          <tr v-for="row in rows" :key="row.label" class="border-b border-gray-100 last:border-0">
            <th class="py-1.5 pr-4 text-left font-normal text-gray-500">{{ row.label }}</th>
            <td class="py-1.5 font-medium">{{ row.value }}</td>
          </tr>
        </tbody>
      </table>
      <p class="mt-3 text-xs text-gray-500">{{ t('weather.source') }}</p>
    </template>
  </div>
</template>
