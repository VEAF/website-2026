import apiClient from './client'
import type {
  ReplayInfo,
  ReplayList,
  ReplayRadioTrack,
  ReplayTransmission,
  ReplayView,
  ReplayWindow,
} from '@/types/sitacReplay'

// The SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03); the backend checks every right again

/** What the player opens: a saved recording (its id), or the buffer of a server (its id). */
export type ReplaySource = { kind: 'recording'; id: number } | { kind: 'buffer'; id: number }

function base(source: ReplaySource): string {
  return source.kind === 'recording' ? `/sitac-replay/recordings/${source.id}` : `/sitac-replay/buffers/${source.id}`
}

export async function getReplayList(params: { skip?: number; limit?: number; server?: string } = {}): Promise<ReplayList> {
  const { data } = await apiClient.get<ReplayList>('/sitac-replay', { params })
  return data
}

export async function getReplayInfo(source: ReplaySource): Promise<ReplayInfo> {
  const { data } = await apiClient.get<ReplayInfo>(base(source))
  return data
}

/** The state at `since` and the lines up to `until` (epoch seconds) of one view. */
export async function getReplayWindow(
  source: ReplaySource,
  view: ReplayView,
  since: number,
  until: number,
): Promise<ReplayWindow> {
  const { data } = await apiClient.get<ReplayWindow>(`${base(source)}/window`, { params: { view, since, until } })
  return data
}

/** A saved recording's own radio: one track per side behind a signed link, and who spoke when. */
export async function getRecordingRadio(
  id: number,
): Promise<{ tracks: ReplayRadioTrack[]; transmissions: ReplayTransmission[] }> {
  const { data } = await apiClient.get(`/sitac-replay/recordings/${id}/radio`)
  return data
}

/** Who spoke on a buffer's server over a period, on one side's radios, straight from the SRS gateway. */
export async function getBufferRadio(
  serverId: number,
  since: number,
  until: number,
  side: 'blue' | 'red',
): Promise<{ transmissions: ReplayTransmission[]; note: string | null }> {
  const { data } = await apiClient.get(`/sitac-replay/buffers/${serverId}/radio`, { params: { since, until, side } })
  return data
}

/** One transmission of a buffer, a few seconds of Ogg Opus. */
export async function getBufferAudio(serverId: number, transmissionId: number): Promise<Blob> {
  const { data } = await apiClient.get<Blob>(`/sitac-replay/buffers/${serverId}/radio/${transmissionId}`, {
    responseType: 'blob',
  })
  return data
}
