// The live radio's channel list and the campaign map's radio shortcuts: pure functions, no engine, no network.
// The channels come from the mission's VEAF radio plan (`GET /api/radio/presets`), the airfields from DCS's ATC
// frequencies (`GET /api/radio/airbases`), the pilots from the SRS gateway (`pilots` message).
import type { Modulation, RadioAirbase, RadioChannel, RadioPilot } from '@/types/radio'

// The headings of the list, in this order; a kind the page does not know goes under "Autres"
export const CHANNEL_KINDS: { kind: string; label: string }[] = [
  { kind: 'airfield', label: 'Aérodromes' },
  { kind: 'support', label: 'Soutien' },
  { kind: 'carrier', label: 'Porte-avions' },
  { kind: 'jtac', label: 'JTAC' },
  { kind: 'flight', label: 'Patrouilles' },
  { kind: 'beacon', label: 'Balises' },
  { kind: 'other', label: 'Autres' },
]

const SIDE_OF_COALITION: Record<number, string> = { 1: 'red', 2: 'blue' }

/**
 * The channels of the coalition chosen on the page: blue sees `blue` and `all`, red `red` and `all`, a spectator
 * (0) every one. A comfort of reading, no secret: SRS lets any client hear every frequency.
 */
export function channelsFor(channels: RadioChannel[], coalition: number): RadioChannel[] {
  const side = SIDE_OF_COALITION[coalition]
  return side ? channels.filter((c) => c.side === side || c.side === 'all') : channels
}

export interface ChannelGroup {
  kind: string
  label: string
  channels: RadioChannel[]
}

/** The channels by heading, in the order of `CHANNEL_KINDS`, each heading in the mission's order; empty ones left out. */
export function groupChannels(channels: RadioChannel[]): ChannelGroup[] {
  const known = new Set(CHANNEL_KINDS.map((k) => k.kind))
  return CHANNEL_KINDS.map(({ kind, label }) => ({
    kind,
    label,
    channels: channels.filter((c) => (known.has(c.kind) ? c.kind : 'other') === kind),
  })).filter((g) => g.channels.length)
}

// Two frequencies within 500 Hz are the same one, as SRS hears them
const SAME_MHZ = 0.0005

/** The channel a radio is tuned to (same frequency and modulation), the first in the list; null for a manual one. */
export function channelAt(
  channels: RadioChannel[],
  freq: number | null,
  modulation: Modulation,
): RadioChannel | null {
  if (freq === null || !Number.isFinite(freq)) return null
  return channels.find((c) => c.modulation === modulation && Math.abs(c.freq_mhz - freq) <= SAME_MHZ) ?? null
}

/** A name compared loosely: no case, no accent, letters and digits only ("Abu al-Duhur" = "ABU AL DUHUR"). */
export function looseName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

/**
 * The airfield of the mission named like a campaign zone. The campaign names its airfield zones after DCS's
 * airbases (Incirlik, Abu al-Duhur...), so the names match once compared loosely; failing that, the one airbase
 * whose name starts with the zone's ("Senaki" for "Senaki-Kolkhi"). Null when none, or more than one, matches.
 */
export function airbaseNamed(airbases: RadioAirbase[], zone: string): RadioAirbase | null {
  const wanted = looseName(zone)
  if (!wanted) return null
  const exact = airbases.filter((a) => looseName(a.name) === wanted)
  if (exact.length === 1) return exact[0]
  if (exact.length > 1) return null
  const starting = airbases.filter((a) => looseName(a.name).startsWith(wanted))
  return starting.length === 1 ? starting[0] : null
}

const COALITION_OF_SIDE: Record<string, number> = { red: 1, blue: 2 }

/**
 * The SRS pilot flying a campaign map's aircraft. SRS names a pilot in DCS after the player, and neither the
 * gateway's list nor the map carries the unit's id: the player's name is what links them. Two pilots with that
 * name: the one of the aircraft's side, else none.
 */
export function pilotNamed(pilots: RadioPilot[], player: string, side?: string | null): RadioPilot | null {
  const wanted = looseName(player)
  if (!wanted) return null
  const named = pilots.filter((p) => looseName(p.name) === wanted)
  if (named.length <= 1) return named[0] ?? null
  const coalition = side ? COALITION_OF_SIDE[side] : undefined
  const same = named.filter((p) => p.coalition === coalition)
  return same.length === 1 ? same[0] : null
}

// UHF in AM: the military air band, the one a flight talks on inside the patrol
const UHF_MIN_MHZ = 225
const UHF_MAX_MHZ = 400

/**
 * The flight channel of an aircraft: a `flight` channel of its side (`blue`/`red`, or `all`), whose name opens the
 * unit's name, as DCS names units after their group ("Archer" for "Archer 1-1" or "Archer-1"), on the patrol's UHF;
 * the longest name wins ("Archer 2" before "Archer"). Without a side, every side's. Null when the mission publishes
 * no such channel.
 */
export function flightChannel(
  channels: RadioChannel[],
  unitName: string | null | undefined,
  side?: string | null,
): RadioChannel | null {
  const unit = (unitName ?? '').trim().toLowerCase()
  if (!unit) return null
  const coalition = side ? COALITION_OF_SIDE[side] : undefined
  const opens = (name: string) => {
    const n = name.trim().toLowerCase()
    return n.length > 0 && unit.startsWith(n) && (unit.length === n.length || /[^a-z0-9]/.test(unit[n.length]))
  }
  const found = (coalition ? channelsFor(channels, coalition) : channels)
    .filter((c) => c.kind === 'flight' && c.modulation === 'AM' && c.freq_mhz >= UHF_MIN_MHZ && c.freq_mhz <= UHF_MAX_MHZ)
    .filter((c) => opens(c.name))
    .sort((a, b) => b.name.length - a.name.length)
  return found[0] ?? null
}
