<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { getPage } from '@/api/pages'
import { getUrlBySlug } from '@/api/urls'
import { setPageTitle } from '@/utils/pageTitle'
import { renderMarkdown } from '@/composables/useMarkdown'
import { usePageWidth } from '@/composables/usePageWidth'
import type { Page, Url } from '@/types/api'
import ErrorPage from '@/components/ui/ErrorPage.vue'

const route = useRoute()
const page = ref<Page | null>(null)
const redirectUrl = ref<Url | null>(null)
const countdown = ref(0)
const loading = ref(true)
const error = ref('')
const { width, toggle: toggleWidth } = usePageWidth()
let countdownTimer: ReturnType<typeof setInterval> | null = null
// how many addresses this page was asked to show; leaving counts as one more
let visits = 0

function clearCountdown() {
  if (countdownTimer) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

function startCountdown(seconds: number, target: string) {
  countdown.value = seconds
  countdownTimer = setInterval(() => {
    countdown.value--
    if (countdown.value <= 0) {
      clearCountdown()
      window.location.replace(target)
    }
  }, 1000)
}

async function fetchContent() {
  loading.value = true
  error.value = ''
  page.value = null
  redirectUrl.value = null
  clearCountdown()

  const slug = route.params.slug as string
  // a late answer must neither rename the tab nor send away the visitor gone to another page meanwhile
  const visit = ++visits
  const left = () => visit !== visits

  // Step 1: Try loading as a CMS page
  try {
    const found = await getPage(slug)
    if (left()) return
    page.value = found
    setPageTitle(found.title)
    loading.value = false
    return
  } catch {
    // Page not found — try URL redirect
    if (left()) return
  }

  // Step 2: Try loading as a URL redirect
  try {
    const url = await getUrlBySlug(slug)
    if (left()) return
    if (url.delay === 0) {
      // Instant redirect — keep loading state while browser navigates. It takes this page's place in the history:
      // « back » would come here again, and be sent away again
      window.location.replace(url.target)
      return
    }
    // Delayed redirect: show banner with countdown
    redirectUrl.value = url
    startCountdown(url.delay, url.target)
  } catch {
    // Neither page nor URL found
    if (left()) return
    error.value = 'Page non trouvée'
    setPageTitle(error.value)
  }

  loading.value = false
}

onMounted(fetchContent)
watch(() => route.params.slug, fetchContent)
onUnmounted(() => {
  visits++
  clearCountdown()
})
</script>

<template>
  <!-- The route is `fullWidth`: this view sets its own width, wider than the site's `page-container` for a page -->
  <div v-if="loading" class="page-container py-6">
    <div class="text-center py-12 text-gray-500">Chargement...</div>
  </div>

  <!-- Redirect banner with countdown -->
  <div v-else-if="redirectUrl" class="page-container py-6">
    <div class="max-w-2xl mx-auto py-20 text-center">
      <div class="card p-8">
        <div class="text-veaf-400 mb-4">
          <i class="fa-solid fa-arrow-up-right-from-square text-4xl"></i>
        </div>
        <h1 class="text-2xl font-semibold mb-4">Redirection en cours...</h1>
        <p class="text-gray-600 mb-6">
          Vous allez être redirigé vers
          <a :href="redirectUrl.target" class="text-veaf-600 hover:text-veaf-800 underline break-all">
            {{ redirectUrl.target }}
          </a>
          dans <span class="font-bold text-veaf-600">{{ countdown }}</span> seconde(s).
        </p>
        <a :href="redirectUrl.target" class="btn-primary">
          <i class="fa-solid fa-arrow-up-right-from-square mr-1"></i>Aller maintenant
        </a>
      </div>
    </div>
  </div>

  <!-- 404 -->
  <div v-else-if="error" class="page-container py-6">
    <ErrorPage
      :code="404"
      title="Cible non identifiée"
      subtitle="« Houston, on a perdu la page... »"
      description="L'appareil que vous cherchez ne figure plus sur nos radars. Il a peut-être été abattu, ou simplement il n'a jamais décollé."
      icon="fa-solid fa-plane-slash"
      icon-color="text-gray-400"
    />
  </div>

  <!-- CMS page content: wide by default (90 % of a 2,000 px screen), the former 896 px on request -->
  <div v-else-if="page" class="w-full px-4 py-6">
    <div
      data-testid="page-card"
      class="mx-auto card"
      :class="width === 'wide' ? 'max-w-[1800px]' : 'max-w-4xl'"
    >
      <div class="flex items-start justify-between gap-4 mb-6">
        <h1 class="text-3xl font-bold">{{ page.title }}</h1>
        <button
          type="button"
          data-testid="page-width-toggle"
          class="shrink-0 mt-1 p-2 rounded-sm text-gray-400 hover:text-gray-700 hover:bg-gray-100 max-md:hidden"
          :title="width === 'wide' ? 'Réduire la largeur de la page' : 'Élargir la page'"
          :aria-label="width === 'wide' ? 'Réduire la largeur de la page' : 'Élargir la page'"
          @click="toggleWidth"
        >
          <i class="fa-solid" :class="width === 'wide' ? 'fa-compress' : 'fa-expand'"></i>
        </button>
      </div>
      <div v-for="block in page.blocks" :key="block.id" class="prose page-text max-w-none mb-6">
        <div v-if="block.type === 1" v-html="renderMarkdown(block.content)"></div>
      </div>
    </div>
  </div>
</template>
