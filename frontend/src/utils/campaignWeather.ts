// The weather of the campaign map (FEAT-CAMPAIGN-SITAC-WEATHER), in the words and units pilots read.
//
// Two sources, two conventions, both written down here because no test of either source would catch a mix-up:
// - an airfield's `weather`, written by VMCT in its zone (`veafWeather.sitacWeather`): the ATIS's own figures, already
//   rounded the way the ATIS prints them. The wind is the surface wind 10 m above the ground, given where it blows
//   FROM, in degrees true and magnetic: the ATIS gives the magnetic one, so the popup does too. QNH and QFE in whole
//   hPa and in inHg to two decimals; the temperature in whole °C, read at sea level (the ATIS's). The runway in
//   service is the number the ATIS recommends; the clouds are its cloud line as a code and a base in feet above the
//   ground (AGL), in feet whatever the distance setting, as aviation does (`CAVOK` alone when the ATIS says it).
// - the mission's weather, from the bot's REST API (`plugins/restapi`, `WeatherInfo`): the mission's settings, not a
//   measure. Its wind is the ground layer, already turned into where it blows FROM (the .miz stores where it blows
//   to), in degrees true and in whole knots; the cloud base in feet; the QNH in mmHg; the visibility in metres,
//   10 000 at most; the temperature is the one the mission sets at sea level. The bot gives one wind layer only.
//   Its clouds are empty under a DCS cloud preset: the panel then takes the mission's clouds from VMCT's sitac block
//   (`weather.clouds`, the ATIS's coverage code and a base in feet above SEA LEVEL, not above the ground).
import type { CampaignZoneClouds, CampaignZoneWeather } from '@/types/campaign'
import type { WeatherInfo } from '@/types/api'
import type { DistanceUnit } from '@/utils/mapTools'

type Translate = (key: string, params?: Record<string, string | number>, fallback?: string) => string

const KNOTS_PER_MPS = 1.94384
const HPA_PER_MMHG = 1.33322387415
const MM_PER_INCH = 25.4
const METRES_PER_FOOT = 0.3048
const METRES_PER_NM = 1852

/** Degrees on three digits, as a pilot reads a wind: 005, 085, and 360 for a north wind (the bot writes 0). */
function degrees(value: number): string {
  const rounded = Math.round(value) % 360
  return String(rounded === 0 ? 360 : rounded).padStart(3, '0')
}

/** A speed in both units, the one of the distance setting first: knots with the nautical miles. */
function speed(kt: number, mps: number, unit: DistanceUnit): string {
  return unit === 'km' ? `${mps} m/s (${kt} kt)` : `${kt} kt (${mps} m/s)`
}

/** A pressure in hPa (whole) and inHg (two decimals), both always: a pilot sets the one their altimeter takes. */
function pressure(hpa: number, inhg: number): string {
  return `${Math.round(hpa)} hPa / ${inhg.toFixed(2)} inHg`
}

/** The lines an airfield zone's popup shows for its `weather`; a figure the block does not carry is left out. */
export function airfieldWeatherLines(weather: CampaignZoneWeather, unit: DistanceUnit, t: Translate): string[] {
  const lines: string[] = []
  if (weather.calm) lines.push(t('weather.windCalmLine'))
  else if (weather.wind_from_mag != null && weather.wind_kt != null && weather.wind_mps != null)
    lines.push(
      t('weather.windMag', {
        dir: degrees(weather.wind_from_mag),
        speed: speed(weather.wind_kt, weather.wind_mps, unit),
      }),
    )
  if (weather.runway) lines.push(t('weather.runwayLine', { rwy: weather.runway }))
  if (weather.qnh_hpa != null && weather.qnh_inhg != null)
    lines.push(`QNH ${pressure(weather.qnh_hpa, weather.qnh_inhg)}`)
  if (weather.qfe_hpa != null && weather.qfe_inhg != null)
    lines.push(`QFE ${pressure(weather.qfe_hpa, weather.qfe_inhg)}`)
  if (weather.temperature_c != null) lines.push(t('weather.temperatureLine', { c: weather.temperature_c }))
  const clouds = weather.clouds?.coverage
    ? weather.clouds.base_ft != null
      ? `${weather.clouds.coverage} ${weather.clouds.base_ft} ft`
      : weather.clouds.coverage
    : null
  if (clouds) lines.push(t('weather.cloudsLine', { clouds }))
  return lines
}

export interface WeatherRow {
  label: string
  value: string
}

/**
 * The rows of the "Météo" panel, from the bot's weather of the server; a figure the bot does not give is left out.
 * The mission's clouds come from the sitac when it has them (VMCT, base in feet ABOVE SEA LEVEL): the bot's are empty
 * under a DCS cloud preset (density 0), which the ATIS knows.
 */
export function missionWeatherRows(
  weather: WeatherInfo,
  unit: DistanceUnit,
  t: Translate,
  sitacClouds?: CampaignZoneClouds | null,
): WeatherRow[] {
  const rows: WeatherRow[] = []
  if (weather.wind_speed != null && weather.wind_direction != null) {
    const kt = Math.round(weather.wind_speed)
    rows.push({
      label: t('weather.groundWind'),
      value:
        kt === 0
          ? t('weather.calm')
          : t('weather.windTrue', {
              dir: degrees(weather.wind_direction),
              speed: speed(kt, Math.round(weather.wind_speed / KNOTS_PER_MPS), unit),
            }),
    })
  }
  if (weather.pressure != null)
    rows.push({
      label: 'QNH',
      value: pressure(weather.pressure * HPA_PER_MMHG, weather.pressure / MM_PER_INCH),
    })
  if (weather.temperature != null)
    rows.push({ label: t('weather.seaLevelTemperature'), value: `${Math.round(weather.temperature)} °C` })
  const clouds: string[] = []
  if (sitacClouds?.coverage) {
    clouds.push(
      sitacClouds.base_ft != null
        ? t('weather.cloudsAsl', { clouds: `${sitacClouds.coverage} ${sitacClouds.base_ft} ft` })
        : sitacClouds.coverage,
    )
  } else if (weather.clouds_base) {
    const ft = Math.round(weather.clouds_base)
    const m = Math.round(weather.clouds_base * METRES_PER_FOOT)
    clouds.push(t('weather.cloudBase', { base: unit === 'km' ? `${m} m (${ft} ft)` : `${ft} ft (${m} m)` }))
  }
  if (!sitacClouds?.coverage && weather.clouds_density)
    clouds.push(t('weather.cloudDensity', { n: weather.clouds_density }))
  if (clouds.length) rows.push({ label: t('weather.clouds'), value: clouds.join(', ') })
  if (weather.visibility != null) {
    const km = `${(weather.visibility / 1000).toFixed(1)} km`
    const nm = `${(weather.visibility / METRES_PER_NM).toFixed(1)} NM`
    rows.push({
      label: t('weather.visibility'),
      value: weather.visibility >= 10000 ? t('weather.visibilityMax') : unit === 'km' ? `${km} (${nm})` : `${nm} (${km})`,
    })
  }
  if (weather.precipitation)
    rows.push({
      label: t('weather.precipitation'),
      value: t(`weather.precipitation.${weather.precipitation}`, {}, String(weather.precipitation)),
    })
  if (weather.fog_enabled) rows.push({ label: t('weather.fog'), value: t('weather.on') })
  if (weather.dust_enabled) rows.push({ label: t('weather.dust'), value: t('weather.on') })
  return rows
}
