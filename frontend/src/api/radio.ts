import apiClient from './client'
import type { RadioMessageIn, RadioMessageLog, RadioSent, RadioServer } from '@/types/radio'

export async function getRadioServers(): Promise<RadioServer[]> {
  const { data } = await apiClient.get<{ servers: RadioServer[] }>('/radio/servers')
  return data.servers
}

export async function sendRadioMessage(message: RadioMessageIn): Promise<RadioSent> {
  const { data } = await apiClient.post<RadioSent>('/radio/messages', message)
  return data
}

export async function getRadioMessages(params: { skip: number; limit: number }): Promise<{ items: RadioMessageLog[]; total: number }> {
  const { data } = await apiClient.get<{ items: RadioMessageLog[]; total: number }>('/admin/radio-messages', { params })
  return data
}
