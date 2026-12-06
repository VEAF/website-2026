import { ref } from 'vue'
import { getCampaigns } from '@/api/campaign'
import type { CampaignListItem } from '@/types/campaign'
import { serverMapLink, type ServerMapLink } from '@/utils/campaign'

// Where the map icon of a DCS server leads (see `serverMapLink`): its campaign map, else its old Foothold SITAC,
// else the list of campaigns.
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

  function mapLink(serverName: string, sitacUrl: string | null | undefined): ServerMapLink {
    return serverMapLink(serverName, sitacUrl, campaigns.value)
  }

  return { loadCampaigns, mapLink }
}
