// The strings of the airfield diagrams (VMCT FEAT-SITAC-AIRFIELD-DIAGRAMS), spread into the campaign map's
// dictionaries (`useCampaignMessages`).

export const airfieldFr = {
  'layer.airfields': 'Aérodromes',
  'airfield.elevation': 'Altitude terrain : {ft} ft ({m} m)',
  'airfield.runway': 'Piste {numbers} : {ft} ft ({m} m) × {width} m',
  'airfield.freqs': 'Fréquences : {freqs}',
  'airfield.tacan': 'TACAN : {channel}',
  'airfield.ils': 'ILS {runway} : {freq} MHz, {callsign}, axe {course}° vrai',
  'airfield.ilsNoRunway': 'ILS : {freq} MHz, {callsign}, axe {course}° vrai',
}

export const airfieldEn: Record<keyof typeof airfieldFr, string> = {
  'layer.airfields': 'Airfields',
  'airfield.elevation': 'Field elevation: {ft} ft ({m} m)',
  'airfield.runway': 'Runway {numbers}: {ft} ft ({m} m) × {width} m',
  'airfield.freqs': 'Frequencies: {freqs}',
  'airfield.tacan': 'TACAN: {channel}',
  'airfield.ils': 'ILS {runway}: {freq} MHz, {callsign}, course {course}° true',
  'airfield.ilsNoRunway': 'ILS: {freq} MHz, {callsign}, course {course}° true',
}
