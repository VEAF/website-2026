// @vitest-environment happy-dom
// The "Météo" panel of the campaign map (FEAT-CAMPAIGN-SITAC-WEATHER): the mission's weather of the campaign's
// server, read from the bot when the panel opens.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import WeatherPanel from '@/components/campaign/panels/WeatherPanel.vue'
import { getDcsBotServer } from '@/api/servers'
import type { DcsBotServerDetailPage, WeatherInfo } from '@/types/api'

vi.mock('@/api/servers', () => ({ getDcsBotServer: vi.fn() }))
const getServer = vi.mocked(getDcsBotServer)

const WEATHER: WeatherInfo = {
  temperature: 18,
  wind_speed: 12,
  wind_direction: 270,
  pressure: 760,
  visibility: 10000,
  clouds_base: 8000,
  clouds_density: 4,
  precipitation: 0,
  fog_enabled: false,
  fog_visibility: null,
  dust_enabled: false,
  dust_visibility: null,
}

function answer(weather: WeatherInfo | null) {
  getServer.mockResolvedValue({ server: { weather } } as unknown as DcsBotServerDetailPage)
}

describe('WeatherPanel', () => {
  // braces: a value returned by `beforeEach` is taken for a teardown, and the mock would be called after each test
  beforeEach(() => {
    getServer.mockReset()
  })

  it("shows the server's weather once the bot has answered", async () => {
    // GIVEN the bot gives the server's weather
    answer(WEATHER)

    // WHEN the panel opens on the campaign's server
    const wrapper = mount(WeatherPanel, { props: { serverName: 'VEAF Campaign', unit: 'nm' } })
    expect(wrapper.find('[data-testid="weather-loading"]').exists()).toBe(true)
    await flushPromises()

    // THEN it asked for that server, and lists the figures
    expect(getServer).toHaveBeenCalledWith('VEAF Campaign')
    const text = wrapper.find('[data-testid="weather-rows"]').text()
    expect(text).toContain('Vent au sol')
    expect(text).toContain('270° vrai / 12 kt (6 m/s)')
    expect(text).toContain('1013 hPa / 29.92 inHg')
    expect(wrapper.find('[data-testid="weather-loading"]').exists()).toBe(false)
  })

  it("shows the mission's clouds of the sitac when the bot has none (a DCS preset)", async () => {
    answer({ ...WEATHER, clouds_base: 0, clouds_density: 0 })
    const wrapper = mount(WeatherPanel, {
      props: { serverName: 'VEAF Campaign', unit: 'nm', clouds: { coverage: 'BKN', base_ft: 7500 } },
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="weather-rows"]').text()).toContain('BKN 7500 ft (niveau de la mer)')
  })

  it('follows the distance setting', async () => {
    answer(WEATHER)
    const wrapper = mount(WeatherPanel, { props: { serverName: 'VEAF Campaign', unit: 'km' } })
    await flushPromises()
    expect(wrapper.find('[data-testid="weather-rows"]').text()).toContain('270° vrai / 6 m/s (12 kt)')
  })

  it('says so when the server gives no weather', async () => {
    answer(null)
    const wrapper = mount(WeatherPanel, { props: { serverName: 'VEAF Campaign', unit: 'nm' } })
    await flushPromises()
    expect(wrapper.find('[data-testid="weather-unavailable"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="weather-rows"]').exists()).toBe(false)
  })

  it('says so when the bot cannot be reached', async () => {
    getServer.mockImplementation(async () => {
      throw new Error('502')
    })
    const wrapper = mount(WeatherPanel, { props: { serverName: 'VEAF Campaign', unit: 'nm' } })
    await flushPromises()
    expect(wrapper.find('[data-testid="weather-unavailable"]').exists()).toBe(true)
  })

  it('asks nothing for a campaign tied to no server', async () => {
    const wrapper = mount(WeatherPanel, { props: { serverName: null, unit: 'nm' } })
    await flushPromises()
    expect(getServer).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="weather-no-server"]').exists()).toBe(true)
  })
})
