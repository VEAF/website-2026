import { ref } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import { getCampaigns } from '@/api/campaign'
import type { CampaignListItem } from '@/types/campaign'
import { campaignKeyForServer } from '@/utils/campaign'

// Where the "campaign map" icon of a DCS server leads: straight to its map when the server has exactly one
// campaign, to the list of campaigns otherwise (none found, several, or the bot unreachable).
export function useServerCampaigns() {
  const campaigns = ref<CampaignListItem[]>([])
  let loaded = false

  async function loadCampaigns() {
    if (loaded) return
    loaded = true
    try {
      campaigns.value = await getCampaigns()
    } catch {
      campaigns.value = [] // the list page shows the error itself
    }
  }

  function campaignLocation(serverName: string): RouteLocationRaw {
    const key = campaignKeyForServer(serverName, campaigns.value)
    return key ? { name: 'campaign', params: { campaignKey: key } } : { name: 'campaigns' }
  }

  return { loadCampaigns, campaignLocation }
}
