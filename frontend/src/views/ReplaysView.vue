<script setup lang="ts">
import { computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import TacviewReplaysTab from '@/components/replays/TacviewReplaysTab.vue'
import SitacRecordingsTab from '@/components/replays/SitacRecordingsTab.vue'
import MissionReplaysTab from '@/components/replays/MissionReplaysTab.vue'

// The Replays page (VMCT FEAT-REPLAYS-ONE-PAGE): « revoir mon vol » in one place, three tabs. Tacview (the servers'
// Tacview files, kept as long as the bot's `delete_after` says), SITAC (the campaign map's recordings, 30 days) and « Par mission » (both, grouped by mission
// run). The tab is in the address (`?tab=`); without it, the last tab chosen in this browser, else Tacview. Each tab
// keeps its own right: one the visitor may not see is not shown, and the backend refuses it anyway.
type Tab = 'tacview' | 'sitac' | 'missions'

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'tacview', label: 'Tacview', icon: 'fa-solid fa-film' },
  { id: 'sitac', label: 'SITAC', icon: 'fa-solid fa-map-location-dot' },
  { id: 'missions', label: 'Par mission', icon: 'fa-solid fa-layer-group' },
]
const STORED_TAB = 'veaf-replays-tab'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

const allowed = computed<Record<Tab, boolean>>(() => ({
  tacview: auth.canOpenReplays,
  sitac: auth.canOpenSitacRecordings,
  // the two lists together: whoever reads one of them (ROLE_SITAC_BUFFER alone has no recording to group)
  missions: auth.canOpenReplays || auth.canReadSitacRecordings,
}))
const tabs = computed(() => TABS.filter((t) => allowed.value[t.id]))

function isTab(value: unknown): value is Tab {
  return typeof value === 'string' && TABS.some((t) => t.id === value)
}

function storedTab(): Tab | null {
  try {
    const value = localStorage.getItem(STORED_TAB)
    return isTab(value) ? value : null
  } catch {
    return null
  }
}

const tab = computed<Tab | null>(() => {
  const asked = route.query.tab
  for (const candidate of [asked, storedTab(), 'tacview']) {
    if (isTab(candidate) && allowed.value[candidate]) return candidate
  }
  return tabs.value[0]?.id ?? null
})

// the tab shown goes into the address (a link to the page gives the same tab) and is remembered for the next visit
// (the address too: the menu's link to the page has no tab, and the tab shown may not change)
watch(
  [tab, () => route.query.tab],
  ([value]) => {
    if (!value) return
    try {
      localStorage.setItem(STORED_TAB, value)
    } catch {
      // a browser that refuses storage just opens on Tacview
    }
    if (route.query.tab !== value) router.replace({ query: { ...route.query, tab: value } })
  },
  { immediate: true },
)

function choose(value: Tab) {
  // another tab starts without the filters of this one
  if (value !== tab.value) router.push({ query: { tab: value } })
}
</script>

<template>
  <div>
    <AppBreadcrumb :show-title="false" />

    <h1 class="mb-3 text-2xl font-bold"><i class="fa-solid fa-film mr-2"></i>Replays</h1>
    <nav class="mb-4 flex flex-wrap gap-1 border-b border-gray-200" role="tablist" aria-label="Replays" data-testid="replay-tabs">
      <button
        v-for="t in tabs"
        :key="t.id"
        type="button"
        role="tab"
        :aria-selected="tab === t.id"
        class="-mb-px rounded-t-md border px-4 py-2 text-sm font-medium"
        :class="
          tab === t.id
            ? 'border-gray-200 border-b-white bg-white text-veaf-700'
            : 'border-transparent bg-white/70 text-gray-700 hover:bg-white hover:text-veaf-700'
        "
        :data-testid="`tab-${t.id}`"
        @click="choose(t.id)"
      >
        <i :class="[t.icon, 'mr-1']"></i>{{ t.label }}
      </button>
    </nav>

    <TacviewReplaysTab v-if="tab === 'tacview'" />
    <SitacRecordingsTab v-else-if="tab === 'sitac'" />
    <MissionReplaysTab v-else-if="tab === 'missions'" :tacview="allowed.tacview" />
  </div>
</template>
