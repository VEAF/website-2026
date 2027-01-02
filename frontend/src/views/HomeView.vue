<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { getModules } from '@/api/modules'
import type { Module } from '@/types/module'
import { MODULE_TYPE_AIRCRAFT, MODULE_TYPE_HELICOPTER, MODULE_TYPE_MAP, MODULE_TYPE_SPECIAL } from '@/constants/modules'
import HeroBanner from '@/components/home/HeroBanner.vue'
import ModuleCard from '@/components/home/ModuleCard.vue'

const modules = ref<Module[]>([])
const loading = ref(true)

function sortByLandingPage(a: Module, b: Module) {
  return (a.landing_page_number ?? 0) - (b.landing_page_number ?? 0)
}

const aircrafts = computed(() =>
  modules.value
    .filter(m => m.type === MODULE_TYPE_AIRCRAFT && m.landing_page)
    .sort(sortByLandingPage)
)

const helicopters = computed(() =>
  modules.value
    .filter(m => m.type === MODULE_TYPE_HELICOPTER && m.landing_page)
    .sort(sortByLandingPage)
)

const maps = computed(() =>
  modules.value
    .filter(m => m.type === MODULE_TYPE_MAP && m.landing_page)
    .sort(sortByLandingPage)
)

const specials = computed(() =>
  modules.value
    .filter(m => m.type === MODULE_TYPE_SPECIAL && m.landing_page)
    .sort(sortByLandingPage)
)

onMounted(async () => {
  try {
    modules.value = await getModules()
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div>
    <!-- Hero Banner -->
    <HeroBanner />

    <!-- Loading -->
    <div v-if="loading" class="text-center py-12 text-gray-500">Chargement...</div>

    <template v-else>
      <!-- Aircrafts -->
      <section v-if="aircrafts.length" class="page-container mb-6">
        <div class="bg-white shadow-lg rounded-lg p-4">
          <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            <ModuleCard v-for="m in aircrafts" :key="m.id" :module="m" variant="card" />
          </div>
        </div>
      </section>

      <!-- Helicopters -->
      <section v-if="helicopters.length" class="page-container mb-6">
        <div class="bg-white shadow-lg rounded-lg p-4">
          <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            <ModuleCard v-for="m in helicopters" :key="m.id" :module="m" variant="card" />
          </div>
        </div>
      </section>

      <!-- Maps -->
      <section v-if="maps.length" class="page-container mb-6">
        <div class="bg-white shadow-lg rounded-lg p-4 space-y-4">
          <ModuleCard v-for="m in maps" :key="m.id" :module="m" variant="banner" />
        </div>
      </section>

      <!-- Specials -->
      <section v-if="specials.length" class="page-container mb-6">
        <div class="bg-white shadow-lg rounded-lg p-4 space-y-4">
          <ModuleCard v-for="m in specials" :key="m.id" :module="m" variant="banner" />
        </div>
      </section>

      <!-- Bottom Banners -->
      <section class="page-container mb-6">
        <div class="bg-white shadow-lg rounded-lg p-4">
          <RouterLink to="/roster?tab=bms" class="block group">
            <div class="relative overflow-hidden rounded-lg">
              <img src="/img/bms.webp" alt="BMS" class="w-full" />
              <div class="absolute inset-0 bg-black/50 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-200">
                <span class="text-white font-bold text-xl md:text-3xl translate-y-3 group-hover:translate-y-0 transition-transform duration-200">BMS</span>
              </div>
            </div>
          </RouterLink>
        </div>
      </section>

      <section class="page-container mb-6">
        <div class="bg-white shadow-lg rounded-lg p-4">
          <img src="/img/uh-1h-boat.webp" alt="UH-1H" class="w-full rounded-lg" />
        </div>
      </section>
    </template>
  </div>
</template>
