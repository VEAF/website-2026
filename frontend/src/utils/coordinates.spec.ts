import { describe, expect, it } from 'vitest'
import { formatDms, mgrsAsWritten } from '@/utils/coordinates'

describe('formatDms', () => {
  it('cuts decimal degrees as the example of the spec', () => {
    // 36°11'23.45" = 36 + 11/60 + 23.45/3600 ; 37°09'46.12" likewise
    const lat = 36 + 11 / 60 + 23.45 / 3600
    const lon = 37 + 9 / 60 + 46.12 / 3600
    expect(formatDms(lat, lon)).toBe(`N 36°11'23.45" E 037°09'46.12"`)
  })

  it('pads the longitude to three digits and keeps two digits for the latitude', () => {
    expect(formatDms(5.5, 7.25)).toBe(`N 05°30'00.00" E 007°15'00.00"`)
    expect(formatDms(45, 123.5)).toBe(`N 45°00'00.00" E 123°30'00.00"`)
  })

  it('pads minutes and seconds', () => {
    // 1°02'03.04"
    const v = 1 + 2 / 60 + 3.04 / 3600
    expect(formatDms(v, v)).toBe(`N 01°02'03.04" E 001°02'03.04"`)
  })

  it('uses S and W for negative values and cuts the absolute value', () => {
    const lat = -(33 + 51 / 60 + 8.5 / 3600)
    const lon = -(118 + 24 / 60 + 30 / 3600)
    expect(formatDms(lat, lon)).toBe(`S 33°51'08.50" W 118°24'30.00"`)
  })

  it('rounds 59.995 seconds up and carries into the minute', () => {
    // 10°20'59.995" -> 10°21'00.00"
    const v = 10 + 20 / 60 + 59.995 / 3600
    expect(formatDms(v, v)).toBe(`N 10°21'00.00" E 010°21'00.00"`)
  })

  it('carries through minutes into the degree', () => {
    // 10°59'59.996" -> 11°00'00.00"
    const v = 10 + 59 / 60 + 59.996 / 3600
    expect(formatDms(v, v)).toBe(`N 11°00'00.00" E 011°00'00.00"`)
  })

  it('does not round up below 59.995 seconds', () => {
    const v = 10 + 20 / 60 + 59.994 / 3600
    expect(formatDms(v, v)).toBe(`N 10°20'59.99" E 010°20'59.99"`)
  })

  it('carries on the negative side too', () => {
    const v = -(10 + 20 / 60 + 59.995 / 3600)
    expect(formatDms(v, v)).toBe(`S 10°21'00.00" W 010°21'00.00"`)
  })

  it('handles zero and the extremes', () => {
    expect(formatDms(0, 0)).toBe(`N 00°00'00.00" E 000°00'00.00"`)
    expect(formatDms(-90, -180)).toBe(`S 90°00'00.00" W 180°00'00.00"`)
  })

  it('does not call a value that rounds to zero south or west', () => {
    // -0.0000001° is 0.00036": it displays as zero, so its hemisphere is the one of zero
    expect(formatDms(-0.0000001, -0.0000001)).toBe(`N 00°00'00.00" E 000°00'00.00"`)
    expect(formatDms(-0, -0)).toBe(`N 00°00'00.00" E 000°00'00.00"`)
    // one hundredth of a second south and west is still displayed as such
    expect(formatDms(-0.01 / 3600, -0.01 / 3600)).toBe(`S 00°00'00.01" W 000°00'00.01"`)
  })

  it('cuts a real DCS position of the Northern Syria fixture', () => {
    // Incirlik, as DCS wrote it in the saved answer
    expect(formatDms(36.994254281542126, 35.412713065757174)).toBe(`N 36°59'39.32" E 035°24'45.77"`)
  })
})

describe('mgrsAsWritten', () => {
  it('returns the string untouched', () => {
    expect(mgrsAsWritten('37S BA 12345 67890')).toBe('37S BA 12345 67890')
    expect(mgrsAsWritten('37SBA1234567890')).toBe('37SBA1234567890')
    expect(mgrsAsWritten(' 37S  BA 1234 5678 ')).toBe(' 37S  BA 1234 5678 ')
  })

  it('has nothing to show when DCS wrote none', () => {
    expect(mgrsAsWritten(undefined)).toBeNull()
    expect(mgrsAsWritten(null)).toBeNull()
    expect(mgrsAsWritten('')).toBeNull()
    expect(mgrsAsWritten('   ')).toBeNull()
    expect(mgrsAsWritten(12)).toBeNull()
  })
})
