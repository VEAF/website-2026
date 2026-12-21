import { ref } from 'vue'
import { getCampaigns } from '@/api/campaign'
import type { CampaignListItem } from '@/types/campaign'
import { serverMapLink, type ServerMapLink } from '@/utils/campaign'

// Where the campaign map icon of a campaign server leads (see `serverMapLink`): its campaign map, else the list of
// campaigns.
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

  function mapLink(serverName: string): ServerMapLink {
    return serverMapLink(serverName, campaigns.value)
  }

  return { loadCampaigns, mapLink }
}
