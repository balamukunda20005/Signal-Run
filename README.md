# Signal Run by Ultrahuman

The production version of Signal Run, in three parts:

| Folder | What it is | Runs on |
|---|---|---|
| `shared/` | **The game rules.** One file (`sim.ts`) with the whole game minus the drawing: moving, eating, Rings, boosters, scoring. It is deterministic: the same seed and moves always give the same run. | Both the browser and the server |
| `src/` + `index.html` | **The game.** Canvas drawing, swipes and keys, sounds, pages, the guide, entry form, leaderboard. Same look, speed and feel as the prototype. | Any static host (Cloudflare Pages, Vercel) |
| `worker/` | **The competition server.** Entry (name, email, 18+, terms), five runs per player, server-side replay of every run, leaderboard, admin checks. | Cloudflare Workers + D1 |

The browser never decides a competition score. At the start of a compete run the server hands out a random seed. When
the run ends, the game sends back the moves, and the server replays them with the same rules file and stores the
score its own replay gives.

## Run it locally

```bash
npm install
npm run api:migrate:local          # create the local database
npm run api:dev                    # the API on http://localhost:8787 (keep running)
VITE_API_BASE=http://localhost:8787 npm run dev   # the game on http://localhost:5173
```

Without `VITE_API_BASE`, the game runs fully offline, and compete runs stay on the device. That's what the
preview build (`npm run build:preview` → `dist-preview/index.html`, one self-contained file) uses.

Local secrets go in `worker/.dev.vars` (not committed):

```
ADMIN_KEY=dev-admin-key
IP_SALT=dev-salt
```

## Tests

```bash
npm test                     # rules: determinism, replays, wrap, tail, Ring order, ranking
npm run typecheck            # game + server
node --experimental-strip-types tests/api.e2e.ts   # 35 end-to-end API checks (needs api:dev running)
npm run bot -- 200           # Ring difficulty with a perfect bot (see note below)
PLAYERS=300 CONCURRENCY=100 node --experimental-strip-types tests/load.ts   # load test
```

## Deploy (Cloudflare)

1. **Database:** `npx wrangler d1 create signal-run`, then paste the printed `database_id` into `worker/wrangler.toml`.
   Then run `npm run api:migrate`.
2. **Secrets:** `npx wrangler secret put ADMIN_KEY --config worker/wrangler.toml`. Do the same for `IP_SALT` (any long
   random string) and, recommended, `TURNSTILE_SECRET`.
3. **Settings** in `worker/wrangler.toml`:
   - `ALLOWED_ORIGINS`: the game's address, for example `https://signalrun.ultrahuman.com` (not `*`).
   - `OPENS_AT` and `CLOSES_AT`: the competition window, with time zone.
4. **API:** `npm run api:deploy`, then give it a custom domain (for example `api.signalrun.ultrahuman.com`) in the Cloudflare dashboard.
5. **Game:** create `.env.production` from `.env.example` (`VITE_API_BASE`, `VITE_GAME_URL`, `VITE_TURNSTILE_SITEKEY`),
   run `npm run build`, and deploy `dist/` to Cloudflare Pages (or connect the repo with build command `npm run build`
   and output `dist`).
6. **Load test** a staging copy before launch. Use a second worker and database, with `ENTRIES_PER_IP_PER_DAY` raised,
   because the test runs from one machine.

## Launch checklist

- [ ] Legal approves the terms (`TERMS_HTML` in `src/main.ts`) and fills in the marked parts. When approved, set `TERMS_V`
      to `v1`: everyone accepts once more. The server accepts `draft-2026-12-10` and any `vN`; remove the draft from
      `TERMS_ACCEPTED` in `worker/src/index.ts` at the same time.
- [ ] `VITE_SHOW_PRIZE=true` only after legal approval. This adds "Finish in the top five… win an Ultrahuman Ring PRO."
- [x] `ALLOWED_ORIGINS` set to the game address (signal-run.pages.dev); Turnstile keys set. Update both if a custom domain is added.
- [ ] `CLOSES_AT` confirmed (the current value is 31 December 2026, 23:59:59 IST).
- [ ] Privacy policy link added to the terms.

## Checking winners (after the close)

```bash
# top 50 with emails, duplicate hints (same network / same device) and run flags
curl -H "x-admin-key: $ADMIN_KEY" https://api.../api/admin/top?n=50
# replay any run (moves, seed, and the server's replay of it)
curl -H "x-admin-key: $ADMIN_KEY" https://api.../api/admin/runs/<runId>
# remove or rename an entry
curl -X POST -H "x-admin-key: $ADMIN_KEY" -d '{"playerId":"…"}' https://api.../api/admin/ban
curl -X POST -H "x-admin-key: $ADMIN_KEY" -d '{"playerId":"…","name":"New Name"}' https://api.../api/admin/rename
```

Run flags:
- `too_fast`: the game time was longer than the real time since the run was dealt, so it wasn't played live. Doesn't count.
- `late`: finished after the close. Doesn't count.
- `mismatch`: the browser showed a different score from the replay. The server's score is used; worth a look.
- `no_crash`: the browser said the run crashed, but the replay didn't crash.

## How fairness works, and its limits

- **Scores:** the server replays every run; the number the browser sends is only used to flag mismatches.
- **Five runs:** counted per entry on the server. A run counts as used once it's dealt. Closing the tab, reloading
  or losing the connection doesn't give the run back: the game sends what was played when it next opens; if it never
  does, the run is recorded as abandoned with no score.
- **One entry per person:**
  - One entry per email, ignoring capitals, Gmail dots and +tags.
  - Unique leaderboard names.
  - At most 3 entries per device and 50 new entries per network per day.
  - Optional Turnstile bot check.
  - Coming back on another phone needs the same email and the same name, and gets the same five runs (not a new set).
- **What it can't fully stop:**
  - **A determined bot that plays in real time.** Replay checks prove a run follows the rules; they can't prove a
    person played it. That's why the top entries get a manual check, with the replays, before prizes go out.
  - **A modified game that knows where Rings will appear.** The seed is visible to the browser. Hiding spawns would
    need the server to run the game live, which is not worth it at this size.
- **Ring difficulty:** `npm run bot` uses a perfect, instant-reaction bot. It finds all four Rings in most runs,
  which tells you nothing about people. The Ring numbers are unchanged from the tuned prototype, where a
  human-like bot got all four in 3 of 16 runs.

## Changing the rules

Everything that decides a run is in `shared/rules.ts` and `shared/sim.ts`. Bump `RULES_VERSION` when you change them.
A run dealt under the old rules is then refused with "The game was updated during your run", rather than replaying
differently. Don't change rules mid-competition.
