// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import SitacLocalReplayView from '@/views/SitacLocalReplayView.vue'

// D19: a recording opened from the PC is read by the browser; nothing of it goes to the site
vi.mock('@/api/sitacReplay', () => ({
  getReplayInfo: vi.fn(),
  getReplayWindow: vi.fn(),
  getRecordingRadio: vi.fn(),
  getBufferRadio: vi.fn(),
  getBufferAudio: vi.fn(),
}))
vi.mock('@/api/sitacRecording', () => ({ saveRecordingBuffer: vi.fn() }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }) }))
import { getRecordingRadio, getReplayInfo, getReplayWindow } from '@/api/sitacReplay'

const ZIP = new Uint8Array(readFileSync(resolve(__dirname, '../utils/__fixtures__/sitac-demo.zip')))

// the map is not drawn here: what it is given
const Workspace = defineComponent({
  props: { data: { type: Object, default: null }, sitac: { type: Object, default: null } },
  setup(props, { slots }) {
    return () =>
      h('div', { 'data-testid': 'workspace', 'data-campaign': (props.data as { campaign?: string } | null)?.campaign }, [
        slots.profile?.(),
        slots.banners?.(),
        slots.timebar?.(),
      ])
  },
})

function mountView() {
  return mount(SitacLocalReplayView, {
    global: { stubs: { CampaignWorkspace: Workspace, RouterLink: { template: '<a><slot /></a>' } } },
  })
}

async function choose(wrapper: ReturnType<typeof mountView>, file: File) {
  const input = wrapper.get('[data-testid="local-file"]')
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  await input.trigger('change')
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 0))
  }
}

describe('SitacLocalReplayView', () => {
  let fetchSpy: ReturnType<typeof vi.fn>
  let xhrSend: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    fetchSpy = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchSpy)
    xhrSend = vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    xhrSend.mockRestore()
  })

  it('plays an exported file without sending it anywhere', async () => {
    // GIVEN the visitor's file
    const wrapper = mountView()
    const file = new File([ZIP], 'sitac-prive-1.zip', { type: 'application/zip' })

    // WHEN it is opened
    await choose(wrapper, file)

    // THEN the player shows it, read in the tab
    expect(wrapper.find('[data-testid="local-error"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="workspace"]').attributes('data-campaign')).toBe('Démo SITAC')
    expect(wrapper.find('[data-testid="replay-radio-side"]').exists()).toBe(true)

    // AND nothing was asked of the site: no route of the player, no request at all carrying the file
    expect(getReplayInfo).not.toHaveBeenCalled()
    expect(getReplayWindow).not.toHaveBeenCalled()
    expect(getRecordingRadio).not.toHaveBeenCalled()
    for (const call of fetchSpy.mock.calls) {
      const body = (call[1] as RequestInit | undefined)?.body
      expect(body === undefined || body === null || typeof body === 'string').toBe(true)
    }
    for (const call of xhrSend.mock.calls) {
      const body = call[0]
      expect(body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body)).toBe(false)
    }
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(xhrSend).not.toHaveBeenCalled()
  })

  it('says why a file does not open', async () => {
    const wrapper = mountView()
    await choose(wrapper, new File([new TextEncoder().encode('not a zip')], 'notes.txt'))
    expect(wrapper.get('[data-testid="local-error"]').text()).toContain('pas un zip')
    expect(wrapper.find('[data-testid="workspace"]').exists()).toBe(false)
  })
})
