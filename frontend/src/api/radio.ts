import apiClient from './client'
import type {
  RadioAirbase,
  RadioBan,
  RadioBanIn,
  RadioChannelList,
  RadioLiveTicket,
  RadioMessageIn,
  RadioMessageLog,
  RadioSent,
  RadioServer,
  RadioVoice,
} from '@/types/radio'

// `join`: a private server was left out for a guest, whom the page invites to join the VEAF
export async function getRadioServers(): Promise<{ servers: RadioServer[]; voices: RadioVoice[]; join?: string | null }> {
  const { data } = await apiClient.get<{ servers: RadioServer[]; voices: RadioVoice[]; join?: string | null }>(
    '/radio/servers',
  )
  return data
}

export async function sendRadioMessage(message: RadioMessageIn): Promise<RadioSent> {
  const { data } = await apiClient.post<RadioSent>('/radio/messages', message)
  return data
}

export async function getRadioMessages(params: {
  search?: string
  accepted?: boolean
  sort?: string
  skip: number
  limit: number
}): Promise<{ items: RadioMessageLog[]; total: number }> {
  const { data } = await apiClient.get<{ items: RadioMessageLog[]; total: number }>('/admin/radio-messages', { params })
  return data
}

export async function getRadioBans(params: {
  active?: boolean
  search?: string
  sort?: string
  skip: number
  limit: number
}): Promise<{ items: RadioBan[]; total: number }> {
  const { data } = await apiClient.get<{ items: RadioBan[]; total: number }>('/admin/radio-bans', { params })
  return data
}

export async function createRadioBan(ban: RadioBanIn): Promise<RadioBan> {
  const { data } = await apiClient.post<RadioBan>('/admin/radio-bans', ban)
  return data
}

export async function liftRadioBan(id: number): Promise<RadioBan> {
  const { data } = await apiClient.post<RadioBan>(`/admin/radio-bans/${id}/lift`)
  return data
}

// VHF frequencies of the airfields of the server's running mission (live radio presets)
export async function getRadioAirbases(serverName: string): Promise<RadioAirbase[]> {
  const { data } = await apiClient.get<{ server_name: string; airbases: RadioAirbase[] }>('/radio/airbases', {
    params: { server_name: serverName },
  })
  return data.airbases
}

// Named channels of the server's running mission (VEAF radio plan): Magic, Texaco, the flights...
export async function getRadioChannels(serverName: string): Promise<RadioChannelList> {
  const { data } = await apiClient.get<RadioChannelList>('/radio/presets', { params: { server_name: serverName } })
  return data
}

// Ticket for the live radio WebSocket (single use, about 60 s)
export async function openLiveRadio(serverName: string): Promise<RadioLiveTicket> {
  const { data } = await apiClient.post<RadioLiveTicket>('/radio/live', { server_name: serverName })
  return data
}
