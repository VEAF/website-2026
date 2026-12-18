<script setup lang="ts">
// The "Météo" panel (FEAT-CAMPAIGN-SITAC-WEATHER): the mission's weather from the sitac, the ATIS at sea level (VMCT), its
// one source since ticket 05 (the bot's server weather ignored a DCS cloud preset). Each airfield's own weather (its
// ATIS) is in its zone's popup.
import { computed } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { missionWeatherRows } from '@/utils/campaignWeather'
import type { DistanceUnit } from '@/utils/mapTools'
import type { CampaignMissionWeather } from '@/types/campaign'

const props = defineProps<{
  weather?: CampaignMissionWeather | null
  unit: DistanceUnit
  // a server's live map: an airfield's weather is in its card, there is no zone (VMCT FEAT-SITAC-LIVE-WEATHER)
  liveOnly?: boolean
}>()
const { t } = useCampaignMessages()

const rows = computed(() => (props.weather ? missionWeatherRows(props.weather, props.unit, t) : []))
</script>

<template>
  <div class="text-sm text-gray-800">
    <p v-if="!rows.length" class="text-gray-500" data-testid="weather-unavailable">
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
      <p class="mt-3 text-xs text-gray-500" data-testid="weather-source">{{ t(liveOnly ? 'weather.sourceLive' : 'weather.source') }}</p>
    </template>
  </div>
</template>
