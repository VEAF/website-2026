// A fake backend for the campaign map's bench (bench/README.md): serves a production build and a live feed of a real
// evening's size, with no DCS server, no bot and no request to anyone. Each read of the live table is one more second
// of flight, so two runs see the same pictures in the same order.
//   node bench/server.mjs [build folder] [port]
import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(process.argv[2] ?? join(here, '..', 'dist'))
const port = Number(process.argv[3] ?? 8123)

// --- the scenarios

let seed = 1
/** A repeatable random number, 0 to 1. */
function random() {
  seed = (seed * 16807) % 2147483647
  return seed / 2147483647
}
const pick = (list) => list[Math.floor(random() * list.length)]
const round = (v, n = 5) => Number(v.toFixed(n))

const GROUND = [
  ['sam', 'SA-11 Buk LN 9A310M1', 35000],
  ['sam', 'Kub 2P25 ln', 24000],
  ['aaa', 'ZSU-23-4 Shilka', 2500],
  ['heavy_armor', 'T-72B'],
  ['heavy_armor', 'T-80UD'],
  ['light_vehicle', 'Ural-375'],
  ['light_vehicle', 'BTR-80'],
  ['infantry', 'Soldier AK'],
  ['other', 'Ural-4320-31'],
]

function groundUnits(places, count) {
  const units = []
  for (let i = 0; i < count; i++) {
    const place = places[i % places.length]
    const [role, type, threat] = pick(GROUND)
    const moving = i % 25 === 0 // one in twenty-five drives
    units.push({
      side: place.owner === 'blue' ? 'blue' : 'red',
      kind: 'ground',
      role,
      type,
      group: `${place.name} groupe ${Math.floor(i / places.length / 4)}`,
      name: `${place.name} ${i}`,
      lat: round(place.lat + (random() - 0.5) * 0.12),
      lon: round(place.lon + (random() - 0.5) * 0.14),
      mgrs: `37S BV ${10000 + i} ${20000 + i}`,
      zone: place.name,
      detected: i % 3 !== 0,
      heading: Math.floor(random() * 360),
      speed: moving ? 8 : 0,
      elevation: Math.floor(random() * 900),
      ...(threat ? { threat } : {}),
    })
  }
  return units
}

function flyers(center, count, make) {
  return Array.from({ length: count }, (_, i) => ({
    ...make(i),
    from: [center[0] + (random() - 0.5) * 2, center[1] + (random() - 0.5) * 3],
    heading: Math.floor(random() * 360),
    speed: 120 + Math.floor(random() * 150),
    altitude: 500 + Math.floor(random() * 9000),
  }))
}

/** Where a flyer is after `t` seconds: a straight line, back and forth over ten minutes. */
function flown(f, t) {
  const leg = 600
  const phase = t % (2 * leg)
  const along = (phase < leg ? phase : 2 * leg - phase) * f.speed
  const rad = (f.heading * Math.PI) / 180
  return {
    latitude: round(f.from[0] + (Math.cos(rad) * along) / 111320),
    longitude: round(f.from[1] + (Math.sin(rad) * along) / (111320 * Math.cos((f.from[0] * Math.PI) / 180))),
    heading: phase < leg ? f.heading : (f.heading + 180) % 360,
    speed: f.speed,
    altitude: f.altitude,
  }
}

const full = JSON.parse(readFileSync(join(here, '../src/utils/fixtures/northern-syria-full.json'), 'utf8'))
const started = 1790000000
const now = () => Date.now() / 1000

function campaign(size) {
  seed = 7
  const zones = full.sitac.zones
  const center = [35.9, 37.2]
  const units = groundUnits(zones, size.ground)
  const flights = { players: flyers(center, size.players, (i) => ({ i })), aircraft: flyers(center, size.aircraft, (i) => ({ i })), weapons: flyers(center, size.weapons, (i) => ({ i })) }
  const wreck = (u, i) => ({ ...u, lat: round(u.lat + 0.01), at: 3000 + i, time: now() - 600 - i * 60, by: i % 2 ? 'ai' : 'Pilote 1' })
  const campaignOnly = {
    ...full.sitac,
    started,
    units,
    losses: units.slice(0, size.losses).map(wreck),
    impacts: units.slice(0, size.impacts).map((u, i) => ({
      type: 'AGM_88', name: 'AGM-88C HARM', category: i % 2 ? 'missile' : 'bomb', side: 'blue', shooter: 'Pilote 1', lat: round(u.lat - 0.01), lon: u.lon, at: 3000 + i, time: now() - 300 - i * 60,
    })),
    missions: full.sitac.missions,
  }
  return { zones, units, flights, sitac: campaignOnly }
}

const SCENARIOS = {
  // an evening of campaign, the game master's view
  campaign: campaign({ ground: 450, players: 16, aircraft: 24, weapons: 6, losses: 60, impacts: 40 }),
  // an Open Training with about a thousand ground units, on a server's live map
  'server:bench': campaign({ ground: 1000, players: 20, aircraft: 12, weapons: 0, losses: 0, impacts: 0 }),
  // the same with the most weapons in flight a mission sends (VMCT `veafLive.SHOTS.max_in_flight`)
  'server:weapons': campaign({ ground: 1000, players: 20, aircraft: 12, weapons: 100, losses: 0, impacts: 0 }),
}
const ticks = {}

// --- the recordings of the SITAC's player: 20 minutes of flight, read every `every` seconds

const RECORDINGS = {
  // an evening on the Open Training: recorded every second, then every two, as before December 2026
  1: { every: 1, scenario: SCENARIOS['server:bench'] },
  2: { every: 2, scenario: SCENARIOS['server:bench'] },
  // the most to move: a hundred aircraft
  3: { every: 1, scenario: campaign({ ground: 1000, players: 40, aircraft: 60, weapons: 20, losses: 0, impacts: 0 }) },
}
const T0 = 1790000000
const FLIGHT_S = 1200
const iso = (t) => new Date(t * 1000).toISOString()

function recordingInfo(id) {
  const span = { since: iso(T0), until: iso(T0 + FLIGHT_S) }
  return {
    kind: 'recording', id, server_name: 'Bench', key: 'server:bench', mission: 'Bench', theatre: 'Syria', status: 'saved', origin: 'recorder', by: 'Bench',
    ...span, segments: [span], views: ['blue', 'red', 'game_master'], radio: 'none', radio_note: null, can_save: false, marks: [], window_s: 600,
  }
}

/** A window as the backend serves it: whole tables every ten seconds, the players, aircraft and weapons else. */
function recordingWindow({ every, scenario }, since, until) {
  const tables = (t, full) => {
    const { players, players_age_seconds, aircraft, weapons, ...rest } = liveTables(scenario, 'server:', t - T0)
    return { players, players_age_seconds, aircraft, weapons, ...(full ? rest : {}) }
  }
  const lines = []
  for (let t = T0 + Math.floor((since - T0) / every) * every + every; t <= until; t += every) {
    const full = (t - T0) % 10 === 0
    lines.push({ t, type: 'frame', view: 'game_master', full, data: tables(t, full) })
  }
  return { since, until, objects: { zones: [], notes: [], cards: [] }, frame: tables(since, true), frame_t: since, mission: { name: 'Bench', theatre: 'Syria' }, lines }
}

function campaignData(key, view) {
  const scenario = SCENARIOS[key]
  const live = key.startsWith('server:')
  return {
    ...full,
    key,
    view,
    realtime: true,
    action_role: view === 'full' ? 'game_master' : view === 'advanced' ? 'pilot' : null,
    radio: false,
    updated_at: new Date().toISOString(),
    age_seconds: 20,
    stale: false,
    server_name: 'Bench',
    server_status: 'Running',
    sitac: live ? { theatre: 'Syria', live_only: true, player_side: 'blue' } : scenario.sitac,
  }
}

function liveData(key, view) {
  // frozen: the same picture again (`/bench/freeze`), to measure an update that changes nothing
  const t = frozen ? (ticks[key] ?? 1) : (ticks[key] = (ticks[key] ?? 0) + 1)
  const tables = liveTables(SCENARIOS[key], key, t)
  if (view === 'advanced') tables.units = asDetected(tables.units, t)
  return { key, side: 'blue', ...tables }
}

/** The units of a side's view: the enemy's it detected, each seen for five minutes then lost for ten, not all at once. */
function asDetected(units, t) {
  const second = Math.floor(t / 5) * 5
  return units.flatMap((u, i) => {
    if (u.side === 'blue') return [u]
    if (!u.detected) return []
    const age = Math.max(0, ((second + i * 37) % 900) - 300)
    return [{ ...u, contact: { age, left: 600 - age } }]
  })
}

function liveTables({ units, flights }, key, t) {
  const pass = Math.floor(t / 5) // the mission sends the ground units every five seconds
  return {
    lease_seconds_left: 60,
    started,
    received: true,
    players: flights.players.map((f) => ({
      coalition: f.i % 5 === 4 ? 'red' : 'blue',
      unitType: f.i % 4 === 3 ? 'UH-1H' : 'F-16C_50',
      playerName: `Pilote ${f.i}`,
      name: `Enfield ${f.i}`,
      spawnedAt: 100 + f.i,
      fuel: round(0.9 - ((t * 0.0003 + f.i * 0.01) % 0.8), 3),
      weapons: [{ name: 'AIM-120C', count: 4, kind: 'missile' }],
      iff: { mode3: `42${10 + f.i}`, mode4: true },
      ...flown(f, t),
    })),
    players_age_seconds: 0.4,
    aircraft: flights.aircraft.map((f) => {
      const { latitude, longitude, ...rest } = flown(f, t)
      return { kind: 'aircraft', side: 'red', role: 'fighter', type: 'MiG-29S', group: `CAP ${f.i}`, name: `CAP ${f.i}-1`, lat: latitude, lon: longitude, detected: f.i % 3 !== 0, ...rest }
    }),
    weapons: flights.weapons.map((f) => ({ id: f.i + 1, type: 'AGM_88', name: 'AGM-88C HARM', category: 'missile', side: f.i % 7 === 6 ? 'red' : 'blue', shooter: 'Pilote 1', ...flown(f, t) })),
    ...(key.startsWith('server:') && { bullseye: { blue: { latitude: 35.9, longitude: 37 }, red: { latitude: 35.4, longitude: 37.9 } } }),
    units: units.map((u) => (u.speed ? { ...u, lat: round(u.lat + 0.00035 * (pass % 200)) } : u)),
    units_age_seconds: 1,
    units_pass: pass,
    airfields: [{ id: 16, name: 'Incirlik', side: 'blue' }],
    refresh: { seq: 1, age_seconds: null, captures: [] },
  }
}
let frozen = false

// --- the API the page calls

function api(method, url) {
  const path = decodeURIComponent(url.pathname.slice(4))
  const role = new URL(url).searchParams.get('view')
  const campaignPath = path.match(/^\/dcsbot\/campaigns\/([^/]+)(\/.*)?$/)
  if (campaignPath) {
    const [, key, rest] = campaignPath
    if (!SCENARIOS[key]) return [404, { detail: { reason: 'unknown_campaign' } }]
    if (!rest) return [200, campaignData(key, role ?? 'full')]
    if (rest === '/live/lease') return [200, {}]
    if (rest === '/live') return [200, liveData(key, role)]
    if (rest === '/point') return [200, { elevation: 120, mgrs: '37S BV 12345 12345', latitude: Number(url.searchParams.get('lat')), longitude: Number(url.searchParams.get('lon')) }]
  }
  const recording = path.match(/^\/sitac-replay\/recordings\/(\d+)(\/window)?$/)
  if (recording && RECORDINGS[recording[1]]) {
    if (!recording[2]) return [200, recordingInfo(Number(recording[1]))]
    return [200, recordingWindow(RECORDINGS[recording[1]], Number(url.searchParams.get('since')), Number(url.searchParams.get('until')))]
  }
  if (path === '/users/me')
    return [200, { id: 1, nickname: 'Bench', email: '', status: 2, roles: ['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'], modules: [], sim_dcs: true, sim_bms: false, discord_linked: false, need_presentation: false, cadet_flights: 0 }]
  if (path === '/campaign-control/zones')
    return [200, { zones: [{ id: 1, name: 'CAP Nord', shape: 'circle', geometry: { center: [36.5, 37.4], radius_m: 30000 }, created_by_nickname: 'Bench' }, { id: 2, name: 'Couloir', shape: 'polygon', geometry: { points: [[35.5, 36.5], [35.9, 37.4], [35.4, 37.5]] }, created_by_nickname: 'Bench' }] }]
  if (path === '/campaign-control/map-notes')
    return [200, { notes: [{ id: 1, side: 'blue', kind: 'attack', lat: 36.2, lon: 37.6, text: 'Frapper ici', author_nickname: 'Bench', updated_at: '2026-12-17T10:00:00Z' }], drawn: null }]
  if (path === '/campaign-control/cards')
    return [200, { cards: Array.from({ length: 8 }, (_, i) => ({ player_name: `Pilote ${i}`, spawned_at: 100 + i, callsign: `Uzi ${i + 1}-1`, superseded: false, show_circle: i % 2 === 0, report_distance: 20, coord_format: 'mgrs' })) }]
  if (path === '/campaign-control/flights') return [200, { items: [] }]
  if (path.startsWith('/menu') || path === '/servers') return [200, []]
  return [200, { items: [], total: 0 }]
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
// one plain tile for every map tile: the bench measures the drawing, not the tiles
const TILE = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#8fa08a"/><path d="M0 0h256v256" fill="none" stroke="#7b8c76"/></svg>`

createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`)
  const headers = {
    'Cache-Control': 'no-store',
    // the sampling profiler and the exact heap size of the page
    'Document-Policy': 'js-profiling',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
  }
  if (url.pathname === '/bench/freeze') {
    frozen = url.searchParams.get('on') === '1'
    // `&at=57`: on that second, to show two builds the same picture
    const at = Number(url.searchParams.get('at'))
    if (at) for (const key of Object.keys(SCENARIOS)) ticks[key] = at
    res.writeHead(204, headers).end()
  } else if (url.pathname === '/bench/reset') {
    for (const key of Object.keys(ticks)) delete ticks[key]
    res.writeHead(204, headers).end()
  } else if (url.pathname === '/bench/probe.js') {
    res.writeHead(200, { ...headers, 'Content-Type': TYPES['.js'] }).end(readFileSync(join(here, 'probe.js')))
  } else if (url.pathname.startsWith('/api/')) {
    // the view asked for by the page's own address (`?view=advanced`)
    const view = new URL(req.headers.referer ?? url).searchParams.get('view')
    if (view) url.searchParams.set('view', view)
    const [status, body] = api(req.method, url)
    res.writeHead(status, { ...headers, 'Content-Type': TYPES['.json'] }).end(JSON.stringify(body))
  } else if (url.pathname.startsWith('/tiles/')) {
    res.writeHead(200, { ...headers, 'Content-Type': TYPES['.svg'] }).end(TILE)
  } else {
    const file = normalize(join(root, url.pathname))
    const found = file.startsWith(root) && existsSync(file) && statSync(file).isFile()
    const served = found ? file : join(root, 'index.html')
    res.writeHead(200, { ...headers, 'Content-Type': TYPES[extname(served)] ?? 'application/octet-stream' }).end(readFileSync(served))
  }
}).listen(port, '127.0.0.1', () => console.log(`bench: ${root} on http://localhost:${port}/campaign/campaign/fullscreen`))
