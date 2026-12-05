import apiClient from './client'
import type { CampaignData, CampaignListItem, DiscordRoleMapping } from '@/types/campaign'

export async function getCampaigns(): Promise<CampaignListItem[]> {
  const { data } = await apiClient.get<{ campaigns: CampaignListItem[] }>('/dcsbot/campaigns')
  return data.campaigns
}

// No `view` parameter: the backend picks it from the logged-in user's role
export async function getCampaign(key: string): Promise<CampaignData> {
  const { data } = await apiClient.get<CampaignData>(`/dcsbot/campaigns/${encodeURIComponent(key)}`)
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
