<script setup lang="ts">
// The players' campaign menu (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER): the shop with its prices and the side's credits,
// the zone upgrades and blue's assault orders, from the block's `shop`. It only chooses: the workspace confirms,
// sends the order to the mission and tells its answer. The mission checks the price, the credits and the level.
import { computed, reactive } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { playerSide } from '@/utils/campaign'
import type { CampaignAction } from '@/api/campaign'
import type { CampaignSitac } from '@/types/campaign'

const props = defineProps<{ sitac: CampaignSitac; busy?: boolean }>()
const emit = defineEmits<{ order: [action: CampaignAction, label: string, price: number | undefined] }>()
const { t } = useCampaignMessages()

const shop = computed(() => props.sitac.shop ?? {})
const items = computed(() => (Array.isArray(shop.value.items) ? shop.value.items : []))
const upgrades = computed(() => (Array.isArray(shop.value.upgrades) ? shop.value.upgrades : []))
const upgradeZones = computed(() => (Array.isArray(shop.value.upgrade_zones) ? shop.value.upgrade_zones : []))
const assaults = computed(() => shop.value.assaults)
const orders = computed(() => (Array.isArray(assaults.value?.orders) ? assaults.value.orders : []))
const credits = computed(() => props.sitac.sides?.[playerSide(props.sitac)]?.credits)
const zoneTitles = computed(() => new Map(upgradeZones.value.map((z) => [z.name, z.title || z.name])))

// the destination picked for each item, and the zone for each upgrade
const picked = reactive<Record<string, string>>({})

function buy(item: (typeof items.value)[number]) {
  const targets = Array.isArray(item.targets) ? item.targets : null
  const target = targets ? picked[`item.${item.id}`] || targets[0]?.name : undefined
  if (targets && !target) return
  emit('order', { kind: 'campaign', action: 'buy', item: item.id, target }, item.title || item.id, item.price)
}
function upgrade(u: (typeof upgrades.value)[number]) {
  const zone = picked[`upgrade.${u.id}`] || upgradeZones.value[0]?.name
  if (!zone) return
  emit('order', { kind: 'campaign', action: 'upgrade', upgrade: u.id, zone }, u.title || u.id, u.price)
}
function assault(order: { from: string; to: string }) {
  emit(
    'order',
    { kind: 'campaign', action: 'assault', from: order.from, to: order.to },
    t('shop.assaultOrder', { from: order.from, to: order.to }),
    assaults.value?.price,
  )
}
</script>

<template>
  <section class="space-y-5 text-sm" data-testid="panel-campaign">
    <p v-if="credits != null" class="rounded bg-amber-50 px-3 py-2 font-medium text-amber-900" data-testid="shop-credits">
      <i class="fa-solid fa-coins mr-1.5"></i>{{ t('shop.credits', { n: credits }) }}
    </p>

    <div>
      <h3 class="panel-subtitle">{{ t('shop.items') }}</h3>
      <p v-if="items.length === 0" class="text-gray-500">{{ t('shop.none') }}</p>
      <ul class="space-y-2">
        <li v-for="item in items" :key="item.id" class="rounded-lg border border-gray-200 p-2" data-testid="shop-item">
          <div class="flex items-center gap-2">
            <span class="min-w-0 flex-1 font-medium text-gray-900">{{ item.title || item.id }}</span>
            <span v-if="item.price != null" class="shrink-0 text-xs text-gray-600">{{ t('shop.price', { n: item.price }) }}</span>
            <button
              class="shrink-0 rounded bg-veaf-600 px-2 py-1 text-xs font-medium text-white hover:bg-veaf-700 disabled:opacity-50"
              :disabled="busy || (Array.isArray(item.targets) && item.targets.length === 0)"
              :data-testid="`shop-buy-${item.id}`"
              @click="buy(item)"
            >
              {{ t('shop.buy') }}
            </button>
          </div>
          <select
            v-if="Array.isArray(item.targets) && item.targets.length"
            v-model="picked[`item.${item.id}`]"
            class="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-xs"
            :aria-label="t('shop.target')"
            data-1p-ignore
            autocomplete="off"
          >
            <option v-for="target in item.targets" :key="target.name" :value="target.name">
              {{ target.title || target.name }}
            </option>
          </select>
        </li>
      </ul>
    </div>

    <div v-if="upgrades.length > 0 && upgradeZones.length > 0">
      <h3 class="panel-subtitle">{{ t('shop.upgrades') }}</h3>
      <ul class="space-y-2">
        <li v-for="u in upgrades" :key="u.id" class="rounded-lg border border-gray-200 p-2" data-testid="shop-upgrade">
          <div class="flex items-center gap-2">
            <span class="min-w-0 flex-1 font-medium text-gray-900">{{ u.title || u.id }}</span>
            <span v-if="u.price != null" class="shrink-0 text-xs text-gray-600">{{ t('shop.price', { n: u.price }) }}</span>
            <button
              class="shrink-0 rounded bg-veaf-600 px-2 py-1 text-xs font-medium text-white hover:bg-veaf-700 disabled:opacity-50"
              :disabled="busy"
              :data-testid="`shop-upgrade-${u.id}`"
              @click="upgrade(u)"
            >
              {{ t('shop.buy') }}
            </button>
          </div>
          <select
            v-model="picked[`upgrade.${u.id}`]"
            class="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-xs"
            :aria-label="t('shop.zone')"
            data-1p-ignore
            autocomplete="off"
          >
            <option v-for="z in upgradeZones" :key="z.name" :value="z.name">{{ zoneTitles.get(z.name) }}</option>
          </select>
        </li>
      </ul>
    </div>

    <div v-if="assaults">
      <h3 class="panel-subtitle">
        {{ t('shop.assaults') }}
        <span v-if="assaults.price != null" class="font-normal text-gray-500">· {{ t('shop.price', { n: assaults.price }) }}</span>
      </h3>
      <p v-if="orders.length === 0" class="text-gray-500">{{ t('shop.noOrder') }}</p>
      <ul class="space-y-1">
        <li v-for="o in orders" :key="`${o.from}>${o.to}`" class="flex items-center gap-2" data-testid="shop-assault">
          <span class="min-w-0 flex-1">{{ t('shop.assaultOrder', { from: o.from, to: o.to }) }}</span>
          <button
            class="shrink-0 rounded bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
            :disabled="busy"
            @click="assault(o)"
          >
            {{ t('shop.order') }}
          </button>
        </li>
      </ul>
    </div>
  </section>
</template>

