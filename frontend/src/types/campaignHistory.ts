import type { CampaignSitac } from '@/types/campaign'

/** The tier a copy is in now (as the bot thins them), or `before-restore` for a copy kept before a restore. */
export type CampaignCopyTier = 'hour' | 'hourly' | 'daily' | 'before-restore' | null

/** One copy of a campaign's save, as listed: its summary written by the bot, without the per-zone table. */
export interface CampaignCopy {
  id: string
  /** `copies/<id>` or `before-restore/<id>`: what a restore asks for */
  copy: string
  tier: CampaignCopyTier
  kind: 'copy' | 'before-restore'
  saved_at: string
  mission_time: number | null
  campaign: string | null
  theatre?: string | null
  zones: Record<string, number>
  sides: Record<string, { resources?: number; stock?: number; credits?: number; air?: number }>
  units: Record<string, number>
  since_previous: {
    previous: string | null
    zones_changed: { zone: string; from: string | null; to: string | null }[]
    units_lost: Record<string, number>
  } | null
  zone_owners?: Record<string, string | null>
}

export interface CampaignCopyDetail {
  copy: string
  summary: CampaignCopy
  sitac: CampaignSitac
}

/** One line of the restore log: `scheduled`, then `done` or `failed` (with the step). */
export interface CampaignRestoreEntry {
  at: string
  by: string
  role: 'game_master' | 'admin'
  copy: string
  status: 'scheduled' | 'done' | 'failed'
  warned?: boolean
  players?: number
  delay?: number
  before_restore?: string | null
  step?: string
  error?: string
}

export interface Paginated<T> {
  items: T[]
  total: number
}
