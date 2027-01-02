import apiClient from './client'
import type {
  ReplayInfo,
  ReplayList,
  ReplayMark,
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

export async function getReplayList(params: { skip?: number; limit?: number; server?: string; sort?: string } = {}): Promise<ReplayList> {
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
export async function getBufferAudio(serverId: number, transmissionId: number): Promise<ArrayBuffer> {
  const { data } = await apiClient.get<ArrayBuffer>(`/sitac-replay/buffers/${serverId}/radio/${transmissionId}`, {
    responseType: 'arraybuffer',
  })
  return data
}

// --- the recordings managed (ticket 04), ROLE_SITAC_RECORDINGS_ADMIN

/** Ticket 09: a mark added to a saved recording, at *at* (ms), the moment shown in its player. */
export async function addRecordingMark(id: number, text: string, at: number): Promise<ReplayMark> {
  const { data } = await apiClient.post<ReplayMark>(`/sitac-replay/recordings/${id}/marks`, { text, at: at / 1000 })
  return data
}

/** A link that downloads the recording's zip, signed for a few minutes: the browser saves it straight to the disk. */
export async function getRecordingExportLink(id: number): Promise<string> {
  const { data } = await apiClient.post<{ url: string }>(`/sitac-replay/recordings/${id}/export-link`)
  return data.url
}

/** Import an exported recording (its zip, as it is); returns the new recording's id. */
export async function importRecording(file: File, onProgress?: (done: number) => void): Promise<number> {
  const { data } = await apiClient.post<{ id: number }>('/sitac-replay/recordings/import', file, {
    headers: { 'Content-Type': 'application/zip' },
    onUploadProgress: (event) => onProgress?.(event.total ? event.loaded / event.total : 0),
    timeout: 0,
  })
  return data.id
}

export async function deleteRecording(id: number): Promise<void> {
  await apiClient.delete(`/sitac-replay/recordings/${id}`)
}

/** Keep a recording past the retention of 30 days, or let it go with it again. */
export async function setRecordingKeep(id: number, keep: boolean): Promise<void> {
  await apiClient.patch(`/sitac-replay/recordings/${id}`, { keep })
}
