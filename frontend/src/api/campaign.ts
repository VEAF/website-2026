import apiClient from './client'
import type { CampaignData, CampaignListItem, CampaignLive, DiscordRoleMapping } from '@/types/campaign'

export async function getCampaigns(): Promise<CampaignListItem[]> {
  const { data } = await apiClient.get<{ campaigns: CampaignListItem[] }>('/dcsbot/campaigns')
  return data.campaigns
}

// No `view` parameter: the backend picks it from the logged-in user's role
export async function getCampaign(key: string): Promise<CampaignData> {
  const { data } = await apiClient.get<CampaignData>(`/dcsbot/campaigns/${encodeURIComponent(key)}`)
  return data
}

// --- Real time (game master and controller) ---

/** Open or renew the live feed of a campaign for the bot's lease (60 s). */
export async function openCampaignLease(key: string): Promise<void> {
  await apiClient.post(`/dcsbot/campaigns/${encodeURIComponent(key)}/live/lease`)
}

export async function getCampaignLive(key: string): Promise<CampaignLive> {
  const { data } = await apiClient.get<CampaignLive>(`/dcsbot/campaigns/${encodeURIComponent(key)}/live`)
  return data
}

// --- Admin: Discord role -> website role ---

export async function getDiscordRoleMappings(): Promise<DiscordRoleMapping[]> {
  const { data } = await apiClient.get<{ items: DiscordRoleMapping[]; total: number }>('/admin/discord-roles', {
    params: { limit: 100 },
  })
  return data.items
}

export async function createDiscordRoleMapping(payload: {
  discord_role_id: string
  label: string
  role: string
}): Promise<DiscordRoleMapping> {
  const { data } = await apiClient.post<DiscordRoleMapping>('/admin/discord-roles', payload)
  return data
}

export async function deleteDiscordRoleMapping(id: number): Promise<void> {
  await apiClient.delete(`/admin/discord-roles/${id}`)
}
