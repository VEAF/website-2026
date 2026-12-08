import { describe, expect, it, vi } from 'vitest'
import { closeLiveRadioOutside, registerLiveRadioSession } from '@/utils/liveRadioSession'

describe('live radio session', () => {
  it('keeps the radio on the radio page and the campaign map, closes it anywhere else', () => {
    const session = { disconnect: vi.fn() }
    registerLiveRadioSession(session)

    for (const page of ['radio', 'campaign', 'campaign-fullscreen']) closeLiveRadioOutside(page)
    expect(session.disconnect).not.toHaveBeenCalled()

    closeLiveRadioOutside('servers')
    expect(session.disconnect).toHaveBeenCalledTimes(1)
    closeLiveRadioOutside(undefined)
    expect(session.disconnect).toHaveBeenCalledTimes(2)
  })
})
