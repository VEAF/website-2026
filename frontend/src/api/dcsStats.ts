import apiClient from './client'
import type {
  ActivityWindow,
  Leaderboard,
  LeaderboardMetric,
  ServerSiteStats,
  StatsPeriod,
  UserSiteStats,
} from '@/types/dcsStats'

export async function getServerSiteStats(serverName: string, window: ActivityWindow = '90d'): Promise<ServerSiteStats> {
  const { data } = await apiClient.get<ServerSiteStats>(
    `/dcsbot/servers/${encodeURIComponent(serverName)}/site-stats`,
    { params: { window } },
  )
  return data
}

export async function getLeaderboard(params: {
  metric: LeaderboardMetric
  period: StatsPeriod
  offset: number
}): Promise<Leaderboard> {
  const { data } = await apiClient.get<Leaderboard>('/dcsbot/leaderboard', { params })
  return data
}

export async function getUserSiteStats(userId: number): Promise<UserSiteStats> {
  const { data } = await apiClient.get<UserSiteStats>(`/users/${userId}/dcs-site-stats`)
  return data
}
