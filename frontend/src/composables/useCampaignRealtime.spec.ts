// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { AxiosError, AxiosHeaders } from 'axios'
import { effectScope } from 'vue'
import type { CampaignLive } from '@/types/campaign'

const api = vi.hoisted(() => ({
  openCampaignLease: vi.fn(),
  getCampaignLive: vi.fn(),
}))
vi.mock('@/api/campaign', () => api)

import { useCampaignRealtime } from '@/composables/useCampaignRealtime'

function live(over: Partial<CampaignLive> = {}): CampaignLive {
  return {
    key: 'k',
    lease_seconds_left: 59,
    players: [{ playerName: 'Zip', latitude: 36, longitude: 37 }],
    players_age_seconds: 0.2,
    units: [],
    units_age_seconds: null,
    units_pass: null,
    refresh: { seq: 0, age_seconds: null, captures: [] },
    ...over,
  }
}

function refused(status: number, reason: string): AxiosError {
  const response = { status, data: { detail: { reason } }, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } }
  return new AxiosError('refused', 'ERR', undefined, undefined, response)
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

async function tick(ms: number) {
  await vi.advanceTimersByTimeAsync(ms)
}

describe('useCampaignRealtime', () => {
  let scope: ReturnType<typeof effectScope>
  let onCapture: Mock<() => void>

  function start() {
    scope = effectScope()
    return scope.run(() => useCampaignRealtime(() => 'k', onCapture))!
  }

  beforeEach(() => {
    vi.useFakeTimers()
    setHidden(false)
    api.openCampaignLease.mockReset().mockResolvedValue(undefined)
    api.getCampaignLive.mockReset().mockResolvedValue(live())
    onCapture = vi.fn()
  })
  afterEach(() => {
    scope?.stop()
    vi.useRealTimers()
  })

  it('does nothing until switched on', async () => {
    start()
    await tick(5000)
    expect(api.openCampaignLease).not.toHaveBeenCalled()
    expect(api.getCampaignLive).not.toHaveBeenCalled()
  })

  it('opens the lease, renews it every 30 s and reads the live tables every second', async () => {
    const rt = start()
    rt.toggle()
    await tick(0)
    expect(api.openCampaignLease).toHaveBeenCalledTimes(1)
    expect(rt.live.value?.players[0].playerName).toBe('Zip')
    await tick(3000)
    expect(api.getCampaignLive).toHaveBeenCalledTimes(4)
    await tick(27000)
    expect(api.openCampaignLease).toHaveBeenCalledTimes(2)
  })

  it('stops everything when switched off, and forgets the live tables', async () => {
    const rt = start()
    rt.toggle()
    await tick(0)
    rt.toggle()
    const reads = api.getCampaignLive.mock.calls.length
    await tick(60000)
    expect(api.getCampaignLive).toHaveBeenCalledTimes(reads)
    expect(api.openCampaignLease).toHaveBeenCalledTimes(1)
    expect(rt.live.value).toBeNull()
  })

  it('pauses while the tab is hidden, and starts again when it is shown', async () => {
    const rt = start()
    rt.toggle()
    await tick(0)
    setHidden(true)
    const reads = api.getCampaignLive.mock.calls.length
    await tick(60000)
    expect(api.getCampaignLive).toHaveBeenCalledTimes(reads)
    expect(rt.on.value).toBe(true)
    setHidden(false)
    await tick(0)
    expect(api.openCampaignLease).toHaveBeenCalledTimes(2)
    expect(api.getCampaignLive.mock.calls.length).toBeGreaterThan(reads)
  })

  it('stops when its component goes away', async () => {
    const rt = start()
    rt.toggle()
    await tick(0)
    scope.stop()
    const reads = api.getCampaignLive.mock.calls.length
    await tick(60000)
    expect(api.getCampaignLive).toHaveBeenCalledTimes(reads)
  })

  it('says it lags after 5 s with nothing fresh', async () => {
    api.getCampaignLive.mockResolvedValue(live({ players: [], players_age_seconds: null }))
    const rt = start()
    rt.toggle()
    await tick(4000)
    expect(rt.lagging.value).toBe(false)
    await tick(2000)
    expect(rt.lagging.value).toBe(true)
    api.getCampaignLive.mockResolvedValue(live())
    await tick(1000)
    expect(rt.lagging.value).toBe(false)
  })

  it('reloads the map when the bot counts a new capture, not on the first read', async () => {
    const rt = start()
    rt.toggle()
    await tick(2000)
    expect(onCapture).not.toHaveBeenCalled()
    api.getCampaignLive.mockResolvedValue(live({ refresh: { seq: 1, age_seconds: 0, captures: [] } }))
    await tick(1000)
    expect(onCapture).toHaveBeenCalledTimes(1)
    await tick(2000)
    expect(onCapture).toHaveBeenCalledTimes(1)
  })

  it('switches off with the reason when the server is not running', async () => {
    api.openCampaignLease.mockRejectedValue(refused(409, 'server_not_running'))
    const rt = start()
    rt.toggle()
    await tick(0)
    expect(rt.on.value).toBe(false)
    expect(rt.error.value).toBe('server_not_running')
    await tick(5000)
    expect(api.getCampaignLive).not.toHaveBeenCalled()
  })

  it('goes back to the saved positions when the server stops during the session', async () => {
    const rt = start()
    rt.toggle()
    await tick(0)
    expect(rt.live.value).not.toBeNull()
    api.getCampaignLive.mockRejectedValue(refused(409, 'server_not_running'))
    await tick(1000)
    expect(rt.on.value).toBe(false)
    expect(rt.live.value).toBeNull()
    expect(rt.error.value).toBe('server_not_running')
  })

  it('keeps trying through a passing bot error, and clears it once the bot answers', async () => {
    api.getCampaignLive.mockRejectedValueOnce(refused(503, 'bot_unreachable'))
    const rt = start()
    rt.toggle()
    await tick(0)
    expect(rt.on.value).toBe(true)
    expect(rt.error.value).toBe('bot_unreachable')
    await tick(1000)
    expect(rt.error.value).toBeNull()
  })
})
