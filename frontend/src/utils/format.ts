/**
 * Format a raw mission name by replacing underscores with spaces.
 */
export function formatMissionName(name: string): string {
  return name.replace(/_/g, ' ')
}

/** Parse a comma-separated list of Discord role names (trimmed, no empty or duplicate name). */
export function parseRoleList(text: string): string[] {
  const names = text.split(',').map((n) => n.trim()).filter((n) => n !== '')
  return [...new Set(names)]
}

/**
 * Format a mission name for display, stripping the trailing "ICAO XXXX" suffix.
 * The full name (with ICAO) should be kept in tooltips.
 */
export function shortMissionName(name: string): string {
  return formatMissionName(name).replace(/\s+ICAO\s+\S+$/i, '')
}

/** A day as « 07/12/2026 », or « - » without one. */
export function formatDay(date: string | null): string {
  return date ? new Date(date).toLocaleDateString('fr-FR') : '-'
}

/** A day and its time as « 07/12/2026 19:05 », or « - » without one. */
export function formatDayTime(date: string | null): string {
  if (!date) return '-'
  return new Date(date).toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** The size of stored files, in the unit that suits it: « 850 o », « 1.5 Mo ». */
export function formatStorageSize(bytes: number): string {
  if (bytes === 0) return '0 o'
  const units = ['o', 'Ko', 'Mo', 'Go']
  const i = Math.floor(Math.log(bytes) / Math.log(1024))
  return (bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1) + ' ' + units[i]
}

/** A name as the code of an address: « Équipe n° 1 » gives « equipe-n-1 ». */
export function slugify(text: string, separator = '-'): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join(separator)
}
