# CLAUDE.md: Signal Run by Ultrahuman

Context for Claude Code. Read this before changing anything.

## What this is

**Signal Run** is a mobile-first snake game made for Ultrahuman's year-end social campaign ("One last personal best before 2027").
The snake collects **signals** (icons from the Ultrahuman app), and every signal eaten becomes a block in its tail.
The goal is to collect all four **Ultrahuman Rings** (Space Silver, Bionic Gold, Aster Black, Raw Titanium) **in a single run**, in any order, while scoring as high as possible.

There are two modes:
- **Practice:** unlimited runs, kept on the device.
- **Compete:** five runs per person, recorded by a server. The best-ranked run goes on a public leaderboard. The top five win an Ultrahuman Ring PRO, but the prize copy stays hidden until legal approves the terms.

The owner is Mukund at Ultrahuman, a designer/product person rather than a backend engineer. Explain infra steps plainly, one step at a time, and say what each command does.

## Working preferences (from the owner)

- **Don't generate screenshot sets** after changes unless asked. The copy-team set was done on 9 Dec.
- Player-facing copy is **plain, simple English** for players from many backgrounds. Avoid jargon and the word "twist".
- Keep layouts clean and uncluttered. Don't add new UI blocks without asking.
- Things the owner **parked** (don't start them unasked): language options, on-screen arrow buttons.
- The drawn Rings (Ring.svg in four colours) are **final**; they fit the 2D icons. Official Ring PRO renders are **not** needed.
- Before building anything sizeable, say in one line what you're about to do. Ask only when a choice is genuinely the owner's to make.

## Repo layout

```
shared/rules.ts      every number that decides a run (speeds, Ring gaps, booster odds…) + RULES_VERSION
shared/sim.ts        the whole game without drawing: deterministic Sim class, seeded RNG (sfc32), replay(), validMoves(), better()
src/main.ts          the browser game: canvas drawing, input, sounds, pages, onboarding, entry form, leaderboard, API sync
src/api.ts           API client; ONLINE = !!VITE_API_BASE (empty → fully offline build)
src/analytics.ts     GA4 (gtag.js), loaded only when VITE_GA_ID is set; track() / trackPage()
src/styles.css       all CSS (design tokens, light/dark via light-dark(), animations)
src/assets.json      27 signal SVGs (badges) + 3 booster colours/glyphs
index.html           markup for every page/section (sections toggled by show(id))
public/              icon.svg, apple-touch-icon.png, icon-192/512.png (PWA), og.png (link-preview image)
social/og.html, og.ts  the link-preview image (1200×630) as a page; `npm run og` saves it to public/og.png
scripts/og.mjs       starts a temporary dev server and screenshots social/og.html with headless Chrome
worker/src/index.ts  Cloudflare Worker API (entry, runs, replay, leaderboard, admin)
worker/migrations/   D1 schema (0001_init.sql, 0002_checkpoint.sql adds runs.checkpoint_at)
worker/wrangler.toml Worker config: D1 binding, ALLOWED_ORIGINS, OPENS_AT, CLOSES_AT, ENTRIES_PER_IP_PER_DAY
tests/sim.test.ts    vitest: determinism, replay parity, wrap, tail, any-order Rings, ranking
tests/botlib.ts      perfect BFS bot over the sim (superhuman, for replays/stress only)
tests/bot.ts         Ring-rate report with the perfect bot (`npm run bot -- 200`)
tests/api.e2e.ts     35 end-to-end API checks (repeatable; unique emails per run) against a running worker
tests/load.ts        load test (PLAYERS, CONCURRENCY, RUNS env vars)
scripts/inline-icons.mjs  inlines icons into the single-file preview build
vite.config.ts       normal build = PWA (dist/); --mode preview = one self-contained file (dist-preview/index.html)
.env.example         VITE_API_BASE, VITE_GAME_URL, VITE_SHOW_PRIZE, VITE_TURNSTILE_SITEKEY, VITE_CLOSES_AT, VITE_GA_ID
```

## Commands

```bash
npm install                                   # Node 22+ (tests use --experimental-strip-types)
npm run dev                                   # game, offline mode (no server)
npm run api:migrate:local && npm run api:dev  # local API on :8787 (needs worker/.dev.vars: ADMIN_KEY, IP_SALT)
VITE_API_BASE=http://localhost:8787 npm run dev   # game against local API
npm test                                      # vitest (11 tests)
npm run typecheck                             # game + worker
node --experimental-strip-types tests/api.e2e.ts  # needs api:dev running
npm run build                                 # production build → dist/
npm run build:preview                         # single-file offline build → dist-preview/index.html
npm run og                                    # re-save public/og.png after editing social/og.html (needs Google Chrome)
npm run api:migrate                           # apply migrations to the REMOTE D1
npm run api:deploy                            # deploy the Worker
npx wrangler pages deploy dist --project-name signal-run   # deploy the game
```

Local testing gotchas:
- **Entry limit:** the API allows 50 new entries per network per day, and localhost counts as one network. Start it with `npm run api:dev -- --var ENTRIES_PER_IP_PER_DAY:1000`, or clear the limits with `npx wrangler d1 execute signal-run --local --config worker/wrangler.toml --command "DELETE FROM limits"`.
- **Test emails:** emails are normalised, so `a.b+x@gmail.com` and `ab@gmail.com` are the same entry. Use distinct local parts for test emails.
- **Second dev server:** Vite 8 refuses to start a second dev server for the same project; pass `--bypass-lock`.
- **Test hook:** `window.__sr` (S, store, mode, newTry, endTry, replay) exists only in dev builds.

## Architecture

### Deterministic simulation (the core idea)
- `Sim` (shared/sim.ts) holds the whole rule set. It is **deterministic**: the same `seed` + `History` + moves always give the same run.
- **Game time** moves forward only in steps, by each step's length (`effInterval()`). Every timer uses game time: Ring and booster waits and lifetimes, the combo window, and the caffeine and sleep effects. Pausing, slow phones and dropped frames don't change the outcome.
- **Randomness:** all rule randomness comes from the seeded `sfc32` RNG. `Math.random`/crypto are used only for visual effects (confetti).
- **Moves:** `Move = [stepIndex, dir]`, where dir is 0 up, 1 right, 2 down, 3 left. There's at most one move per step, and step indices strictly increase.
- **Replay:** `replay(seed, hist, moves, steps)` gives the same `RunResult` as the live game. This is tested both in vitest and in real browser runs with keyboard input.
- **Order of RNG use matters:** constructor → `ringPlan` (4 draws), then `boostAt`, then two `placeFood`. Changing the order of any random draw changes every replay, so bump `RULES_VERSION`.

### Browser game (src/main.ts)
- **Frame loop:** a `requestAnimationFrame` loop accumulates `acc`. While `acc >= effInterval()` it calls `doStep()`, which pops one queued turn, calls `sim.step()`, records the move if the direction changed, and handles the events (`eat`, `boostSpawn/Take/Expire`, `ringSpawn/Take/Miss`, `die`).
- **Drawing:** the canvas draws signals, the tail (`sim.segs`) and the head. Movement is interpolated between `sim.prev` and the current position, and the wrap is drawn on both sides of the board.
- **Display time:** `now()` = `sim.time + acc`. It's used for the HUD timers and the "ending" blink.
- **Boosters and Rings** are DOM elements (`#items`) with CSS animations: bob, shadow, ripple at 1.2× (kept small on purpose so players don't think touching the ripple collects them), glint, and a blink when ending. The `Map<item, el>` is stored as `S.els`.
- **Input:** swipe anywhere (document touch handlers; ≥20px), arrow keys or WASD. There's a 3-deep turn queue, and reversals and repeats are rejected.
- **State:** stored in localStorage under `signalrun-live` (online builds) or `signalrun-v4` (offline). Store versions: `SESS_V`, `OB_V`, `PRAC_V`. Bump them to reset saved state after a rule or copy change.
- **Pages:** sections are toggled by `show(id)`: intro, game, over, session (my runs), how, terms, enter, leaders. `show()` also sets `data-page` on `<html>`, so CSS can style one page (e.g. the header tagline is hidden on the leaderboard page). Hash routing uses `HASH`/`FROM_HASH`. The back button pauses during a run.
- **Onboarding:** 5 screens (`OB_STEPS`); the last is the terms, with a mandatory checkbox. The guide replays from the menu ("quick tutorial").
- **Online compete flow:**
  1. If there's no token, show the entry form.
  2. `api.start()` gets `{runId, seed, hist}`, and the game plays locally.
  3. On the end of the run, `store.pending = {runId, moves, steps, ended, claimed}` and `flushPending()` calls `api.finish`.
  4. The server's `me` replaces the local run list.
  5. If the player is offline, the pending run is retried on `online`/`visibilitychange`/next start.
  6. **Checkpoints:** while a compete run is played, the game sends its moves to `/api/runs/:id/checkpoint` about every 30s of play, on pause, and when the tab is hidden or closing (keepalive). A run that's never finished then counts as far as its last checkpoint.
  7. **Another device or tab:** if a run is still live, `/api/runs/start` answers 409 `run_in_progress`; the game asks the player (browser confirm) and retries with `force: true`, which settles the old run from its checkpoint. That device is then told "This run ended because a new run was started on another device or tab."
  8. After a finish, the result message says when a run doesn't count (`late`: the competition had closed; `too_fast`), or "Saved. Your leaderboard rank". If the server refuses for good (4xx), the message is shown and `/api/me` is re-read.
  9. **Closed or not open yet:** for signed-in players `/api/me`'s `open` drives the play button ("competition closed · Thanks for playing. Practice stays open." or "opens soon").
- **Reload mid-run:** `store.sess.live` (seed, hist, moves, steps) is saved about every 2s of game time and on pause, pagehide or a hidden tab. On the next load, `recoverAbandoned()` handles it:
  - online: sends it with `ended:'reload'`;
  - offline: replays it locally and records it.
- **Offline compete** (the preview build): seeds are local, and there's a testing reset ("testing only: start a new set of 5 runs"). The reset is hidden whenever `ONLINE`.

### Analytics (src/analytics.ts)
- **Google Analytics 4**, the Ultrahuman web team's tool (chosen 10 Dec so the game shows in their dashboards). Off unless `VITE_GA_ID` is set at build time; with no ID nothing is loaded.
- **Not live yet:** needs a GA4 measurement ID from the web team, and Legal's OK on the privacy wording first (GA4 uses cookies; whether a consent banner is needed is Legal's call).
- Page views are sent by hand on each `show()` (GA4's automatic ones are off), with the full address so `utm_` tags reach campaign reports. Page names: home, game, results, my runs, how to play, terms, entry form, leaderboard.
- Events: `tutorial_step` {step}, `tutorial_complete`, `sign_up` {method: compete}, `run_start` {mode, run_number}, `run_end` {mode, score, rings, signals, ended, seconds}, `ring_collect` {ring, count, mode}, `share_open`, `share` {method: share_sheet | save_image}.
- **Never send names, emails, tokens or run IDs.** Dev builds send to GA4 DebugView (`debug_mode`). Test with the `game-offline-ga` preview (placeholder ID `G-TEST000000`) and read `window.dataLayer`.

### Server (worker/src/index.ts, Cloudflare Workers + D1)
| Route | Does |
|---|---|
| `POST /api/enter` | name, email, adult, terms, turnstile?, device → token. Validation: names 2–20 chars and unique (case-insensitive); emails normalised. The same email restores the entry under its first name, whatever name is typed (the game shows "Welcome back. You entered as {name}."). Trade-off accepted 10 Dec: typing someone's email reveals their public leaderboard name |
| `GET /api/me` | runs (finished), used, left, done, rank, players, closesAt, open |
| `POST /api/runs/start` | a still-`live` run → 409 `run_in_progress` unless `{force:true}`; then it's settled from its checkpoint (or `abandoned`, score 0, if none; voided if dealt under older rules). Refuses after 5, deals `{runId, seed, hist}` (hist from the player's done runs). The 409 doesn't count towards the start limit |
| `POST /api/runs/:id/checkpoint` | moves + steps of a run still being played (only grows; 20/min) |
| `POST /api/runs/:id/finish` | validates moves, replays, stores the server's score, sets flags, updates the player's best, drops the cached leaderboard at that location. Returns `counted`, `why` (`late`/`too_fast`), `replaced` (ended by another device). A run dealt under an older `RULES_VERSION` is deleted (the player gets it back) → 409 `rules_changed` |
| `GET /api/leaderboard` | top 100 (name, rings, ringNames, score), edge-cached 30s |
| `/api/admin/*` (x-admin-key) | `top?n=` (emails, duplicate hints, flags), `runs/:id` (replay), `ban`, `rename`, `stats`, `finalize` (POST: settle runs never sent back; while open, only runs dealt 2h+ ago) |
| `GET /api/health` | `{ok, rules}` |

- **Flags:** `too_fast` (real time since the run was dealt < 0.9 × game time − 1.5s; doesn't count), `late` (played after CLOSES_AT, judged by when the moves were last known; doesn't count), `mismatch` (claimed ≠ replay; the server's score is kept), `no_crash` (the run was reported as a crash, but the replay didn't crash).
- **Limits:**
  - one entry per email: lower case, +tag dropped, Gmail dots ignored, googlemail→gmail;
  - 3 entries per device;
  - `ENTRIES_PER_IP_PER_DAY` (50, raised from 6 on 10 Dec for shared office, college and mobile networks) new entries per hashed IP per day;
  - name filter: `BLOCKED_ANYWHERE` (blocked inside any word) and `BLOCKED_WORDS` (whole words only, so Draper, Grapes, Nazir, Shital pass);
  - 6 starts and 12 finishes per minute;
  - optional Turnstile (`TURNSTILE_SECRET`).
- **Privacy:** IPs are stored only as salted hashes (`IP_SALT`). Emails never appear in public responses. Tokens are stored as SHA-256 hashes.
- **Ranking:** most Rings in a single run, then that run's score, then the earlier finish time (`better()` in sim.ts, and the matching SQL in `rankOf`).
- **Terms check:** `TERMS_ACCEPTED` accepts `draft-2026-12-10` or `vN`. Keep it in sync with `TERMS_V` in src/main.ts.
- **Known limits (by design):** a real-time bot can't be proven not to be a human, so the top entries get a manual check with replays. The seed is visible to the client, so a modded client could foresee spawns.

## Game rules (current, in shared/rules.ts)

**Board and movement**
- 16×16 board; walls wrap around; only biting your own tail ends a run.
- The snake starts as **just its head** (length 1). Every tail block is an eaten signal, newest right behind the head. There are no grey starter blocks.
- Reversing straight back is blocked, even at length 1.
- There are **two signals** on the board at a time, drawn from the 27 signals (the uploaded Badge03/09/10/30 are excluded).

**Speed:** one starting speed for everyone: 140 ms per step, 6 ms faster every 5 signals, floor 70 ms. There's no speed picker in either mode.

**Scoring:** 10 × tier × combo × (2 if caffeine).
- Tier = 1 + round((190 − interval)/34), kept between 1 and 5.
- Combo goes up to 4× when signals are eaten within 3s of each other. Combo words: "nice!", "great!", "amazing!".

**Boosters:** one at a time, 2×2 cells, on the board for 8s.
- The first comes after 4–8 signals, then every 6–11 signals, after a wait of 0.5–3s.
- Heart (40%): +250 points.
- Caffeine (30%): step time ×0.7 and 2× points for 6s.
- Sleep (30%): step time ×1.6 for 6s.

**Rings:** 2×2, **any order**. Each appearance is a random pick from the finishes not yet collected, and the next finish is never announced. Each finish counts once. Each Ring is worth +500.
- Signals needed since the previous Ring: 3–6, 12–18, 16–24, 16–24.
- History nudges (`ringPlan`):
  - 2+ runs averaging under 15 signals → 2nd Ring needs 4 fewer;
  - best ≥2 Rings → 2nd +3;
  - best ≥3 → 4th +6;
  - best =4 → 4th +8 more.
- Wait after the count is reached: 1st Ring 0.3–1.5s, later Rings 1–8s.
- Distance from the head: 3–6 / 5+ / 6+ / 6+ cells. Time on the board: 10 / 8 / 7 / 6s.
- **Missed Ring:** it comes back after 10–18 more signals, and the finish may differ.

**Ring meter**
- No Ring on the board: "Next Ring · incoming / getting closer / almost here".
- A Ring on the board: "{name} · {s}s left".
- All four collected: "All four Rings collected · keep scoring".

**Ring difficulty**
- Tuned with a **human-like** browser bot: all four Rings in 3 of 16 runs.
- The **perfect** bot in tests/bot.ts gets all four in most runs. That's expected and says nothing about real players, so don't retune from it.

## Copy (from the "Signal Run Final Handoff v3", applied 9 Dec)
- **Names:** Signals, Rings (Space Silver · Bionic Gold · Aster Black · Raw Titanium), Boosters, Runs, Practice / Compete.
- **Header:** "Collect all four Ultrahuman Rings. Beat your personal best." On the leaderboard page this tagline sits under the "leaderboard" heading instead of in the header.
- **Play button:** Practice "start practice"; Compete "let’s play" (also before entry; "enter the competition" was dropped), or "view final result", "competition closed", "opens soon".
- **Leaderboard:** column headings Rank, Player, Rings, Score. No ranking-rule line under the board (the "Most Rings in one run, then the highest score." line was removed). The player's own line ("You’re in the top 200" + best run) shows only outside the top 100: top 200 to top 500 in hundreds, then a percentage of all players (`rankBand()`).
- **Onboarding:**
  1. Remember Snake?
  2. Good things come in fours.
  3. A little extra boost.
  4. Warm up or go for it.
  5. Before you play.
- **Booster cards:** heart · +250 points; caffeine · Speed up · 2× points; sleep · Slow down · 6s.
- **In-game toasts:** "Heart boost · +250 points", "Caffeine kick · Speed up · 2× points", "Power nap · Slow down for 6s", "{Ring} · {s}s to collect", "{Ring} collected!", "Missed it? It'll be back.", "All four Ultrahuman Rings collected. Keep scoring!", "game over".
- **Results logic:**
  - "New personal best!" / "New practice best!" only when a run beats an earlier best (never on the first run).
  - "So close. You almost had {Ring}." only if a Ring was on the board at the crash or missed in the last 5s.
  - Last compete run: "That's a wrap." → "Your best of five."
- **How to play:** the goal box is "Collect all four Ultrahuman Rings." plus the four names. The extra "in any order / best of five" line was removed on 10 Dec as filler. The page has 4 one-line rules.
- **Prize lines** (shown only with `VITE_SHOW_PRIZE=true`):
  - "Finish in the top five on the leaderboard to win an Ultrahuman Ring PRO."
  - "Five runs. Five Ultrahuman Ring PROs to win."
- **Share result** (My runs page, after all five runs): `drawCard()` in src/main.ts draws one 1080×1920 story image of the best run, in the player's theme, styled as a collectible card: corners "signal run" / "2026"; the onboarding's light art panel with six signals, the snake head and the four Rings; tabs "best of five" and "{n}/4 Ultrahuman Rings"; "{score} points"; the player's name; a stats box with "Signals collected" and "Leaderboard" (#N in the top 100, "Top 200"…"Top 500", then "Top N%"; "Best combo" when there's no rank); footer "Think you can beat it?". A preview dialog (`#shareDlg`) opens the phone's share sheet (`navigator.share` with the file), or saves the image and copies the text where images can't be shared. Caption: "Signal Run by Ultrahuman / {score} points / {n}/4 Ultrahuman Rings collected / Think you can beat my score?".
  - **No link** on the card or in the caption until the official Ultrahuman domain is live (owner's call, 10 Dec). Add it back then.
  - Only the best-run card is shared for now (team feedback); an all-five-runs card and a background trail of signals were tried and dropped.
- **Terms:** `TERMS_HTML` in src/main.ts, version `draft-2026-12-10`. It's the handoff text, with section 4 changed for no email verification (one entry per person). The placeholders shown in `<mark>` are the launch date/time, closing time and zone, claim period and contact email; a privacy policy link is still needed too. Legal must approve before launch.

## Design system
- **Link preview (og.png):** snake of real signals rising from the bottom toward a Gold Ring, light page; "signal run" / "one last best" with tiny labels (swipe · collect · repeat, by Ultrahuman, [year]) and a bottom row (collect signals, a snake game by Ultrahuman, competition closes {date from VITE_CLOSES_AT}). Inspired by an editorial poster reference (chosen 10 Dec: direction C, light, "one last best"). The `og:`/`twitter:` tags in index.html use `__SITE__`, filled with `VITE_GAME_URL` at build (vite.config.ts); `og.png` is left out of the offline cache. When the domain or closing date changes: `npm run og`, rebuild, redeploy (sites like WhatsApp and LinkedIn cache previews for a while).
- **Look:** inspired by dialed.gg: a white or near-black page, one card, and the signal colours as the only colour. Geist Sans (self-hosted via @fontsource), lowercase headings, tight letter-spacing, and pill buttons.
- **Tokens:** set in `:root` with `light-dark()` (`--bg --ink --cd --ci --c60 --c75 --t06 --t10 --btn --btni --dash --edge --sedge --board …`).
- **Themes:** the theme follows the phone until the player chooses one (`store.theme`, `data-theme` on `<html>`).
- **Ring finishes:** silver `#B4BCC4`, gold `#D9A43C`, black `#2C2C30` (light outline in dark mode), titanium `#857D72` (warm grey, so it reads differently from silver).
- **Mobile:** no pull-to-refresh, scrolling or double-tap zoom during play (`html.ingame`). There's a landscape layout, a hamburger menu on small screens, a screen-reader live region (`#sr`) and optional vibration.
- **Start screen:** the leaderboard (podium icon) and how-to ("?") are round 48px icon buttons beside the play button (`.cbs`); on phones (≤480px) the play label is 15px so the row stays uncluttered.

## Deployment (as of 10 Dec 2026)
- **Cloudflare account:** "Default account", currently Mukund's own, used for testing. Before the public launch, move the project to Ultrahuman's company Cloudflare account; that means repeating the deploy steps there, because test data doesn't carry over.
- **D1 database:** `signal-run`, id `38c5dfde-a62b-4ffb-8922-0c3f0f46b084`. Migrations are applied remotely; the tables are players, tokens, runs and limits.
- **Worker:** `signal-run-api` at `https://signal-run-api.signalrun-uh.workers.dev` (the workers.dev subdomain is `signalrun-uh`). Secrets set: ADMIN_KEY, IP_SALT, TURNSTILE_SECRET.
- **Pages project:** `signal-run` at `https://signal-run.pages.dev`. Build env is in `.env.production`: `VITE_API_BASE` (the Worker above), `VITE_GAME_URL=https://signal-run.pages.dev`, `VITE_SHOW_PRIZE=false`, and `VITE_TURNSTILE_SITEKEY`.
- **Turnstile widget:** hostname `signal-run.pages.dev`, Managed mode. Only the main address works with it; the per-upload `<hash>.signal-run.pages.dev` addresses don't.
- **Preview artifact:** a claude.ai artifact holds the offline single-file build (`npm run build:preview`). In it, compete runs stay on the device and the testing reset is available.

## Outstanding tasks
1. ~~**Finish the first deploy.**~~ Done (checked 10 Dec): `/api/health` returns `{"ok":true,"rules":1}`, and `ALLOWED_ORIGINS` is `https://signal-run.pages.dev` on the deployed Worker.
2. **Phone smoke test on the live site** (not done yet; the live leaderboard had 0 players on 10 Dec). The Turnstile box not appearing was fixed and deployed on 10 Dec (see the pitfalls below). A phone that visited before may show the old build on its first load, because the service worker serves its saved copy; reload once more. practice run, Compete entry (Turnstile shows), one run ("Saved. Your leaderboard rank"), leaderboard. Then check `/api/admin/top` for `flags: null`.
3. **Clear the test data** before sharing: `npx wrangler d1 execute signal-run --remote --config worker/wrangler.toml --command "DELETE FROM runs; DELETE FROM tokens; DELETE FROM players; DELETE FROM limits;"`. (Done once on 10 Dec; repeat before the real launch.) Browsers that played before a clear reset themselves: the 401 from `/api/me` (or an online build with no token) clears the local copy of the compete runs (`signedOut()` in src/main.ts), so they see "let’s play · 5 runs left" after one reload.
4. **Custom domain** (for trust and branding; IT owns the ultrahuman.com DNS), for example signalrun.ultrahuman.com. When it's set up:
   - add it to Pages → Custom domains;
   - add it to the Turnstile hostnames;
   - add it to `ALLOWED_ORIGINS`;
   - update `VITE_GAME_URL`, then rebuild and redeploy both.
   The API custom domain only works if the zone is on Cloudflare; otherwise keep the workers.dev address.
   Browsers keep saved data per address, so on the new domain players start signed out (same email brings the entry back) and lose practice history and terms acceptance. Links already shared point to signal-run.pages.dev.
5. **Move to the company Cloudflare account** (billing, access, and ownership of player emails). Plan agreed 10 Dec: once the new site is live, take down the old `signal-run` Pages project and `signal-run-api` Worker on the test account, or replace the Pages site with a redirect to the new address, so nobody keeps playing against the old test database.
6. **Legal:**
   - Approve the terms and fill in the placeholders, adding the privacy policy link.
   - Set `TERMS_V = 'v1'` in src/main.ts and deploy the game first. Remove the draft from `TERMS_ACCEPTED` in the worker only a day later: returning players get the old cached build on their first load, and it still sends the draft version.
   - Only then set `VITE_SHOW_PRIZE=true`.
7. **Confirm the competition window:** `CLOSES_AT` (currently 2026-12-31T23:59:59+05:30) and optionally `OPENS_AT`. The game reads the same time from the build variable `VITE_CLOSES_AT` (in `.env.production` and `.env.preview`) for the terms ("closes on 31 December 2026") and the leaderboard's "Competition closes…" line. **`CLOSES_AT` in worker/wrangler.toml and `VITE_CLOSES_AT` must match**; the server's value is the one enforced, and the leaderboard logs a console warning if they differ. Change both, then redeploy both.
8. **Workers paid plan** (~$5/mo; confirm the price) before launch day, so the free daily request limits don't bite. (The leaderboard's 30s server cache does work on workers.dev: checked 10 Dec, `cf-cache-status: HIT`, so D1 is read about once per 30s per Cloudflare location.)
9. **Load test a staging copy** on Cloudflare: a second Worker + D1 with `ENTRIES_PER_IP_PER_DAY` raised, using `tests/load.ts`. Only a local load test has been done so far (300 players × 2 runs at 100 at once, 0 errors).
10. **After the close:** run `POST /api/admin/finalize` (settles runs dealt but never sent back, from their last checkpoint), then check the winners with `/api/admin/top` and `/api/admin/runs/:id`, review duplicates and flags, then email the top 5.
11. **Name moderation:** the blocklist in the worker is short. Review leaderboard names, and use `/api/admin/rename` or `/api/admin/ban` as needed. Renaming to a name another player holds returns 409 `name_taken` (fixed 10 Dec).
12. **npm audit:** 4 moderate advisories in glob/minimatch through vite-plugin-pwa → workbox-build. They're build-time only and not shipped. **Don't** run `npm audit fix --force`; it flip-flops the vite-plugin-pwa version. Wait for an upstream update.
13. ~~**Version control.**~~ Done 10 Dec: private GitHub repo `balamukunda20005/Signal-Run` (branch `main`), owned by Mukund's work GitHub account. The repo uses the **SHA-256** object format, so clone it with a recent git (2.45+). Before launch, transfer it to Ultrahuman's GitHub organisation if engineering or IT asks (the history moves with it). Secrets are not in the repo: `worker/.dev.vars` and `.env.*` (except `.env.example`) are ignored.
14. **Analytics:** get the GA4 measurement ID from the web team, get Legal's OK on the privacy wording (and any consent banner), then set `VITE_GA_ID` in `.env.production`, rebuild and redeploy.

## Rules for changing things
- **Changing anything in shared/** (rules or the order of RNG use): bump `RULES_VERSION`, rerun `npm test`, and never do it while the competition is open. In-flight runs are refused with `rules_changed`.
- **Changing copy or flows that need saved state reset:** bump `SESS_V`/`OB_V`/`PRAC_V` in src/main.ts.
- **Changing the terms:** bump `TERMS_V` and keep the worker's `TERMS_ACCEPTED` in sync, or entry will fail.
- **Before deploying:** run `npm run typecheck`, `npm test`, and the e2e test against `npm run api:dev`.
- **Pitfalls hit before:**
  - `button.type` returns 'submit' for buttons without a type attribute; check `getAttribute('type')`.
  - Inserting a `//` comment mid-line once swallowed `checkRingDue()`, and no Rings appeared at all. Run a quick bot or e2e check after any edit to the rules.
  - Browsers expose every element id as a `window.<id>` global. The Turnstile box was once `<div id="turnstile">`, so `window.turnstile` was that div: the game skipped loading Cloudflare's script and `render()` threw. The box is now `#tsBox`, and the code checks `typeof turnstile.render === 'function'`. Never give an element an id that matches a script's global.
  - After a deploy, the PWA service worker serves the previous build on a returning visitor's first load. Check which `assets/index-*.js` a page runs before concluding a fix didn't work.
  - Local Turnstile testing: `.claude/launch.json` has `game-local-api-testkey` (local API + the always-pass test key `1x00000000000000000000AA`). Start the API with `npm run api:dev -- --var ENTRIES_PER_IP_PER_DAY:1000 --var ALLOWED_ORIGINS:http://localhost:5174`; the local API has no TURNSTILE_SECRET, so no test secret is needed.

## History (short)
- **Early Dec:**
  - Geometric vector redesign of the "Signal Objects" icons (Design canvas).
  - First snake prototype with icons as blockers, charging, a daily run and object powers.
  - Look based on dialed.gg; Geist font; speed control.
- **9 Dec redesign:**
  - Blockers removed; the 31 uploaded badges became food that joins the tail.
  - 3 animated boosters (heart, caffeine, sleep); Ring.svg used for the Rings.
  - Mobile first with a hamburger menu; 5 compete tries.
  - Ring rules: all Rings in one try, best try counts, Candy Crush-style difficulty.
  - Onboarding and terms; Practice and Compete modes; light mode; QoL items 1–12.
  - Walls wrap; onboarding cut from 16 screens to 5; rule holes closed (booster farming, chill-speed shortcut, planning while paused).
  - Copy handoff v3 applied: four Rings in any order (Raw Titanium added), a single speed, the speed and tier labels removed.
  - Head-only start (no grey blocks); booster and Ring ripple reduced to 1.2×.
- **10 Dec:**
  - The how-to filler line removed.
  - Production build: Vite + TS, shared deterministic sim, Cloudflare Worker + D1, entry without email verification, leaderboard, admin.
  - Tests: unit, e2e, browser replay parity, local load test.
  - Deployed to Cloudflare (test account).
  - Fixes after the first deploy, all deployed and tested (typecheck, 11 unit tests, 35/35 e2e):
    - Turnstile box renamed `#tsBox` (the old `id="turnstile"` hid Cloudflare's script); the box now appears.
    - Leaderboard cache confirmed working on workers.dev; no fallback needed. A new best drops the cached board at that location.
    - `/api/admin/rename` returns 409 `name_taken`.
    - Closing date kept in one build variable, `VITE_CLOSES_AT`, matching the worker's `CLOSES_AT`.
    - A browser whose sign-in is no longer valid (for example, after clearing test data) drops its saved compete runs (`signedOut()`).
    - Entry limit raised to 50 per network per day; the same email alone restores an entry under its first name.
    - Name filter split into blocked-anywhere and whole-word lists (Draper, Nazir, Shital pass).
    - Checkpoints every ~30s, on pause and on hide (migration 0002 adds `runs.checkpoint_at`); a second device or tab is asked before starting, and the old run is settled from its checkpoint.
    - Late and too-fast runs explain why they don't count; closed or not-yet-open states on the play button; a run dealt under older rules is voided and given back.
    - `POST /api/admin/finalize` settles runs never sent back.
    - Dark mode: the "end run" button text is now dark on the light board.
    - Live test data checked: the database was already empty.
  - UI tidy-ups (deployed and pushed): capitalised leaderboard headings; rank line only outside the top 100; leaderboard as a podium icon button next to "?"; smaller start-row buttons and label on phones; Compete button says "let’s play"; tagline under the leaderboard heading; "Most Rings in one run…" line removed.
  - Share result: "copy result" became "share result", which shares a collectible-style story card of the best run (see Copy).
  - Handover doc for the product team: "Signal Run handover" (Claude Doc, https://claude.ai/artifact/RW2CyLa1gZxiXt9aKNqmNb): overview, features, tech stack, Cloudflare setup, database, edge cases, open items.
