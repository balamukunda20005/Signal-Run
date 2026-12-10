// Signal Run competition API (Cloudflare Worker + D1).
//
//   POST /api/enter                 name, email, 18+ and terms → a token for this browser
//   GET  /api/me                    the player's runs, runs left and leaderboard rank
//   POST /api/runs/start            deals a run: a random seed, counted as used from now on
//   POST /api/runs/:id/finish       the moves of that run → replayed here; the score is the server's own
//   POST /api/runs/:id/checkpoint   progress of a run still being played, so it can count as far as it got
//   GET  /api/leaderboard           top 100 (name, Rings, score), cached for 30 seconds
//   /api/admin/...                  winner checks, duplicate checks, bans (needs ADMIN_KEY)
//
// The browser never decides a score. It sends the seed's moves; this worker replays them with the same rules
// file the game uses (../../shared/sim.ts) and stores what the replay gives.

import { replay, validMoves, newSeed, historyOf, better, type History, type Move } from '../../shared/sim.ts';
import { RULES_VERSION, COMPETE_RUNS, MAX_STEPS, MAX_MOVES } from '../../shared/rules.ts';

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGINS: string;
  OPENS_AT?: string;
  CLOSES_AT?: string;
  ADMIN_KEY?: string;
  IP_SALT?: string;
  TURNSTILE_SECRET?: string;
  ENTRIES_PER_IP_PER_DAY?: string;   // raise only on a staging copy, for load tests from one machine
}

const TERMS_ACCEPTED = /^draft-2026-12-10$|^v\d+/;   // accept the current draft and any approved "vN" version
const LEADERBOARD_SIZE = 100;
const LIMITS = { entriesPerIpPerDay: 50, entriesPerDevice: 3, startsPerMinute: 6, finishesPerMinute: 12 };

// ---------- small helpers ----------
class HttpError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }
const fail = (status: number, code: string, message: string): never => { throw new HttpError(status, code, message); };

function cors(env: Env, req: Request): Record<string, string> {
  const origin = req.headers.get('origin') || '';
  const allowed = env.ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean);
  const ok = allowed.includes('*') ? '*' : allowed.includes(origin) ? origin : '';
  return ok ? { 'access-control-allow-origin': ok, 'access-control-allow-headers': 'content-type, authorization, x-admin-key', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-max-age': '86400', vary: 'origin' } : {};
}
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, '0')).join('');
}
const randomHex = (bytes: number) => { const a = new Uint8Array(bytes); crypto.getRandomValues(a); return Array.from(a, b => b.toString(16).padStart(2, '0')).join(''); };
const now = () => Date.now();

/** One entry per address: lower case; drop +tags; Gmail ignores dots. */
export function normaliseEmail(raw: string) {
  const e = raw.trim().toLowerCase();
  const at = e.lastIndexOf('@'); if (at < 1) return e;
  let local = e.slice(0, at), domain = e.slice(at + 1);
  local = local.split('+')[0];
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
// letters (any language), numbers, spaces and . _ - ; 2 to 20 characters
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,18}[\p{L}\p{N}._-]$|^[\p{L}\p{N}]{2}$/u;
// Words that never belong on a public board. Extend these, and review names before launch.
// BLOCKED_ANYWHERE: blocked even inside a longer word (rarely part of a real name).
// BLOCKED_WORDS: blocked only as a whole word, so real names that contain them still pass
// (Draper, Grapes, Nazir, Shital, Badminton...).
const BLOCKED_ANYWHERE = ['fuck', 'nigg', 'cunt', 'ultrahuman', 'moderator', 'hitler'];
const BLOCKED_WORDS = ['admin', 'official', 'shit', 'fag', 'rape', 'nazi', 'whore', 'slut'];
export function blockedName(name: string) {
  const squashed = name.toLowerCase().replace(/[^a-z]/g, '');
  if (BLOCKED_ANYWHERE.some(w => squashed.includes(w))) return true;
  const words = name.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  return words.some(w => BLOCKED_WORDS.some(b => w === b || w === b + 's'));
}

async function body<T>(req: Request): Promise<T> {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > 512 * 1024) fail(413, 'too_large', 'That request is too large.');
  try { return await req.json() as T; } catch { return fail(400, 'bad_json', 'That request could not be read.'); }
}

async function limit(env: Env, key: string, max: number, windowMs: number) {
  const t = now();
  const row = await env.DB.prepare('SELECT n, reset_at FROM limits WHERE k = ?').bind(key).first<{ n: number; reset_at: number }>();
  if (!row || row.reset_at <= t) {
    await env.DB.prepare('INSERT INTO limits (k, n, reset_at) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = 1, reset_at = excluded.reset_at').bind(key, t + windowMs).run();
    return;
  }
  if (row.n >= max) fail(429, 'slow_down', 'Too many attempts. Please wait a moment and try again.');
  await env.DB.prepare('UPDATE limits SET n = n + 1 WHERE k = ?').bind(key).run();
}

function window_(env: Env) {
  const t = now();
  const opens = env.OPENS_AT ? Date.parse(env.OPENS_AT) : 0, closes = env.CLOSES_AT ? Date.parse(env.CLOSES_AT) : Infinity;
  return { open: t >= opens && t < closes, opens, closes, notYet: t < opens };
}

async function ipHash(env: Env, req: Request) {
  const ip = req.headers.get('cf-connecting-ip') || '';
  return ip ? (await sha256((env.IP_SALT || 'signal-run') + ip)).slice(0, 32) : null;
}

// ---------- players ----------
interface PlayerRow { id: string; name: string; email: string; best_run: string | null; best_rings: number | null; best_score: number | null; best_at: number | null; banned: number }
interface RunRow {
  id: string; player_id: string; n: number; seed: string; hist: string; rules: number; status: string; started_at: number; finished_at: number | null;
  ended: string | null; steps: number | null; score: number | null; rings: number | null; ring_names: string | null; eaten: number | null; len: number | null;
  best_combo: number | null; time_ms: number | null; boosts: number | null; claimed: number | null; flags: string | null; counts: number; moves?: string | null;
  checkpoint_at?: number | null;   // when the game last sent this live run's moves (see /checkpoint)
}

async function auth(env: Env, req: Request): Promise<PlayerRow> {
  const h = req.headers.get('authorization') || '';
  const tok = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!/^[0-9a-f]{64}$/.test(tok)) fail(401, 'signed_out', 'Please enter the competition again.');
  const p = await env.DB.prepare('SELECT p.id, p.name, p.email, p.best_run, p.best_rings, p.best_score, p.best_at, p.banned FROM tokens t JOIN players p ON p.id = t.player_id WHERE t.hash = ?')
    .bind(await sha256(tok)).first<PlayerRow>();
  if (!p) fail(401, 'signed_out', 'Please enter the competition again.');
  if (p!.banned) fail(403, 'banned', 'This entry has been removed from the competition. Contact us if you think this is a mistake.');
  return p!;
}

const runOut = (r: RunRow) => ({
  id: r.id, n: r.n, score: r.score ?? 0, rings: r.rings ?? 0, ringNames: r.ring_names ? JSON.parse(r.ring_names) : [],
  eaten: r.eaten ?? 0, len: r.len ?? 1, bestCombo: r.best_combo ?? 1, timeMs: r.time_ms ?? 0, at: r.finished_at ?? r.started_at, ended: r.ended || r.status,
  counts: !!r.counts,
});

async function rankOf(env: Env, p: { best_rings: number | null; best_score: number | null; best_at: number | null; banned?: number }) {
  if (p.best_at == null || p.banned) return null;
  const r = await env.DB.prepare(`SELECT COUNT(*) AS c FROM players WHERE banned = 0 AND best_at IS NOT NULL AND (
      best_rings > ?1 OR (best_rings = ?1 AND best_score > ?2) OR (best_rings = ?1 AND best_score = ?2 AND best_at < ?3))`)
    .bind(p.best_rings, p.best_score, p.best_at).first<{ c: number }>();
  return (r?.c ?? 0) + 1;
}

async function meOf(env: Env, p: PlayerRow) {
  const { results } = await env.DB.prepare('SELECT * FROM runs WHERE player_id = ? ORDER BY n').bind(p.id).all<RunRow>();
  const finished = results.filter(r => r.status !== 'live');
  const w = window_(env);
  const players = await env.DB.prepare('SELECT COUNT(*) AS c FROM players WHERE banned = 0 AND best_at IS NOT NULL').first<{ c: number }>();
  const fresh = await env.DB.prepare('SELECT best_rings, best_score, best_at, banned FROM players WHERE id = ?').bind(p.id).first<PlayerRow>();
  return {
    name: p.name,
    runs: finished.map(runOut),
    used: results.length,
    left: Math.max(0, COMPETE_RUNS - results.length),
    done: finished.length >= COMPETE_RUNS,
    rank: await rankOf(env, fresh!),
    players: players?.c ?? 0,
    closesAt: env.CLOSES_AT || null,
    open: w.open,
  };
}

async function newToken(env: Env, playerId: string, device: string | null) {
  const tok = randomHex(32);
  await env.DB.prepare('INSERT INTO tokens (hash, player_id, device, created_at) VALUES (?, ?, ?, ?)').bind(await sha256(tok), playerId, device, now()).run();
  return tok;
}

async function verifyTurnstile(env: Env, req: Request, token?: string) {
  if (!env.TURNSTILE_SECRET) return;
  if (!token) fail(400, 'bot_check', 'Please complete the check and try again.');
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET); form.append('response', token!);
  const ip = req.headers.get('cf-connecting-ip'); if (ip) form.append('remoteip', ip);
  const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
  const d = await r.json<{ success: boolean }>();
  if (!d.success) fail(400, 'bot_check', 'The check didn’t go through. Please try again.');
}

// ---------- routes ----------
async function enter(env: Env, req: Request) {
  const b = await body<{ name?: string; email?: string; adult?: boolean; terms?: string; turnstile?: string; device?: string }>(req);
  const w = window_(env);
  if (w.notYet) fail(403, 'not_open', 'The competition hasn’t started yet.');
  if (!w.open) fail(403, 'closed', 'The competition has closed.');
  const name = (b.name || '').trim().replace(/\s+/g, ' '), email = (b.email || '').trim();
  const device = typeof b.device === 'string' && /^[0-9a-f]{32}$/.test(b.device) ? b.device : null;
  if (!NAME_RE.test(name)) fail(400, 'bad_name', 'Pick a leaderboard name of 2 to 20 letters or numbers.');
  if (blockedName(name)) fail(400, 'bad_name', 'Please pick a different leaderboard name.');
  if (!EMAIL_RE.test(email) || email.length > 254) fail(400, 'bad_email', 'Check your email address.');
  if (b.adult !== true) fail(400, 'not_adult', 'You must be 18 or older to enter.');
  if (!b.terms || !TERMS_ACCEPTED.test(b.terms)) fail(400, 'terms', 'Please accept the latest Terms and Conditions.');
  await verifyTurnstile(env, req, b.turnstile);
  const ih = await ipHash(env, req), emailKey = normaliseEmail(email), nameKey = name.toLowerCase();

  // coming back on another phone or browser: the same email gets the same entry (and the same five runs), under the
  // name it first entered with, even if the player typed a different one (the name is public anyway; nobody gets locked out)
  const existing = await env.DB.prepare('SELECT id, name, email, best_run, best_rings, best_score, best_at, banned FROM players WHERE email_key = ?').bind(emailKey).first<PlayerRow>();
  if (existing) {
    if (existing.banned) fail(403, 'banned', 'This entry has been removed from the competition.');
    await limit(env, `restore:${emailKey}`, 5, 86400000);
    return json({ token: await newToken(env, existing.id, device), me: await meOf(env, existing) });
  }
  if (ih) await limit(env, `enter-ip:${ih}`, Number(env.ENTRIES_PER_IP_PER_DAY) || LIMITS.entriesPerIpPerDay, 86400000);
  if (device) {
    const c = await env.DB.prepare('SELECT COUNT(*) AS c FROM players WHERE device = ?').bind(device).first<{ c: number }>();
    if ((c?.c ?? 0) >= LIMITS.entriesPerDevice) fail(429, 'device_limit', 'This device has already been used to enter. One entry per person.');
  }
  const taken = await env.DB.prepare('SELECT 1 FROM players WHERE name_key = ?').bind(nameKey).first();
  if (taken) fail(409, 'name_taken', 'That leaderboard name is taken. Try another.');
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare('INSERT INTO players (id, name, name_key, email, email_key, terms, adult, created_at, ip_hash, device) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)')
      .bind(id, name, nameKey, email, emailKey, b.terms, now(), ih, device).run();
  } catch (e) {
    fail(409, 'taken', 'That name or email was just taken. Try again.');   // a race on the unique indexes
  }
  const p: PlayerRow = { id, name, email, best_run: null, best_rings: null, best_score: null, best_at: null, banned: 0 };
  return json({ token: await newToken(env, id, device), me: await meOf(env, p) });
}

const boardKey = (req: Request) => new Request(new URL('/api/leaderboard', req.url).toString());
/** After a player's best changes, drop the cached board at this location so they see themselves straight away.
 *  Other locations refresh within 30 seconds. */
const purgeBoard = (req: Request, ctx: ExecutionContext) => ctx.waitUntil(caches.default.delete(boardKey(req)).then(() => undefined, () => undefined));

/** A run dealt under older rules can't be replayed fairly: remove it, so the player gets that run back. */
const voidRun = (env: Env, runId: string) => env.DB.prepare('DELETE FROM runs WHERE id = ?').bind(runId).run();

/**
 * Score a live run by replaying its moves, store the result and update the player's best counted run.
 * `playedUntil` is when the moves were last known: now for a normal finish, or the last checkpoint for a run settled
 * later. The time checks (too fast, after the close) use it, so a run settled after the close still counts if it was
 * played before. Returns whether the player's best changed.
 */
async function settle(env: Env, run: RunRow, p: PlayerRow, moves: Move[], steps: number, ended: string, claimed: number | null, playedUntil: number) {
  const res = replay(run.seed, JSON.parse(run.hist), moves, steps);   // the server's own score
  const flags: string[] = [];
  if (ended === 'crash' && !res.dead) flags.push('no_crash');                    // said it crashed, but the replay didn't
  if (claimed !== null && (ended === 'crash' || ended === 'quit') && claimed !== res.score) flags.push('mismatch');
  // a run can't be played faster than real time: game time must fit inside the time since it was dealt
  if (playedUntil - run.started_at < res.timeMs * 0.9 - 1500) flags.push('too_fast');
  if (playedUntil > window_(env).closes) flags.push('late');
  const counts = !flags.some(f => f === 'too_fast' || f === 'late');
  const t = now();
  const upd = await env.DB.prepare(`UPDATE runs SET status = 'done', finished_at = ?, ended = ?, moves = ?, steps = ?, score = ?, rings = ?, ring_names = ?, eaten = ?, len = ?,
      best_combo = ?, time_ms = ?, boosts = ?, claimed = ?, flags = ?, counts = ? WHERE id = ? AND status = 'live'`)
    .bind(t, ended, JSON.stringify(moves), steps, res.score, res.rings, JSON.stringify(res.ringNames), res.eaten, res.len,
      res.bestCombo, res.timeMs, res.boosts, claimed, flags.join(',') || null, counts ? 1 : 0, run.id).run();
  let bestChanged = false;
  if (counts && upd.meta.changes > 0) {
    const cand = { rings: res.rings, score: res.score, at: t };
    const cur = p.best_at == null ? null : { rings: p.best_rings!, score: p.best_score!, at: p.best_at };
    if (!cur || better(cand, cur)) {
      await env.DB.prepare('UPDATE players SET best_run = ?, best_rings = ?, best_score = ?, best_at = ? WHERE id = ?').bind(run.id, res.rings, res.score, t, p.id).run();
      p.best_run = run.id; p.best_rings = res.rings; p.best_score = res.score; p.best_at = t;
      bestChanged = true;
    }
  }
  return { flags, counts, bestChanged };
}

/** Close a run that was dealt but never finished (another device started a run, or the competition closed).
 *  If the game sent a checkpoint, the run counts as far as it got; otherwise it is used up with no score. */
async function closeLive(env: Env, run: RunRow, p: PlayerRow) {
  if (run.rules !== RULES_VERSION) { await voidRun(env, run.id); return false; }
  if (run.moves && run.steps) {
    const s = await settle(env, run, p, JSON.parse(run.moves), run.steps, 'abandoned', null, run.checkpoint_at ?? run.started_at);
    return s.bestChanged;
  }
  await env.DB.prepare("UPDATE runs SET status = 'abandoned', ended = 'abandoned', finished_at = ?, score = 0, rings = 0, ring_names = '[]', counts = 0 WHERE id = ? AND status = 'live'").bind(now(), run.id).run();
  return false;
}

async function startRun(env: Env, req: Request, ctx: ExecutionContext) {
  const p = await auth(env, req);
  const w = window_(env);
  if (w.notYet) fail(403, 'not_open', 'The competition hasn’t started yet.');
  if (!w.open) fail(403, 'closed', 'The competition has closed.');
  const b = await body<{ force?: boolean }>(req);
  const runsOf = async () => (await env.DB.prepare('SELECT * FROM runs WHERE player_id = ? ORDER BY n').bind(p.id).all<RunRow>()).results;
  let results = await runsOf();
  // a run still in progress (another phone or tab, or one never sent back): ask first, then close it.
  // Asking doesn't count towards the start limit below.
  const live = results.filter(r => r.status === 'live');
  if (live.length && b.force !== true) fail(409, 'run_in_progress', 'You have a run in progress on another device or tab. Starting a new run here ends that one.');
  await limit(env, `start:${p.id}`, LIMITS.startsPerMinute, 60000);
  if (live.length) {
    let changed = false;
    for (const r of live) changed = (await closeLive(env, r, p)) || changed;
    if (changed) purgeBoard(req, ctx);
    results = await runsOf();
  }
  if (results.length >= COMPETE_RUNS) fail(403, 'no_runs_left', 'All five runs are used.');
  const hist: History = historyOf(results.filter(r => r.status === 'done').map(r => ({ eaten: r.eaten ?? 0, rings: r.rings ?? 0 })));
  const id = crypto.randomUUID(), seed = newSeed(), n = Math.max(0, ...results.map(r => r.n)) + 1;
  try {
    await env.DB.prepare("INSERT INTO runs (id, player_id, n, seed, hist, rules, status, started_at) VALUES (?, ?, ?, ?, ?, ?, 'live', ?)")
      .bind(id, p.id, n, seed, JSON.stringify(hist), RULES_VERSION, now()).run();
  } catch (e) {
    fail(409, 'busy', 'A run is already starting. Please try again.');   // two starts at once
  }
  return json({ runId: id, seed, hist, rules: RULES_VERSION });
}

function readMoves(b: { moves?: unknown; steps?: unknown }) {
  const steps = Number(b.steps);
  if (!Number.isInteger(steps) || steps < 0 || steps > MAX_STEPS) fail(400, 'bad_run', 'That run could not be read.');
  if (!validMoves(b.moves, steps) || (b.moves as Move[]).length > MAX_MOVES) fail(400, 'bad_run', 'That run could not be read.');
  return { moves: b.moves as Move[], steps };
}
const whyNot = (flags: string | string[] | null) => { const f = Array.isArray(flags) ? flags : (flags || '').split(','); return f.includes('late') ? 'late' : f.includes('too_fast') ? 'too_fast' : null; };

/** Progress of a run still being played: kept so the run can count as far as it got if it's never finished. */
async function checkpointRun(env: Env, req: Request, runId: string) {
  const p = await auth(env, req);
  await limit(env, `ckpt:${p.id}`, 20, 60000);
  const { moves, steps } = readMoves(await body<{ moves?: unknown; steps?: unknown }>(req));
  const r = await env.DB.prepare("UPDATE runs SET moves = ?, steps = ?, checkpoint_at = ? WHERE id = ? AND player_id = ? AND status = 'live' AND rules = ? AND (steps IS NULL OR steps <= ?)")
    .bind(JSON.stringify(moves), steps, now(), runId, p.id, RULES_VERSION, steps).run();
  return json({ ok: true, saved: r.meta.changes > 0 });
}

async function finishRun(env: Env, req: Request, runId: string, ctx: ExecutionContext) {
  const p = await auth(env, req);
  await limit(env, `finish:${p.id}`, LIMITS.finishesPerMinute, 60000);
  const b = await body<{ moves?: unknown; steps?: unknown; ended?: string; claimed?: unknown }>(req);
  const run = await env.DB.prepare('SELECT * FROM runs WHERE id = ? AND player_id = ?').bind(runId, p.id).first<RunRow>();
  if (!run) fail(404, 'no_run', 'That run wasn’t found.');
  if (run!.status !== 'live') {
    // already in (sending twice is harmless), or ended because a new run was started on another device or tab
    return json({ run: runOut(run!), me: await meOf(env, p), mismatch: false, counted: !!run!.counts, why: whyNot(run!.flags), replaced: run!.ended === 'abandoned' });
  }
  if (run!.rules !== RULES_VERSION) {
    await voidRun(env, run!.id);   // the player gets this run back
    fail(409, 'rules_changed', 'The game was updated during your run, so this run doesn’t count and you get it back. Please reload the page.');
  }
  const { moves, steps } = readMoves(b);
  const ended = b.ended === 'quit' || b.ended === 'reload' ? b.ended : 'crash';
  const claimed = Number.isFinite(Number(b.claimed)) ? Math.round(Number(b.claimed)) : null;
  const s = await settle(env, run!, p, moves, steps, ended, claimed, now());
  if (s.bestChanged) purgeBoard(req, ctx);
  const fresh = await env.DB.prepare('SELECT * FROM runs WHERE id = ?').bind(runId).first<RunRow>();
  return json({ run: runOut(fresh!), me: await meOf(env, p), mismatch: s.flags.includes('mismatch'), counted: s.counts, why: whyNot(s.flags), replaced: false });
}

async function leaderboard(env: Env, req: Request, ctx: ExecutionContext) {
  // everyone checks the board often: build it at most every 30 seconds and let the edge cache serve it
  const cache = caches.default, key = boardKey(req);
  const hit = await cache.match(key);
  if (hit) return hit;
  const { results } = await env.DB.prepare(`SELECT p.name, p.best_rings AS rings, p.best_score AS score, r.ring_names FROM players p JOIN runs r ON r.id = p.best_run
      WHERE p.banned = 0 AND p.best_at IS NOT NULL ORDER BY p.best_rings DESC, p.best_score DESC, p.best_at ASC LIMIT ?`).bind(LEADERBOARD_SIZE).all<{ name: string; rings: number; score: number; ring_names: string }>();
  const players = await env.DB.prepare('SELECT COUNT(*) AS c FROM players WHERE banned = 0 AND best_at IS NOT NULL').first<{ c: number }>();
  const res = json({
    top: results.map((r, i) => ({ rank: i + 1, name: r.name, rings: r.rings, ringNames: JSON.parse(r.ring_names || '[]'), score: r.score })),
    players: players?.c ?? 0, closesAt: env.CLOSES_AT || null, updatedAt: new Date().toISOString(),
  }, 200, { 'cache-control': 'public, max-age=30' });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// ---------- admin: checking winners before prizes go out ----------
async function admin(env: Env, req: Request, path: string, ctx: ExecutionContext) {
  if (!env.ADMIN_KEY || req.headers.get('x-admin-key') !== env.ADMIN_KEY) fail(401, 'admin', 'Admin key required.');
  const url = new URL(req.url);
  if (path === '/api/admin/top' && req.method === 'GET') {
    // the top N with private details and duplicate hints, for checking before contacting winners
    const n = Math.min(500, Number(url.searchParams.get('n') || 50));
    const { results } = await env.DB.prepare(`SELECT p.id, p.name, p.email, p.email_key, p.created_at, p.ip_hash, p.device, p.best_rings, p.best_score, p.best_at, p.best_run,
        (SELECT COUNT(*) FROM players q WHERE q.ip_hash = p.ip_hash AND p.ip_hash IS NOT NULL) AS same_ip,
        (SELECT COUNT(*) FROM players q WHERE q.device = p.device AND p.device IS NOT NULL) AS same_device,
        (SELECT GROUP_CONCAT(flags) FROM runs WHERE player_id = p.id AND flags IS NOT NULL) AS flags
      FROM players p WHERE p.banned = 0 AND p.best_at IS NOT NULL ORDER BY p.best_rings DESC, p.best_score DESC, p.best_at ASC LIMIT ?`).bind(n).all();
    return json({ top: results.map((r, i) => ({ rank: i + 1, ...r })) });
  }
  const runM = path.match(/^\/api\/admin\/runs\/([\w-]+)$/);
  if (runM && req.method === 'GET') {
    // everything needed to replay and watch a run again
    const r = await env.DB.prepare('SELECT * FROM runs WHERE id = ?').bind(runM[1]).first<RunRow>();
    if (!r) fail(404, 'no_run', 'Not found.');
    const check = r!.moves ? replay(r!.seed, JSON.parse(r!.hist), JSON.parse(r!.moves), r!.steps ?? 0) : null;
    return json({ run: { ...r, moves: r!.moves ? JSON.parse(r!.moves) : null, hist: JSON.parse(r!.hist) }, replayed: check });
  }
  if (path === '/api/admin/ban' && req.method === 'POST') {
    const b = await body<{ playerId?: string; banned?: boolean }>(req);
    await env.DB.prepare('UPDATE players SET banned = ? WHERE id = ?').bind(b.banned === false ? 0 : 1, b.playerId).run();
    return json({ ok: true });
  }
  if (path === '/api/admin/rename' && req.method === 'POST') {
    const b = await body<{ playerId?: string; name?: string }>(req);
    const name = (b.name || '').trim();
    if (!NAME_RE.test(name)) fail(400, 'bad_name', 'Invalid name.');
    // names are unique ignoring case; another player holding it would otherwise hit the unique index (a 500)
    const clash = await env.DB.prepare('SELECT 1 FROM players WHERE name_key = ? AND id != ?').bind(name.toLowerCase(), b.playerId ?? '').first();
    if (clash) fail(409, 'name_taken', 'That leaderboard name is taken.');
    await env.DB.prepare('UPDATE players SET name = ?, name_key = ? WHERE id = ?').bind(name, name.toLowerCase(), b.playerId).run();
    return json({ ok: true });
  }
  if (path === '/api/admin/finalize' && req.method === 'POST') {
    // after the close: settle every run that was dealt but never sent back. With a checkpoint it counts as far as it
    // got (if that was before the close); without one it is used up with no score. While the competition is open, only
    // runs dealt over 2 hours ago are touched, so nobody's run in progress is cut short.
    const w = window_(env), cutoff = w.open ? now() - 2 * 3600000 : Infinity;
    const { results } = await env.DB.prepare("SELECT * FROM runs WHERE status = 'live' AND started_at < ?").bind(cutoff === Infinity ? Number.MAX_SAFE_INTEGER : cutoff).all<RunRow>();
    let scored = 0, empty = 0, voided = 0, changed = false;
    for (const r of results) {
      const p = await env.DB.prepare('SELECT id, name, email, best_run, best_rings, best_score, best_at, banned FROM players WHERE id = ?').bind(r.player_id).first<PlayerRow>();
      if (!p) continue;
      if (r.rules !== RULES_VERSION) voided++; else if (r.moves && r.steps) scored++; else empty++;
      changed = (await closeLive(env, r, p)) || changed;
    }
    if (changed) purgeBoard(req, ctx);
    return json({ settled: results.length, scored, empty, voided });
  }
  if (path === '/api/admin/stats' && req.method === 'GET') {
    const s = await env.DB.prepare(`SELECT (SELECT COUNT(*) FROM players) AS players, (SELECT COUNT(*) FROM runs) AS runs,
        (SELECT COUNT(*) FROM runs WHERE flags IS NOT NULL) AS flagged, (SELECT COUNT(*) FROM players WHERE best_rings = 4) AS full_sets`).first();
    return json(s);
  }
  return fail(404, 'not_found', 'Not found.');
}

// ---------- entry point ----------
export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const h = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    const path = new URL(req.url).pathname.replace(/\/$/, '');
    try {
      let res: Response;
      if (path === '/api/enter' && req.method === 'POST') res = await enter(env, req);
      else if (path === '/api/me' && req.method === 'GET') res = json(await meOf(env, await auth(env, req)));
      else if (path === '/api/runs/start' && req.method === 'POST') res = await startRun(env, req, ctx);
      else if (path.startsWith('/api/runs/') && path.endsWith('/finish') && req.method === 'POST') res = await finishRun(env, req, decodeURIComponent(path.split('/')[3]), ctx);
      else if (path.startsWith('/api/runs/') && path.endsWith('/checkpoint') && req.method === 'POST') res = await checkpointRun(env, req, decodeURIComponent(path.split('/')[3]));
      else if (path === '/api/leaderboard' && req.method === 'GET') res = await leaderboard(env, req, ctx);
      else if (path.startsWith('/api/admin/')) res = await admin(env, req, path, ctx);
      else if (path === '/api/health') res = json({ ok: true, rules: RULES_VERSION });
      else res = fail(404, 'not_found', 'Not found.');
      res = new Response(res.body, res);   // cached responses have fixed headers: copy before adding CORS
      for (const [k, v] of Object.entries(h)) res.headers.set(k, v);
      return res;
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.code, message: e.message }, e.status, h);
      console.error(e);
      return json({ error: 'server', message: 'Something went wrong on our side. Please try again.' }, 500, h);
    }
  },
};
