import apiClient from './client'
import type { CampaignCopy, CampaignCopyDetail, CampaignRestoreEntry, Paginated } from '@/types/campaignHistory'

// The save history of a campaign (game master or campaign admin only): the copies the bot keeps, the restore log,
// and the restore itself, which the bot runs in the background.

function base(key: string): string {
  return `/campaign-history/${encodeURIComponent(key)}`
}

export async function getCampaignCopies(
  key: string,
  params: { skip?: number; limit?: number } = {},
): Promise<Paginated<CampaignCopy>> {
  const { data } = await apiClient.get<Paginated<CampaignCopy>>(`${base(key)}/copies`, { params })
  return data
}

export async function getCampaignCopy(key: string, copy: string): Promise<CampaignCopyDetail> {
  const { data } = await apiClient.get<CampaignCopyDetail>(`${base(key)}/copy`, { params: { copy } })
  return data
}

export async function getCampaignRestores(
  key: string,
  params: { skip?: number; limit?: number } = {},
): Promise<Paginated<CampaignRestoreEntry>> {
  const { data } = await apiClient.get<Paginated<CampaignRestoreEntry>>(`${base(key)}/restores`, { params })
  return data
}

/** Ask for a restore; `warn` and `delay` (seconds) are an admin's options, the backend ignores them otherwise. */
export async function restoreCampaignCopy(
  key: string,
  body: { copy: string; warn: boolean; delay: number },
): Promise<{ status: string }> {
  const { data } = await apiClient.post<{ status: string }>(`${base(key)}/restore`, body)
  return data
}
