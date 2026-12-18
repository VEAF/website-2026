import apiClient from './client'

/** What `GET /api` tells every visitor, logged in or not. */
export interface SiteInfo {
  version?: string
  discord_support_url?: string | null
  /** the Esri key of the « Satellite » base map; null when the server has none (local dev) */
  esri_api_key?: string | null
}

let pending: Promise<SiteInfo> | null = null
let known: SiteInfo | null = null

/** `GET /api`, asked once per page load. A failed read gives an empty answer and is asked again next time. */
export function getSiteInfo(): Promise<SiteInfo> {
  if (!pending) {
    pending = apiClient
      .get<SiteInfo>('/')
      .then(({ data }) => (known = data ?? {}))
      .catch(() => {
        pending = null
        return {}
      })
  }
  return pending
}

/** The answer of `getSiteInfo` if it has already come, else null. */
export function knownSiteInfo(): SiteInfo | null {
  return known
}

/** Forgets the answer (tests). */
export function resetSiteInfo(): void {
  pending = null
  known = null
}
