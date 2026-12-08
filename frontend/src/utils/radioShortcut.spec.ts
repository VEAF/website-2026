import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { RadioAirbase, RadioChannel, RadioPilot } from '@/types/radio'
import { applyRadioTarget } from '@/utils/radioShortcut'

function fakeLive() {
  return {
    state: ref('live'),
    selected: ref(1),
    airbases: ref<RadioAirbase[]>([{ name: 'Abu al-Duhur', code: 'OS59', coalition: 2, vhf_mhz: [122.2, 250.35] }]),
    channels: ref<RadioChannel[]>([
      { side: 'blue', kind: 'flight', name: 'Archer', title: 'Archer', freq_mhz: 390, modulation: 'AM' },
      { side: 'blue', kind: 'support', name: 'Arco', title: 'Arco', freq_mhz: 40.5, modulation: 'FM' },
    ]),
    pilots: ref<RadioPilot[]>([{ id: 'guid-zip', name: 'Zip', coalition: 2, unit: 'F-16C_50', radios: [] }]),
    follow: vi.fn(),
    setRadio: vi.fn((): string | null => null),
  }
}
type Live = Parameters<typeof applyRadioTarget>[0]

describe('applyRadioTarget', () => {
  it("tunes the selected radio to an airfield's first VHF frequency, found by its loose name", () => {
    // GIVEN
    const live = fakeLive()

    // WHEN
    const result = applyRadioTarget(live as unknown as Live, { kind: 'airfield', name: 'abu al duhur' })

    // THEN
    expect(live.setRadio).toHaveBeenCalledWith(1, 122.2, 'AM')
    expect(result).toEqual({ ok: true, message: 'Radio 2 : Abu al-Duhur (VHF), 122.200 AM.' })
  })

  it('says so for an airfield the mission does not know', () => {
    const live = fakeLive()
    const result = applyRadioTarget(live as unknown as Live, { kind: 'airfield', name: 'Incirlik' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('Incirlik')
    expect(live.setRadio).not.toHaveBeenCalled()
  })

  it('follows the SRS pilot of an aircraft', () => {
    const live = fakeLive()
    const result = applyRadioTarget(live as unknown as Live, { kind: 'aircraft', player: 'zip', side: 'blue' })
    expect(live.follow).toHaveBeenCalledWith('guid-zip')
    expect(result).toEqual({ ok: true, message: 'Les radios suivent Zip.' })
  })

  it("tunes a flight's UHF when its pilot is not in SRS", () => {
    const live = fakeLive()
    const result = applyRadioTarget(live as unknown as Live, {
      kind: 'aircraft',
      player: 'Bob',
      unitName: 'Archer 1-2',
      side: 'blue',
    })
    expect(live.follow).not.toHaveBeenCalled()
    expect(live.setRadio).toHaveBeenCalledWith(1, 390, 'AM')
    expect(result.message).toBe('Radio 2 : patrouille Archer, 390.000 AM.')
  })

  it('does nothing, with a clear message, for a pilot out of SRS and without a flight channel', () => {
    const live = fakeLive()
    const result = applyRadioTarget(live as unknown as Live, { kind: 'aircraft', player: 'Bob', unitName: null })
    expect(result).toEqual({
      ok: false,
      message: "Bob n'est pas dans SRS, et la mission ne publie pas de canal pour sa patrouille.",
    })
    expect(live.setRadio).not.toHaveBeenCalled()
  })

  it("tunes a support aircraft's frequency, with the mission channel's modulation and name when one matches", () => {
    const live = fakeLive()
    applyRadioTarget(live as unknown as Live, { kind: 'support', name: 'Tanker Arco', frequency: 40.5 })
    expect(live.setRadio).toHaveBeenLastCalledWith(1, 40.5, 'FM')

    const result = applyRadioTarget(live as unknown as Live, { kind: 'support', name: 'AWACS Magic', frequency: 282.2 })
    expect(live.setRadio).toHaveBeenLastCalledWith(1, 282.2, 'AM')
    expect(result.message).toBe('Radio 2 : AWACS Magic, 282.200 AM.')
  })

  it("says why the radio could not be set, in the radio's own words, and refuses when not connected", () => {
    // GIVEN a radio that refuses: a transmission runs
    const live = fakeLive()
    live.setRadio.mockReturnValueOnce('La radio est en émission : réessayez une fois la touche relâchée.')

    // WHEN / THEN
    expect(applyRadioTarget(live as unknown as Live, { kind: 'airfield', name: 'Abu al-Duhur' })).toEqual({
      ok: false,
      message: 'La radio est en émission : réessayez une fois la touche relâchée.',
    })

    live.state.value = 'idle'
    expect(applyRadioTarget(live as unknown as Live, { kind: 'airfield', name: 'Abu al-Duhur' })).toEqual({
      ok: false,
      message: "La radio n'est pas connectée.",
    })
  })
})
