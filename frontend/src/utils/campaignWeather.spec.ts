// The weather of the campaign map (FEAT-CAMPAIGN-SITAC-WEATHER): an airfield's lines in its zone's popup, from the
// `weather` VMCT writes in the zone, and the mission's weather in the "Météo" panel, from the `weather` it writes on the
// block (the ATIS at sea level, ticket 05).
import { describe, expect, it } from 'vitest'
import { airfieldWeatherLines, missionWeatherRows } from '@/utils/campaignWeather'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import type { CampaignMissionWeather, CampaignZoneWeather } from '@/types/campaign'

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
      'Nuages : BKN 3000 ft AGL',
    ])
  })

  it('keeps the clouds in feet with the kilometres too', () => {
    const lines = airfieldWeatherLines({ clouds: { coverage: 'OVC', base_ft: 500 } }, 'km', t)
    expect(lines).toEqual(['Nuages : OVC 500 ft AGL'])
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
      'Clouds: FEW 2500 ft AGL',
    ])
  })
})

// what VMCT writes on the block: the ATIS at a sea-level point, rounded the way the ATIS prints it
const MISSION: CampaignMissionWeather = {
  qnh_hpa: 1016,
  qnh_inhg: 30,
  temperature_c: 18,
  wind_from_true: 275,
  wind_from_mag: 270,
  wind_kt: 12,
  wind_mps: 6,
  calm: false,
  visibility_m: 10000,
  clouds: { coverage: 'FEW', base_ft: 3000 },
}

function rows(weather: CampaignMissionWeather, unit: 'nm' | 'km' = 'nm') {
  return Object.fromEntries(missionWeatherRows(weather, unit, t).map((r) => [r.label, r.value]))
}

describe('missionWeatherRows', () => {
  it('reads the ATIS at sea level: the wind magnetic, where it blows from, the clouds above sea level', () => {
    expect(rows(MISSION)).toEqual({
      'Vent au sol': '270°M / 12 kt (6 m/s)',
      QNH: '1016 hPa / 30.00 inHg',
      'Température au niveau de la mer': '18 °C',
      Nuages: 'FEW 3000 ft MSL',
      Visibilité: '10 km ou plus',
    })
  })

  it('puts the metric units first with the kilometres, and keeps the clouds in feet', () => {
    const metric = rows({ ...MISSION, visibility_m: 4000 }, 'km')
    expect(metric['Vent au sol']).toBe('270°M / 6 m/s (12 kt)')
    expect(metric.Nuages).toBe('FEW 3000 ft MSL')
    expect(metric.Visibilité).toBe('4.0 km (2.2 NM)')
    expect(rows({ ...MISSION, visibility_m: 4000 }).Visibilité).toBe('2.2 NM (4.0 km)')
  })

  it('says calm when the ATIS does', () => {
    expect(rows({ ...MISSION, calm: true })['Vent au sol']).toBe('Calme')
  })

  it('says CAVOK alone, with no base', () => {
    expect(rows({ ...MISSION, clouds: { coverage: 'CAVOK' } }).Nuages).toBe('CAVOK')
  })

  it('leaves out any figure the block does not carry', () => {
    expect(rows({ qnh_hpa: 1016, qnh_inhg: 30 })).toEqual({ QNH: '1016 hPa / 30.00 inHg' })
    expect(rows({})).toEqual({})
  })

  it('says it in English too', () => {
    const en = useCampaignMessages('en').t
    const r = missionWeatherRows(MISSION, 'nm', en)
    expect(r.find((x) => x.label === 'Clouds')?.value).toBe('FEW 3000 ft MSL')
    expect(r.find((x) => x.label === 'Ground wind')?.value).toBe('270°M / 12 kt (6 m/s)')
  })
})
