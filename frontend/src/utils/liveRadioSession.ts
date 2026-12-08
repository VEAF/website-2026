// The live radio session shared by the radio page and the campaign map: one connection, kept while the user moves
// between these pages, closed on any other page. Kept apart from the engine so the router can close it without
// loading the audio code.

interface Closable {
  disconnect(): void
}

// The pages where the radio keeps playing (route names)
export const LIVE_RADIO_ROUTES: ReadonlySet<string> = new Set(['radio', 'campaign', 'campaign-fullscreen'])

let session: Closable | null = null

export function registerLiveRadioSession(s: Closable): void {
  session = s
}

// Called on every navigation: leaving the radio pages stops the audio and closes the connection
export function closeLiveRadioOutside(routeName: string | symbol | null | undefined): void {
  if (session && !(typeof routeName === 'string' && LIVE_RADIO_ROUTES.has(routeName))) session.disconnect()
}
