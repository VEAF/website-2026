// The roles of the air defence units (VMCT FEAT-SITAC-NATO-NAMES), spread into the campaign map's dictionaries
// (`useCampaignMessages`); `utils/unitNames.ts` puts them after a unit's NATO name.

export const unitNameFr = {
  'unitRole.search-radar': 'radar de veille',
  'unitRole.track-radar': 'radar de poursuite',
  'unitRole.search-track-radar': 'radar de veille et de poursuite',
  'unitRole.early-warning': "radar d'alerte avancée",
  'unitRole.launcher': 'lanceur',
  'unitRole.command-post': 'poste de commandement',
  'unitRole.gun': 'canon',
  'unitRole.manpads': 'MANPADS',
  'unitRole.rangefinder': 'télémètre',
  'unitRole.searchlight': 'projecteur',
  'unitRole.generator': 'groupe électrogène',
}

export const unitNameEn: Record<keyof typeof unitNameFr, string> = {
  'unitRole.search-radar': 'search radar',
  'unitRole.track-radar': 'track radar',
  'unitRole.search-track-radar': 'search and track radar',
  'unitRole.early-warning': 'early warning radar',
  'unitRole.launcher': 'launcher',
  'unitRole.command-post': 'command post',
  'unitRole.gun': 'gun',
  'unitRole.manpads': 'MANPADS',
  'unitRole.rangefinder': 'rangefinder',
  'unitRole.searchlight': 'searchlight',
  'unitRole.generator': 'generator',
}
