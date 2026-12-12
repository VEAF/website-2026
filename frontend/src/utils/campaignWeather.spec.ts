// The weather of the campaign map (FEAT-CAMPAIGN-SITAC-WEATHER): an airfield's lines in its zone's popup, from the
// `weather` VMCT writes in the zone, and the mission's weather in the "Météo" panel, from the bot's server answer.
import { describe, expect, it } from 'vitest'
import { airfieldWeatherLines, missionWeatherRows } from '@/utils/campaignWeather'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import type { CampaignZoneClouds, CampaignZoneWeather } from '@/types/campaign'
import type { WeatherInfo } from '@/types/api'

const { t } = useCampaignMessages('fr')

// what VMCT writes, already rounded the way the ATIS prints it
const AIRFIELD: CampaignZoneWeather = {
  qnh_hpa: 1016,
  qnh_inhg: 30,
  qfe_hpa: 1003,
  qfe_inhg: 29.62,
  temperature_c: 15,
  wind_from_true: 90,
  wind_from_mag: 85,
  wind_kt: 15,
  wind_mps: 8,
  calm: false,
}

describe('airfieldWeatherLines', () => {
  it('gives the wind as the ATIS does: magnetic, where it blows from, knots first with the nautical miles', () => {
    // GIVEN the distances in nautical miles WHEN the lines are built
    const lines = airfieldWeatherLines(AIRFIELD, 'nm', t)

    // THEN
    expect(lines).toEqual([
      'Vent 085°M / 15 kt (8 m/s)',
      'QNH 1016 hPa / 30.00 inHg',
      'QFE 1003 hPa / 29.62 inHg',
      'Température 15 °C',
    ])
  })

  it('puts the metres per second first with the kilometres', () => {
    expect(airfieldWeatherLines(AIRFIELD, 'km', t)[0]).toBe('Vent 085°M / 8 m/s (15 kt)')
  })

  it('says calm when the ATIS does', () => {
    expect(airfieldWeatherLines({ ...AIRFIELD, calm: true, wind_kt: 1, wind_mps: 0 }, 'nm', t)[0]).toBe('Vent calme')
  })

  it('pads a wind from the north-east to three digits, and keeps 360 for a north wind', () => {
    expect(airfieldWeatherLines({ ...AIRFIELD, wind_from_mag: 5 }, 'nm', t)[0]).toBe('Vent 005°M / 15 kt (8 m/s)')
    expect(airfieldWeatherLines({ ...AIRFIELD, wind_from_mag: 360 }, 'nm', t)[0]).toBe('Vent 360°M / 15 kt (8 m/s)')
  })

  it('leaves out a figure the block does not carry', () => {
    expect(airfieldWeatherLines({ qnh_hpa: 1016, qnh_inhg: 30 }, 'nm', t)).toEqual(['QNH 1016 hPa / 30.00 inHg'])
    expect(airfieldWeatherLines({}, 'nm', t)).toEqual([])
  })

  it('gives the runway in service and the clouds as the ATIS does', () => {
    const lines = airfieldWeatherLines({ ...AIRFIELD, runway: '27', clouds: { coverage: 'BKN', base_ft: 3000 } }, 'nm', t)
    expect(lines).toEqual([
      'Vent 085°M / 15 kt (8 m/s)',
      'Piste en service : 27',
      'QNH 1016 hPa / 30.00 inHg',
      'QFE 1003 hPa / 29.62 inHg',
      'Température 15 °C',
      'Nuages : BKN 3000 ft',
    ])
  })

  it('keeps the clouds in feet with the kilometres too', () => {
    const lines = airfieldWeatherLines({ clouds: { coverage: 'OVC', base_ft: 500 } }, 'km', t)
    expect(lines).toEqual(['Nuages : OVC 500 ft'])
  })

  it('says CAVOK alone when the ATIS does', () => {
    expect(airfieldWeatherLines({ clouds: { coverage: 'CAVOK' } }, 'nm', t)).toEqual(['Nuages : CAVOK'])
  })

  it('leaves out the runway and the clouds when the block does not carry them', () => {
    const lines = airfieldWeatherLines(AIRFIELD, 'nm', t)
    expect(lines.join('\n')).not.toMatch(/Piste|Nuages/)
    expect(airfieldWeatherLines({ runway: '', clouds: {} }, 'nm', t)).toEqual([])
  })

  it('speaks English when the page does', () => {
    const en = useCampaignMessages('en').t
    expect(airfieldWeatherLines(AIRFIELD, 'nm', en)).toEqual([
      'Wind 085°M / 15 kt (8 m/s)',
      'QNH 1016 hPa / 30.00 inHg',
      'QFE 1003 hPa / 29.62 inHg',
      'Temperature 15 °C',
    ])
    expect(airfieldWeatherLines({ runway: '09', clouds: { coverage: 'FEW', base_ft: 2500 } }, 'nm', en)).toEqual([
      'Runway in service: 09',
      'Clouds: FEW 2500 ft',
    ])
  })
})

// what the bot's REST API answers for a server (`plugins/restapi`): wind FROM in degrees true and in whole knots,
// the cloud base in feet, the QNH in mmHg, the visibility in metres (10 000 at most)
const MISSION: WeatherInfo = {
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

function rows(weather: WeatherInfo, unit: 'nm' | 'km' = 'nm', clouds?: CampaignZoneClouds | null) {
  return Object.fromEntries(missionWeatherRows(weather, unit, t, clouds).map((r) => [r.label, r.value]))
}

describe('missionWeatherRows', () => {
  it('reads the bot as it writes: the wind where it blows from, in knots; the QNH in mmHg', () => {
    expect(rows(MISSION)).toEqual({
      'Vent au sol': '270° vrai / 12 kt (6 m/s)',
      QNH: '1013 hPa / 29.92 inHg',
      'Température au niveau de la mer': '18 °C',
      Nuages: 'base 8000 ft (2438 m), densité 4/10',
      Visibilité: '10 km ou plus',
    })
  })

  it('puts the metric units first with the kilometres', () => {
    const metric = rows({ ...MISSION, visibility: 4000 }, 'km')
    expect(metric['Vent au sol']).toBe('270° vrai / 6 m/s (12 kt)')
    expect(metric.Nuages).toBe('base 2438 m (8000 ft), densité 4/10')
    expect(metric['Visibilité']).toBe('4.0 km (2.2 NM)')
    expect(rows({ ...MISSION, visibility: 4000 })['Visibilité']).toBe('2.2 NM (4.0 km)')
  })

  it('reads a north wind 360, as pilots say it, though the bot writes 0', () => {
    expect(rows({ ...MISSION, wind_direction: 0 })['Vent au sol']).toBe('360° vrai / 12 kt (6 m/s)')
  })

  it('says calm for no wind', () => {
    expect(rows({ ...MISSION, wind_speed: 0 })['Vent au sol']).toBe('Calme')
  })

  it('shows the precipitation, the fog and the dust only when they are on', () => {
    const wet = rows({ ...MISSION, precipitation: 2, fog_enabled: true, dust_enabled: true })
    expect(wet['Précipitations']).toBe('orage')
    expect(wet['Brouillard']).toBe('oui')
    expect(wet['Poussière']).toBe('oui')
    expect(Object.keys(rows(MISSION))).not.toContain('Précipitations')
    expect(Object.keys(rows(MISSION))).not.toContain('Brouillard')
  })

  // FEAT-CAMPAIGN-SITAC-WEATHER 04: a DCS cloud preset has a density of 0 in the mission, the bot's clouds are empty
  it("shows the mission's clouds from the sitac, above sea level, when it has them", () => {
    const preset = { ...MISSION, clouds_base: 0, clouds_density: 0 }
    expect(rows(preset, 'nm', { coverage: 'BKN', base_ft: 7500 })['Nuages']).toBe(
      'BKN 7500 ft (niveau de la mer)',
    )
  })

  it("prefers the sitac's clouds to the bot's", () => {
    expect(rows(MISSION, 'nm', { coverage: 'FEW', base_ft: 3000 })['Nuages']).toBe('FEW 3000 ft (niveau de la mer)')
  })

  it('says CAVOK alone, with no base', () => {
    expect(rows(MISSION, 'nm', { coverage: 'CAVOK' })['Nuages']).toBe('CAVOK')
  })

  it("falls back to the bot's clouds when the sitac has none", () => {
    const bot = rows(MISSION)['Nuages']
    expect(bot).toContain('8000 ft')
    expect(rows(MISSION, 'nm', null)['Nuages']).toBe(bot)
    expect(rows(MISSION, 'nm', {})['Nuages']).toBe(bot)
  })

  it('says it in English too', () => {
    const en = useCampaignMessages('en').t
    const r = missionWeatherRows({ ...MISSION, clouds_density: 0 }, 'nm', en, { coverage: 'OVC', base_ft: 2000 })
    expect(r.find((x) => x.label === 'Clouds')?.value).toBe('OVC 2000 ft (sea level)')
  })

  it('leaves out the clouds when no layer is set, and any figure the bot does not give', () => {
    const bare = rows({ ...MISSION, clouds_base: 0, clouds_density: 0, temperature: null, pressure: null })
    expect(bare).toEqual({ 'Vent au sol': '270° vrai / 12 kt (6 m/s)', Visibilité: '10 km ou plus' })
  })
})
