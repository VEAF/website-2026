// Click coordinates of the campaign map. DCS gives `lat`, `lon` and `mgrs` itself: nothing here converts
// between systems, the degrees-minutes-seconds form is only a cut of the decimal degrees, and the MGRS
// string is shown as it was written.

/** One axis cut into degrees, minutes and seconds (hundredths kept), carrying in whole hundredths of a second. */
function cut(value: number, hemispheres: [string, string], degreeDigits: number): string {
  // Whole hundredths of a second first, then split: 59.995" rounds up and carries into the minute
  const hundredths = Math.round(Math.abs(value) * 3600 * 100)
  // The hemisphere follows the displayed value: a tiny negative that rounds to zero is N or E, not S or W
  const hemisphere = value < 0 && hundredths > 0 ? hemispheres[1] : hemispheres[0]
  const degrees = Math.floor(hundredths / 360000)
  const minutes = Math.floor(hundredths / 6000) % 60
  const seconds = (hundredths % 6000) / 100
  const two = (n: number) => String(n).padStart(2, '0')
  return (
    `${hemisphere} ${String(degrees).padStart(degreeDigits, '0')}°${two(minutes)}'` +
    `${seconds.toFixed(2).padStart(5, '0')}"`
  )
}

/** `N 36°11'23.45" E 037°09'46.12"`: two digits of latitude degrees, three of longitude, seconds to 0.01. */
export function formatDms(lat: number, lon: number): string {
  return `${cut(lat, ['N', 'S'], 2)} ${cut(lon, ['E', 'W'], 3)}`
}

/** The MGRS string exactly as DCS wrote it (no trimming, no regrouping), or null when there is none. */
export function mgrsAsWritten(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}
