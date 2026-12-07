<script setup lang="ts">
import { onMounted, onUnmounted, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useMenuStore } from '@/stores/menu'
import { useHeaderStore } from '@/stores/header'
import { useVersionCheck } from '@/composables/useVersionCheck'
import AppHeader from '@/components/layout/AppHeader.vue'
import AppFooter from '@/components/layout/AppFooter.vue'
import ConfirmModal from '@/components/ui/ConfirmModal.vue'
import DiscordSupportModal from '@/components/ui/DiscordSupportModal.vue'
import VersionNotification from '@/components/ui/VersionNotification.vue'

const auth = useAuthStore()
const menu = useMenuStore()
const headerStore = useHeaderStore()
const { startVersionCheck, stopVersionCheck } = useVersionCheck()

// The backend filters the menu by user (level, radio right): reload it on login, logout or a change of right.
// Declared here, not after an await in onMounted, so that it stops with the component; the first load is onMounted's.
let menuLoaded = false
watch(
  () => [auth.user?.id ?? null, auth.canSendRadio] as const,
  () => {
    if (menuLoaded) void menu.fetchMenu()
  },
)

onMounted(async () => {
  if (auth.isAuthenticated) {
    await auth.fetchUser()
  }
  await menu.fetchMenu()
  menuLoaded = true
  headerStore.startPolling()
  startVersionCheck()
})

onUnmounted(() => {
  headerStore.stopPolling()
  stopVersionCheck()
})
</script>

<template>
  <div class="min-h-screen flex flex-col">
    <AppHeader v-if="!$route.meta.bare" />
    <main class="flex-1" :class="$route.meta.fullWidth || $route.meta.bare ? '' : 'page-container py-6'">
      <RouterView />
    </main>
    <AppFooter v-if="!$route.meta.bare" />
  </div>
  <ConfirmModal />
  <DiscordSupportModal />
  <VersionNotification />
</template>
