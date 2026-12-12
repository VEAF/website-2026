// The pilots of the map who are talking on the radio now (#270): the live radio knows the speaker's SRS name per
// radio, the map draws `CampaignPlayer.playerName`. The SRS name is usually the DCS name, but the SRS client lets
// the user change it: exact match first, then case and spaces at the edges ignored. No match, nothing highlighted.
export interface Speaker {
  name: string
  // heard on the guard frequency (red under the radio)
  guard: boolean
}

const norm = (name: string) => name.trim().toLowerCase()

/** Player name -> heard on the guard, for each pilot whose name matches a speaker. */
export function speakingPlayers(playerNames: string[], speakers: Speaker[]): Map<string, boolean> {
  const result = new Map<string, boolean>()
  for (const s of speakers) {
    let hits = playerNames.filter((p) => p === s.name)
    if (!hits.length && norm(s.name)) hits = playerNames.filter((p) => norm(p) === norm(s.name))
    for (const p of hits) result.set(p, (result.get(p) ?? false) || s.guard)
  }
  return result
}
