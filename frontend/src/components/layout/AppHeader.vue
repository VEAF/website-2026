<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useMenuStore } from '@/stores/menu'
import { getSiteInfo } from '@/api/siteInfo'
import { useDiscordSupport } from '@/composables/useDiscordSupport'
import { useToast } from '@/composables/useToast'
import NavMenu from './NavMenu.vue'

const auth = useAuthStore()
const menu = useMenuStore()
const frontendVersion = __APP_SEMVER__
const backendVersion = ref('')
const { discordUrl, setUrl: setDiscordUrl, open: openDiscordSupport } = useDiscordSupport()
const toast = useToast()

async function fetchBackendVersion() {
  // never fails: an unreachable API gives an empty answer
  const data = await getSiteInfo()
  backendVersion.value = data.version ?? ''
  if (data.discord_support_url) {
    setDiscordUrl(data.discord_support_url)
  }
}
const router = useRouter()
const route = useRoute()
const mobileMenuOpen = ref(false)
const userDropdownOpen = ref(false)
const userDropdownRef = ref<HTMLElement | null>(null)

function toggleUserDropdown() {
  userDropdownOpen.value = !userDropdownOpen.value
}

function closeUserDropdown() {
  userDropdownOpen.value = false
}

const userButtonRef = ref<HTMLButtonElement | null>(null)

function escapeUserDropdown() {
  if (!userDropdownOpen.value) return
  closeUserDropdown()
  userButtonRef.value?.focus()
}

// Tab past the last entry closes the menu (a click on a place that takes no focus is onClickOutside's)
function onUserFocusOut(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  if (next && !userDropdownRef.value?.contains(next)) closeUserDropdown()
}

function onClickOutside(event: MouseEvent) {
  if (userDropdownRef.value && !userDropdownRef.value.contains(event.target as Node)) {
    closeUserDropdown()
  }
}

onMounted(() => {
  document.addEventListener('mousedown', onClickOutside)
  fetchBackendVersion()
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onClickOutside)
})

watch(() => route.fullPath, () => {
  closeUserDropdown()
  mobileMenuOpen.value = false
})

async function handleLogout() {
  closeUserDropdown()
  await auth.logout()
  toast.success('Déconnexion réussie')
  router.push('/')
}
</script>

<template>
  <header class="text-white shadow-lg" style="background: linear-gradient(#04519b, #033c73 60%, #02325f)">
    <div class="page-container">
      <div class="flex items-center justify-between h-16">
        <!-- Logo -->
        <RouterLink to="/" class="flex items-center gap-2 text-white hover:text-white/80">
          <span class="text-xl font-bold" :title="`Frontend: ${frontendVersion}\nBackend: ${backendVersion || '...'}`">VEAF</span>
        </RouterLink>

        <!-- Desktop Navigation -->
        <nav class="hidden lg:flex items-center gap-1" aria-label="Menu principal">
          <NavMenu :items="menu.items" />
        </nav>

        <!-- User actions -->
        <div class="flex items-center gap-4">
          <!-- Authenticated: dropdown menu -->
          <div v-if="auth.isAuthenticated" ref="userDropdownRef" class="relative hidden lg:block" @keydown.esc="escapeUserDropdown" @focusout="onUserFocusOut">
            <button
              ref="userButtonRef"
              type="button"
              :aria-expanded="userDropdownOpen"
              @click="toggleUserDropdown"
              class="flex items-center text-white hover:text-white text-sm px-3 py-2 rounded-md hover:bg-white/10"
            >
              <i class="fa-solid fa-user mr-1"></i>
              {{ auth.user?.nickname }}
              <i
                class="fa-solid fa-chevron-down ml-1 text-xs transition-transform"
                :class="{ 'rotate-180': userDropdownOpen }"
              ></i>
            </button>

            <Transition
              enter-active-class="transition duration-150 ease-out"
              enter-from-class="opacity-0 -translate-y-1"
              enter-to-class="opacity-100 translate-y-0"
              leave-active-class="transition duration-100 ease-in"
              leave-from-class="opacity-100 translate-y-0"
              leave-to-class="opacity-0 -translate-y-1"
            >
              <div
                v-if="userDropdownOpen"
                class="absolute right-0 mt-1 w-48 bg-white rounded-md shadow-lg py-1 z-50 border border-gray-200"
              >
                <RouterLink
                  to="/profile"
                  class="block px-4 py-2 text-sm text-gray-700 hover:text-veaf-600 hover:bg-gray-50"
                >
                  <i class="fa-solid fa-user mr-1"></i>Mon profil
                </RouterLink>
                <RouterLink
                  v-if="auth.isAdmin"
                  to="/admin"
                  class="block px-4 py-2 text-sm text-veaf-600 hover:text-veaf-800 hover:bg-gray-50"
                >
                  <i class="fa-solid fa-gear mr-1"></i>Administration
                </RouterLink>
                <button
                  v-if="discordUrl"
                  @click="openDiscordSupport(); closeUserDropdown()"
                  class="block w-full text-left px-4 py-2 text-sm text-gray-700 hover:text-veaf-600 hover:bg-gray-50"
                >
                  <i class="fa-brands fa-discord mr-1"></i>Support Discord
                </button>
                <div class="border-t border-gray-200 my-1"></div>
                <button
                  @click="handleLogout"
                  class="block w-full text-left px-4 py-2 text-sm text-gray-500 hover:text-red-600 hover:bg-gray-50"
                >
                  <i class="fa-solid fa-right-from-bracket mr-1"></i>Déconnexion
                </button>
              </div>
            </Transition>
          </div>

          <!-- Not authenticated -->
          <template v-if="!auth.isAuthenticated">
            <RouterLink to="/login" class="text-white hover:text-white/80 text-sm"><i class="fa-solid fa-right-to-bracket mr-1"></i>Connexion</RouterLink>
          </template>

          <!-- Mobile menu button -->
          <button
            type="button"
            class="lg:hidden p-2 -mr-2 text-white/80 hover:text-white"
            :aria-label="mobileMenuOpen ? 'Fermer le menu' : 'Ouvrir le menu'"
            :aria-expanded="mobileMenuOpen"
            data-test="mobile-menu"
            @click="mobileMenuOpen = !mobileMenuOpen"
          >
            <i :class="mobileMenuOpen ? 'fa-solid fa-xmark' : 'fa-solid fa-bars'" class="text-xl"></i>
          </button>
        </div>
      </div>

      <!-- Mobile Navigation -->
      <nav v-if="mobileMenuOpen" class="lg:hidden pb-4" aria-label="Menu principal">
        <NavMenu :items="menu.items" :mobile="true" />

        <!-- Mobile user actions -->
        <div class="border-t border-white/20 mt-2 pt-2">
          <template v-if="auth.isAuthenticated">
            <RouterLink
              to="/profile"
              class="block px-3 py-2 text-sm text-white hover:text-white hover:bg-white/10 rounded-md"
            >
              <i class="fa-solid fa-user mr-1"></i>Mon profil
            </RouterLink>
            <RouterLink
              v-if="auth.isAdmin"
              to="/admin"
              class="block px-3 py-2 text-sm text-white hover:text-white hover:bg-white/10 rounded-md"
            >
              <i class="fa-solid fa-gear mr-1"></i>Administration
            </RouterLink>
            <button
              v-if="discordUrl"
              @click="openDiscordSupport(); mobileMenuOpen = false"
              class="block w-full text-left px-3 py-2 text-sm text-white hover:text-white hover:bg-white/10 rounded-md"
            >
              <i class="fa-brands fa-discord mr-1"></i>Support Discord
            </button>
            <button
              @click="handleLogout"
              class="block w-full text-left px-3 py-2 text-sm text-white/80 hover:text-white hover:bg-white/10 rounded-md"
            >
              <i class="fa-solid fa-right-from-bracket mr-1"></i>Déconnexion
            </button>
          </template>
          <template v-else>
            <RouterLink
              to="/login"
              class="block px-3 py-2 text-sm text-white hover:text-white hover:bg-white/10 rounded-md"
            >
              <i class="fa-solid fa-right-to-bracket mr-1"></i>Connexion
            </RouterLink>
          </template>
        </div>
      </nav>
    </div>
  </header>
</template>
