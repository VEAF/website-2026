// @vitest-environment happy-dom
// The notes and the zones of a server's map when the backend refuses their side: the pilot changed slot (VMCT
// FEAT-SITAC-PILOT-SIDE-BY-SLOT).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { CARDS_POLL_MS, resetCampaignControl, useCampaignControl } from '@/composables/useCampaignControl'
import type { CampaignZone, MapNote } from '@/types/campaignControl'

vi.mock('@/api/campaignControl', () => ({
  getContactCards: vi.fn(),
  getCampaignZones: vi.fn(),
  getVeafFlights: vi.fn(),
  getMapNotes: vi.fn(),
}))
import { getCampaignZones, getContactCards, getMapNotes, getVeafFlights } from '@/api/campaignControl'

const NOTE = { id: 1, text: 'bleue' } as MapNote
const ZONE = { id: 1, name: 'CAP' } as CampaignZone
const refusal = (status: number, reason: string) =>
  Object.assign(new Error(String(status)), { isAxiosError: true, response: { status, data: { detail: { reason } } } })

it('lets go of the zone and of the drawing tool when the controller goes on with the tools of a pilot', async () => {
  resetCampaignControl()
  vi.mocked(getContactCards).mockResolvedValue([])
  vi.mocked(getCampaignZones).mockResolvedValue([ZONE])
  vi.mocked(getMapNotes).mockResolvedValue({ notes: [], drawn: null })
  vi.mocked(getVeafFlights).mockResolvedValue([])
  const control = useCampaignControl()
  const binding = { key: 'server:OT', started: 1, controller: true, advanced: true, side: 'blue' as const, theatre: 'Syria' }
  await control.bind(binding)
  control.selectedZone.value = 1
  control.zoneTool.value = { kind: 'circle' }

  await control.bind({ ...binding, controller: false })

  expect([control.selectedZone.value, control.zoneTool.value]).toEqual([null, null])
  expect(control.zones.value).toEqual([ZONE])
  resetCampaignControl()
})

describe('a side the backend refuses', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    resetCampaignControl()
    vi.mocked(getContactCards).mockResolvedValue([])
    vi.mocked(getCampaignZones).mockResolvedValue([ZONE])
    vi.mocked(getMapNotes).mockResolvedValue({ notes: [NOTE], drawn: null })
    await useCampaignControl().bind({ key: 'server:OT', started: 1, controller: false, advanced: true, side: 'blue', theatre: 'Syria' })
  })
  afterEach(() => {
    resetCampaignControl()
    vi.useRealTimers()
  })
  const next = async () => {
    await vi.advanceTimersByTimeAsync(CARDS_POLL_MS)
    await flushPromises()
  }

  it('takes its notes and its zones off the map, and says it', async () => {
    const control = useCampaignControl()
    expect([control.notes.value, control.zones.value]).toEqual([[NOTE], [ZONE]])

    vi.mocked(getMapNotes).mockRejectedValue(refusal(403, 'side_forbidden'))
    await next()

    expect([control.notes.value, control.zones.value, control.sideRefused.value]).toEqual([[], [], 1])
  })

  it('brings both back when the side is his again', async () => {
    const control = useCampaignControl()
    vi.mocked(getMapNotes).mockRejectedValueOnce(refusal(403, 'side_forbidden'))
    await next()
    await next()
    expect([control.notes.value, control.zones.value]).toEqual([[NOTE], [ZONE]])
  })

  it('keeps them when the bot does not answer', async () => {
    const control = useCampaignControl()
    vi.mocked(getMapNotes).mockRejectedValue(refusal(503, 'bot_unreachable'))
    await next()
    expect([control.notes.value, control.zones.value, control.sideRefused.value]).toEqual([[NOTE], [ZONE], 0])
  })

  it('reads the zones again when the bot failed as the side changed', async () => {
    const control = useCampaignControl()
    vi.mocked(getCampaignZones).mockRejectedValueOnce(refusal(503, 'bot_unreachable'))
    await control.bind({ key: 'server:OT', started: 1, controller: false, advanced: true, side: 'red', theatre: 'Syria' })
    await flushPromises()
    expect(control.zones.value).toEqual([])
    await next()
    expect(control.zones.value).toEqual([ZONE])
  })
})
