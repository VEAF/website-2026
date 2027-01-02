# VEAF Website — Deployment Guide

Deploy the VEAF website from pre-built Docker images.

## Prerequisites

- **Docker** and **Docker Compose** (v2+)
- **PostgreSQL 16** database, accessible from a Docker network
- **External reverse proxy** (e.g. [nginx-proxy](https://github.com/nginx-proxy/nginx-proxy)) on a Docker network named `webproxy`

## Network Setup

The compose file expects two external Docker networks. Create them if they don't exist:

```bash
docker network create webproxy    # reverse proxy network
docker network create database    # shared network with your PostgreSQL instance
```

Your PostgreSQL container (or host) must be attached to the `database` network so the backend can reach it.

## Getting the Deployment Files

You don't need to clone the entire repository. Use Git sparse checkout to fetch only the `deploy/` directory:

```bash
# From the main branch (default)
git clone --no-checkout --depth 1 https://github.com/VEAF/website-2026.git veaf-deploy

# Or from a specific branch/tag
git clone --no-checkout --depth 1 --branch v1.0.0 https://github.com/VEAF/website-2026.git veaf-deploy

cd veaf-deploy
git sparse-checkout set deploy
git checkout
cd deploy
```

## Quick Start

```bash
# 1. Copy and edit the environment file
cp backend.env.dist backend.env
# Edit backend.env — at minimum set DATABASE_URL and JWT_SECRET

# 2. Pull images and start
./start.sh
```

Migrations run automatically on startup when `RUN_MIGRATIONS=true` is set in `backend.env` (default in `backend.env.dist`).

The application is now running. The nginx service is exposed to the `webproxy` network with `VIRTUAL_HOST` set (default: `veaf.org`). Your reverse proxy should pick it up automatically.

### Helper Scripts

| Script | Description |
|---|---|
| `./start.sh` | Start all services |
| `./stop.sh` | Stop all services |
| `./update.sh` | Update the deploy files (`git pull`), pull the latest images, restart services and remove the old images (see [Updating](#updating)) |
| `./console.sh <cmd>` | Run a backend CLI command (e.g. `./console.sh database create`) |

## Configuration

### Environment Variables

All backend configuration is in `backend.env`. See `backend.env.dist` for the full list with descriptions.

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string (asyncpg) |
| `JWT_SECRET` | Yes | Secret key for JWT tokens — use a long random string. With an `https` `APP_URL`, the backend does not start with the value of the example file |
| `APP_URL` | Yes | Public URL of the application |
| `MAIL_SERVER` | No | SMTP server for outgoing emails |
| `API_DCSSERVERBOT_URL` | No | DCSServerBot REST API URL (DCS servers page) |
| `API_DCSSERVERBOT_KEY` | No | DCSServerBot REST API key, sent as `X-API-Key`, only over `https` or to a private address |
| `DISCORD_CLIENT_ID` | No | Discord OAuth2 client ID |
| `DISCORD_CLIENT_SECRET` | No | Discord OAuth2 client secret |
| `DISCORD_BOT_TOKEN` | No | Discord bot token — enables voice channel display (see below) |
| `DISCORD_GUILD_ID` | No | Discord server (guild) ID — required with `DISCORD_BOT_TOKEN` |
| `API_PAGES_KEY` | No | API key for the pages admin endpoints, sent as `X-API-Key` (see below); empty = disabled |
| `SRS_GATEWAY_URL` | No | VEAF SRS gateway base URL, for radio messages (see below); empty = disabled |
| `SRS_GATEWAY_KEY` | No | VEAF SRS gateway API key, sent as `X-API-Key`; empty = disabled |
| `RADIO_RATE_LIMIT_PER_MINUTE` | No | Radio messages a non-admin may send per minute; default `5`, `0` = no limit |
| `SITAC_RECORDINGS_DIR` | No | Folder of the SITAC's recordings (see below); empty = nothing is recorded |

### Compose Variables

These can be set in a `.env` file next to `docker-compose.yml` or exported in your shell:

| Variable | Default | Description |
|---|---|---|
| `TAG` | `latest` | Docker image tag to use |
| `VIRTUAL_HOST` | `veaf.org` | Hostname for reverse proxy auto-discovery |

### Discord Bot (Voice Channels)

To display active users in Discord voice channels on the website:

1. In the [Discord Developer Portal](https://discord.com/developers/applications), select your application
2. Under **Bot**: generate a token and enable **Server Members Intent** and **Presence Intent**
3. Invite the bot to your server (scope: `bot`; **Manage Roles** only for the page « Rôle cadet », see *Cadet role* in the main README)
4. Set the variables in `backend.env`:

```env
DISCORD_BOT_TOKEN=your-bot-token
DISCORD_GUILD_ID=123456789012345678
```

The backend runs a Discord Gateway bot that receives voice state updates in real-time. If these variables are not set, the feature is simply disabled.

### Pages API key and Discord roles

VEAF-Servers publishes its doc pages through the pages admin endpoints (`/api/admin/pages`) with an API key, instead of an admin login.
The key opens these endpoints only: every other admin endpoint still needs an admin login.

1. Generate the key, from a checkout of the VEAF-Servers repository: `python -m veafservers site-key`.
2. Set it in `backend.env`: `API_PAGES_KEY=<the key>`.
3. Restart the backend: `./update.sh` (or `docker compose up -d backend`).
4. Give the same key to VEAF-Servers, as its instructions say. The client sends it in the `X-API-Key` header.

To turn the key off, empty `API_PAGES_KEY` and restart. A wrong key gets a `401`.

A page can also be restricted to Discord roles (field "Rôles Discord" in the pages admin, `discord_roles` in the API): a user must then have a linked Discord account and one of these roles on the VEAF Discord server, on top of the access level. Site admins see every page.
Role names must match exactly (case included). A name carried by more than one role of the Discord server never grants access, since it cannot tell which role was meant: keep the names used for pages unique.
The roles are read by the Discord bot above (`DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`), through the Discord REST API, with a cache of 3 minutes for a member's roles and 5 minutes for the role names.
The bot only needs to be on the VEAF server: reading one member and the role list needs no intent and no permission (the Server Members Intent only gates member lists).
If the bot is not configured or Discord does not answer, the pages restricted to Discord roles are refused (and hidden from the menu), and the backend logs `Discord role lookup failed`.

### Esri key (Satellite base map)

The campaign map's Satellite base map reads Esri World Imagery with the API key of the VEAF ArcGIS Location Platform account.
The key is public by nature: the browser sends it with each tile.
It is restricted to `https://www.veaf.org` and `https://veaf.org` in the ArcGIS account, with the privileges Location services > Basemaps and > Basemaps > Static basemap tiles.

1. Set it in `backend.env`: `ESRI_API_KEY=<the key>`. Never commit it, never paste it in an issue or a log.
2. Restart the backend: `./update.sh` (or `docker compose up -d backend`). The startup banner shows `ESRI_API_KEY set`, never the key.
3. Check: `curl -s https://www.veaf.org/api` gives `esri_api_key`, and the Satellite tiles of the map come from `ibasemaps-api.arcgis.com`.

Left empty, the map reads Esri's keyless tiles. Esri's tiles never go through the tile cache below, and are never preloaded: Esri's terms grant no caching or storing of its tiles.

### Radio messages (SRS gateway)

The "Message radio" page sends typed messages to the VEAF SRS gateway, which speaks them on SRS (channel `web`).

1. Set in `backend.env` the gateway URL and its key: `SRS_GATEWAY_URL=<url>` and `SRS_GATEWAY_KEY=<key>`. The key is one of the gateway's API keys; the gateway's configuration must declare the `web` channel, or every message gets a `400`.
2. Restart the backend.
3. Give the right to send: role "Radio" (`ROLE_RADIO`) in Administration > Utilisateurs, or map Discord roles to it in Administration > Rôles Discord. Admins can always send. To let someone hear the live radio on the campaign map without sending (a game master, a guest controller), give `ROLE_RADIO_LISTEN` the same ways; mapped to « Invité » in Administration > Rôles Discord, it goes to every user.
4. Optional: add a menu entry. In Administration > Menu, create an item of type "Message radio": it opens `/radio` and only shows to users who may send, whatever its restriction. Without it, the page is reached from the radio icon of each server on the servers page.
5. Check Administration > Messages radio after a first message: the "Résultat" column shows the gateway's answer.
6. Optional: change the send limit with `RADIO_RATE_LIMIT_PER_MINUTE` (default 5 messages a minute per user, admins exempt; `0` = no limit).

To stop someone who abuses the radio, do not just remove `ROLE_RADIO`: a role given by Discord comes back within the hour. Use "Bannir" in Administration > Messages radio; Administration > Bannis radio lists the bans and lifts them. A ban takes sending away, not listening. The guard frequencies (243.0 and 121.5 AM) are reserved to admins.

The voices offered on the page are the `VOICES` table of `backend/app/services/srs_gateway.py`: a voice newly installed on the gateway must be added there (and be in the gateway's `allowed_voices`), any other is refused.

The key is only sent over `https`, to a private or loopback address, or to a container name (one-label host, e.g. `http://srs-gateway:8080` when the backend shares a Docker network with the gateway). With either variable empty, or a plain `http` URL to a public host, the feature is off (the page says so, the API answers `503`). The SRS port of each DCS server is read from DCSServerBot (`API_DCSSERVERBOT_URL`), so nothing else needs configuring.

### Live radio (SRS gateway WebSocket)

The "Radio en direct" block of the radio page needs, on top of the radio messages setup above:

1. The gateway attached to the site's default Docker network (`website_default` on docker2), so that nginx reaches it as `srs-gateway:8080`. The gateway is not exposed on the Internet for this: the browser connects to the site, and `nginx.conf` forwards `/srs/ws` (WebSocket, 1 h timeout). The single-use ticket travels in the first WebSocket message, never in the URL, so neither nginx nor `nginx-proxy` logs it.
2. The site's key declared on the gateway as the client `site` (`[[clients]]`), which is in its `[web] ticket_clients` (the default). `SRS_GATEWAY_KEY` must be that key.
3. Nothing to change on the external reverse proxy: `nginx-proxy` forwards WebSocket upgrades by default.

nginx resolves `srs-gateway` at request time (Docker DNS `127.0.0.11`), so it starts even when the gateway is down; the live radio then fails to connect and the rest of the site is unaffected.
The number of simultaneous listeners is limited on the gateway (`[web] max_sessions`, 20 by default); beyond, users see "Trop d'auditeurs sur la radio en direct".

### Recorded radio in the Tacview replays

On the Replays page, a download carries the radio the SRS gateway recorded over its period: the file becomes a zip with the `.acmi`, one MP3 track per side (constant bitrate, the format Tacview reads on any Windows; every frequency mixed, neutral transmissions in both) and a `LISEZ-MOI.txt`. The page says, for each download offered, whether it carries the radio, and if not, why.

It needs, on top of the radio messages setup above:

1. A gateway with the `coalitions` filter on `/recordings` and `/recordings/mix` (VEAF/VEAF-SRS-Gateway#13, 2026-12-19), with `record = true` on the servers to record. Without that filter, the gateway ignores the parameter and both tracks hold every side.
2. The site's key named in the gateway's `[recording].clients` (default `["site"]`): `SRS_GATEWAY_KEY` must be that key, or the page says the gateway refuses to give the radio.
3. `nginx.conf`: the download's `proxy_read_timeout` is 300 s, because the zip waits after the `.acmi` while the gateway mixes each track (up to 3 minutes, plus 30 s when another mix is running).

The SRS server of a recording is found from its bot server name, the way the radio page finds it: only a running server lists its SRS port, so the radio of a stopped server is not offered until it runs again.
A file longer than 6 hours (the gateway's `max_mix_s`) gets no radio: its flights alone do.
Who may download the file gets its radio, of every side, except a guest given `ROLE_REPLAYS_ALL`, who gets the radio of a private server only with a role that lets them listen to it live (`ROLE_RADIO_LISTEN`, `ROLE_RADIO`).

How the tracks line up in Tacview, and what is assumed, is written at the top of `backend/app/services/replay_radio.py`.

### Campaign save history

The bot copies each campaign save to a Storage Box folder outside the public CDN (`cdn/campaign-saves`); the page `/campaign/<key>/history` lists them and asks the bot to restore one.
The backend only reads that folder. The compose file mounts it read-only as `/campaign-saves` from the external Docker volume `cdn_storage_box`, the CDN's Storage Box share (CIFS), created by the CDN's compose file in `/home/debian/docker/cdn` on docker2; `volume.subpath: cdn/campaign-saves` keeps the backend to that folder, so it never sees `cdn/public`.
`CAMPAIGN_SAVES_DIR=/campaign-saves` (in `backend.env`) points the backend at it; left empty, the page says the history is not configured.
The volume and its credentials belong to the CDN: nothing about the Storage Box goes in this folder's `.env` or `backend.env`.

The compose file needs that volume, and the folder `cdn/campaign-saves` in it: `docker compose up` fails on a host without them ("external volume not found", or a missing subpath).
`subpath` needs Docker Engine 26 or later; docker2 has it, since the CDN's nginx mounts the same volume that way.
The steps on docker2 and on the bot's machine are in the VEAF-Servers repository, `docs/HISTORIQUE-CAMPAGNES.md`.

### Missions sent from the site

`/missions/depot` hands a `.miz` to the bot (see *Mission upload* in the main README). To open it:

1. update the bot, and let this site reach `GET /serverapi/instance/missions` and `POST /serverapi/mission/upload`;
2. in Administration > Rôles Discord, tie the Discord role « DCS Mission » to `ROLE_MISSION_UPLOAD`;
3. in Administration > Serveurs, tick « Recevoir des missions depuis le site » on each server that takes missions.

The limit is `MISSION_UPLOAD_MAX_MB` (100), like the bot's own; nginx lets that much through on this route only (`client_max_body_size 100M` in `nginx.conf`): change them together, and check that any proxy in front of this nginx lets it through too.

### SITAC recordings

The backend records the campaign map (SITAC) of the servers the admin ticks (« Enregistrer la SITAC de ce serveur », admin page Serveurs): a memory of the last two hours of flight while a player is on the server (paused, not emptied, when nobody is left), a recorder started from the map, and schedules (VMCT FEAT-SITAC-FLIGHT-RECORDING).
It writes into `SITAC_RECORDINGS_DIR`, mounted from `./sitac-recordings` next to `docker-compose.yml`, which must survive an update: never delete it.
The backend runs as uid 1000: create the folder before the first start and give it to that user.

```bash
mkdir -p sitac-recordings && sudo chown 1000:1000 sitac-recordings
```

Its layout: `buffer/<server id>/chunks/` (the memory, pruned by itself to its last two hours of flight; the retention never deletes it), and `recordings/<id>/` (one folder per saved recording: `manifest.json`, `chunks/*.jsonl.gz`, `radio/*.ogg` and `radio/transmissions.json`, who spoke and when).
A saved recording is deleted after `SITAC_RECORDING_RETENTION_DAYS` (30) unless kept; an imported one, that many days after its import.
Under `SITAC_RECORDING_MIN_FREE_MB` (2048) of free space, nothing more is written and the backend log says so.
The other settings (cadences, durations) are in `backend.env.dist`; their defaults are the ones decided, to be tuned after a first real evening (ticket 01).
The radio of a saved recording is copied from the SRS gateway (`SRS_GATEWAY_URL`, recorded servers only): nothing more to set.
The memory itself holds no radio: the gateway keeps it 30 days, so a memory paused longer than that keeps its frames but its radio is lost.
The three roles `ROLE_SITAC_RECORDER`, `ROLE_SITAC_BUFFER` and `ROLE_SITAC_RECORDINGS_ADMIN` are tied to Discord roles in the admin page Rôles Discord.

The player (ticket 03) is the page `/sitac/recordings`, linked from the replays page and from the recorder's panel of the campaign map.
A member sees the recordings where they flew, `ROLE_REPLAYS_ALL` all of them, `ROLE_SITAC_BUFFER` the memory of each recorded server.
It reads a recording two minutes at a time: nothing more to set, and the live map is not touched.
A saved recording plays its own radio; the memory plays its radio straight from the SRS gateway, as long as the gateway keeps it.

To try the player without a server, `sitac demo` writes a made-up recording of 20 minutes over Kutaisi (three views, a pause, a zone, a note, a card, two players in blue and one in red), with its radio when `ffmpeg` is installed:

```bash
scripts/console.sh sitac demo --server-code <server code> --ucid <a member's UCID>
scripts/console.sh sitac demo --server-code <server code> --buffer   # the same as the memory of that server
```

It is meant for a development database: the recording shows up in the list like a real one.

Managing the recordings (ticket 04) is for `ROLE_SITAC_RECORDINGS_ADMIN`, who sees every recording in the list, with three actions on each one not being written: download (a zip of its folder, the export format: `manifest.json`, `chunks/`, `radio/`), keep beyond 30 days (the retention skips it), delete (folder and row, after a confirmation).
The same role imports a recording's zip (« Importer un enregistrement »): the file is checked whole before anything is stored (the zip, nothing but a recording's entries, a format version this site reads, every chunk), then the recording joins the list like the others, its origin « Importé ».
The import's limit is `SITAC_RECORDING_IMPORT_MAX_MB` (512); nginx lets that much through on the import's route only (`client_max_body_size 512M` in `nginx.conf`): change both together, and check that any proxy in front of this nginx lets it through too.
The upload is received in `SITAC_RECORDINGS_DIR/imports/`, checked there, then moved into `recordings/`; what a restart leaves there is deleted by the retention's job, which runs every 6 hours.
Import, delete and keep are written in the recording log, with who did it.

Anyone, without a role and even without an account, opens a downloaded zip from their PC (« Ouvrir un fichier de mon PC », `/sitac/recordings/local`): the browser reads the file and plays it in the same player; nothing is sent to the site nor stored.
A downloaded zip holds the UCIDs of the players who flew (the `presence` lines): an import uses them to keep the rule of who sees which recording, and the player never shows them.

The bot's `sitac` plugin (ticket 05) drives the recording from Discord and the DCS chat through `/api/sitac-bot/*`, with its own key: set `SITAC_BOT_KEY` in `backend.env` to a long random value, and give the same value to the plugin (`sitac.yaml` of the bot, or its secret store).
Empty, those routes answer 503.
The bot names the server by its display name, which must be the server's « Nom DCSServerBot » on the admin page Serveurs, and the player by the UCID or the Discord id: the site acts in the name of the linked account, with its roles.

### Map tile cache

The campaign map asks its tiles under `/tiles/osm/…`, `/tiles/otm/…` and `/tiles/olympus/<set>/…`. nginx fetches them from OpenStreetMap, OpenTopoMap and DCS Olympus, and keeps them in `./tiles-cache`. Esri's satellite tiles are not cached: the page loads them from Esri, whose terms grant no proxying.

Two files hold the configuration, shared with the development compose file:

- `nginx-tiles.conf` (mounted as `/etc/nginx/snippets/tiles.conf`, included by `nginx.conf`): the cache, per provider.
- `nginx-tiles-http.conf` (mounted as `/etc/nginx/conf.d/00-tiles.conf`): the size of the cache, the rate limit and the connections to the providers.

| Provider | Kept by nginx | Kept by the browser |
|---|---|---|
| DCS Olympus | 1 year | 30 days |
| OpenTopoMap | 30 days | 30 days |
| OpenStreetMap | as its `Cache-Control` says (about a day, then stale for 7 days at most while it is fetched again), as its tile policy requires | same `Cache-Control` |
| A missing tile (Olympus, OpenTopoMap) | 1 day | 1 hour |

The cache holds 3 GB at most (`max_size`), and nginx deletes tiles when less than 1 GB is free on the disk (`min_free`). On docker2, on 2026-12-15, the disk had 4.9 GB free and the cache held 254 MB. Keep `min_free` well under the space really free: above it, nginx empties the cache. A tile nobody asked for in a year is dropped.

**Rate limit.** A tile already cached is never limited. A visitor can make nginx fetch 20 tiles a second from the providers: 300 at once, 300 more that wait for their turn, then `429`. This keeps anyone from downloading the tiles in bulk through the site, which would get it blocked. To count only these tiles, nginx calls itself on `127.0.0.1:8081`, where the limit is.

**Preloads.** The map preloads the tiles around the view with the header `X-Tile-Preload`. nginx answers them from its cache only; for a tile it does not have, the answer is `204`, with no request to the provider and nothing counted in the rate limit. Those `204` are normal in the access log, in areas nobody has visited yet: for Olympus, the pre-fill below avoids them up to zoom 11.

**Checks.** Each response carries `X-Tile-Cache` (`MISS`, `HIT`, `REVALIDATED`, `STALE`...). To empty the cache, delete the content of `./tiles-cache`, then restart nginx.

nginx looks up the providers' names while it runs, through Docker's DNS (`127.0.0.11`), so it starts even when a provider does not resolve. This needs **nginx 1.27.3 or later** (`resolve` in an `upstream`); with an older image nginx does not start.

#### Pre-filling the Olympus tiles

`prefill-olympus-tiles.py` (Python 3.10 or later, no dependency) asks the site for every Olympus tile up to zoom 11, so that no visitor waits for them. It runs from any machine: it goes through `https://www.veaf.org/tiles/olympus/…`, under the same cache key as the map. It never touches OpenStreetMap, whose policy forbids it.

```bash
python3 prefill-olympus-tiles.py --dry-run     # count only: reads the tile index of maps.dcsolympus.com (about 8 min)
python3 prefill-olympus-tiles.py --limit 20    # try it on 20 tiles
python3 prefill-olympus-tiles.py               # everything; --set alt-syria for one theatre
```

The dry run of 2026-12-15:

| Set | Tiles | Size | Duration, at least |
|---|---|---|---|
| `alt-caucasus` | 4732 | 18 MB | 39 min |
| `alt-syria` | 3897 | 49 MB | 32 min |
| `alt-persiangulf` | 9203 | 32 MB | 1 h 17 |
| `alt-marianasislands` | 8121 | 10 MB | 1 h 08 |
| `alt-MarianaIslandsWWII` | 8003 | 10 MB | 1 h 07 |
| `alt-nevada` | 2495 | 24 MB | 21 min |
| `alt-Normandy` | 1646 | 9 MB | 14 min |
| `alt-GermanyCW` | 4663 | 55 MB | 39 min |
| **Total** | **42760** | **206 MB** | **5 h 56** |

It asks one tile at a time, 2 a second at most (`--rate`): a tenth of what one visitor may do, and about the pace of a single request in flight to a source that answers in 300 to 800 ms. It is slower when the source takes more than half a second a tile. A tile already cached costs the source nothing and is not slowed down.

The index and the progress are kept in `./tiles-prefill` (`--state-dir`): run the script again after a stop and it goes on from there. A tile that fails is asked again by the next run; after 5 errors in a row, the script stops. After emptying the cache, delete `./tiles-prefill/*.done` too.

### Rate limiting

`nginx.conf` limits `POST /api/auth/register`, `POST /api/auth/reset-password` and `POST /api/auth/discord/signup/link` per client IP (a burst of 6, then 1 per minute; beyond that, `429`).

`POST /api/auth/login`, `POST /api/auth/reset-password/confirm` and `GET /api/auth/discord/authorize` share a looser limit: a burst of 11, then 10 per minute.
The client IP is read from `X-Forwarded-For`, trusted only when the request comes from a private address (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), which is the case of a reverse proxy on the `webproxy` Docker network.
If your reverse proxy reaches nginx from a public address, add it with `set_real_ip_from` in `nginx.conf`, otherwise all clients share the same limit.

## Updating

```bash
./update.sh
```

The script runs four steps:

1. `git pull --ff-only` of the cloned repository, so that `nginx.conf`, `docker-compose.yml` and the scripts follow the images. If the pull fails (local changes, a branch that has diverged from `origin`, no network, or a clone not on a branch, e.g. checked out on a tag), the script stops before touching any container and says what to check. When the pull changes `update.sh` itself, the new version runs.
2. `docker compose pull` and `docker compose up -d --remove-orphans`, as before. Migrations run automatically on startup.
3. Recreates (`--force-recreate`) the services that mount a single file of this folder (today: `nginx` with `./nginx.conf`, `./nginx-tiles.conf` and `./nginx-tiles-http.conf`), only when that file differs from the one last applied. The mounted files are read from `docker-compose.yml` (and `docker-compose.override.yml` if present); folder mounts such as `./uploads` see changes without that.
4. Removes the old images of the site, which lose their tag when a newer one is pulled (about 130 MB per deployment). Only untagged images carrying the label `org.opencontainers.image.source=https://github.com/VEAF/website-2026` go: tagged versions, images used by a container and those of the host's other projects stay. If this step fails, the script only warns.

Step 3 is needed because a file mounted on its own is bound to its inode: `git pull` replaces the file, and the container keeps the old content, even after `nginx -s reload`.

The fingerprints of the applied files are kept in `.mounts.sha256` (ignored by Git), written only once the services are recreated: a run that failed is retried by the next one, and running the script twice in a row changes nothing. Without this file (first run, or after deleting it), there is no fingerprint to compare with: every service that mounts a file (today `nginx`) is recreated once.

If the deploy files are not a Git clone, `UPDATE_SKIP_PULL=1 ./update.sh` updates the images only.

## Architecture

```mermaid
graph TD
    Internet -->|HTTPS| nginx-proxy["nginx-proxy<br/>(external reverse proxy)"]

    subgraph net_webproxy ["webproxy network"]
        nginx-proxy --> nginx["nginx<br/>(alpine)"]
    end

    subgraph net_default ["default network"]
        nginx -->|"/api/*"| backend["backend<br/>FastAPI"]
        nginx -->|"/*"| frontend["frontend<br/>Vue 3 + nginx"]
        nginx -->|"/srs/ws (WebSocket)"| gateway["srs-gateway<br/>(VEAF SRS gateway, external)"]
    end

    subgraph net_database ["database network"]
        backend --> postgres["PostgreSQL 16<br/>(external)"]
    end
```

## Troubleshooting

**Backend won't start** — Check `docker compose logs backend`. Most common issue: database not reachable. Verify `DATABASE_URL` and that the `database` network is correctly set up.

**502 Bad Gateway** — The backend may still be starting. Wait for the health check to pass: `docker compose ps` should show `healthy` status.

**Migrations fail** — Ensure the database user has CREATE/ALTER privileges on the target database.
