import apiClient from './client'
import type { RecordingSchedule, RecordingStatus } from '@/types/sitacRecording'

// The SITAC's recording of a server (VMCT FEAT-SITAC-FLIGHT-RECORDING 02); the backend checks every role again

export async function getRecordingStatus(key: string): Promise<RecordingStatus> {
  const { data } = await apiClient.get<RecordingStatus>('/sitac-recording/status', { params: { key } })
  return data
}

/** « Désactiver l'enregistrement » (`off`), or turn it back on. */
export async function setRecordingOff(key: string, off: boolean): Promise<void> {
  await apiClient.post('/sitac-recording/switch', { key, off })
}

/** Keep the part of the buffer from `since` to `until` (ISO times inside it, null = its edge); all of it without. */
export async function saveRecordingBuffer(
  key: string,
  period?: { since: string | null; until: string | null } | null,
): Promise<number> {
  const { data } = await apiClient.post<{ id: number }>('/sitac-recording/save', {
    key,
    since: period?.since ?? null,
    until: period?.until ?? null,
  })
  return data.id
}

/** Start the recorder; with `since` (an ISO time inside the buffer), the buffer from then is its head. */
export async function startRecorder(key: string, since?: string | null): Promise<number> {
  const { data } = await apiClient.post<{ id: number }>('/sitac-recording/start', { key, since: since ?? null })
  return data.id
}

export async function stopRecording(key: string, origin: 'recorder' | 'schedule'): Promise<number> {
  const { data } = await apiClient.post<{ id: number }>('/sitac-recording/stop', { key, origin })
  return data.id
}

export async function addRecordingSchedule(
  key: string,
  schedule: { days: number[]; start: string; end: string; label?: string | null },
): Promise<RecordingSchedule> {
  const { data } = await apiClient.post<RecordingSchedule>('/sitac-recording/schedules', { key, ...schedule })
  return data
}

export async function deleteRecordingSchedule(key: string, id: number): Promise<void> {
  await apiClient.delete(`/sitac-recording/schedules/${id}`, { params: { key } })
}

/** Ticket 07: a mark on the timeline, now, in the buffer and in the recordings being made. Ticket 09: with *at* (ms), at
 * that moment of the buffer, the one shown while looking back. */
export async function dropMark(
  key: string,
  text: string,
  at: number | null = null,
): Promise<{ t: string; text: string; by: string | null }> {
  const { data } = await apiClient.post('/sitac-recording/mark', { key, text, ...(at === null ? {} : { at: at / 1000 }) })
  return data
}
