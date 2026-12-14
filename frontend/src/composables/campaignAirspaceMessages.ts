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
}
