// The strings of the airspaces layer (VMCT FEAT-SITAC-AIRSPACES), spread into the campaign map's dictionaries
// (`useCampaignMessages`).

export const airspaceFr = {
  'layer.airspaces': 'Espaces aériens',
  'airspace.kindClass': '{type} classe {class}',
  'airspace.limits': 'Plancher {floor}, plafond {ceiling}',
  'airspace.freqs': 'Fréquences : {freqs}',
  'airspace.source': 'Source : {source}',
  'airspace.ground': 'SOL',
  'airspace.agl': '{value} {unit} sol',
  'airspace.unlimited': 'illimité',
  'airspace.legend': 'Espaces aériens',
  'airspace.legend.ctr': 'CTR : zone de contrôle',
  'airspace.legend.atz': "ATZ : circulation d'aérodrome",
  'airspace.legend.tma': 'TMA, CTA : région de contrôle',
  'airspace.legend.p': 'P : zone interdite',
  'airspace.legend.r': 'R : zone réglementée',
  'airspace.legend.d': 'D : zone dangereuse',
  'airspace.legend.tra': 'TRA, TSA : zone réservée',
}

export const airspaceEn: Record<keyof typeof airspaceFr, string> = {
  'layer.airspaces': 'Airspaces',
  'airspace.kindClass': '{type} class {class}',
  'airspace.limits': 'Floor {floor}, ceiling {ceiling}',
  'airspace.freqs': 'Frequencies: {freqs}',
  'airspace.source': 'Source: {source}',
  'airspace.ground': 'GND',
  'airspace.agl': '{value} {unit} AGL',
  'airspace.unlimited': 'unlimited',
  'airspace.legend': 'Airspaces',
  'airspace.legend.ctr': 'CTR: control zone',
  'airspace.legend.atz': 'ATZ: aerodrome traffic zone',
  'airspace.legend.tma': 'TMA, CTA: control area',
  'airspace.legend.p': 'P: prohibited area',
  'airspace.legend.r': 'R: restricted area',
  'airspace.legend.d': 'D: danger area',
  'airspace.legend.tra': 'TRA, TSA: reserved area',
}
