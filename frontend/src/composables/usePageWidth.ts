import { ref } from 'vue'

// The width of a content page: wide by default, narrow (the former 896 px) when the reader asks for it.
// One choice for every page, kept in the browser.
export type PageWidth = 'wide' | 'narrow'

export const PAGE_WIDTH_KEY = 'veaf.page.width'

function readStored(): PageWidth {
  try {
    return localStorage.getItem(PAGE_WIDTH_KEY) === 'narrow' ? 'narrow' : 'wide'
  } catch {
    return 'wide'
  }
}

// Module-level, so that every page shares the same choice while the site is open.
const width = ref<PageWidth>(readStored())

export function usePageWidth() {
  function toggle() {
    width.value = width.value === 'wide' ? 'narrow' : 'wide'
    try {
      localStorage.setItem(PAGE_WIDTH_KEY, width.value)
    } catch {
      // a browser that refuses storage keeps the choice until the next load
    }
  }
  return { width, toggle }
}
