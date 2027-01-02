/** The bot's status of a DCS server, in French. An unknown one is shown as it comes. */
const LABELS: Record<string, string> = {
  Running: 'En marche',
  Paused: 'En pause',
  Loading: 'Chargement',
  Stopped: 'Sans mission',
  Shutdown: 'Arrêté',
  Unregistered: 'Non relié',
}

export function serverStatusLabel(status: string): string {
  return LABELS[status] ?? status
}
