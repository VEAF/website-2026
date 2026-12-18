// The « Satellite » base map: Esri World Imagery, read straight from Esri (never through the site's tile cache, nor
// preloaded: Esri's terms grant no caching, proxying or storing of its tiles).
//
// With the ArcGIS Location Platform API key of the server (ESRI_API_KEY, given by GET /api), the tiles come from the
// endpoint Esri documents for API keys: ibasemaps-api.arcgis.com, the key in the `token` parameter (« Display multiple
// basemap layers », developers.arcgis.com/maplibre-gl-js/maps/raster-tile-basemaps/display-multiple-basemap-layers/,
// read 2026-12-18; Esri's Static Basemap Tiles service has the imagery labels only, no imagery). Without a key (local
// dev), the keyless server.arcgisonline.com of before.

const KEYED_URL = 'https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
const KEYLESS_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'

/**
 * Esri's attribution (« Esri and data attribution », developers.arcgis.com/documentation/esri-and-data-attribution/,
 * read 2026-12-18): « Powered by Esri », Esri linked, then the data providers, from the `copyrightText` of the
 * World_Imagery service (read 2026-12-18). Esri asks to check it now and then: its providers change.
 */
export const ESRI_IMAGERY_ATTRIBUTION =
  'Powered by <a href="https://www.esri.com" target="_blank" rel="noopener">Esri</a> | Sources: Esri, Vantor, GeoEye, ' +
  'Earthstar Geographics, CNES/Airbus DS, USDA, USGS, AeroGRID, IGN, and the GIS User Community'

/** The tile URL template of the Satellite base map, with the key when there is one. */
export function esriImageryUrl(apiKey: string | null | undefined): string {
  const key = apiKey?.trim()
  return key ? `${KEYED_URL}?token=${encodeURIComponent(key)}` : KEYLESS_URL
}
