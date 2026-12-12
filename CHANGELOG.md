## next release

- FIXED admin - a Discord role can give several website roles (for instance RADIO and the campaign map's pilot role): the unique constraint of `discord_role_mapping` is now on the pair (`discord_role_id`, `role`) instead of `discord_role_id` alone, and only the exact same pair is refused (`409`). Migration `6c2e9a4d1b53`; its downgrade refuses, with the Discord roles concerned, while a Discord role holds several rows (the old constraint cannot hold two); remove the extra rows by hand first (VEAF/website-2026#271)
- ADDED campaign - the zone label on the map reads "WP2 - Minakh" (the waypoint of the pilots' flight plan, then the name) and the name alone for a zone with no waypoint; the popup and the tables are unchanged
- ADDED campaign - the pilot who talks on the radio is highlighted on the map (a green pulsing halo and a microphone, red on the guard as under the radio) while a radio of the live radio hears him: the SRS name is matched to the pilot's name exactly, then without case or edge spaces; a speaker with no match, a radio listening to another server, or a controller on SRS alone highlights nothing. Only the frequencies tuned in the page are heard (VEAF/website-2026#270)
- FIXED campaign - the map's radio panel went under the panels' rail on the right (Objectifs, Missions, Pilotes…), and past the workspace at the width of a page: it now stays inside the map, left of the rail, whatever the window's width, with fewer columns or a scroll bar when the room runs out (1280x720, six radios: panel's right edge at 1208 px, rail at 1216 px, four columns; it was 1272 px, under the rail)
- CHANGED radio - the radios sit side by side on a wide screen and stack on a narrow one, on the `/radio` page and in the campaign map's radio tool; the tool's panel grows wider with the radios up to the window, its height is bounded and it scrolls (1280x720, three radios: 474 px high instead of 592 px with a scroll bar)
- CHANGED radio - a "Synthèse" button on each radio sends a text-to-speech message on that radio's frequency and modulation, for the coalition chosen; it replaces the single text-to-speech form of the map's radio tool (the `/radio` page keeps its full form)
- ADDED campaign - in the ranking of the Pilotes panel, a pilot in flight now has a small plane (matched by name with the players in flight), and a click on him also centres the map on his aircraft
- ADDED campaign - map tile cache: the Plan (OpenStreetMap), Relief (OpenTopoMap) and Olympus tiles go through the site's nginx (`/tiles/...`, `deploy/nginx-tiles.conf`, kept in `deploy/tiles-cache`, 2 GB at most); OSM tiles follow OSM's caching headers as its tile policy requires, OpenTopoMap and Olympus tiles stay 30 days; Esri's satellite tiles stay direct, Esri's terms granting no caching
- CHANGED campaign - the SAM icon is a missile launcher drawn for the map (a pointed missile with swept fins on its rail, above a two-axle carriage); Font Awesome's rocket read as a fish
- ADDED campaign - a sleeping zone shows without a click, for every profile: dashed border, a small moon on its icon, a legend in the corner of the map, and "Zone endormie" on hover; the game master also reads on hover why an awake zone is awake (front zone or target of a sortie, enemy player near, enemy aircraft or vehicle near), from the zone's `wake_reason` written by VMCT, which the backend drops below the game master's view
- ADDED radio - "Canal" list per radio: the named channels of the running mission's radio plan (Magic, Texaco, the flights, airfields, carriers, JTAC, beacons), by heading and filtered by the coalition chosen, then the airfields' DCS VHF; the radio shows the name of its coalition's channel, or "Manuel". New route `GET /api/radio/presets?server_name=` (same right as the radio, bot's answer kept 15 s, `503` when the bot does not answer, `404` when it does not know the server; same `404` on `/api/radio/airbases`). Needs VEAF/DCSServerBot#9 (plugin `srsgateway`), VEAF/VEAF-Servers#55 (Caddy) and missions rebuilt with VEAF-Mission-Creation-Tools (`veafRadioPresets`); until then the list keeps the airfields and says the mission publishes no channel
- ADDED campaign - "Radio" button in the panel of an airfield, an aircraft or a support aircraft of the map, while the live radio listens to the campaign's server: an airfield tunes the selected radio to its VHF, an aircraft follows its pilot in SRS (by player name) or else tunes its flight's UHF when the mission publishes it, a support aircraft tunes its frequency. Players' and support aircraft now open the coordinate panel on a click
- ADDED campaign - "Radio en direct" tool in the map's toolbar (users with the radio right): a panel to open and hide with the live radio of the campaign's server and the text-to-speech message on that server; hidden, the sound and the push-to-talk key keep working
- CHANGED radio - one live radio session for the `/radio` page and the campaign map: going from one to the other keeps the connection and the settings; any other page of the site stops the sound and closes the session
- ADDED radio - push-to-talk key chosen by the user ("Changer", then the key; the space bar by default), kept in the browser; keys 1 to 0 stay for choosing the radio
- ADDED radio - "Suivre un pilote": the web radios take the frequencies, guard watch and coalition of a human pilot in SRS and follow his changes live; a change by hand or "Ne plus suivre" stops it. Needs the gateway's protocol 3 (VEAF-SRS-Gateway, `pilots` message); with an older gateway the list stays empty
- ADDED radio - airfield presets: per radio, the VHF frequencies of the airfields of the running mission (`GET /api/radio/airbases`, read from DCSServerBot's `/airbases`, kept 15 s, same right as the radio). In production the VEAF-Servers Caddy must let `/serverapi/airbases` through
- ADDED campaign - one icon per ground unit family on the map, friendly and enemy, coloured by side: SAM (a missile), AAA (a twin gun), heavy armour (a tank), light vehicle (a pickup), infantry (a soldier), other (crosshairs); the family is named in the unit's tooltip and panel (FR/EN). The mission writes the family (`role`); a unit without it keeps today's icon until the campaign mission is rebuilt with VEAF-Mission-Creation-Tools#1453. Advanced pilots get it once VEAF/DCSServerBot#8 is deployed
- FIXED campaign - the map page kept Firefox's extensions process busy with 1Password on (~100 % of a core): the top bar no longer changes every second (the countdown to the next refresh is a ring drawn by CSS, the age of the data is read every 10 s, the FR/EN selector no longer gets its value rewritten at each render), the layer control is no longer rebuilt at each redraw (every second in real time), and every field of the workspace tells password managers to ignore it (`data-1p-ignore`, `autocomplete="off"`). Idle page: 1 DOM change in 10 s instead of 50
- CHANGED campaign - the game master's profile menu fits the top bar: the profile selector has the bar's style (like FR/EN), and "Personnalisation" is a sliders icon opening a floating panel (like the settings) instead of a white box unfolding in the bar; below 1280 px the level label and the Temps réel switch show their icon only, so the bar no longer overflows at the width of a page
- ADDED campaign - "Temps réel" button for the game master in the top bar of the campaign workspace: the players' aircraft move every second and the ground units every 3 seconds, through a 60 s lease on the bot that the page renews every 30 s while the switch is on and the tab visible; a capture reloads the zones at once. New routes `POST /api/dcsbot/campaigns/<key>/live/lease` and `GET /api/dcsbot/campaigns/<key>/live`, game master only (403 otherwise). Needs VEAF/DCSServerBot#7 and a campaign mission built with VEAF-Mission-Creation-Tools#1446
- CHANGED campaign - one workspace at two sizes: the campaign page shows the same top bar, tools and side panels as the full-screen page, at the width of a site page, and a button widens it to the whole page under the site header (in the same tab; the browser's back button goes back). `/campaign/<key>/fullscreen` now opens the widened page, with the site header and menus (it used to be a bare page opened in a new tab). The old compact page and its "Carte plein écran" buttons are gone
- CHANGED campaign - the view level is a label (an eye, no longer a padlock pill that looked like a button) with a tooltip saying what the user's role lets them see (FR and EN); it is shown once, no longer repeated at the end of the bar for a visitor
- FIXED campaign - the base map was invisible (tiles drawn 0px wide): the map's changing classes (label level, tool) rewrote the Leaflet container's `class` and wiped `leaflet-container`, so Tailwind's `img { max-width: 100% }` crushed the tiles; those classes now sit on a wrapper
- FIXED deploy - `update.sh` also updates the deploy files: it runs `git pull --ff-only` of the cloned repository first (and stops, before touching any container, with the likely cause when the pull fails), then pulls the images as before, then recreates the services that mount a single file (`nginx` with `nginx.conf`) when that file changed since the last applied one; a `nginx.conf` change was ignored until now, since the clone stayed on an old release and a file mount keeps the old file even after a pull
- ADDED radio - "Radio en direct" works several radios like SRS's AWACS panel: a selected radio (keys 1 to 0, the space bar talks on it), a guard watch per AM radio (243.0 in UHF, 121.5 in VHF; a voice heard on it shows in red), simultaneous transmission on ticked radios (one SRS packet with one segment per frequency, the selected radio plus 3 at most), and a "Garde" button to talk on the guard, admins only (off with the reason for others). Needs the gateway's protocol 2 (VEAF-SRS-Gateway PR 7): with an older gateway the page keeps to one radio per transmission, without guard, and says so
- ADDED radio - "Radio en direct" sounds like the SRS client: radio effects (ARC-210 filters, background noise by band, NATO tone on FM, start and end clicks) and an automatic gain per speaker (Speex AGC with SRS's settings), each with a box, both on by default and kept in the browser
- CHANGED radio - "Radio en direct" microphone set like the SRS client's: noise suppression kept, automatic gain and echo cancellation off; a box "Annulation d'écho (haut-parleurs)" turns echo cancellation on for a listener on loudspeakers (off by default, kept in the browser)
- ADDED radio - "Radio en direct" on the `/radio` page: listen and talk on SRS frequencies from the browser through the VEAF SRS gateway (WebSocket `/srs/ws` forwarded by nginx, single-use ticket from `POST /api/radio/live`); up to ten radios with volume and left-right position, push-to-talk per radio or with the space bar, who is talking on each radio; pilots see the user as `WEB <nickname>`. Same right as the messages (`ROLE_RADIO` or admin, not banned); transmitting on the guard is for admins; a radio ban also closes the live session, and a session lasts at most 2 h before the page reconnects with a new ticket (right checked again); the ticket travels in the first WebSocket message, never in a URL. Needs a browser with WebCodecs
- ADDED campaign - the full-screen page (`/campaign/<key>/fullscreen`) gets the old SITAC's tool box: a top bar (campaign, level, each side's credits and stock, freshness of the data with a countdown and a click to refresh, FR/EN selector, profile), a **ruler** (NM and km, true bearing, flight time at a cruise speed), **markpoints** kept per campaign in the browser, **settings** (coordinate format DMS, DDM or decimal degrees, cruise speed, distance unit), and a rail of side panels: objectives with capture progress, missions (also drawn on the map), pilots (players in flight, success board, sortable ranking, a pilot's sheet), ejected pilots with the credits lost, supply, markpoints, and sortable tables of zones, players and missions; labels follow the zoom
- CHANGED campaign - the campaign page stays compact (map, resource line, profile) with a "Carte plein écran" button; its supply, missions and players lists moved to the full-screen page's panels
- CHANGED campaign - a convoy's truck stands at the convoy's progress (its lead vehicle projected on the route) instead of a fixed place; when two convoys of one side head to the same zone, the truck stays at two thirds of the route and its tooltip says the place is estimated
- ADDED radio - servers page: a "Message radio" icon on each server, for users who may send (`ROLE_RADIO` or admin, not banned), opens `/radio?server=<DCS server name>` with that server already picked; an unknown name is ignored
- ADDED menu - new menu item type "Message radio" (`TYPE_RADIO = 14`) pointing to `/radio`; the backend only sends it to users who may send radio messages, whatever restriction level the item has
- FIXED menu - the menu reloads on login, logout and when the radio right changes; it was only loaded when the app started, so items for members (or for radio senders) only showed after reloading the page
- REMOVED campaign - the "Message radio" button of `/campaign`: that page is rarely shown (the menu opens the map directly) and the radio serves every VMCT mission, not only the campaign
- ADDED radio - "Message radio" page (`/radio`, reached from the servers page and from a menu item): a typed message (DCS server, one or more frequencies with AM/FM, coalition, text up to 1000 characters, optional voice) is spoken on SRS by the VEAF SRS gateway (`POST /say`, channel `web`); the SRS port comes from the server's SRS extension in DCSServerBot; the gateway's refusals become clear messages (queue full, SRS server not connected...)
- ADDED roles - new `ROLE_RADIO` (sending radio messages; `ROLE_ADMIN` includes it), given by hand or from a Discord role in Administration > Rôles Discord
- ADDED admin - "Messages radio" log: author, date, server, frequencies, coalition, text and the gateway's answer of every message sent
- ADDED system - `SRS_GATEWAY_URL` and `SRS_GATEWAY_KEY`; either empty = radio messages disabled
- ADDED radio - radio bans: "Bannir" on each line of Administration > Messages radio (reason, for good or until a date) and an Administration > Bannis radio page (active bans, past ones on demand, "Lever"); a ban wins over `ROLE_RADIO`, even when Discord gives the role back; an admin cannot be banned; the banned user sees "Vous n'avez pas accès à la radio" without the reason and loses the radio buttons of the servers page and the "Message radio" menu item
- ADDED radio - send limit: 5 messages a minute per user (`RADIO_RATE_LIMIT_PER_MINUTE`, `0` = no limit), counted on the message log; admins are exempt; beyond, "Trop de messages, réessayez dans une minute"
- CHANGED radio - the voice is picked in a list ("Voix par défaut (française)", "Française, femme", "Anglaise (britannique), femme") given by the backend (`VOICES` in `srs_gateway.py`); a voice outside the list is refused (400)
- ADDED radio - guard, admins only: box "Émettre aussi sur la garde" (UHF 243.0 AM, VHF 121.5 AM or both), added to the frequencies without duplicates; any frequency within 1 kHz of a guard frequency is refused to non-admins; the admin log marks the messages that went out on the guard
- CHANGED campaign - a paused server (`Paused`: empty mission, time stands still, nothing is saved) no longer shows "Données figées", which looked like a breakdown: the page and the full-screen map say "Serveur en pause : la carte reprendra dès qu'un joueur se connecte (dernière sauvegarde : ...)"; the frozen-data line stays for a running server with an old save
- CHANGED campaign - profile selector (Public, Pilote avancé, Maître de jeu, up to the user's real level; none for a visitor) and "Personnalisation" menu listing the capabilities of the profile, each one tickable (Pilote avancé: players' units, detected enemy units, players' supply; Maître de jeu adds undetected enemy units, enemy supply network, enemy resources). Every page load opens on Public (the profile and the ticked boxes live in the page for the visit, the 30 s refresh keeps them, nothing is stored); the profile only filters on the client what the server already sent for the real role, with the backend's own rules, so a game master no longer sees everything at once. The level line keeps the real level and a lower profile is flagged "Aperçu"
- ADDED campaign - the map remembers, in the browser (`localStorage` key `campaign-map-prefs`, all campaigns, also on the full-screen tab, never on the account), the base map and the data layers switched off, across the 30 s refresh and reloads; an unreadable value, an unknown layer or a missing base map gives the default
- FIXED campaign - the links between zones were invisible on the light base maps (Plan, and Relief/Olympus): a pale grey line is now drawn over a white halo as a dark dashed line, readable on Satellite, Plan, Relief and Olympus
- ADDED campaign - base maps of the old SITAC are back: **Relief** (OpenTopoMap) and **Olympus**, the DCS Olympus tiles of the campaign's theatre (Caucasus, Syria, Persian Gulf, Mariana Islands, Mariana Islands WWII, Nevada, Normandy, Germany Cold War); a theatre without known tiles gets no Olympus entry
- CHANGED servers - the campaign map icon on the servers list and on the server page opens the map of the server's campaign directly; with no campaign found, several, or the bot unreachable, it still opens the list of campaigns
- ADDED campaign - role ladder for the campaign map: `ROLE_CAMPAIGN_MAP` (visitor), new `ROLE_CAMPAIGN_ADVANCED` (advanced pilot, units layer and supply panel, blue only) and `ROLE_CAMPAIGN_GAMEMASTER` (both sides, asks the bot for `full`); the backend picks the view from the highest role and trims units and red resources below the right level. `ROLE_CAMPAIGN_MAP` now gives the `public` view (it used to give `full`)
- ADDED campaign - click a unit or a zone: panel with its coordinates in degrees-minutes-seconds and in MGRS (as DCS wrote it), copied in one click
- CHANGED campaign - the public view no longer carries `supply` at all (it is kept for advanced pilots), and the supply layer only exists when the view carries it
- ADDED campaign - supply layer and panel read the bot's real shape: each delivery drawn along its `route`, with its `cost` (resource points), its `eta` ("about" for a road convoy), how it travels (convoy, staged convoy, helicopter, or a timer that moves no vehicle) and its phase in words; a cut-off route shows as cut off
- ADDED campaign - full-screen map: a button on the map opens it alone in a new tab (`/campaign/<key>/fullscreen`), filling the window, same view level, layers and refresh
- FIXED campaign - a coordinate that rounds to zero no longer shows as south or west (`S 00°00'00.00"`)
- FIXED campaign - an expired or invalid token on the campaign map is a 401 (refreshed and retried by the page) instead of a silent fall back to the public view 15 min after opening it; no token still gives the public view
- ADDED campaign - the map shows the level it displays (public, advanced, game master); the full-screen tab also shows when the data is frozen or the refresh failed
- ADDED campaign - the players' side follows the block's `player_side` (`blue` or `red`, blue when absent): resources and supply of that side are the ones kept below the game master, and the page labels them "your side" and "enemy"
- ADDED campaign - `/campaign` page: the dynamic campaign map (SITAC) drawn by the site from DCSServerBot's campaign plugin (`/serverapi/campaign/*`): zones, front line, territory, connections, convoys, support tracks, players, bullseye. Visible to everyone in a public view; players, tankers, garrisons, credits and missions only for users holding the new `ROLE_CAMPAIGN_MAP` (the backend picks the view, a visitor cannot ask for more)
- ADDED roles - admin page "Rôles Discord": maps a Discord role id to a website role (only `ROLE_CAMPAIGN_MAP` can be mapped, never admin); a mapped role is granted or removed at login and every hour from the member's roles on the VEAF Discord server (needs a linked Discord account; a Discord outage never removes a role)
- CHANGED servers - the SITAC link of a server opens the site's campaign page; the admin field "SITAC URL" is optional and no longer followed
- ADDED servers - weekly flight hours, flight hours by hour of day and most flown aircraft of a server, from DCSServerBot's site statistics
- ADDED profile - pilot log book from DCSServerBot: time per aircraft, K/D standing, carrier record, and the last sessions (members only)
- ADDED leaderboard - new `/leaderboard` page (criterion, period, pages) over all VEAF servers, and a "Classements" menu item type
- ADDED players - every hour (and at startup), a site account logged in with Discord is linked to its DCS player when the pilot ran `/linkme` in DCSServerBot (latest DCS account seen when several); an existing link is never replaced, a player already linked to another account is left to the admin
- ADDED profile - "Lier mon Discord" button: a logged-in member links their Discord account to their site account, whatever its email; refused when this Discord is already on another account (an admin merges them)
- CHANGED login - after a login with Discord that creates a new account, the site tells the user to log in with their password and link Discord from their profile if they already had an account
- CHANGED leaderboard - a pilot with a site account shows their site nickname, the DCS name in a tooltip
- FIXED pages - markdown was shown without styles (flat headings, lists without bullets, no spacing): the `prose` class had no Tailwind typography plugin behind it; also fixes event descriptions and the editor preview


## 2.4.0

- ADDED pages - restrict a page to Discord roles (`discord_roles`): the user also needs one of them on the VEAF Discord server, read by the site's bot; pages a user cannot open are hidden from the menu
- ADDED system - API key for the pages admin endpoints (`API_PAGES_KEY`, sent as `X-API-Key`), used by VEAF-Servers to publish doc pages
- CHANGED opengraph - link previews no longer quote the content of a restricted page
- REMOVED teamspeak - TeamSpeak page, menu item type and server scan: VEAF no longer uses TeamSpeak (voice goes through Discord, and SRS in flight); `/teamspeak` now redirects to `/discord`


## 2.3.0

- ADDED profile - DCS game statistics of the pilot, from DCSServerBot (#181)
- ADDED servers - link to the Foothold SITAC of a server, configured in admin (#182)
- ADDED system - send an API key to DCSServerBot (`API_DCSSERVERBOT_KEY`)
- ADDED system - per-IP rate limit on sign-up and password reset (nginx)
- CHANGED recruitment - history and events restricted to members, admin-only event types reserved to admins
- CHANGED system - image conversion on upload no longer blocks the server
- FIXED calendar - cadets could not register to events open to cadets and members (#199)
- FIXED calendar - copying an event dropped its image (#190)
- FIXED auth - login failed with a server error when the stored password was not a bcrypt hash (#183)
- FIXED system - frontend container always reported unhealthy (healthcheck reached localhost over IPv6)
- FIXED calendar - a deleted event is no longer served by its detail page
- FIXED files - an unreadable or oversized image upload is rejected with a clear error
- REMOVED system - reCAPTCHA setting, which was never checked


## 2.2.0

- ADDED calendar - display the terrain header image on events without a custom image
- ADDED admin - manage DCS players UCID
- CHANGED calendar - event badge now refreshes on its own (30s tick), closing votes on time
- FIXED calendar - time remaining before event start rounded up to whole days ("dans 1j" for an event 1 hour away), now shown as days, hours or minutes


## 2.1.1

- FIXED system - HTML and JS frontend caches causing failures
- FIXED system - cleanup old docker images on registry

## 2.1.0

- ADDED roster - BMS section (available also from Landing page)
- ADDED roster - display module popularity (progress bar) for each module
- ADDED calendar - planning view (default for mobile)
- ADDED calendar - open graphs metadata (thumbs & message when copy&paste link into discord)
- ADDED favicon
- ADDED login/logout notifications
- ADDED licence about code and content
- ADDED admin - track files sizes
- CHANGED system - optimize docker image size
- FIXED roster - modules count
- FIXED system - customer deploy stack name
