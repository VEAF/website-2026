import { watch, type Ref } from 'vue'

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'

/**
 * The keyboard in a dialog: the focus goes in when it opens, Tab stays inside, and the focus goes back to the button
 * that opened it. `panel` is the dialog's element, null while it is closed (the ref of a `v-if`).
 * The focus goes first to `[data-autofocus]`, else to the first field, else to the first button.
 */
export function useModalFocus(panel: Ref<HTMLElement | null>) {
  let opener: HTMLElement | null = null

  function keepInside(event: KeyboardEvent) {
    if (event.key !== 'Tab' || !panel.value) return
    const all = [...panel.value.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((e) => e.tabIndex >= 0)
    const first = all[0]
    const last = all[all.length - 1]
    const at = document.activeElement
    if (event.shiftKey ? at === first || at === panel.value : at === last) {
      event.preventDefault()
      ;(event.shiftKey ? last : first)?.focus()
    }
  }

  watch(
    panel,
    (now, before) => {
      if (now && !before) {
        opener = document.activeElement as HTMLElement | null
        // a click on the dialog's text keeps the focus inside, so that Escape still closes it
        now.tabIndex = -1
        now.style.outline = 'none'
        now.addEventListener('keydown', keepInside)
        const target =
          now.querySelector<HTMLElement>('[data-autofocus]') ??
          now.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), textarea:not(:disabled)') ??
          now.querySelector<HTMLElement>(FOCUSABLE) ??
          now
        target.focus()
      } else if (!now && before) {
        // not when the closing already sent the focus elsewhere (another dialog, a new page)
        const at = document.activeElement
        if (!at || at === document.body || before.contains(at)) opener?.focus()
        opener = null
      }
    },
    { flush: 'post' },
  )
}
