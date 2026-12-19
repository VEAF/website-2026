// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./client', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
import apiClient from './client'
import { downloadReplay, getReplayRadio, getReplays } from './replays'

describe('replays api', () => {
  beforeEach(() => vi.clearAllMocks())

  it('leaves the empty filters out of the request', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: {} })

    await getReplays({ server_name: '', date_from: '2026-12-01', pilot: undefined, mine: false, offset: 0, limit: 25 })

    expect(apiClient.get).toHaveBeenCalledWith('/replays', { params: { date_from: '2026-12-01', offset: 0, limit: 25 } })
  })

  it('downloads through a signed link, for the whole file or one flight', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: { url: '/api/replays/46/download?token=t' } })
    const assign = vi.fn()
    vi.stubGlobal('location', { assign })

    await downloadReplay(46)
    await downloadReplay(46, 2049)

    expect(apiClient.post).toHaveBeenNthCalledWith(1, '/replays/46/download-link', null, { params: undefined })
    expect(apiClient.post).toHaveBeenNthCalledWith(2, '/replays/46/download-link', null, { params: { flight: 2049 } })
    expect(assign).toHaveBeenCalledWith('/api/replays/46/download?token=t')
    vi.unstubAllGlobals()
  })

  it('asks for the radio of the whole file or of one flight', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { tracks: [], reason: 'non' } })

    await getReplayRadio(46)
    await getReplayRadio(46, 2049)

    expect(apiClient.get).toHaveBeenCalledWith('/replays/46/radio', { params: undefined })
    expect(apiClient.get).toHaveBeenCalledWith('/replays/46/radio', { params: { flight: 2049 } })
  })
})
