import { describe, expect, it } from 'vitest'
import { ESRI_IMAGERY_ATTRIBUTION, esriImageryUrl } from './esriImagery'

describe('esriImageryUrl', () => {
  it('reads the keyless tiles when the server has no key', () => {
    // GIVEN / WHEN / THEN
    for (const key of [null, undefined, '', '   ']) {
      expect(esriImageryUrl(key)).toBe(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      )
    }
  })

  it('sends the key as the token of the API key endpoint', () => {
    // WHEN
    const url = esriImageryUrl('AAPT abc+/=')

    // THEN the key is escaped, the Leaflet placeholders are not
    expect(url).toBe(
      'https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=AAPT%20abc%2B%2F%3D',
    )
  })

  it('trims the spaces a pasted key may carry', () => {
    expect(esriImageryUrl(' key\n')).toMatch(/\?token=key$/)
  })
})

describe('ESRI_IMAGERY_ATTRIBUTION', () => {
  it('says Powered by Esri and lists the data providers', () => {
    expect(ESRI_IMAGERY_ATTRIBUTION).toMatch(/^Powered by <a href="https:\/\/www\.esri\.com"[^>]*>Esri<\/a> \| Sources: Esri, /)
  })
})
