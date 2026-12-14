// A small airspace file in the shape VMCT's `veaf-build airspaces` writes (FEAT-SITAC-AIRSPACES): Kutaisi's CTR inside
// a TMA, and a restricted area beside them.
import type { AirspaceFile } from '../airspaces'

export const AIRSPACES: AirspaceFile = {
  theatre: 'Caucasus',
  sources: {
    openaip: {
      name: 'openAIP',
      licence: 'CC BY-NC 4.0',
      attribution: 'Espaces aériens : openAIP (CC BY-NC 4.0)',
      date: '2026-12-14',
    },
    unused: { name: 'Nobody', attribution: 'Not shown' },
  },
  airspaces: [
    {
      name: 'KUTAISI TMA',
      type: 'TMA',
      class: 'C',
      floor: { value: 1500, unit: 'ft', ref: 'GND' },
      ceiling: { value: 195, unit: 'FL', ref: 'STD' },
      frequencies: [],
      country: 'GE',
      source: 'openaip',
      polygon: [
        [42.0, 42.3],
        [42.0, 43.0],
        [42.5, 43.0],
        [42.5, 42.3],
      ],
    },
    {
      name: 'KUTAISI CTR',
      type: 'CTR',
      class: 'D',
      floor: { value: 0, unit: 'ft', ref: 'GND' },
      ceiling: { value: 5000, unit: 'ft', ref: 'MSL' },
      frequencies: [{ mhz: '118.100', name: 'KUTAISI TOWER' }],
      country: 'GE',
      source: 'openaip',
      polygon: [
        [42.15, 42.4],
        [42.15, 42.6],
        [42.3, 42.6],
        [42.3, 42.4],
      ],
    },
    {
      name: 'UG R-1',
      type: 'R',
      class: null,
      floor: { value: 0, unit: 'ft', ref: 'GND' },
      ceiling: { value: 0, unit: 'ft', ref: 'UNL' },
      frequencies: [],
      country: 'GE',
      source: 'openaip',
      polygon: [
        [41.0, 41.0],
        [41.0, 41.2],
        [41.2, 41.2],
      ],
      remarks: 'Active by NOTAM',
    },
  ],
}
