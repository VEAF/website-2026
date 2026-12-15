// Keyboard of the live radio, as SRS: keys 1 to 9 and 0 select radios 1 to 10 (SRS's Switch1 to Switch10), the
// push-to-talk key (the space bar unless the user chose another) talks on the selected radio while held, and a
// radio's own key, when the user set one (FEAT-WEB-RADIO-PTT-PER-RADIO), talks on that radio, selected or not.
// Two keys held at once: the first one talks; the second is ignored, its release too, until the first is let go.
// Mounted by the radio page and by the campaign map's radio tool, whose panel may be hidden: the keys work all the
// same. Ignored while typing in a field; a slider, a box or a list keeps push-to-talk.
import { onMounted, onUnmounted } from 'vue'
import type { LiveRadio } from '@/composables/useSharedLiveRadio'
import { radioOfKey } from '@/utils/pttKeys'

// Talking, or a text-to-speech message, on settings not applied yet
export const NOT_APPLIED = "Appliquez d'abord les réglages"

// Why a talk button is off, or null when it works
export function talkProblem(live: Pick<LiveRadio, 'hello' | 'dirty' | 'txPlan'>, i: number, onGuard = false): string | null {
  if (!live.hello.value?.transmit) return "Vous n'avez pas le droit d'émettre"
  if (live.dirty.value) return NOT_APPLIED
  return live.txPlan(i, onGuard).problem
}

export function canTalk(live: LiveRadio, i: number, onGuard = false): boolean {
  return live.state.value === 'live' && talkProblem(live, i, onGuard) === null
}

// Typing in a field keeps its keys; a slider, a box or a radio button keeps push-to-talk
export function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    !!target.closest(
      'input:not([type="range"]):not([type="checkbox"]):not([type="radio"]), select, textarea, [contenteditable]',
    )
  )
}

// Keys 1 to 9 and 0 select radios 1 to 10
function digitRadio(code: string): number | null {
  const m = /^Digit(\d)$/.exec(code)
  if (!m) return null
  return m[1] === '0' ? 9 : Number(m[1]) - 1
}

export function useRadioHotkeys(live: LiveRadio, onCaptureError?: (message: string) => void) {
  // the key whose press started the transmission now going out, null for none (or one started with the mouse)
  let heldKey: string | null = null

  function press(i: number, select = true) {
    if (canTalk(live, i)) void live.startTx(i, false, select)
  }

  function release() {
    heldKey = null
    void live.stopTx()
  }

  // A push-to-talk key pressed: the global one on the selected radio, a radio's own on its radio
  function pressKey(code: string, radio: number, select: boolean) {
    // another key (or the mouse) already talks, or this radio may not
    if (live.txRadio.value !== null || !canTalk(live, radio)) return
    heldKey = code
    void live.startTx(radio, false, select)
  }

  function onKeyDown(e: KeyboardEvent) {
    // Choosing the push-to-talk key: the next key pressed. Escape gives up, and stops there: on the campaign map
    // it would also leave the map's tool. A key typed in a field is the field's: the choice is given up too.
    if (live.pttCapture.value) {
      live.pttCapture.value = false
      if (typing(e.target)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.code === 'Escape') return
      const refused = live.setPttKey(e.code)
      if (refused) onCaptureError?.(refused)
      return
    }
    const capturing = live.pttCaptureRadio.value
    if (capturing !== null) {
      live.pttCaptureRadio.value = null
      if (typing(e.target)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.code === 'Escape') return
      const refused = live.setRadioPttKey(capturing, e.code)
      if (refused) onCaptureError?.(refused)
      return
    }
    if (e.repeat || typing(e.target) || live.state.value !== 'live') return
    const digit = digitRadio(e.code)
    if (digit !== null && digit < live.radios.length) {
      live.selected.value = digit
      return
    }
    // A listen-only ticket leaves the push-to-talk keys to the page
    if (!live.hello.value?.transmit) return
    const radio = radioOfKey(e.code, live.radioPttKeys.value, live.radios.length)
    if (e.code === live.pttKey.value) {
      e.preventDefault()
      pressKey(e.code, live.selected.value, true)
    } else if (radio !== null) {
      e.preventDefault()
      pressKey(e.code, radio, false)
    }
  }

  function onKeyUp(e: KeyboardEvent) {
    const isPtt = e.code === live.pttKey.value || live.radioPttKeys.value.includes(e.code)
    if (!isPtt || typing(e.target)) return
    // the release of the second key held does not cut the first one's transmission
    if (heldKey !== null && e.code !== heldKey) return
    release()
  }

  onMounted(() => {
    // Capture phase: before the page's own keys (the campaign map's Escape)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp)
    // Leaving the tab while holding the key must not keep transmitting
    window.addEventListener('blur', release)
  })

  onUnmounted(() => {
    live.pttCapture.value = false
    live.pttCaptureRadio.value = null
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('keyup', onKeyUp)
    window.removeEventListener('blur', release)
  })

  return { press, release }
}
