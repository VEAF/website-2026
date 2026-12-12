// The weather of the campaign map (FEAT-CAMPAIGN-SITAC-WEATHER), in the words and units pilots read.
//
// One source, VMCT's `sitac` block, the ATIS's own figures already rounded the way the ATIS prints them
// (FEAT-CAMPAIGN-SITAC-WEATHER 05: the panel no longer reads the bot's server weather, which ignored a DCS cloud preset):
// - an airfield's `weather`, in its zone (`veafWeather.sitacWeather`): the surface wind 10 m above the ground, where it
//   blows FROM, in degrees true and magnetic (the ATIS gives the magnetic one, so the popup does too); QNH and QFE in
//   whole hPa and in inHg to two decimals; the temperature in whole °C, read at sea level (the ATIS's); the runway in
//   service the ATIS recommends; the clouds as a code and a base in feet ABOVE THE GROUND (AGL), in feet whatever the
//   distance setting, as aviation does (`CAVOK` alone when the ATIS says it).
// - the mission's `weather`, on the block (`veafWeather.sitacMissionWeather`): the same figures the ATIS would give at a
//   point at sea level, with the visibility in metres (10 000 meaning 10 km or more) and the cloud base in feet ABOVE
//   SEA LEVEL (MSL). Each line says its reference, MSL or AGL, so the panel and a popup cannot be read one for the other.
import type { CampaignMissionWeather, CampaignZoneClouds, CampaignZoneWeather } from '@/types/campaign'
import type { DistanceUnit } from '@/utils/mapTools'

type Translate = (key: string, params?: Record<string, string | number>, fallback?: string) => string

const METRES_PER_NM = 1852

/** Degrees on three digits, as a pilot reads a wind: 005, 085, and 360 for a north wind. */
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
  const clouds = cloudsText(weather.clouds, 'AGL')
  if (clouds) lines.push(t('weather.cloudsLine', { clouds }))
  return lines
}

/** The ATIS's cloud line as a code and a base with its reference (`FEW 3000 ft MSL`), `CAVOK` alone; null with none. */
function cloudsText(clouds: CampaignZoneClouds | undefined, reference: 'MSL' | 'AGL'): string | null {
  if (!clouds?.coverage) return null
  return clouds.base_ft != null ? `${clouds.coverage} ${clouds.base_ft} ft ${reference}` : clouds.coverage
}

/** The wind the ATIS gives: magnetic, where it blows from, or calm; null when the block does not carry it. */
function windText(weather: CampaignZoneWeather, unit: DistanceUnit, t: Translate): string | null {
  if (weather.calm) return t('weather.calm')
  if (weather.wind_from_mag == null || weather.wind_kt == null || weather.wind_mps == null) return null
  return t('weather.windMagValue', {
    dir: degrees(weather.wind_from_mag),
    speed: speed(weather.wind_kt, weather.wind_mps, unit),
  })
}

export interface WeatherRow {
  label: string
  value: string
}

/**
 * The rows of the "Météo" panel, from the mission's weather in the sitac (the ATIS at sea level); a figure the block
 * does not carry is left out.
 */
export function missionWeatherRows(weather: CampaignMissionWeather, unit: DistanceUnit, t: Translate): WeatherRow[] {
  const rows: WeatherRow[] = []
  const wind = windText(weather, unit, t)
  if (wind) rows.push({ label: t('weather.groundWind'), value: wind })
  if (weather.qnh_hpa != null && weather.qnh_inhg != null)
    rows.push({ label: 'QNH', value: pressure(weather.qnh_hpa, weather.qnh_inhg) })
  if (weather.temperature_c != null)
    rows.push({ label: t('weather.seaLevelTemperature'), value: `${weather.temperature_c} °C` })
  const clouds = cloudsText(weather.clouds, 'MSL')
  if (clouds) rows.push({ label: t('weather.clouds'), value: clouds })
  if (weather.visibility_m != null) {
    const km = `${(weather.visibility_m / 1000).toFixed(1)} km`
    const nm = `${(weather.visibility_m / METRES_PER_NM).toFixed(1)} NM`
    rows.push({
      label: t('weather.visibility'),
      value: weather.visibility_m >= 10000 ? t('weather.visibilityMax') : unit === 'km' ? `${km} (${nm})` : `${nm} (${km})`,
    })
  }
  return rows
}
