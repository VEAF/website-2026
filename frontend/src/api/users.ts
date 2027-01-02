import apiClient from './client'
import type {
  AdminUser,
  AdminUserListResponse,
  AdminUserUpdate,
  UserMe,
  UserMergeResult,
  UserModuleUpdateResponse,
  UserDcsStats,
  UserProfile,
  UserPublic,
  UserUpdate,
} from '@/types/user'

export async function getMe(): Promise<UserMe> {
  const { data } = await apiClient.get<UserMe>('/users/me')
  return data
}

export async function updateMe(updates: UserUpdate): Promise<UserPublic> {
  const { data } = await apiClient.put<UserPublic>('/users/me', updates)
  return data
}

export async function updateMyModuleLevel(
  moduleId: number,
  level: number,
): Promise<UserModuleUpdateResponse> {
  const { data } = await apiClient.put<UserModuleUpdateResponse>(
    `/users/me/modules/${moduleId}/level`,
    { level },
  )
  return data
}

export async function updateMyModuleActive(
  moduleId: number,
  active: boolean,
): Promise<UserModuleUpdateResponse> {
  const { data } = await apiClient.put<UserModuleUpdateResponse>(
    `/users/me/modules/${moduleId}/active`,
    { active },
  )
  return data
}

export async function getUser(nickname: string): Promise<UserProfile> {
  const { data } = await apiClient.get<UserProfile>(`/users/by-nickname/${encodeURIComponent(nickname)}`)
  return data
}

// --- Admin User endpoints ---

export async function getAdminUsers(params?: {
  search?: string
  status?: number
  role?: string
  sim?: 'dcs' | 'bms'
  discord_linked?: boolean
  disabled?: boolean
  sort?: string
  skip?: number
  limit?: number
}): Promise<AdminUserListResponse> {
  const { data } = await apiClient.get<AdminUserListResponse>('/admin/users', { params })
  return data
}

export async function getAdminUser(userId: number): Promise<AdminUser> {
  const { data } = await apiClient.get<AdminUser>(`/admin/users/${userId}`)
  return data
}

export async function updateAdminUser(userId: number, payload: AdminUserUpdate): Promise<AdminUser> {
  const { data } = await apiClient.put<AdminUser>(`/admin/users/${userId}`, payload)
  return data
}

export async function disableAdminUser(userId: number): Promise<AdminUser> {
  const { data } = await apiClient.post<AdminUser>(`/admin/users/${userId}/disable`)
  return data
}

/** What merging the account `closeId` into `keepId` would do; changes nothing. */
export async function previewMergeUsers(keepId: number, closeId: number): Promise<UserMergeResult> {
  const { data } = await apiClient.get<UserMergeResult>(`/admin/users/${keepId}/merge/${closeId}`)
  return data
}

export async function mergeUsers(keepId: number, closeId: number): Promise<AdminUser> {
  const { data } = await apiClient.post<AdminUser>(`/admin/users/${keepId}/merge/${closeId}`)
  return data
}

export async function getUserDcsStats(userId: number): Promise<UserDcsStats> {
  const { data } = await apiClient.get<UserDcsStats>(`/users/${userId}/dcs-stats`)
  return data
}
