import apiClient from './client'
import type { ReplayContext, ReplayDetail, ReplayFilters, ReplayList, ReplayPilot, ReplayRadio } from '@/types/replays'

export async function getReplayContext(): Promise<ReplayContext> {
  const { data } = await apiClient.get<ReplayContext>('/replays/context')
  return data
}

export async function getReplays(filters: ReplayFilters): Promise<ReplayList> {
  // empty filters are left out: the backend reads "" as a date and refuses it
  const params = Object.fromEntries(
    Object.entries(filters).filter(([, v]) => v !== undefined && v !== '' && v !== false),
  )
  const { data } = await apiClient.get<ReplayList>('/replays', { params })
  return data
}

export async function searchReplayPilots(query: string): Promise<ReplayPilot[]> {
  const { data } = await apiClient.get<ReplayPilot[]>('/replays/pilots', {
    params: { query },
  })
  return data
}

export async function getReplay(id: number): Promise<ReplayDetail> {
  const { data } = await apiClient.get<ReplayDetail>(`/replays/${id}`)
  return data
}

/** Whether the download of a recording (or of one flight of it) carries the recorded radio, and if not, why. */
export async function getReplayRadio(id: number, flight?: number): Promise<ReplayRadio> {
  const { data } = await apiClient.get<ReplayRadio>(`/replays/${id}/radio`, {
    params: flight === undefined ? undefined : { flight },
  })
  return data
}

/**
 * Download a recording, or one flight of it (`flight`: its Tacview object id).
 *
 * A plain link cannot carry the JWT, so the site first gives a link signed for this file only, valid one minute; the
 * browser then downloads it as any file, with its own progress bar.
 */
export async function downloadReplay(id: number, flight?: number): Promise<void> {
  const { data } = await apiClient.post<{ url: string }>(`/replays/${id}/download-link`, null, {
    params: flight === undefined ? undefined : { flight },
  })
  window.location.assign(data.url)
}
