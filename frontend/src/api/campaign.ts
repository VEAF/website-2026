import apiClient from './client'
import type {
  CampaignActionResult,
  CampaignData,
  CampaignListItem,
  CampaignLive,
  CampaignPoint,
  DiscordGuildRole,
  DiscordRoleMapping,
  DiscordStatusPreview,
  DiscordStatusRoles,
} from '@/types/campaign'
import type { Side } from '@/types/campaignControl'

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

/** The live tables; `side`, on a server's map only, is the side a controller or the game master reads. A pilot asks for
 * none: the backend gives him his slot's, and the answer's `side` says which. */
export async function getCampaignLive(key: string, side?: Side | null): Promise<CampaignLive> {
  const { data } = await apiClient.get<CampaignLive>(`/dcsbot/campaigns/${encodeURIComponent(key)}/live`, {
    params: side ? { side } : {},
  })
  return data
}

// --- A website user's action in the mission (base pilot, controller, game master) ---

/** A marker command at a map point, or an action of the players' campaign menu; the backend picks the role. */
export type CampaignAction =
  | { kind: 'marker'; lat: number; lon: number; text: string; side?: Side }
  | { kind: 'campaign'; action: 'buy'; item: string; target?: string }
  | { kind: 'campaign'; action: 'upgrade'; upgrade: string; zone: string }
  | { kind: 'campaign'; action: 'assault'; from: string; to: string }

export async function runCampaignAction(key: string, action: CampaignAction): Promise<CampaignActionResult> {
  const { data } = await apiClient.post<CampaignActionResult>(`/dcsbot/campaigns/${encodeURIComponent(key)}/action`, action)
  return data
}

// --- DCS's answer for a point of the map (base pilot, controller, game master) ---

/** The terrain elevation, DCS's MGRS and lat/lon of a point, from the campaign's server; any refusal throws. */
export async function getCampaignPoint(key: string, lat: number, lon: number): Promise<CampaignPoint> {
  const { data } = await apiClient.get<CampaignPoint>(`/dcsbot/campaigns/${encodeURIComponent(key)}/point`, {
    params: { lat, lon },
  })
  return data
}

// --- Admin: Discord role -> website role ---

export async function getDiscordRoleMappings(): Promise<DiscordRoleMapping[]> {
  const { data } = await apiClient.get<{ items: DiscordRoleMapping[]; total: number }>('/admin/discord-roles', {
    params: { limit: 100 },
  })
  return data.items
}

// The VEAF Discord server's roles, in Discord's order; a 503 when the site cannot ask Discord
export async function getDiscordGuildRoles(): Promise<DiscordGuildRole[]> {
  const { data } = await apiClient.get<DiscordGuildRole[]>('/admin/discord-roles/guild')
  return data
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

// The two Discord roles the site status follows; null when it is given by hand
export async function getDiscordStatusRoles(): Promise<DiscordStatusRoles | null> {
  const { data } = await apiClient.get<DiscordStatusRoles | null>('/admin/discord-roles/status')
  return data
}

export async function previewDiscordStatusRoles(roles: DiscordStatusRoles): Promise<DiscordStatusPreview> {
  const { data } = await apiClient.post<DiscordStatusPreview>('/admin/discord-roles/status/preview', roles)
  return data
}

export async function setDiscordStatusRoles(roles: DiscordStatusRoles): Promise<DiscordStatusRoles> {
  const { data } = await apiClient.put<DiscordStatusRoles>('/admin/discord-roles/status', roles)
  return data
}

export async function clearDiscordStatusRoles(): Promise<void> {
  await apiClient.delete('/admin/discord-roles/status')
}
