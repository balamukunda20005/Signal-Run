// End-to-end check of the competition API against a running worker.
//   npm run api:migrate:local && npm run api:dev     (in one terminal)
//   node --experimental-strip-types tests/api.e2e.ts  (in another)
import { Sim, replay, type Dir, type Move } from '../shared/sim.ts';
import { botRun } from './botlib.ts';

const BASE = process.env.API || 'http://localhost:8787';
const ADMIN = process.env.ADMIN_KEY || 'dev-admin-key';
let pass = 0, failN = 0;
const ok = (c: boolean, msg: string) => { if (c) { pass++; console.log('  ✓ ' + msg); } else { failN++; console.log('  ✗ ' + msg); } };
async function call(path: string, body?: unknown, token?: string, extra: Record<string, string> = {}) {
  const r = await fetch(BASE + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json() as any };
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const tag = Date.now().toString(36);
const dev = () => Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');

/** A short, honest run: a few steps then a quit, so it can be sent back quickly without looking too fast. */
function shortRun(seed: string, hist: any, steps = 12) {
  const sim = new Sim(seed, hist), moves: Move[] = [];
  for (let i = 0; i < steps && !sim.dead; i++) { const d = (i === 5 ? 0 : null) as Dir | null; const before = sim.dir; sim.step(d); if (sim.dir !== before) moves.push([i, sim.dir]); }
  return { moves, res: sim.result() };
}

console.log('entry');
const email = `Player.One.${tag}+test@gmail.com`, name = `Tester ${tag}`.slice(0, 20);
let r = await call('/api/enter', { name, email, adult: true, terms: 'draft-2026-12-10', device: dev() });
ok(r.status === 200 && /^[0-9a-f]{64}$/.test(r.data.token), 'enter returns a token');
const token = r.data.token;
ok(r.data.me.left === 5 && r.data.me.runs.length === 0, 'five runs left, none played');
r = await call('/api/enter', { name: 'Someone Else', email: `playerone${tag}+other@gmail.com`, adult: true, terms: 'draft-2026-12-10', device: dev() });
ok(r.status === 200 && r.data.me.name === name, 'same Gmail address (dots/+tag) under another name brings back the same entry, under its first name');
r = await call('/api/enter', { name: name.toUpperCase(), email: `x${tag}@example.com`, adult: true, terms: 'draft-2026-12-10', device: dev() });
ok(r.status === 409 && r.data.error === 'name_taken', 'leaderboard names are unique (ignoring case)');
r = await call('/api/enter', { name: `Draper ${tag.slice(-4)}`, email: `draper${tag}@example.com`, adult: true, terms: 'draft-2026-12-10', device: dev() });
ok(r.status === 200, 'a real name containing a blocked word inside it (Draper) is allowed');
r = await call('/api/enter', { name: `Shit ${tag.slice(-4)}`, email: `blocked${tag}@example.com`, adult: true, terms: 'draft-2026-12-10', device: dev() });
ok(r.status === 400 && r.data.error === 'bad_name', 'a blocked whole word is refused');
r = await call('/api/enter', { name: 'A', email: 'bad', adult: false, terms: 'x', device: dev() });
ok(r.status === 400, 'bad input is refused');
r = await call('/api/enter', { name: 'Ok Name ' + tag.slice(-3), email: `y${tag}@example.com`, adult: false, terms: 'draft-2026-12-10', device: dev() });
ok(r.status === 400 && r.data.error === 'not_adult', '18+ confirmation is required');
r = await call('/api/me');
ok(r.status === 401, 'no token: signed out');
const back = await call('/api/enter', { name, email, adult: true, terms: 'draft-2026-12-10', device: dev() });
ok(back.status === 200 && back.data.token !== token, 'same email + same name on another device restores the entry');

console.log('runs');
r = await call('/api/runs/start', {}, token);
ok(r.status === 200 && /^[0-9a-f]{32}$/.test(r.data.seed), 'start deals a seed');
let run = r.data;
let sr = shortRun(run.seed, run.hist);
await sleep(1200);
r = await call(`/api/runs/${run.runId}/finish`, { moves: sr.moves, steps: sr.res.steps, ended: 'quit', claimed: sr.res.score }, token);
ok(r.status === 200 && r.data.run.score === sr.res.score && !r.data.mismatch, `server replay agrees with the game (score ${sr.res.score})`);
ok(r.data.me.used === 1 && r.data.me.left === 4 && r.data.run.counts, 'one run used, it counts');
r = await call(`/api/runs/${run.runId}/finish`, { moves: [], steps: 0, ended: 'quit', claimed: 0 }, token);
ok(r.status === 200 && r.data.run.score === sr.res.score, 'sending the same run twice changes nothing');

// a long run sent back instantly can't have been played in real time
r = await call('/api/runs/start', {}, token); run = r.data;
const long = botRun(run.seed, run.hist, 3000);
r = await call(`/api/runs/${run.runId}/finish`, { moves: long.moves, steps: long.result.steps, ended: 'crash', claimed: long.result.score }, token);
ok(r.status === 200 && !r.data.run.counts, `a ${Math.round(long.result.timeMs / 1000)}s run sent back at once is flagged and not counted`);

// lying about the score: the server keeps its own number
r = await call('/api/runs/start', {}, token); run = r.data;
sr = shortRun(run.seed, run.hist, 15);
await sleep(1500);
r = await call(`/api/runs/${run.runId}/finish`, { moves: sr.moves, steps: sr.res.steps, ended: 'quit', claimed: 999999 }, token);
ok(r.status === 200 && r.data.run.score === sr.res.score && r.data.mismatch, 'a made-up score is ignored and flagged');

// garbage moves are refused
r = await call('/api/runs/start', {}, token); run = r.data;
r = await call(`/api/runs/${run.runId}/finish`, { moves: [[3, 9], [1, 1]], steps: 10, ended: 'crash', claimed: 0 }, token);
ok(r.status === 400, 'badly formed moves are refused');
// that run is still open. The game sends its progress (a checkpoint) while it's played
const run4 = run.runId, ck = shortRun(run.seed, run.hist, 10);
r = await call(`/api/runs/${run4}/checkpoint`, { moves: ck.moves, steps: ck.res.steps }, token);
ok(r.status === 200 && r.data.saved, 'progress of a run in play is saved (checkpoint)');
// starting another run while one is in progress (another phone or tab) asks first
r = await call('/api/runs/start', {}, token);
ok(r.status === 409 && r.data.error === 'run_in_progress', 'starting while a run is in progress elsewhere asks first');
r = await call('/api/runs/start', { force: true }, token); run = r.data;
ok(r.status === 200, 'fifth run dealt once confirmed');
r = await call('/api/me', undefined, token);
ok(r.data.used === 5 && r.data.runs.some((x: any) => x.ended === 'abandoned'), 'the run left behind counts as used (abandoned)');
const left = await call(`/api/admin/runs/${run4}`, undefined, undefined, { 'x-admin-key': ADMIN });
ok(left.data.run.status === 'done' && left.data.run.steps === ck.res.steps && left.data.run.score === ck.res.score, 'it counts as far as its last checkpoint');
r = await call(`/api/runs/${run4}/finish`, { moves: ck.moves, steps: ck.res.steps, ended: 'crash', claimed: 0 }, token);
ok(r.status === 200 && r.data.replaced === true, 'the other device is told its run was ended by a new run');
// reload: a half-finished run is sent back with ended "reload" and counts as far as it got
sr = shortRun(run.seed, run.hist, 10);
await sleep(1200);
r = await call(`/api/runs/${run.runId}/finish`, { moves: sr.moves, steps: sr.res.steps, ended: 'reload', claimed: 0 }, token);
ok(r.status === 200 && r.data.run.score === sr.res.score && r.data.me.done, 'interrupted run counts as far as it got; all five used');
r = await call('/api/runs/start', {}, token);
ok(r.status === 403 && r.data.error === 'no_runs_left', 'no sixth run');

console.log('leaderboard');
r = await call('/api/leaderboard');
const me = r.data.top.find((x: any) => x.name === name);
ok(r.status === 200 && !!me, 'player is on the board');
ok(!JSON.stringify(r.data).includes('@'), 'no email addresses on the public board');
r = await call('/api/me', undefined, token);
ok(typeof r.data.rank === 'number' && r.data.rank >= 1, `rank is reported (#${r.data.rank})`);

console.log('admin');
r = await call('/api/admin/top?n=5');
ok(r.status === 401, 'admin needs the key');
r = await call('/api/admin/top?n=200', undefined, undefined, { 'x-admin-key': ADMIN });
const row = r.data.top?.find((x: any) => x.name === name);
ok(r.status === 200 && row && row.email === email && row.flags?.includes('too_fast'), 'admin sees email and flags for winner checks');
r = await call(`/api/admin/runs/${row.best_run}`, undefined, undefined, { 'x-admin-key': ADMIN });
ok(r.status === 200 && r.data.replayed.score === r.data.run.score, 'admin can replay any run');
const again = replay(r.data.run.seed, r.data.run.hist, r.data.run.moves, r.data.run.steps);
ok(again.score === r.data.run.score, 'the stored run replays the same here too');
// renaming: a name another player holds is refused clearly; a player can keep their own name in another case
const other = await call('/api/enter', { name: `Other ${tag}`.slice(0, 20), email: `other${tag}@example.com`, adult: true, terms: 'draft-2026-12-10', device: dev() });
const meId = row.id;
r = await call('/api/admin/rename', { playerId: meId, name: `Other ${tag}`.slice(0, 20).toUpperCase() }, undefined, { 'x-admin-key': ADMIN });
ok(other.status === 200 && r.status === 409 && r.data.error === 'name_taken', 'rename to a name another player holds gives a clear 409');
r = await call('/api/admin/rename', { playerId: meId, name: name.toLowerCase() }, undefined, { 'x-admin-key': ADMIN });
ok(r.status === 200, 'rename to your own name in another case is allowed');
r = await call('/api/admin/finalize', {}, undefined, { 'x-admin-key': ADMIN });
ok(r.status === 200 && typeof r.data.settled === 'number', `admin can settle runs never sent back (${r.data.settled} now)`);

console.log(`\n${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
