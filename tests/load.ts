// Load test: many players entering and playing short compete runs at once.
// Run against a STAGING copy of the API with ENTRIES_PER_IP_PER_DAY raised (all requests come from one machine):
//   API=https://staging-api.example.com PLAYERS=2000 CONCURRENCY=200 node --experimental-strip-types tests/load.ts
import { Sim, type Dir, type Move } from '../shared/sim.ts';

const BASE = process.env.API || 'http://localhost:8787';
const PLAYERS = Number(process.env.PLAYERS || 200), CONC = Number(process.env.CONCURRENCY || 50), RUNS = Number(process.env.RUNS || 2);
const tag = Date.now().toString(36);
const lat: Record<string, number[]> = { enter: [], start: [], finish: [], leaderboard: [] };
let errors = 0;
const hex = (n: number) => Array.from({ length: n }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
async function call(kind: string, path: string, body?: unknown, token?: string) {
  const t = performance.now();
  const r = await fetch(BASE + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  lat[kind].push(performance.now() - t);
  if (!r.ok) { errors++; throw new Error(`${kind} ${r.status} ${await r.text()}`); }
  return r.json() as Promise<any>;
}
async function player(i: number) {
  const e = await call('enter', '/api/enter', { name: `load${tag}${i}`.slice(0, 20), email: `load${tag}${i}@example.com`, adult: true, terms: 'draft-2026-12-10', device: hex(32) });
  for (let k = 0; k < RUNS; k++) {
    const s = await call('start', '/api/runs/start', {}, e.token);
    const sim = new Sim(s.seed, s.hist), moves: Move[] = [];
    for (let j = 0; j < 10; j++) { const before = sim.dir; sim.step(j === 4 ? (2 as Dir) : null); if (sim.dir !== before) moves.push([j, sim.dir]); }
    await new Promise(r => setTimeout(r, 1500));   // a short run takes real time to play
    await call('finish', `/api/runs/${s.runId}/finish`, { moves, steps: sim.steps, ended: 'quit', claimed: sim.score }, e.token);
  }
  await call('leaderboard', '/api/leaderboard');
}
const t0 = performance.now();
let next = 0;
await Promise.all(Array.from({ length: CONC }, async () => { while (next < PLAYERS) { const i = next++; try { await player(i); } catch (err) { if (errors < 5) console.log(String(err)); } } }));
const secs = (performance.now() - t0) / 1000;
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]) : 0; };
console.log(`${PLAYERS} players × ${RUNS} runs in ${secs.toFixed(1)}s, ${errors} errors`);
for (const [k, a] of Object.entries(lat)) console.log(`${k.padEnd(12)} n=${a.length}  p50 ${pct(a, .5)}ms  p95 ${pct(a, .95)}ms  p99 ${pct(a, .99)}ms`);
