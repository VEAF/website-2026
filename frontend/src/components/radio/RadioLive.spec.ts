// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import RadioLive from '@/components/radio/RadioLive.vue'

vi.mock('@/api/radio', () => ({ openLiveRadio: vi.fn() }))

const SERVERS = [{ name: 'VEAF - Privé 1', label: 'Privé 1', srs_port: 5102 }]

function page() {
  return mount(RadioLive, { props: { servers: SERVERS, serverName: 'VEAF - Privé 1' } })
}

describe('RadioLive', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('says the browser cannot do it without WebCodecs', () => {
    const wrapper = page()

    expect(wrapper.find('[data-test="unsupported"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="live-connect"]').exists()).toBe(false)
  })

  it('offers to connect to the chosen server', () => {
    for (const name of ['AudioDecoder', 'AudioEncoder', 'AudioWorkletNode']) vi.stubGlobal(name, class {})
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: vi.fn() } })

    const wrapper = page()

    expect(wrapper.find('[data-test="unsupported"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="live-connect"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('Privé 1 (SRS 5102)')
  })
})
