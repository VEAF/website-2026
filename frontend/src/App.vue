<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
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

// A new page takes the focus: else the keyboard and a screen reader stay on the link that led to it, in the menu.
// Two routes of one view (the campaign map and its full-window size) are one page, and keep it.
const mainRef = ref<HTMLElement | null>(null)
const router = useRouter()
const stopFocus = router.afterEach((to, from, failure) => {
  if (failure || to.path === from.path || !from.matched.length) return
  const view = (route: typeof to) => route.matched[0]?.components?.default
  if (view(to) !== view(from)) mainRef.value?.focus({ preventScroll: true })
})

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
  stopFocus()
  headerStore.stopPolling()
  stopVersionCheck()
})
</script>

<template>
  <!-- `wide`: the page fills the window under the header (no footer, no scroll), its content taking all the height -->
  <div class="flex flex-col" :class="$route.meta.wide ? 'h-screen' : 'min-h-screen'">
    <a
      v-if="!$route.meta.bare"
      href="#contenu"
      class="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-1300 focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:shadow-lg"
      @click.prevent="mainRef?.focus()"
    >
      Aller au contenu
    </a>
    <AppHeader v-if="!$route.meta.bare" />
    <main
      id="contenu"
      ref="mainRef"
      tabindex="-1"
      class="flex-1 outline-hidden"
      :class="$route.meta.wide ? 'min-h-0' : $route.meta.fullWidth || $route.meta.bare ? '' : 'page-container py-6'"
    >
      <RouterView />
    </main>
    <AppFooter v-if="!$route.meta.bare && !$route.meta.wide" />
  </div>
  <ConfirmModal />
  <DiscordSupportModal />
  <VersionNotification />
</template>
