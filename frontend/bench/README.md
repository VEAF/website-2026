# Bench of the campaign map

What the SITAC costs the browser, measured on a production build with a fake live feed: no DCS server, no bot, no request to the production site.

## Run it

1. Build the site, then start the fake backend:

   ```
   npm run build
   node bench/server.mjs dist 8123
   ```

2. Open one of the maps in a Chromium browser:
   - `http://localhost:8123/campaign/campaign/fullscreen`: a campaign in a game master's view (450 ground units, 16 players, 24 AI aircraft, losses, impacts, weapons in flight). Switch « Temps réel » on.
   - `http://localhost:8123/campaign/server:bench/fullscreen`: an Open Training's live map (1,000 ground units, 20 players, 12 aircraft). Real time starts by itself.
   - `http://localhost:8123/campaign/server:weapons/fullscreen`: the same with 100 weapons in flight, the most a mission sends.
   - `http://localhost:8123/sitac/recordings/1`: the SITAC's player, 20 minutes of the Open Training recorded every second; `/2`, the same every two seconds; `/3`, every second with 100 aircraft and players.
3. Sign in and switch the radar on, from the console, then reload:

   ```js
   localStorage.setItem('access_token', 'bench')
   localStorage.setItem('campaign-scope-prefs', JSON.stringify({ radar: true }))
   ```

4. Load the probe and measure:

   ```js
   document.head.append(Object.assign(document.createElement('script'), { src: '/bench/probe.js' }))
   await bench.run()
   ```

Wait about fifteen seconds after the page loads before measuring: the first ones include the tiles and the fonts.
Keep the window in front: a page in the background gets a few frames a second at best, so the frame rates it gives mean nothing.
The times of `live` and `filter`, and the `work` and `long` of `pan` and `zoom`, stay valid there: they count the main thread's work.

## What it tells

| Call | What it measures |
| --- | --- |
| `bench.live(n)` | `n` live updates, in ms: `scripts` (from the answer to the end of the task that draws it), `render` (style, layout, paint), nodes added to the page, tasks over 50 ms |
| `bench.pan()`, `bench.zoom()` | frames a second, the main thread's work in each frame, tasks over 50 ms |
| `bench.filter()` | a filter of the radar switched off and on |
| `bench.replay(speed)` | the SITAC's player while it plays at ×1, ×2, ×4 or ×8: frames a second, the main thread's work in each |
| `bench.counts()` | nodes, markers, shapes, memory |
| `bench.profile(seconds)` | the functions that cost the most, by name with a build made with `--minify false` |

To compare two versions, build each into its own folder and serve them on two ports.
Each read of the feed is one more second of flight, so both see the same pictures in the same order.

The server also answers:

- `?view=advanced` or `?view=public` in the page's address: the view of a pilot, or of a visitor. A pilot's has the enemy ground units his side detected alone, two thirds of them lost from sight and fading.
- `/bench/freeze?on=1` (and `on=0`): the feed repeats the same second; `&at=57` picks it, to compare two builds on one picture.
- `/bench/reset`: back to the first second.

## Results, December 2026

VMCT PERF-SITAC-MAP-RENDERING, before and after, production builds, Chrome 156, 16-core PC, window of 1024 × 768, radar and real time on.
Milliseconds of the main thread; the page was not on screen, so no frame rate was measured.

| | Campaign, before | Campaign, after | 1,000 units, before | 1,000 units, after |
| --- | --- | --- | --- | --- |
| A live update, median | 108.6 | 15.2 | 165.1 | 19.9 |
| A live update, worst of 20 | 149.2 | 19.7 | 249.9 | 23.6 |
| Nodes created by an update, median | 787 | 0 | 1,195 | 0 |
| A radar filter, median | 122.3 | 13.5 | 225.6 | 19.2 |
| Work in a frame of a pan, median | 10.5 | 6.6 | 19.9 | 9.6 |
| Longest task of a zoom | 99 | 62 | 194 | 98 |
| Memory after 10 minutes, MB (floor of the JavaScript heap) | not measured | not measured | 16 | 12 |

What is left at a zoom is Leaflet and the browser: every marker and shape gets a new place at once, and the page is laid out and painted again.

## The SITAC's player, December 2026

The aircraft of a replay moved between two recorded frames (`useReplayGlide`), before and after.
Production builds, headless Chrome without a graphics card, window of 1600 × 1000, 300 frames each.

| Work of the main thread in a frame, ms (median / 95th percentile) | Before | After |
| --- | --- | --- |
| 1,000 units, 32 aircraft, radar on, ×1 | 0.1 / 0.7 | 0.8 / 4.8 |
| The same zoomed in three times, ×8 | 0.1 / 4.9 | 4.0 / 12.6 |
| 1,000 units, 100 aircraft, radar on, ×1 | 0.1 / 0.6 | 1.0 / 5.1 |
| The same zoomed in three times, ×8 | 0.1 / 7.5 | 4.2 / 14.7 |
| The same, radar off, ×8 | 0.1 / 5.8 | 4.2 / 10.7 |

The frame rate stays at 95 to 100 frames a second in every case, with no task over 50 ms.
An aircraft followed up close went forward by leaps of 6 pixels; it goes pixel by pixel.
