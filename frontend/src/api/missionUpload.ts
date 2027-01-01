import apiClient from './client'

export interface MissionUploadPage {
  servers: { id: number; name: string }[]
  max_mb: number
  recent: { at: string; server_name: string; user_nickname: string; path: string; size_bytes: number; confirmed: boolean }[]
}

export interface ServerMissions {
  /** '' is the missions directory itself */
  folders: string[]
  missions: string[]
}

export async function getMissionUploadPage(): Promise<MissionUploadPage> {
  const { data } = await apiClient.get<MissionUploadPage>('/mission-upload')
  return data
}

export async function getServerMissions(serverId: number): Promise<ServerMissions> {
  const { data } = await apiClient.get<ServerMissions>(`/mission-upload/servers/${serverId}`)
  return data
}

export async function uploadMission(
  serverId: number,
  file: File,
  options: { folder: string; overwrite: boolean; onProgress?: (done: number) => void },
): Promise<string> {
  const { data } = await apiClient.post<{ path: string }>(`/mission-upload/servers/${serverId}`, file, {
    params: { filename: file.name, folder: options.folder, overwrite: options.overwrite },
    headers: { 'Content-Type': 'application/octet-stream' },
    onUploadProgress: (event) => options.onProgress?.(event.total ? event.loaded / event.total : 0),
    timeout: 0,
  })
  return data.path
}
