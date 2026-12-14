import type { Airfield } from '../airfields'

// Batumi as `veaf-build airfield-diagrams` writes it, with a runway laid on its ILS
export const BATUMI: Airfield = {
  id: 22,
  name: 'Batumi',
  lat: 41.6096,
  lon: 41.60024,
  elevation: 10,
  runways: [
    {
      ends: [
        { number: '13', lat: 41.6187, lon: 41.5852 },
        { number: '31', lat: 41.6027, lon: 41.6077 },
      ],
      length: 2400,
      width: 60,
    },
  ],
  parking: [[41.60705, 41.60932, 104]],
  freqs: { uhf: 260, vhf: 131, fm: 40.4 },
  tacan: '16X',
  ils: [{ freq: 110.3, callsign: 'ILU', course: 131.4, runway: '13', threshold: [41.6187, 41.5852] }],
}
