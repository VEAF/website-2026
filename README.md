# VEAF Website 2026

Community web application for the VEAF (Virtual European Air Force) for DCS World.

**Stack**: FastAPI (Python 3.12) + Vue.js 3 (TypeScript, Tailwind CSS) + PostgreSQL 16

---

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/) and [Docker Compose](https://docs.docker.com/compose/install/)

---

## Production

```bash
# Copy and configure environment variables
cp backend/.env.dist backend/.env
# Edit backend/.env with your values (JWT_SECRET, DB, etc.)

# Start the application
./scripts/start.sh

# The application is available at http://veaf.localhost
```

```bash
./scripts/stop.sh      # Stop
./scripts/upgrade.sh   # Update + migrations
```

---

## Development

```bash
# Start all services (backend hot-reload, frontend Vite, PostgreSQL)
docker compose up
```

Application at `http://veaf.localhost` (Swagger: `http://veaf.localhost/api/docs`). Nginx reverse proxy routes `/api/*` to the backend and `/` to the frontend.

### Fixtures

```bash
./scripts/dev/fixtures.sh            # Reset DB + load fixtures
```

Compte admin par défaut : `mitch@localhost.dev` / `test1234`

### Python dependency management (uv)

The `scripts/uv.sh` script runs `uv` in the backend container (`exec` if the container is running, `run --rm` otherwise).

```bash
./scripts/uv.sh sync              # Install/sync dependencies
./scripts/uv.sh add httpx         # Add a dependency
./scripts/uv.sh add --group dev ruff  # Add a dev dependency
./scripts/uv.sh lock              # Regenerate the lockfile
```

### Migrations (Alembic)

The `scripts/alembic.sh` script runs Alembic in the backend container (`exec` if the container is running, `run --rm` otherwise).

```bash
./scripts/alembic.sh upgrade head
./scripts/alembic.sh revision --autogenerate -m "description"
./scripts/alembic.sh downgrade -1
```

### Tests

```bash
./scripts/uv.sh run pytest tests/ -v
docker compose exec frontend npm run test
```

### Linters

```bash
./scripts/uv.sh run ruff check .
docker compose exec frontend npm run lint
```

---

## Discord SSO

Users can log in with their Discord account via OAuth2.

### Setup

1. Create an application on the [Discord Developer Portal](https://discord.com/developers/applications)
2. Under **OAuth2 > General**:
   - Copy the **Client ID** and **Client Secret**
   - Add the **Redirect URI**: `https://your-domain/auth/discord/callback` (dev: `http://veaf.localhost/auth/discord/callback`)
3. Set the environment variables in `backend/.env`:

```env
DISCORD_CLIENT_ID=123456789012345678
DISCORD_CLIENT_SECRET=your-client-secret
DISCORD_REDIRECT_URI=http://veaf.localhost/auth/discord/callback
```

The required scopes (`identify` and `email`) are requested automatically by the application.

### How it works

- **Login with Discord** (login page): the account is found by its linked Discord id, then by email.
  If a Discord user has the same email as an existing account, the accounts are automatically linked.
  If no matching account exists, a new account is created using the Discord username, and the site tells the user to log in with their password and link Discord from their profile if they already had an account.
- Users created via Discord have no local password; they must log in through Discord.
- **Link my Discord** (profile page, logged-in user without a linked Discord): attaches the Discord account to the current account, whatever its email.
  Use it when the Discord email differs from the site email: the login flow would otherwise create a second, empty account.
  The link is refused if this Discord is already on another account; an admin then merges the accounts by hand.
  A Discord account is never moved from one account to another automatically.
- The OAuth `state` is random and single-use; the intent (login or link) and the user who started a link stay in the server cache, and a link is only completed by that same logged-in user.
- A linked Discord id also lets the hourly player-link task find the user's DCS player (UCID) through DCSServerBot.

---

## Discord Bot (Voice Channels)

Display active users in Discord voice channels on the website.

### Setup

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and select your application (or create one)
2. Under **Bot**:
   - Click **Reset Token** to generate a bot token, and copy it
   - Enable **Privileged Gateway Intents**: **Server Members Intent** and **Presence Intent**
3. Under **OAuth2 > URL Generator**:
   - Select the **bot** scope
   - No special permissions are needed (the bot only reads voice states)
   - Open the generated URL to invite the bot to your Discord server
4. Copy the **Guild ID** (server ID) of your Discord server: right-click the server name in Discord > **Copy Server ID** (requires Developer Mode enabled in Discord settings)
5. Set the environment variables in `backend/.env`:

```env
DISCORD_BOT_TOKEN=your-bot-token
DISCORD_GUILD_ID=123456789012345678
```

### How it works

- The backend runs a Discord Gateway bot that receives voice state updates in real-time via WebSocket
- Voice channel presence is cached in memory and exposed via `GET /api/discord-voice/status`
- The `/discord` page displays active voice channels with connected users
- A badge in the navigation menu shows the number of users currently in voice channels
- If `DISCORD_BOT_TOKEN` or `DISCORD_GUILD_ID` are not set, the feature is disabled

---

## Campaign map (SITAC)

The `/campaign` page draws the dynamic campaign map from the DCSServerBot `campaign` plugin (`/serverapi/campaign/list` and `/serverapi/campaign/sitac`, same `API_DCSSERVERBOT_URL` and `API_DCSSERVERBOT_KEY` as the other bot calls).

- The bot serves three views of the same data: `public` (the map, the players' resources only), `advanced` (also the units and the players' supply) and `full` (both sides). The players' side is the block's `player_side` (`blue` or `red`), blue when absent or unknown.
- **Who sees and does what** follows the campaign's DCS server, as in game (VMCT FEAT-CAMPAIGN-SITAC-ACCESS): a campaign is **private** when its DCS server has a password (the bot's campaign list says `private`; a bot that does not say, or cannot answer, counts as private). A **base pilot** is a cadet or a member on a private campaign, and any logged-in account on a public one. The **backend** picks the view (`app/services/campaign_view.py`): `ROLE_CAMPAIGN_GAMEMASTER` -> `full`; `ROLE_CAMPAIGN_CONTROLLER` (« Contrôleur » : GCI and air traffic control) or a base pilot -> `advanced`, with real time; anyone else, anonymous visitors included -> `public`. `ROLE_CAMPAIGN_ADVANCED` is **obsolete** and gives nothing: the Discord roles do, through the bot (below). The sitac answer says `private`, `action_role` (`game_master`, `controller`, `pilot` or none), `join` (the top bar's one line: `join` on a private campaign for anyone who is neither cadet nor member, anonymous or logged in, linking to `/discord` to join the VEAF; `register` on a public campaign for an anonymous visitor only, linking to the sign-up page; none for a logged-in account on a public campaign) and `radio` (the live radio of the campaign's server, see the radio section). The page never sends a `view` and the backend would ignore it. The backend also trims the block to the view (no `units` and no `supply` in the public view, only the players' entry of `sides` and `supply` below game master, no zone `wake_reason` below game master), whatever the bot answered.
- **Actions in the mission** (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER, `POST /api/dcsbot/campaigns/<key>/action`): a base pilot, a controller or a game master acts in the running mission from the map. A right click (a long press on a touch screen) opens the commands at that point (`components/campaign/ActionMenu.vue`, `utils/campaignActions.ts`): smoke and signal flares by colour for every acting role, plus illumination, shelling (confirmed first) and the game master's tasks (`_task <kind>` on the nearest zone, or a free task with its order); a field takes any other VEAF marker command. The « Campagne » panel (`panels/CampaignShopPanel.vue`) offers the players' campaign menu from the block's `shop`: the shop with its prices and the side's credits, the zone upgrades and blue's assault orders, each confirmed with its price. The backend gives the bot the role it acts for (`action_role`: `game_master`, `controller`, `pilot`; anyone else gets `403 campaign_role_needed`) and, for a pilot or a controller who logs in with Discord, their Discord id: the bot gives them the level of the in-game table (`veaf-pilots.txt`, plugin `veafpilots`, exceptions included; a base pilot without Discord acts at level 0: the shop and the open commands such as smoke). It hands the whitelisted body to the bot's `/serverapi/campaign/action`, which bounds the rate and waits for the mission's answer. The mission checks each command's level as in game and tells the side; the page shows its answer as a notice and refreshes. The bot's refusals keep their status and `reason` (`403`, `404`, `409`, `422`, `429 rate_limited`, `504 no_answer`). `shop` is dropped from the public view.
- **Terrain elevation and DCS's point** (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION, `GET /api/dcsbot/campaigns/<key>/point?lat=&lon=`): the block gives the terrain `elevation` (metres, rounded as DCS's F10 map) of each zone, ground unit, loss and ejected pilot; the map's panel shows it in feet and metres (`formatHeight`), and an aircraft's `altitude` the same way. For an advanced pilot, a controller or a game master (`action_role`, else `403 campaign_role_needed`), a click on an empty point and a new markpoint ask the bot's `/serverapi/campaign/point`, which reads DCS's terrain in the server's hook environment and answers DCS's lat/lon, MGRS and elevation; the panel and the markpoint keep that answer (`source: 'dcs'`). The bot's refusals keep their status (`409` server stopped or other map, `422` outside the theatre, `429`, `502`, `504`); without an answer the page keeps the site's coordinates and says « altitude indisponible » (`source: 'site'`). A visitor asks nothing.
- **Profiles** (`utils/campaign.ts`, `composables/useCampaignProfile.ts`, `components/campaign/CampaignProfileMenu.vue`): a profile is a preset of capabilities (Public, Pilote, Maître de jeu). A user picks a profile up to their real level (visitor: no selector; advanced pilot: Public and Pilote avancé; game master: the three). The backend does not change and stays the only barrier: it sends the view of the real role, and the profile only **filters on the client** what was received, with the backend's rules (`restrict_sitac` and the bot's advanced view), to preview a lower level (a game master on Public sees what a visitor sees). **Every page load opens on Public** (arrival, reload, new tab, either size), whatever the real level: the profile and the unticked capabilities live in the page's memory for the visit, so the 30 s refresh keeps them, and nothing about them is stored. The **Personnalisation** menu lists the capabilities of the profile, all ticked when a profile is chosen and each one tickable: Pilote avancé = units of the players' side, detected enemy units, supply of the players' side; Maître de jeu adds undetected enemy units, enemy supply network (routes, deliveries, factories) and enemy resources (stock and production, header and panel); Public has none. Both sizes of the workspace have the same selector and menu. The level label still says the real level the server gave; a profile below it is flagged "Aperçu : profil ..." (not shown when the profile is the real level).
- **Remembered in the browser**: one `localStorage` key, `campaign-map-prefs` (JSON, `utils/campaignPrefs.ts`), for every campaign and both sizes of the workspace: the active base map, the data layers switched off, the opacity of each layer (`opacity`, by layer key), and the settings of the tools (coordinate format, cruise speed of the ruler, distance unit, language). It survives the 30 s refresh and a reload, and is never sent to the account. The profile and the Personnalisation boxes are not part of it. Unreadable JSON, an unknown layer or a base map that does not exist here (the Olympus tiles of another theatre) fall back on the default (Satellite, every layer on) without an error; with `localStorage` unavailable (private mode) nothing breaks and the choices last for the page only.
- The campaign route answers **401** to a bearer token that is expired or invalid (`get_user_if_token`), so the client refreshes it and retries; a request with no token stays anonymous (public view). Elsewhere `get_optional_user` still reads a bad token as anonymous. The workspace shows the level the server returned, the frozen/paused/stopped line and a failed refresh. The line says what is true: server stopped; server **paused** (bot status `Paused`, time stands still so nothing is saved: "the map resumes as soon as a player connects", with the last save date) when its save is old; "frozen data" only for a running server with an old save.
- Give the roles by hand (Administration > Utilisateurs) or from Discord: in Administration > Rôles Discord, one row per Discord role id and website role, so a Discord role can give several website roles (RADIO and the campaign map, say) and several Discord roles may give the same one; only the exact same pair is refused. The roles are then granted or removed at login and every hour from the member's roles on the VEAF Discord server (`DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`; the member needs a linked Discord account). A role listed in that table is managed by Discord, so a hand-given one disappears at the next sync when the member lacks the Discord role.
- A ground unit's icon is its **family**, the `role` the mission writes from the DCS attributes of its type (VMCT `veafCampaign.unitRole`): `sam` a missile launcher, `aaa` a twin gun, `heavy_armor` a tank (the three inline SVG pictograms: Font Awesome Free has none of them, and its `fa-rocket` read as a fish), `light_vehicle` a pickup (`fa-truck-pickup`), `infantry` a soldier (`fa-person-military-rifle`), `other` crosshairs; coloured by side, the family named in the tooltip and the click panel (FR/EN). A unit without `role` (a state file written before the mission was rebuilt) keeps the icon of its `kind`. `unitGlyph` in `utils/campaign.ts` decides.
- **Sleeping zones** (every profile): a zone whose `awake` is `false` keeps a paler fill and gets a dashed border and a small moon on its icon, so it shows without a click; a legend in the corner of the map says what they mean, and only appears when a zone sleeps. Hovering a sleeping zone says so. For the game master, hovering an awake zone also says why it is awake, from the zone's `wake_reason` written by VMCT (`always`: a front zone or the target of a sortie; `player`: an enemy player comes near; `ai`: an enemy aircraft or vehicle comes near; an unknown reason is shown as is). Below game master the backend drops `wake_reason`, and a game master previewing a lower profile does not see it either.
- Clicking a unit or a zone opens a panel with its name or type and its coordinates, copied in one click: in the format of the settings (degrees-minutes-seconds by default, `utils/coordinates.ts` and `utils/mapTools.ts`, no conversion library) and the `mgrs` string exactly as DCS wrote it.
- Supply (advanced pilot and above, from the bot's `supply` block): the **Ravitaillement** map layer draws each delivery along its `route` (`[lat, lon]` pairs; a single point for a staged convoy, a thin dotted line for a `timer`, which moves no vehicle), and the panel lists the routes with their delay (a `cut_off` route shows as cut off) and the deliveries with how they travel (`convoy`, `staged`, `helicopter`, `timer`), their phase, their `cost` in resource points and their `eta` (seconds; "about" for a road convoy, whose `eta` is a straight-line estimate). Neither the layer nor the panel exists without `supply` in the view.
- The campaign page is one **workspace** (`components/campaign/CampaignWorkspace.vue`) at two sizes: at the width of a site page (`/campaign/<key>`, with the site header and footer), or **widened** to the whole page under the site header (`/campaign/<key>/fullscreen`, route meta `wide`: no footer, no scroll). A button at the end of the top bar switches size **in the same tab** (the browser's back button undoes it); the `/fullscreen` path is the one of the old full-screen tab, so its links still work. Both routes render the same view, so switching keeps the data, the tool and the open panel, and the map measures itself again (`ResizeObserver`). The page calls the API with the key only, so the backend still picks the view. It is the old SITAC's tool box, rebuilt on the bot's block:
  - **Top bar**: back to the list of campaigns, campaign and theatre, the **level label** (an eye and the level; hovering or focusing it explains what the user's role lets them see, it is not a button: the role decides), credits and stock of each side (credits for the players' side only: VMCT gives the enemy AI no credits, it buys with its stock alone, so the enemy shows its stock), the map tools, the **Temps réel** switch (game master and controller, see below), the freshness of the data (age of the save, read again every 10 s, a dot green under 2 min, amber under 5 min, red beyond; a ring that empties until the next refresh, drawn by a CSS animation; a click refreshes now), the FR/EN language selector, the profile (a selector in the bar's style and a sliders icon opening the Personnalisation panel) and the size button. Below 1280 px the level label and the Temps réel switch show their icon only. Nothing in the bar changes every second: rewriting it each second kept a password manager watching the page's fields busy (1Password at ~100 % of a core in Firefox), and every form field of the workspace, the layer control's boxes included, carries `data-1p-ignore` and `autocomplete="off"` (a test reads the sources so a new field cannot forget them).
  - **Ruler** (`utils/mapTools.ts`, the old SITAC's formulas): each click on the map adds a point; every leg shows its length in NM and km, its true bearing and the flight time at the cruise speed of the settings (250 kt by default), then the total. Escape leaves the tool and keeps the measure until it is cleared.
  - **Markpoints**: one click drops a named markpoint; the **Repères** panel renames, centres and removes them. They are kept per campaign in the browser (`localStorage` key `campaign-map-markpoints`), never sent anywhere.
  - **Settings**: coordinate format (DMS, DDM, decimal degrees) for the cursor line, the click panel, the markpoints and the ejected pilots; the cruise speed of the ruler; the distance unit shown first.
  - **Side panels** on a rail, one open at a time over the map: **Objectifs** (zones by side, garrison bar, capture in progress), **Missions** (also drawn on the map, layer Missions), **Pilotes** (players in flight, success board, sortable ranking from `playerStats`, a pilot's sheet on a click; a ranked pilot in flight now has a small plane, matched by name with the players in flight, and a click on him also centres the map on his aircraft), **Éjectés** (where, and the credits lost at the ejection: a rescue does not give them back, the rescuer is paid instead), **Ravitaillement** (advanced pilot and above), **Repères** and **Tableaux** (zones, players and missions as sortable tables). A click on a row centres the map.
  - **Labels follow the zoom**: icons alone when zoomed out, names from zoom 8, details (aircraft of a player) from zoom 10.
  - A **convoy's truck** stands at the convoy's progress: where its lead vehicle is, projected on the route. The bot's `convoys` entries carry no group name, so the vehicles are matched by side and destination; two convoys of one side to the same zone cannot be told apart, and then the truck stands at two thirds of the route with a tooltip saying its place is estimated.
- Base maps (layer control): Satellite (Esri), Plan (OSM), Relief (OpenTopoMap) and, when the sitac `theatre` is known, **Olympus**, the DCS Olympus tiles of that theatre (`maps.dcsolympus.com/maps/alt-<theatre>`, table in `utils/campaign.ts`, checked by reading real tiles; the Caucasus set stops at zoom 13, so the map enlarges its tiles beyond). A theatre not in the table gets no Olympus entry. The site sets no Content-Security-Policy, so no domain list needs updating.
- **Tile cache**: the Plan, Relief and Olympus tiles go through the site's nginx (`/tiles/osm/…`, `/tiles/otm/…`, `/tiles/olympus/<set>/…`, `deploy/nginx-tiles.conf`), which keeps each tile it fetched, so a provider sees one request per tile instead of one per visitor. How long a tile stays follows each provider's terms (checked 2026-12-08): OpenStreetMap's tile policy asks a cache to honour its caching headers and to identify itself, so OSM tiles stay as long as OSM says (about a day, then revalidated with their ETag, stale served while updating) and the requests carry a VEAF User-Agent and the visitor's Referer; OpenTopoMap (CC BY-SA, no caching rule) and DCS Olympus (no published terms) are kept 30 days. **Esri's Satellite tiles stay direct**: Esri's terms grant no caching or proxying of its basemap tiles. The cache holds 2 GB at most and drops a tile nobody asked for in 30 days; a client is held to 20 tiles a second (bursts of 300), so nobody downloads tiles in bulk through the site. Running Vite alone, `vite.config.ts` sends `/tiles/…` straight to the providers.
- **Espaces aériens** (`utils/airspaces.ts`, `utils/airspacesLayer.ts`): the theatre's real airspaces (CTR, TMA, CTA, ATZ, R, D, P, TRA, TSA) in an overlay of their own, off by default, for every profile, visitor included; the choice is kept in `campaign-map-prefs` (`airspaces`). The data are static files, one per theatre, in `frontend/public/airspaces/` (`airspaces-<Theatre>.json`, written and frozen by VMCT's `veaf-build airspaces`, from openAIP and from AIPs redrawn by hand for Syria and Lebanon); a theatre without its file offers no layer. Controlled zones are outlined in their ICAO class colour (CTR solid, TMA and CTA dashed, ATZ dotted), R, D and P tinted; a click lists every zone stacked at the point, the smallest first, with its limits, frequencies and source. While the layer is on, the map's attribution carries each source's credit (« Espaces aériens : openAIP (CC BY-NC 4.0) », openAIP's licence asks for it) (VMCT FEAT-SITAC-AIRSPACES).
- **NATO names** (`utils/unitNames.ts`): an air defence unit is named by its NATO name (« SA-11 Gadfly ») or its system's usual name (« Hawk »), with its role, its radar's NATO name and its DCS type after it, smaller, on hover and in the click panel of a unit and of a loss, in the composition of a known zone, and in a weapon's shooter and target. The names are a static file, `frontend/public/units/nato-names.json`, written by VMCT's `veaf-build nato-names` from its sourced table (`veaf_libs/data/dcsUnits-nato-names.yaml`); a type it does not know keeps its DCS type (VMCT FEAT-SITAC-NATO-NAMES).
- **Layer opacity** (`utils/layerOpacity.ts`): each data layer of the layer control (not the base maps) ends with a slider from 10 % to 200 % (100 % by default), by steps of 5, with the mouse, a finger or the arrow keys. It applies as it moves: each shape keeps its own opacity times the slider, at most 1 (a route drawn at 0.6 stays lighter than a line at 0.9; at 200 % a fill drawn at 0.12 shows at 0.24 while a line already at 1 stays at 1), its fill, marker, label and hover tooltip too; popups stay opaque. It never goes under 10 %, so a layer never vanishes by mistake: its box does that. The value is kept, when the slider is let go, in `campaign-map-prefs` (`opacity`, by layer key: `zones`, `front`, `airfields`…), and every shape a layer receives takes it as it reaches the map: the refresh, the real time, the airfields redrawn at each zoom and a layer offered late keep it. The slider sits beside the layer's box, not in its label, so a click on it never switches the layer; held, it keeps the control open.
- The map icon of a server (servers list, server page) leads to `/campaign/<key>` when the bot lists exactly one campaign for that server (`server_name` = the bot's server name), else, when the server has none listed and a `sitac_url` (the old Foothold SITAC), to that url in a new tab (title "SITAC Foothold"), else to `/campaign`. One function decides for both pages: `serverMapLink` in `utils/campaign.ts`, rendered by `components/ui/ServerMapLink.vue`.
- The page's texts live in `composables/useCampaignMessages.ts`: a French table and an English one with the same keys. French by default; the workspace's selector switches it to English and the browser remembers it.
- The sitac block is cached 30 s per view, the campaign list 1 min. Bot errors keep their `reason` (`unknown_campaign`, `no_sitac_block`, `state_missing`, ...) and the page shows a message.
- **Real time** (game master, controller and base pilots, `composables/useCampaignRealtime.ts`, `utils/campaignLive.ts`): the **Temps réel** button of the top bar shows the players' aircraft every second and the ground units every 3 seconds (the mission's `realtime` settings), instead of the 60 s save. Switched on, the page opens a **lease** on the bot (`POST /api/dcsbot/campaigns/<key>/live/lease` -> the bot's `POST /serverapi/campaign/live/lease`, 60 s), renews it every 30 s and reads `GET /api/dcsbot/campaigns/<key>/live` (-> `GET /serverapi/campaign/live`) every second, never cached. The mission sends nothing while no lease runs: switching off, hiding the tab or leaving the page stops the renewal, and the feed stops by itself within a minute. The live players and units take the place of the saved ones before the profile filters the block; zones still come from the save, and the bot counts the captures the mission pushes (`refresh.seq`): when the count moves, the backend drops the cached sitac of that campaign and the page reads it again, so a capture shows at once. Both routes answer 403 (`realtime_forbidden`) to anyone but a game master or a controller (`live_view_for`); the backend asks the bot for `view=full` for a game master and `view=advanced` for a controller, never `full`: the bot then keeps the players' side and the enemy aircraft and units its radars detect, so an undetected enemy never reaches the controller's browser. A user with both roles gets `full`. The bot says which cut it served (`view`); for a controller, an answer that is not `advanced` (a bot without VEAF/DCSServerBot#20 ignores the parameter and serves `full`) is refused with 503 `bot_outdated`, so the site can be deployed before the bot. The sitac answer's `realtime` tells the page whether to show the switch; a stopped server (409 `server_not_running`) switches the button off with the reason, and the page says when nothing fresh arrived for 5 s. Needs the bot's campaign plugin with the live feed (VEAF/DCSServerBot#7), its two `/serverapi/campaign/live*` routes open in the reverse proxy and the RestAPI, and a campaign mission built with VMCT's live feed (VEAF-Mission-Creation-Tools#1446).
- **Radar** (game master and controller, while real time is on; `components/campaign/CampaignScopeLayer.vue`, `utils/campaignScope.ts`, `composables/useCampaignScope.ts`): the controller's scope, after LotATC without its radar simulation. The **Radar** switch beside Temps réel (off by default) draws each aircraft of the live table turned along its true heading, with a speed vector and minute marks, a trail and a data block (short at rest, full on hover; fields chosen in the settings and per contact in its sheet, kept in `campaign-scope-prefs` and `campaign-scope-blocks`). Its markers are moved at each tick, never rebuilt, so a click, a hover or a dragged block survives the next second. A click opens the contact's sheet (pin, follow, range rings); a Ctrl + right-drag, or a long press then drag on touch, draws a BRAA line between contacts, airfields and the players' side bullseye; the status bar reads the cursor from that bullseye. The **Radar** panel holds the track list, the filters (also applied to the ground units) and the BRAA lines. Bearings are magnetic by default, from the variation the airfields' ATIS gives (`wind_from_true - wind_from_mag`). With the radar off nothing changes. The ground unit popup gives name, ground speed and heading, and the **Menaces** layer one circle per air defence site, from each unit's `threat` (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER part B).
- **Contact cards, IDENT and zones** (controller and game master; `components/campaign/ContactCardForm.vue`, `CampaignZonesTool.vue`, `composables/useCampaignControl.ts`, `utils/campaignControl.ts`, backend `app/api/campaign_control.py`): VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER part C. A pilot squawking IDENT on SRS (the bot's live `iff`, through the VEAF SRS gateway) pulses on the radar for as long as he squawks and 5 s at least; his mode 3 code is the block's « Transpondeur » field. His radar sheet carries his contact card: callsign (a VEAF flight and its number, or free text; pre-filled with the slot's callsign), mission, zone, report distance and coordinate format (defaults by aircraft type in `AIRCRAFT_PARAMS`), the report circle, and the reader's private notes. A card is stored by the backend per campaign, mission run (the sitac's `started`), player and spawn (`spawnedAt`); a new spawn asks « <callsign> a respawn : reprendre sa fiche ou repartir de zéro ? », the first controller's answer holding for the shared fields, each controller answering for his own notes; a new `started` (a mission restart) leaves the earlier run's cards, deleted on the new run's first write. Everyone who sees a pilot sees his card's callsign in place of his DCS name. The **Zones de contrôle** layer holds the circles and polygons the controllers draw, rename, move and delete (the tool at the bottom of the map), stored per campaign; advanced pilots and up see them, visitors do not. The VEAF flights list the cards offer is managed in Administration > Vols VEAF (`/admin/veaf-flights`).

---

## Radio messages (SRS gateway)

The `/radio` page ("Message radio") sends a typed message that the VEAF SRS gateway ([VEAF/VEAF-SRS-Gateway](https://github.com/VEAF/VEAF-SRS-Gateway), contract in its `docs/API.md`) speaks on SRS with a synthetic voice.
There is no microphone and no SRS client in the browser: the site only calls the gateway's `POST /say` on its `web` channel.

- **Who can listen and send** follows each DCS server, as in game (VMCT FEAT-CAMPAIGN-SITAC-ACCESS): on a **private** server (it has a password) cadets and members listen and speak; on a **public** one every logged-in account does. `ROLE_RADIO_LISTEN` (listen) and `ROLE_RADIO` (listen and speak), set by hand or from Discord, add a guest to every server; `ROLE_ADMIN` includes both. A radio ban takes speaking away everywhere. `GET /api/radio/servers` lists the servers the user may listen to, each with `private` and `transmit`, and `join` when a private server was left out (a logged-in account that is neither cadet nor member); the message, the live ticket, the airfields and the channels check the server they name (`403` "Vous n'avez pas accès à la radio." otherwise). A server the bot does not say is public counts as private. `/radio` opens to visitors with both ways in: sign up on the site for the public servers, join the VEAF for the private ones; its form offers the servers the user may speak on. `/api/users/me` says `can_send_radio` and `can_listen_radio` for a public server, which shows the page and its links.
- **Where to find the page**: on the servers page (`/servers`), each server has a "Message radio" icon (a radio tower) next to its name; it opens `/radio?server=<DCS server name>` with that server already picked (an unknown name is ignored, and a single server is still picked by default). An admin can also add a menu item of type "Message radio" (Administration > Menu, type 14, `TYPE_RADIO`): it points to `/radio`, and the backend (`GET /api/menu`) only sends it to users who may send (role and ban checked by `radio_rules.may_send_radio`), whatever restriction level the item has.
- **Giving the role** (to a guest: cadets and members need none): by hand (Administration > Utilisateurs, role "Radio : parler sur tous les serveurs") or from Discord (Administration > Rôles Discord, a row mapping a Discord role id to `ROLE_RADIO`). The listen-only role `ROLE_RADIO_LISTEN` ("Radio : écouter tous les serveurs, sans émettre") is given the same ways. Mapped to « Invité » (below), a radio role reaches every account, so it opens the private servers to every guest. To give a role to everyone, map it to « Invité » in Administration > Rôles Discord: a virtual Discord role every user holds, Discord role or not (stored as `discord_role_id = "guest"`); its roles come in addition to those of the real Discord roles. A user who never linked Discord gets them too, and loses them when the mapping is removed. The sync records the roles it gave (`user.discord_synced_roles`): from a user without Discord it takes back only those, never a role given by hand; from a Discord member it also takes back a role whose mapping was removed. As for the campaign roles, a role listed in the Discord table is managed by Discord: granted or removed at login and every hour.
- **On the campaign map**: while the live radio listens to the campaign's server, the pilot heard on a radio is highlighted (green, red on the guard), matched by name; see the campaign section.
- **Bans**: a role given by Discord comes back at every login and every hour, so taking `ROLE_RADIO` away does not stop someone. An admin bans instead: "Bannir" on a line of Administration > Messages radio, with a reason and either "Définitif" or an end date. The ban wins over the role, wherever it comes from. It takes sending away, not listening: a banned user still hears the live radio. The banned user is not told the reason. A ban stops counting at its end date (no cleanup needed) or when an admin lifts it in Administration > Bannis radio, which lists the active bans and, on demand, the past ones (expired or lifted). An admin cannot be banned (`400`), nor banned twice at once (`409`). Table `radio_ban` (user, reason, date, admin, optional end date, lift date and admin).
- **Send limit**: `RADIO_RATE_LIMIT_PER_MINUTE` messages a minute per user (default 5, `0` = no limit); admins are exempt. Beyond: `429` "Trop de messages, réessayez dans une minute.". The count is read from the `radio_message` log (the message is logged before the count and before the gateway call), so it holds across a backend restart and for simultaneous sends.
- **Guard**: there is no "guard" flag in SRS; sending on 243.0 AM (UHF guard) or 121.5 AM (VHF guard) is enough, every radio that watches the guard hears it in red. Admins get a box "Émettre aussi sur la garde" (UHF, VHF or both): the backend adds these frequencies in AM, unless already in the list, and refuses the message (`400`) if that makes more than ten frequencies. For everyone else the guard is refused (`403`), whether ticked or typed by hand: any frequency within 1 kHz of 243.0 or 121.5 MHz. The log marks the messages that went out on the guard (`on_guard`).
- **The form**: DCS server, one to ten frequencies in MHz each with AM or FM, coalition (Tous = 0, the default, heard by everyone; Rouge = 1; Bleu = 2), text (1000 characters at most), voice picked in a list: "Voix par défaut (française)" (the default, sends no voice: the gateway's default), "Française, femme" (`fr_FR-siwis-medium`), "Anglaise (britannique), femme" (`en_GB-cori-medium`). The list is the `VOICES` table of `backend/app/services/srs_gateway.py`, sent to the page with the servers (`GET /api/radio/servers`, field `voices`); any other voice is refused (`400`), even through the API. A voice newly installed on the gateway is added to that table.
- **Server -> SRS port**: read from DCSServerBot (`/serverapi/servers`, cached 2 min): the `SRS` extension of each server gives `host:port`, and the port becomes the gateway's `srs_port`. Only servers listing an SRS extension can be chosen, so a stopped DCS server is not offered. The page names a server; the backend reads its port again on send.
- **Answers**: the gateway's `202` gives an id and `queued` (messages ahead on the same frequencies). Its refusals become a French message: `400` refused (with the gateway's reason), `413` text too long, `429` queue full on that server (try again later), `503` SRS server not connected to the gateway; `401` (wrong key), `404` (port unknown to the gateway), another code or an unreachable gateway become a `502` "tell an administrator" (never a `401`, which the page would read as its own expired session).
- **Log**: every message handed to the gateway is stored in `radio_message` (author and nickname, date, DCS server, SRS port, frequencies, coalition, text, voice, gateway code and id, gateway reason), whatever the answer. Administration > Messages radio lists it, newest first.
- **Configuration**: `SRS_GATEWAY_URL` and `SRS_GATEWAY_KEY` (sent as `X-API-Key`). The key is only sent over `https`, to a loopback or private address, or to a one-label host name (a container name on the Docker network shared with the gateway). If either variable is empty, or the URL is plain `http` to a public host, the feature is off (a warning is logged): `/api/radio/*` answers `503` and the page shows that radio is not configured instead of the form.

### Live radio (listen and talk from the browser)

Below the form, the `/radio` page has a "Radio en direct" block: the user listens to SRS frequencies and talks on them from the browser, through the same gateway (its "client web", contract in the gateway's `docs/API.md`, "Ajout du 2026-12-07 (quinquies)").
The campaign map has the same radio in its toolbar (see *Radio tool of the campaign map* below).

- **Who**: the server's rule above (`can_listen_radio`, `can_send_radio`; routes `/api/radio/live`, `/servers`, `/airbases`, `/presets`); a ban takes talking away, not listening. A listener's ticket says `transmit: false`: the gateway refuses its transmissions, and the page shows no talk button, no "Synthèse" and no push-to-talk key. The campaign map shows its radio tool on the sitac's `radio`. Pilots see the user in SRS as `WEB <nickname>`.
- **Ticket**: "Se connecter" calls `POST /api/radio/live` (`server_name`). The backend checks the right, reads the server's SRS port from DCSServerBot and asks the gateway for a single-use ticket (`POST /web/tickets`, valid about 60 s, never logged), with `guard` for admins only and the user's per-minute limit (`RADIO_RATE_LIMIT_PER_MINUTE` transmissions a minute, admins unlimited). Non-admins may ask 10 tickets a minute (`429` beyond, kept in memory). The gateway's `429` becomes "Trop d'auditeurs sur la radio en direct" (its `[web] max_sessions` limit), its `503` "La radio en direct n'est pas disponible sur ce serveur"; other refusals and an unreachable gateway become a `502` "prévenez un administrateur".
- **WebSocket**: the browser opens `/srs/ws` on the site's own origin and sends the ticket as its first message, never in the URL (nginx and the external reverse proxy log URLs); the site's nginx forwards it to `srs-gateway:8080/web/ws` on the Docker network. The gateway is never reached from the Internet.
- **Session length**: a live session lasts at most 2 h (the gateway's `[web] max_session_s`), since the right is only checked when the ticket is issued. The page then asks for a new ticket and reconnects by itself with the same radios; if the right is gone, it shows the refusal.
- **Local development**: `nginx/default.conf` forwards `/srs/ws` to a gateway run on the host (`host.docker.internal:8080`, e.g. `srs-gateway --config config.toml`); set `SRS_GATEWAY_URL`/`SRS_GATEWAY_KEY` of the backend to the same gateway.
- **Server**: the block shows the server it listens to. Picking another server in the form closes the live session ("Serveur changé : connectez-vous pour écouter le nouveau.").
- **One session for the radio page and the campaign map**: both use one engine (`composables/useSharedLiveRadio.ts`). Going from the map to `/radio`, or back, keeps the connection, the radios and the sound; `/radio` then opens on the server the radio listens to. Any other page of the site closes the session and stops the sound (`router.afterEach` in `router/index.ts`, list of pages in `utils/liveRadioSession.ts`).
- **Radio tool of the campaign map**: a headset button in the map's toolbar, for users who may use the radio (`can_send_radio`). It opens a panel with the live radio of the campaign's server (`server_name` of the campaign, matched against `GET /api/radio/servers`); each radio has its own text-to-speech message (see *In the page*). The panel sits under the button, inside the map, left of the panels' rail, one column per radio (six at most, then a second row), from the settings' width up to the map's: when the map is narrower, it shows fewer columns; its height is bounded (the map's height, three quarters of the window at most) and it scrolls past it. On a narrow screen the radios stack. Hiding the panel keeps the sound and the push-to-talk key; a dot on the button shows the radio is on (green) or transmitting (red). If the radio listens to another server, the panel says so and offers to switch. The panel's texts are French, like the radio page, whatever the campaign's language.
- **Push-to-talk key**: the space bar by default; "Changer", then the key wanted, sets another one (Escape gives up). Kept in the browser (`localStorage` key `veaf.liveRadio.ptt`, a `KeyboardEvent.code`). Keys 1 to 0 stay for the radios and are refused, as are Escape, Tab and the system key. The key works on the radio page and on the campaign map, panel open or hidden, but not while typing in a field.
- **Following a pilot**: "Suivre un pilote" lists the human pilots in SRS (sent by the gateway, protocol 3, message `pilots`; spectators and the gateway's own clients are left out), blue, red, then the others. Picking one gives the web radios his AM and FM radios (frequency, modulation, guard watch when his radio watches it and the gateway can), his coalition, and applies them; his later changes, coalition included, are applied as they come (after the end of a transmission under way). Changing a radio or the coalition by hand, or "Ne plus suivre", stops following. A pilot missing from the list for 5 s stops it too, with a line saying so; while the gateway has lost SRS (its list is then empty), the following waits for him instead. The browser does the following; the gateway only sends the list.
- **Channel list ("Canal")**: each radio has one list, by heading: the named channels of the mission's radio plan (Aérodromes, Soutien, Porte-avions, JTAC, Patrouilles, Balises, Autres: Magic, Texaco, the flights...), then "Aérodromes (VHF de DCS)". Picking one sets the radio's frequency and modulation, "Appliquer" sends it. Next to each radio, the name of the coalition's channel it is on, or "Manuel".
  - *The mission's channels*: a mission built with the VEAF scripts (`veafRadioPresets`, VEAF-Mission-Creation-Tools) sends its radio plan to DCSServerBot (`radioPresets`, plugin `srsgateway` of the VEAF fork, kept in memory per server). The page reads `GET /api/radio/presets?server_name=` (same right as the radio, `_require_radio`) when it connects and every 30 s; the backend asks the bot's `GET /radio/presets?server_name=` and keeps its answer 15 s (`radio_mission_presets_cache`). Answer `{server_name, theatre, seq, channels: [{side, kind, name, title, freq_mhz, modulation}]}`. The list shows the channels of the coalition chosen (blue: `blue` and `all`; red: `red` and `all`; spectator: all): a comfort of reading, not a secret, since SRS lets any client hear every frequency, so the backend sends every side. A mission that publishes nothing (not rebuilt, or not VMCT) shows "Pas de canaux publiés par cette mission", and one that publishes for the other side only "Pas de canaux publiés pour cette coalition par cette mission"; a bot that does not answer gives a `503` and a line instead, a server the bot does not know a `404` that says so. The page replaces the list at each refresh, so a new mission's list shows within 45 s at most.
  - *Airfields*: the VHF frequencies (AM, 108 to 156 MHz) of the airfields of the server's running mission, DCS's ATC defaults. The page reads `GET /api/radio/airbases?server_name=` when it connects and every minute; the backend asks DCSServerBot's `GET /airbases?server_name=` and keeps its answer 15 s (`radio_airbases_cache`). If the bot does not answer, the route says `503` and the page shows a line; if the bot does not know the server, `404`.
  - In production the bot's RestAPI is reached through the VEAF-Servers Caddy, whose `@site_get` matcher must let `/serverapi/airbases` and `/serverapi/radio/presets` through.
- **Radio from the campaign map**: while the radio listens to the campaign's server, the panel of an object of the map (opened by a click on it) has a "Radio" button; elsewhere and for the other objects, the click selects as before. Airfield zone: the selected radio takes the airfield's first VHF frequency (the campaign names its airfield zones after DCS's airbases; names compared without case, accent or punctuation). Player's aircraft: the radios follow the SRS pilot of that player's name (neither SRS's list nor the map carries the unit's id, so the player's name links them; two pilots of that name: the one of the aircraft's side); a player not in SRS: the selected radio takes the UHF of his flight, a `flight` channel of the aircraft's side (or `all`) whose name opens the unit's name ("Archer" for "Archer 1-1", game master's real-time view only, the saved view has no unit name); else a message says why nothing changed. Support aircraft: its frequency. The setting is applied at once (no "Appliquer"), never during a transmission: the other radios go as last applied, so a setting being typed on another radio stays on the page, unsent; a toast says what was done, or why nothing was.
- **In the page**: up to ten radios (frequency, AM/FM), a coalition, a volume and a left-right position per radio, "Appliquer" to send the settings, a "Parler" button per radio (hold to talk), a "Synthèse" button per radio (a text read by a synthetic voice on that radio's frequency and modulation, as typed, for the coalition chosen, through `POST /api/radio/messages`: same rights, limit and log as the form; refused, like "Parler", until the settings are applied), the name of who is talking on each radio, and the gateway's refusals in words (guard, too many transmissions, transmission too long...). Guard frequencies (243.0 and 121.5) can only be transmitted on by admins; anyone may listen to them. The radios sit side by side as long as the width allows (16 rem each at least), stacked on a narrow screen.
- **Several radios at once, like SRS's AWACS panel** (`AwacsRadioControlGroup`, `RadioHelper`, `UDPClientAudioProcessor` in SRS 2.4.1.0):
  - *Selected radio*: the round button before "Radio n", or keys 1 to 9 and 0 (SRS's radio switches `Switch1` to `Switch10`). The push-to-talk key talks on the selected radio, also when a slider or a box has the focus, but not while typing in a field or with a list (modulation, coalition) open to the keyboard: there the keys go to the field. Pressing a radio's "Parler" selects it, as a click in SRS's overlay.
  - *Guard watch* ("Veille garde"): an AM radio also listens to the guard of its band, 243.0 in UHF and 121.5 in VHF (the nearest guard frequency the gateway lists), SRS's `secFreq`. FM radios have none, like SRS's. A voice heard on the watch shows in red, with "(garde)", as SRS shows it.
  - *Simultaneous transmission* ("Simultané"): ticked radios go out with the radio that talks, in one SRS packet with one segment per frequency. As in SRS, the selected radio plus 3 ticked radios at most (`MaxSimultaneousTransmissions`); the gateway's limit (`max_tx_frequencies`, 4) wins when it sends one.
  - *Talking on the guard*: a radio that watches the guard gets a red "Garde 243.0" (or 121.5) button that talks on the guard frequency alone. Admins only, as before: for others it stays off, and its tooltip gives the reason. A ticked radio set on a guard frequency also blocks "Parler" for non-admins.
  - A guard call is played on one radio only, as in SRS: the first radio, by its number, that hears it on its frequency or on its watch.
  - With a gateway older than protocol 2 (no `protocol` in its `hello`), the page keeps to one radio per transmission (type 1 frames), without guard watch, simultaneous radios or "Garde" button, and says so: such a gateway closes the session on a type 2 frame.
  - The gateway checks every frequency again when a transmission starts, freezes them for the whole transmission, and gives the reason of a refusal (`too_many`: too many frequencies).
  - Left out of SRS's panel: encryption, retransmission, instructor mode, intercom, the aircraft's preset channels (only the airfield presets above), frequency step buttons and the count of clients on a frequency (the browser has no key, no cockpit and no client list).
- **Audio**: Opus 16 kHz, 40 ms frames, decoded and encoded in the browser by WebCodecs (`AudioDecoder`, `AudioEncoder` at 24 kbit/s); the microphone goes through an `AudioWorklet` and is resampled to 16 kHz. About 80 ms of playout buffer. A browser without WebCodecs (old Firefox or Safari) gets "Ce navigateur ne sait pas lire la radio en direct".
- **Microphone**: like the SRS client's, noise suppression on, automatic gain and echo cancellation off (`getUserMedia` constraints). A user on loudspeakers may hear the other radios come back through the microphone while talking: headphones are better, as with SRS. For loudspeakers, the box "Annulation d'écho (haut-parleurs)" turns the browser's echo cancellation on; it is off by default, kept in the browser (`localStorage` key `veaf.liveRadio.echo`, `on`/`off`), and switching it opens the microphone again with the new setting.
- **Radio effects and automatic gain**: two boxes, "Effets radio" and "Gain automatique", both on by default like in SRS 2.4.1.0; the choice is kept in the browser (`localStorage` keys `veaf.liveRadio.effects` and `veaf.liveRadio.agc`, `on`/`off`). Values from the SRS client 2.4.1.0 (commit `d71501c`):
  - *Automatic gain*, per speaker, before the radios, like SRS on incoming voices: a port of the Speex preprocessor's AGC (`utils/speexAgc.ts`) with SRS's settings, target 14000, down at most 60 dB/s, up at most 12 dB/s (Speex default), gain at most 40 dB, limiter at 28000/32768. Speex's speech detector is approximated on the whole band (Speex uses 24 bands); Speex's incoming denoiser, also on in SRS, is not ported.
  - *Effects*, per radio, in an `AudioWorklet` (`utils/radioFxWorklet.ts`, DSP in `utils/radioDsp.ts`): background noise by band (white above 25 MHz, pink below, level `-ln(f/1 MHz) x 5 dB - 33 dB`, low-passed at 800 Hz), the NATO tone on FM (volume 1.2), then the ARC-210 chain SRS applies to every radio it has no model file for (high-pass 1700 Hz, +5 dB at 2801 Hz, low-pass 5538 Hz, saturation +9 dB above -23 dB, side-chain compressor, high-pass 456 Hz, low-pass 5435 Hz, +12 dB), then the receive filters (270 Hz to 4500 Hz). A start click when a transmission begins (the voice waits behind it, as in SRS), an end click when it stops, and the same clicks on our own push-to-talk. The sound files are SRS's, under GPL-3.0, in `frontend/public/audio/srs` (README there).
  - Not reproduced: cockpit ambience, distance and line-of-sight losses (the gateway does not forward them), per-radio-model effects (the gateway does not send the sender's radio model: everyone sounds like an ARC-210, which is what SRS does for every model without a file). With two people on the same radio at once, the chain runs on their sum, SRS runs it on each.
  - Cost measured in Chromium: about 10 % of one CPU core for ten radios all receiving at once, plus about 5 % for the gain of ten voices.
- **Ban**: banning someone from the radio also closes their live session at once (`POST /web/kick` on the gateway).
- **Code**: `frontend/src/components/radio/RadioLive.vue` (radio page), `RadioTuning.vue` (settings, shared with the map), `RadioMessageForm.vue` (text-to-speech form of the radio page), `RadioTts.vue` (text-to-speech message of one radio), `components/campaign/RadioTool.vue` (map tool), `composables/useLiveRadio.ts` (engine), `useSharedLiveRadio.ts`, `useRadioHotkeys.ts`, `utils/liveRadioSession.ts`, `utils/liveRadio.ts` (wire format), `utils/liveRadioAudio.ts` (Web Audio, WebCodecs), `utils/speexAgc.ts` and `utils/radioDsp.ts` (gain and effects); backend `POST /api/radio/live` and `GET /api/radio/airbases` in `backend/app/api/radio.py`, `services/radio_presets.py`.

---

## Environment variables

See `backend/.env.dist` for the full list. Essential variables:

| Variable | Description |
|----------|-------------|
| `DATABASE_URL` | PostgreSQL connection URL (asyncpg) |
| `JWT_SECRET` | Secret key for JWT tokens |
| `APP_URL` | Public application URL |
| `UPLOAD_DIR` | Upload file storage directory |
| `DISCORD_CLIENT_ID` | Discord OAuth2 application Client ID |
| `DISCORD_CLIENT_SECRET` | Discord OAuth2 application Client Secret |
| `DISCORD_REDIRECT_URI` | Discord OAuth2 redirect URI (must match Discord Developer Portal) |
| `DISCORD_BOT_TOKEN` | Discord bot token (for voice channel display) |
| `DISCORD_GUILD_ID` | Discord server (guild) ID (for voice channel display) |
| `SRS_GATEWAY_URL` | VEAF SRS gateway base URL (radio messages); empty = feature off |
| `SRS_GATEWAY_KEY` | VEAF SRS gateway API key, sent as `X-API-Key`; empty = feature off |
| `RADIO_RATE_LIMIT_PER_MINUTE` | Radio messages a non-admin may send per minute (default 5, `0` = no limit) |

## License

Source code under the MIT License, content under CC BY 4.0 (see `LICENSE`).
The three SRS sound files in `frontend/public/audio/srs` stay under GPL-3.0, with their own `LICENSE` and origin in that folder: they are separate data that the page fetches and plays, not code linked with the site's, so having them next to the MIT code does not change its license.
