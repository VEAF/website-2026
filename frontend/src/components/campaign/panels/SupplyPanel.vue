<script setup lang="ts">
// Supply of each side the view carries (advanced pilot: the players' side; game master: both): stock, routes
// and the deliveries under way. Moved here from the campaign page, unchanged in substance.
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { DELIVERY_ICONS, etaIsEstimate, formatDuration, isCutOff, sideColor, type MapModel } from '@/utils/campaign'

defineProps<{ model: MapModel }>()
const { t } = useCampaignMessages()
</script>

<template>
  <section class="space-y-5" data-testid="panel-supply">
    <div v-for="s in model.supply" :key="s.side" data-testid="supply-side">
      <h3 class="mb-1 flex items-center gap-2 font-semibold">
        <span class="inline-block h-3 w-3 rounded-full" :style="{ background: sideColor(s.side) }"></span>
        {{ t(s.own ? 'supplyOwn' : 'supplyEnemy', { side: t(`side.${s.side}`, {}, s.side) }) }}
      </h3>
      <p class="mb-2 text-xs text-gray-500">
        <span v-if="s.stock != null">{{ t('supplyStock', { n: Math.round(s.stock) }) }}</span>
        <span v-if="s.perHour != null"> · {{ t('supplyPerHour', { n: Math.round(s.perHour * 10) / 10 }) }}</span>
      </p>
      <h4 class="panel-subtitle">{{ t('supplyRoutes') }}</h4>
      <p v-if="s.routes.length === 0" class="mb-2 text-sm text-gray-500">{{ t('noRoute') }}</p>
      <ul v-else class="mb-2 space-y-1 text-sm">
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
      <h4 class="panel-subtitle">{{ t('supplyDeliveries') }}</h4>
      <p v-if="s.deliveries.length === 0" class="text-sm text-gray-500">{{ t('noDelivery') }}</p>
      <ul v-else class="space-y-1 text-sm">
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
  </section>
</template>
