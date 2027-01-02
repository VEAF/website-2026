import apiClient from './client'

export interface DiscordMember {
  discord_id: string
  name: string
  username: string
  is_cadet: boolean
  is_member: boolean
  site_nickname: string | null
}

/** Whether an admin has picked the cadets' Discord role. */
export async function getCadetsReady(): Promise<boolean> {
  const { data } = await apiClient.get<{ ready: boolean }>('/cadets')
  return data.ready
}

/** The people of the VEAF Discord whose name starts with `q`. */
export async function searchDiscordMembers(q: string): Promise<DiscordMember[]> {
  const { data } = await apiClient.get<DiscordMember[]>('/cadets/search', { params: { q } })
  return data
}

export async function setCadetRole(discordId: string, given: boolean): Promise<DiscordMember> {
  const url = `/cadets/${discordId}`
  const { data } = given ? await apiClient.put<DiscordMember>(url) : await apiClient.delete<DiscordMember>(url)
  return data
}
