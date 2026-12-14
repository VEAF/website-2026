import apiClient from './client'
import type {
  CampaignZone,
  CampaignZoneIn,
  ContactCard,
  ContactCardIn,
  ContactCardKey,
  ContactRespawnIn,
  VeafFlight,
  VeafFlightIn,
} from '@/types/campaignControl'

// The VEAF flights list: public read, admin write
export async function getVeafFlights(): Promise<VeafFlight[]> {
  const { data } = await apiClient.get<{ items: VeafFlight[] }>('/campaign-control/flights')
  return data.items
}

// The admin list's page size is the API's largest: the flights are a short list, ordered as a whole
export async function getAdminVeafFlights(): Promise<VeafFlight[]> {
  const { data } = await apiClient.get<{ items: VeafFlight[] }>('/admin/veaf-flights', { params: { skip: 0, limit: 100 } })
  return data.items
}

export async function createVeafFlight(flight: VeafFlightIn): Promise<VeafFlight> {
  const { data } = await apiClient.post<VeafFlight>('/admin/veaf-flights', flight)
  return data
}

export async function updateVeafFlight(id: number, flight: VeafFlightIn): Promise<VeafFlight> {
  const { data } = await apiClient.put<VeafFlight>(`/admin/veaf-flights/${id}`, flight)
  return data
}

export async function deleteVeafFlight(id: number): Promise<void> {
  await apiClient.delete(`/admin/veaf-flights/${id}`)
}

export async function reorderVeafFlights(ids: number[]): Promise<VeafFlight[]> {
  const { data } = await apiClient.put<{ items: VeafFlight[] }>('/admin/veaf-flights/order', { ids })
  return data.items
}

// The campaign's zones: advanced pilots and up read, controllers and the game master write
export async function getCampaignZones(key: string): Promise<CampaignZone[]> {
  const { data } = await apiClient.get<{ zones: CampaignZone[] }>('/campaign-control/zones', { params: { key } })
  return data.zones
}

export async function createCampaignZone(zone: CampaignZoneIn): Promise<CampaignZone> {
  const { data } = await apiClient.post<CampaignZone>('/campaign-control/zones', zone)
  return data
}

export async function updateCampaignZone(id: number, zone: CampaignZoneIn): Promise<CampaignZone> {
  const { data } = await apiClient.put<CampaignZone>(`/campaign-control/zones/${id}`, zone)
  return data
}

export async function deleteCampaignZone(id: number, key: string): Promise<void> {
  await apiClient.delete(`/campaign-control/zones/${id}`, { params: { key } })
}

// The contact cards of a mission run
export async function getContactCards(key: string, started: number): Promise<ContactCard[]> {
  const { data } = await apiClient.get<{ cards: ContactCard[] }>('/campaign-control/cards', {
    params: { key, started },
  })
  return data.cards
}

export async function saveContactCard(card: ContactCardIn): Promise<ContactCard> {
  const { data } = await apiClient.put<ContactCard>('/campaign-control/cards', card)
  return data
}

export async function saveContactNote(key: ContactCardKey, text: string): Promise<ContactCard> {
  const { data } = await apiClient.put<ContactCard>('/campaign-control/notes', { ...key, text })
  return data
}

export async function answerRespawn(answer: ContactRespawnIn): Promise<ContactCard> {
  const { data } = await apiClient.post<ContactCard>('/campaign-control/respawn', answer)
  return data
}
