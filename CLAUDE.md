# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

VEAF Website 2026 — community web app for the Virtual European Air Force (DCS World flight sim group). Migrated from Symfony 5.4 (source at `/home/debian/veaf/website`). UI language is **French**.

## Tech Stack

- **Backend**: FastAPI (Python 3.12), SQLAlchemy 2.0 async, PostgreSQL 16 (asyncpg), Alembic migrations
- **Frontend**: Vue 3 (Composition API) + TypeScript + Vite 6 + Tailwind CSS 4 + Pinia stores
- **Infra**: Docker Compose, Nginx reverse proxy, single uvicorn worker (for in-memory cache consistency)

## Project Tree

```
.
├── CLAUDE.md                          # Instructions for Claude Code
├── README.md
├── docker-compose.yml                 # 4 services: backend, frontend, nginx, postgres
├── backend/
│   ├── Dockerfile
│   ├── entrypoint.sh                  # Container entrypoint (migrations auto-run)
│   ├── pyproject.toml / uv.lock       # Python dependencies (uv)
│   ├── alembic.ini
│   ├── alembic/
│   │   └── versions/                  # Migration files
│   ├── app/
│   │   ├── main.py                    # FastAPI entry point
│   │   ├── config.py                  # Pydantic Settings (env vars)
│   │   ├── database.py                # Async engine, session, get_db()
│   │   ├── console.py                 # CLI entry point (Typer)
│   │   ├── api/                       # Route handlers (/api prefix)
│   │   │   ├── router.py              # Mounts all routes
│   │   │   ├── auth.py                # Login, register, refresh, password reset
│   │   │   ├── users.py, calendar.py, modules.py, pages.py, servers.py, ...
│   │   │   ├── replays.py             # Tacview replays: a member sees only their own flights (UCID), ROLE_REPLAYS_ALL everything; signed link, streamed file
│   │   │   ├── cadets.py              # The Discord role « Cadet VEAF » given or taken back: ROLE_CADETS or admin, that role only
│   │   │   ├── mission_upload.py      # A .miz sent to a DCS server through the bot: ROLE_MISSION_UPLOAD or admin, servers ticked by the admin, each upload logged
│   │   │   ├── sitac_bot.py           # The SITAC's recording from Discord and the DCS chat: the bot's sitac plugin, its own key (SITAC_BOT_KEY)
│   │   │   ├── sitac_replay.py        # The SITAC's player: list of the recordings (D10 read rule), windows of a recording or a buffer, its radio
│   │   │   ├── sitac_recordings_admin.py # ROLE_SITAC_RECORDINGS_ADMIN: export (signed link, streamed zip), import (checked), delete, keep
│   │   │   └── admin_users.py, admin_events.py, admin_modules.py, ...
│   │   ├── auth/                      # Auth layer
│   │   │   ├── jwt.py                 # Token creation/validation
│   │   │   ├── password.py            # Hashing (bcrypt)
│   │   │   ├── dependencies.py        # get_current_user, require_admin, ...
│   │   │   └── permissions.py         # Voter-pattern permission checks
│   │   ├── models/                    # SQLAlchemy 2.0 ORM models
│   │   │   ├── user.py               # User, UserModule
│   │   │   ├── module.py             # Module, ModuleRole, ModuleSystem
│   │   │   ├── calendar.py           # CalendarEvent, Flight, Slot, Choice, Vote, Notification
│   │   │   ├── content.py            # Page, PageBlock, MenuItem, Url, File
│   │   │   ├── dcs.py                # Server, Player, DcsBotSyncState
│   │   │   ├── recruitment.py        # RecruitmentEvent
│   │   │   ├── radio.py              # RadioMessage (log of radio messages sent to the SRS gateway), RadioBan
│   │   │   └── sitac_recording.py    # SitacRecording (index of the recording folders), schedules, log
│   │   ├── schemas/                   # Pydantic v2 DTOs
│   │   │   ├── auth.py, user.py, calendar.py, content.py, dcs.py, ...
│   │   │   └── header.py, module.py, roster.py
│   │   ├── services/                  # Business logic
│   │   │   ├── dcsbot.py             # DCS bot integration (also relays the Tacview replays, /api/v1/replays)
│   │   │   ├── replay_radio.py       # The recorded SRS radio inside a Tacview download: a zip, one track per side, named for Tacview's own sync
│   │   │   ├── acmi_bookmarks.py     # A Tacview bookmark per radio transmission, written into the .acmi as it streams (text or .zip.acmi)
│   │   │   ├── replay_clock.py       # Where a Tacview file's time lies on the real clock despite the server's pauses (the bot's serverstats rows)
│   │   │   ├── player_link.py        # Link site accounts to DCS players through Discord
│   │   │   ├── accounts.py           # Two accounts of the same person merged into one
│   │   │   ├── discord_roles.py, discord_role_sync.py, discord_status_sync.py  # The Discord roles read by the bot, the site's roles and the status (guest, cadet, member) that follow them
│   │   │   ├── calendar.py, event_view.py  # Recurring events and copies; an event as the API answers it
│   │   │   ├── discord_voice.py      # Discord voice channels (Gateway bot)
│   │   │   ├── srs_gateway.py        # VEAF SRS gateway client (radio messages, SRS port from the bot, recorded radio and its mix)
│   │   │   ├── radio_rules.py        # Who may send (role + ban), radio bans, send limit, guard frequencies
│   │   │   ├── campaign_history.py   # Campaign save history read from the bot's folder (CAMPAIGN_SAVES_DIR, read-only)
│   │   │   ├── sitac_recorder.py     # The SITAC's recorder: buffer of the last 2 h of flight (paused when nobody is on), recorder by hand, schedules, master switch (FEAT-SITAC-FLIGHT-RECORDING)
│   │   │   ├── sitac_store.py        # The files of a recording = the export format: manifest, gzip JSON-lines chunks, radio
│   │   │   ├── sitac_archive.py      # A recording's zip: written as a stream (export), checked then unpacked (import, D18)
│   │   │   ├── sitac_objects.py      # The SITAC's objects (zones, notes, cards) as recorded, and the hook the routes call on a change
│   │   │   ├── sitac_radio.py        # The SRS radio of a saved recording, copied from the gateway
│   │   │   ├── sitac_demo.py         # A made-up recording (three views, a pause, objects, radio) for the tests and `sitac demo`
│   │   │   └── sun_position.py       # Sun position calculations
│   │   ├── commands/                  # CLI commands (Typer)
│   │   │   ├── database.py           # create, fixtures
│   │   │   ├── import_yaml.py        # YAML data import
│   │   │   ├── sitac.py              # `sitac demo`: a made-up SITAC recording or buffer, for a development database
│   │   │   └── maintenance.py        # Maintenance tasks
│   │   ├── tasks/                     # Background tasks
│   │   │   ├── scheduler.py          # Task scheduler
│   │   │   ├── calendar_auto.py      # Recurring calendar events
│   │   │   ├── player_link.py        # Hourly account linking (DCSServerBot /getuser)
│   │   │   ├── discord_role_sync.py  # Hourly: the roles and the status that Discord gives
│   │   │   └── sitac_recording.py    # Retention of the saved SITAC recordings
│   │   └── utils/
│   │       └── cache.py              # In-memory TTLCache
│   ├── fixtures/                      # YAML seed data
│   │   ├── users.py, modules.py, calendar.py, content.py, ...
│   │   └── reference.py, user_modules.py
│   ├── tests/
│   │   ├── conftest.py               # Pytest fixtures (SQLite in-memory DB)
│   │   ├── factories.py              # factory-boy model factories
│   │   ├── unit/                     # Unit tests
│   │   │   ├── test_permissions.py, test_sun_position.py, test_user_model.py
│   │   │   └── services/test_dcsbot.py, test_email.py
│   │   └── integration/api/          # Integration tests (HTTP)
│   │       ├── test_auth.py, test_admin_users.py, test_admin_events.py, ...
│   │       └── test_calendar_events.py, test_calendar_writes.py, test_urls.py, ...
│   ├── uploads/                      # User-uploaded files
│   └── var/                          # Runtime data (logs, etc.)
├── frontend/
│   ├── Dockerfile
│   ├── nginx.conf                    # Production Nginx config
│   ├── package.json / package-lock.json
│   ├── vite.config.ts                # Vite config (@ alias, proxy)
│   ├── eslint.config.js              # ESLint flat config (Vue essential + TypeScript)
│   ├── tsconfig.json
│   ├── index.html                    # SPA entry HTML
│   ├── public/                       # Static assets (images, favicon)
│   ├── bench/                        # Campaign map bench: fake live feed and in-page probe (README.md)
│   └── src/
│       ├── main.ts                   # Vue app bootstrap (Pinia, Router, Toast)
│       ├── App.vue                   # Root component (ConfirmModal mounted here)
│       ├── api/                      # Axios API clients
│       │   ├── client.ts             # Base Axios instance (JWT injection, 401 refresh)
│       │   ├── auth.ts, admin.ts, users.ts, calendar.ts, modules.ts, ...
│       │   ├── pages.ts, servers.ts, files.ts, urls.ts, recruitment.ts, roster.ts
│       │   └── siteInfo.ts           # GET /api once per page load (version, Discord support URL, Esri key)
│       ├── stores/                   # Pinia stores (Composition API)
│       │   ├── auth.ts, calendar.ts, menu.ts, header.ts
│       ├── composables/              # Vue composables
│       │   ├── useConfirm.ts, useToast.ts, useMarkdown.ts, useRosterHelpers.ts
│       │   ├── usePaginatedList.ts, useStoredRef.ts, useTable.ts  # the admin's lists, what the browser remembers, a table sorted and filtered in the page
│       │   ├── useReplayPlayback.ts, useTimeshift.ts  # the SITAC player's core, and the timeshift of a live map
│       │   ├── useReplayGlide.ts     # a replay's aircraft moved at each frame of the screen, between two recorded frames
│       │   └── usePageWidth.ts       # a content page's width, wide or narrow, one choice for every page kept in the browser
│       ├── components/
│       │   ├── layout/               # AppHeader, AppFooter, NavMenu
│       │   ├── ui/                   # Shared: ConfirmModal, ChoiceModal, MarkdownEditor, ...
│       │   ├── home/                 # HeroBanner, ModuleCard
│       │   ├── admin/                # MenuTreeView, MenuTreeNode, MenuListView
│       │   ├── roster/               # RosterModuleList, RosterModuleDetail, RosterPilotsList
│       │   ├── replays/              # The Replays page's tabs: Tacview, SITAC, « Par mission » (ReplaysView holds them)
│       │   └── recruitment/          # AddActivityModal
│       ├── views/                    # Page-level components
│       │   ├── HomeView, LoginView, RegisterView, CalendarView, ...
│       │   ├── RosterView, ServersView, MapView, MetricsView, ...
│       │   └── admin/                # DashboardView, UsersView, ModulesView, PagesView, ...
│       ├── router/                   # Vue Router (index.ts)
│       ├── types/                    # TypeScript interfaces
│       │   ├── api.ts, user.ts, calendar.ts, module.ts
│       ├── constants/                # Shared constants: modules.ts, roles.ts (the site's roles and their labels)
│       ├── utils/                    # Utilities (format.ts, keyedLayer.ts: the campaign map's symbols updated in place; esriImagery.ts: the Satellite base map, radioColours.ts: one colour per radio of the live radio, sitacLocal.ts: a SITAC recording's zip read in the browser, D19; fallbackTiles.ts: a failed base-map tile shows the one of a lower zoom; radioTimeline.ts: the radio traffic drawn on the SITAC's time bar, replayMotion.ts: where a replay's aircraft are between two recorded frames)
│       └── assets/css/               # Tailwind layers + custom components
├── nginx/
│   └── default.conf                  # Dev reverse proxy config
├── deploy/                           # Production: its own docker-compose.yml, nginx, update.sh (README.md)
├── scripts/                          # Docker helper scripts
│   ├── alembic.sh, console.sh, python.sh, uv.sh, npm.sh
│   ├── start.sh, stop.sh, build.sh, upgrade.sh
│   └── dev/
│       ├── fixtures.sh               # Migrations + seed data
│       ├── test.sh                   # Run backend tests
│       └── convert-webp.sh           # Image conversion
└── doc/                              # Documentation
    └── migrate_from_legacy_website_v1.md
```

## Common Commands

### Docker (primary development method)
```bash
docker compose up                    # Start all services → http://veaf.localhost
docker compose up backend            # Start backend only
scripts/dev/fixtures.sh              # Run migrations + seed data
scripts/dev/test.sh                  # Run backend tests
scripts/alembic.sh revision --autogenerate -m "description"  # Create migration
scripts/alembic.sh upgrade head      # Apply migrations
scripts/uv.sh add <package>         # Add Python dependency
scripts/npm.sh install               # Install frontend dependencies
scripts/npm.sh add <package>         # Add frontend dependency
```

### Running commands inside Docker containers

Scripts in `scripts/` use `docker compose exec` (container running) or `docker compose run --rm` (container stopped).

**Backend** (service `backend`):
- `scripts/uv.sh <args>` — run `uv` (e.g. `scripts/uv.sh add httpx`, `scripts/uv.sh sync`)
- `scripts/alembic.sh <args>` — run `uv run alembic` (e.g. `scripts/alembic.sh upgrade head`)
- `scripts/python.sh <args>` — run `python` (e.g. `scripts/python.sh -m pytest`)
- `scripts/console.sh <args>` — run `python -m app.console` (e.g. `scripts/console.sh database fixtures`)
- Direct: `docker compose exec backend <command>`

**Frontend** (service `frontend`):
- `scripts/npm.sh <args>` — run `npm` (e.g. `scripts/npm.sh install`, `scripts/npm.sh add axios`)
- Direct: `docker compose exec frontend <command>`

### Backend (without Docker)
```bash
cd backend
uv sync                              # Install dependencies
uvicorn app.main:app --reload        # Dev server on :8000
pytest                               # All tests
pytest tests/unit/                   # Unit tests only
pytest tests/integration/            # Integration tests only
pytest -k test_name                  # Single test by name
ruff check .                         # Lint (the CI runs it)
ruff format app/                     # Format
python -m app.console database create    # Create tables
python -m app.console database fixtures  # Seed data
```

### Frontend (without Docker)
```bash
cd frontend
npm install
npm run dev                          # Dev server on :5173 (proxies /api to :8000)
npm run build                        # TypeScript check + Vite production build
npm test                             # Vitest
npm run lint                         # ESLint (the CI runs it, with vue-tsc -b and vitest run)
```

## Architecture

### Backend (`backend/`)

**Entry point**: `app/main.py` — FastAPI app with CORS middleware, lifespan events.

**Layers**:
- `app/api/` — Route handlers. All mounted under `/api` prefix via `app/api/router.py`
- `app/auth/` — JWT tokens (`jwt.py`), password hashing (`password.py`), FastAPI dependencies (`dependencies.py`), voter-pattern permissions (`permissions.py`)
- `app/models/` — SQLAlchemy 2.0 ORM models using `mapped_column` style
- `app/schemas/` — Pydantic v2 DTOs with `from_attributes = True`
- `app/commands/` — CLI commands (Typer). Entrypoint: `app/console.py`
- `app/services/` — Business logic, and what several routes answer the same way (`event_view.py`, `campaign_view.py`)
- `app/utils/cache.py` — In-memory TTLCache (cachetools) with async decorator
- `app/config.py` — Pydantic Settings from env vars
- `app/database.py` — Async engine, session factory, `get_db()` dependency

**Auth flow**: JWT access token (15min, Authorization header) + refresh token (7d, HttpOnly cookie). Dependencies: `get_current_user`, `get_optional_user`, `require_admin`.

**Key model conventions**:
- User status constants: 0=UNKNOWN, 1=CADET, 2=MEMBER, 3-8=OFFICE, 9=GUEST
- Members = status 2-8, Office = status 3-8
- Roles stored as comma-separated strings
- Use `selectinload()` for eager loading to prevent N+1

**Tests**: pytest + pytest-asyncio with SQLite in-memory DB. Fixtures in `tests/conftest.py`, factory-boy generators in `tests/factories.py`. Structure test bodies with `# GIVEN`, `# WHEN`, `# THEN` comments.

**Config**: `backend/.env` (copy from `.env.dist`). Key vars: `DATABASE_URL`, `JWT_SECRET`, `APP_URL`, `UPLOAD_DIR`.

**Pydantic schemas**: In Pydantic models, never use a mutable default value like `list` or `dict` directly. Use `default_factory=list` (via `Field(default_factory=list)`) instead.

**Ruff**: line-length=120, target Python 3.12.

**Tables: a sort and a filter on every column**: every table of the site, without exception, sorts and filters on each of its columns, as a spreadsheet does; only a column of buttons goes without (`kind: 'actions'`). Nobody has to ask for it, and a new column gets both. `views/tables.spec.ts` refuses a `<thead>` written by hand. A filter is never a field above the table too: a search field may stay there when it looks in several columns at once.
- Header: `components/ui/TableHead.vue` (with the column's menu, `ColumnMenu.vue`). It takes the `table` given by one of the two composables below, which take the columns (`Columns` of `utils/table.ts`: label, `kind` text/number/date/flag/actions, `value`, `order`, `format`, `unit`…). A number with a `format` is a measure (a size, a duration): its menu takes a range, not a list of values.
- Rows all in the page: `useTable(rows, columns, options)`, which cuts them in pages on demand. A list the backend only gives by pages, and which is short enough, is read whole first (`utils/readAll.ts`), as the Tacview files and the leaderboard are.
- List of the admin, paginated by the database: `usePaginatedList` (pages of 50, debounced search; a new sort, search or filter goes back to page 1; a late answer is ignored), `useStoredRef` for what the browser remembers, `ui/ListPagination.vue` for the page buttons. `paginatedLists.spec.ts` and `test_admin_lists_sorting.py` test every list: add a new one to their tables. Reference: `admin_users.py` / `UsersView.vue`.
- Backend of such a list: a `Table` of `app/utils/table.py`, whose columns have the names of the page's. The endpoint takes `skip`, `limit` (default 50, max 100), `search`, `sort` (`nickname`, or `-nickname` for the reverse) and `filters` (JSON, one condition per column: `in`, `out`, `has`, `from`, `to`), and answers `{ items: list[T], total: int }`; `GET <list>/values` gives the values of a column for its menu. The sort and the filters act on the whole list, never on the page alone.

### Frontend (`frontend/`)

**Entry point**: `src/main.ts` → creates Vue app with Pinia + Vue Router.

**Layers**:
- `src/api/` — Axios client (`client.ts`) with automatic JWT injection and 401 refresh. Endpoint modules: auth, users, calendar, modules, pages, servers
- `src/stores/` — Pinia Composition API stores: `auth`, `calendar`, `header`, `menu`
- `src/composables/` — Vue composables (e.g. `useConfirm` for confirmation modals)
- `src/components/ui/` — Shared UI components (e.g. `ConfirmModal`)
- `src/router/index.ts` — The routes (`campaignRoutes.ts` for the maps). Guards via route meta: `requiresAuth`, `requiresAdmin`, and one per right (`requiresCadets`, `requiresMissionUpload`, `requiresReplays`, `requiresReplaysPage`)
- `src/types/` — TypeScript interfaces for API responses
- `src/views/` — Page components (public + `admin/` subfolder)
- `src/components/layout/` — AppHeader, AppFooter, NavMenu
- `src/assets/css/main.css` — Tailwind layers with custom `.btn-*`, `.input`, `.card` components

**Confirmation modals**: Use the `useConfirm()` composable which returns `confirm(msg): Promise<boolean>`. The `ConfirmModal` component is mounted once in `App.vue`. Never use native `window.confirm()`.

**Icons (FontAwesome 6 Free)**: Installed via `@fortawesome/fontawesome-free` (CSS approach). Imported globally at the top of `src/assets/css/main.css`, in the `vendor` layer below Tailwind's utilities (`@import '@fortawesome/fontawesome-free/css/all.min.css' layer(vendor);`), so `text-xl` and the like win over FontAwesome's own sizes.
Use `<i>` tags with FA6 long-form classes:
- Solid: `<i class="fa-solid fa-icon-name mr-1"></i>` before button text
- Brands: `<i class="fa-brands fa-discord"></i>` (or shorthand `fab`)
- Spacing: `mr-1` before text, `ml-1` after text. Sizing: use Tailwind classes (`text-xs`, `text-xl`) not FA sizing classes.
- DB menu icons are stored as CSS class strings (e.g. `"fa fa-newspaper"`, `"fab fa-discord"`). FA6 `all.min.css` includes V4/V5 shims so these work without migration.
- Do NOT use `@heroicons/vue` or inline SVG icons — use FontAwesome consistently.

**Tailwind 4**: no `tailwind.config.js`; the config lives in `src/assets/css/main.css` (`@theme`, `@plugin`), with the custom `veaf-*`, `success-*`, `warning-*`, `danger-*` palettes and the `.btn-*`, `.input`, `.card`… components as `@utility`.
Tailwind 3's palette, font stacks and line heights are pinned there so the site looks as it did before the move: use the usual class names (`bg-gray-100`, `text-red-600`).
A `<style>` block using `@apply` starts with `@reference '<relative path>/assets/css/main.css';`.
Prefer `gap-*` to `space-x-*`/`space-y-*` in flex containers: Tailwind 4 puts the margin after each child, so a hidden last child leaves a gap.

Original theme used: https://bootswatch.com/cerulean/

**Vite**: `@` alias maps to `src/`. Dev proxy: `/api` → backend (via nginx at `http://veaf.localhost`).

### Infrastructure

**CI** (GitHub Actions): `tests.yml` runs `ruff check` and `pytest` (backend), `npm run lint`, `vue-tsc -b` and `vitest run` (frontend) on every pull request to `main`; `docker-publish.yml` builds the images.

**Docker Compose** runs 4 services: backend, frontend, nginx (reverse proxy at `http://veaf.localhost`), postgres. Nginx routes `/api/*` to backend, `/` to frontend.

**Helper scripts** in `scripts/` wrap `docker compose exec`/`run` commands. Use these instead of running commands directly in containers.

## Help pages

[veaf.org/aide](https://www.veaf.org/aide) explains the VEAF tools by role. Its pages are Markdown files in the `VEAF-Servers` repository (`docs/site/aide*.md`), published into the site's CMS from there: never edit them in the page editor, the next publication erases the change.
A pull request that changes what a visitor, a cadet, a member or a controller can see or do (a page, a menu, a right, the SITAC, the radio) updates the matching page there in the same piece of work: `aide-site.md` for the site, `aide-controleur.md` for the map and the radio.

## Entity Model Reference

Original Symfony entities mapped to Python models:
- `User`/`UserModule` → `models/user.py`
- `Module`/`ModuleRole`/`ModuleSystem` → `models/module.py`
- `CalendarEvent`/`Flight`/`Slot`/`Choice`/`Vote`/`Notification` → `models/calendar.py`
- `Page`/`PageBlock`/`MenuItem`/`Url`/`File` → `models/content.py`
- `Server`/`Player`/`DcsBotSyncState` → `models/dcs.py`
- `RecruitmentEvent` → `models/recruitment.py`
- `RadioMessage`, `RadioBan` (new, no Symfony equivalent) → `models/radio.py`
- `SitacRecording`, `SitacRecordingSchedule`, `SitacRecordingLog` (new) → `models/sitac_recording.py`

Original Symfony source for reference: [VEAF website](https://github.com/VEAF/website)
