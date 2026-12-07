<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { getCampaigns } from '@/api/campaign'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useAuthStore } from '@/stores/auth'
import type { CampaignListItem } from '@/types/campaign'
import axios from 'axios'

const { t, locale } = useCampaignMessages()
const auth = useAuthStore()

const campaigns = ref<CampaignListItem[]>([])
const loading = ref(true)
const error = ref<string | null>(null)

function errorMessage(e: unknown): string {
  const reason = axios.isAxiosError(e) ? e.response?.data?.detail?.reason : null
  return t(typeof reason === 'string' ? reason : 'bot_error', {}, t('bot_error'))
}

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString(locale) : ''
}

onMounted(async () => {
  try {
    campaigns.value = await getCampaigns()
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div>
    <h1 class="text-2xl font-bold mb-2">{{ t('listTitle') }}</h1>
    <p class="text-gray-600 mb-6">{{ t('listIntro') }}</p>
    <!-- Radio messages on SRS: only for the holders of the radio role -->
    <RouterLink v-if="auth.canSendRadio" :to="{ name: 'radio' }" class="btn-secondary inline-block mb-6" data-test="radio-link">
      <i class="fa-solid fa-tower-broadcast mr-1"></i>Message radio
    </RouterLink>

    <div v-if="loading" class="text-gray-500">{{ t('loading') }}</div>
    <div v-else-if="error" class="card text-red-700 bg-red-50">{{ error }}</div>
    <div v-else-if="campaigns.length === 0" class="card text-center py-8 text-gray-500">{{ t('noCampaign') }}</div>
    <div v-else class="grid gap-4 md:grid-cols-2">
      <RouterLink
        v-for="c in campaigns"
        :key="c.key"
        :to="{ name: 'campaign', params: { campaignKey: c.key } }"
        class="card hover:shadow-md transition-shadow"
      >
        <h2 class="text-lg font-semibold text-veaf-600">
          <i class="fa-solid fa-map-location-dot mr-1"></i>{{ c.campaign }}
        </h2>
        <div class="text-sm text-gray-600 mt-1">{{ c.server_label || c.server_name }}</div>
        <div class="text-xs text-gray-500 mt-2">
          <span v-if="c.theatre">{{ c.theatre }} · </span>
          <span v-if="c.server_status">{{ t('status') }} {{ c.server_status }} · </span>
          <span v-if="c.updated_at">{{ t('updatedAt', { date: formatDate(c.updated_at) }) }}</span>
        </div>
      </RouterLink>
    </div>
  </div>
</template>
