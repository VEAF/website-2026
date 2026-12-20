// The words of a SITAC recording's list entry, shared by the SITAC and « Par mission » tabs of the Replays page

/** How the recording was made. */
export const SITAC_ORIGINS: Record<string, string> = {
  buffer: 'Mémoire',
  recorder: 'Magnétoscope',
  schedule: 'Programmation',
  import: 'Importé',
}

/** Whether its radio is there (`radio_status`; none when null). */
export const SITAC_RADIO: Record<string, string> = {
  saved: 'Avec la radio',
  pending: 'Radio en cours de copie',
  none: 'Sans radio',
  failed: 'Radio non copiée',
}
