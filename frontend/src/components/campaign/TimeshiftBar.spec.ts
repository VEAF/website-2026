// @vitest-environment happy-dom
// The time bar of the live map's timeshift: the radio's side under the game master's view (FIX-SITE-DOC-REVIEW-6-44 02).
import { describe, expect, it } from 'vitest'
import { computed, ref } from 'vue'
import { mount } from '@vue/test-utils'
import TimeshiftBar from '@/components/campaign/TimeshiftBar.vue'
import type { Timeshift } from '@/composables/useTimeshift'

const T0 = Date.parse('2026-12-19T12:00:00Z')

/** What the bar reads of the timeshift, the rest left out. */
function fakeTimeshift(view: 'blue' | 'red' | 'game_master', radio: 'gateway' | 'none', shifted = false) {
  const radioSide = ref<'blue' | 'red'>('blue')
  const clock = {
    time: ref(T0),
    offset: ref(0),
    total: ref(600_000),
    playing: ref(false),
    speed: ref(1),
    toggle: () => {},
    seek: () => {},
    seekOffset: () => {},
    jump: () => {},
    setSpeed: () => {},
  }
  const timeshift = {
    enabled: ref(true),
    shifted: ref(shifted),
    delayMs: ref(30_000),
    shiftTo: () => {},
    stepBack: () => {},
    goLive: () => {},
    playback: {
      clock,
      spans: ref([{ since: T0, until: T0 + 600_000 }]),
      marks: ref([]),
      radioGroups: ref([]),
      radioSide,
      side: computed(() => (view === 'game_master' ? null : view)),
      hasRadio: computed(() => radio === 'gateway'),
      nextStretch: () => {},
    },
  }
  return { timeshift: timeshift as unknown as Timeshift, radioSide }
}

function mountBar(timeshift: Timeshift) {
  return mount(TimeshiftBar, {
    props: { timeshift, saveKey: null },
    global: { stubs: { ReplayRadioLane: true, ReplaySelectionTools: true } },
  })
}

describe('TimeshiftBar, the radio side', () => {
  it('lets the game master choose the side heard, live and shifted', async () => {
    for (const shifted of [false, true]) {
      // GIVEN the game master's view of a buffer with radio
      const { timeshift, radioSide } = fakeTimeshift('game_master', 'gateway', shifted)
      const wrapper = mountBar(timeshift)

      // WHEN the red radio is chosen
      const select = wrapper.find('[data-testid="timeshift-radio-side"]')
      expect(select.exists()).toBe(true)
      await select.setValue('red')

      // THEN the timeshift hears the red side
      expect(radioSide.value).toBe('red')
    }
  })

  it('offers no choice under a side view, nor without radio', () => {
    expect(mountBar(fakeTimeshift('blue', 'gateway').timeshift).find('[data-testid="timeshift-radio-side"]').exists()).toBe(false)
    expect(mountBar(fakeTimeshift('game_master', 'none').timeshift).find('[data-testid="timeshift-radio-side"]').exists()).toBe(false)
  })
})
