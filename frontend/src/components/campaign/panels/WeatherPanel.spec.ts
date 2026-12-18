// @vitest-environment happy-dom
// The "Météo" panel of the campaign map (FEAT-CAMPAIGN-SITAC-WEATHER): the mission's weather from the sitac, the ATIS at
// sea level, its one source since ticket 05.
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import WeatherPanel from '@/components/campaign/panels/WeatherPanel.vue'
import { getDcsBotServer } from '@/api/servers'
import type { CampaignMissionWeather } from '@/types/campaign'

vi.mock('@/api/servers', () => ({ getDcsBotServer: vi.fn() }))

const WEATHER: CampaignMissionWeather = {
  qnh_hpa: 1013,
  qnh_inhg: 29.92,
  temperature_c: 18,
  wind_from_true: 275,
  wind_from_mag: 270,
  wind_kt: 12,
  wind_mps: 6,
  calm: false,
  visibility_m: 10000,
  clouds: { coverage: 'FEW', base_ft: 3000 },
}

describe('WeatherPanel', () => {
  it("sends a server's live map to an airfield's card, a campaign's to its zone's popup (VMCT FEAT-SITAC-LIVE-WEATHER)", () => {
    const live = mount(WeatherPanel, { props: { weather: WEATHER, unit: 'nm', liveOnly: true } })
    expect(live.find('[data-testid="weather-source"]').text()).toContain('est dans sa fiche')
    const campaign = mount(WeatherPanel, { props: { weather: WEATHER, unit: 'nm' } })
    expect(campaign.find('[data-testid="weather-source"]').text()).toContain('dans la bulle de sa zone')
  })

  it("says a server's mission gives no weather yet when the live table has none", () => {
    const wrapper = mount(WeatherPanel, { props: { weather: null, unit: 'nm', liveOnly: true } })
    expect(wrapper.find('[data-testid="weather-unavailable"]').text()).toBe('La mission ne donne pas encore sa météo.')
  })

  it("shows the sitac's mission weather, and asks the bot nothing", () => {
    // GIVEN the sitac carries the mission's weather
    // WHEN the panel opens
    const wrapper = mount(WeatherPanel, { props: { weather: WEATHER, unit: 'nm' } })

    // THEN it lists its figures, the clouds above sea level, without a word to the bot
    const text = wrapper.find('[data-testid="weather-rows"]').text()
    expect(text).toContain('Vent au sol')
    expect(text).toContain('270°M / 12 kt (6 m/s)')
    expect(text).toContain('1013 hPa / 29.92 inHg')
    expect(text).toContain('FEW 3000 ft MSL')
    expect(vi.mocked(getDcsBotServer)).not.toHaveBeenCalled()
  })

  it('follows the distance setting', () => {
    const wrapper = mount(WeatherPanel, { props: { weather: WEATHER, unit: 'km' } })
    expect(wrapper.find('[data-testid="weather-rows"]').text()).toContain('270°M / 6 m/s (12 kt)')
  })

  it('says so when the sitac carries no weather', () => {
    for (const weather of [null, undefined, {}]) {
      const wrapper = mount(WeatherPanel, { props: { weather, unit: 'nm' } })
      expect(wrapper.find('[data-testid="weather-unavailable"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="weather-rows"]').exists()).toBe(false)
    }
  })
})
