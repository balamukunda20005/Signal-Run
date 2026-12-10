// A strong test bot that plays the shared simulation directly (no browser): shortest path to a Ring,
// then a booster, then the nearest signal, through the wrapping walls, avoiding its own tail.
// Used to check Ring difficulty and to produce long, realistic runs for replay tests.
import { Sim, type Dir, type Move, DIR_VEC, type History } from '../shared/sim.ts';
import { COLS, ROWS } from '../shared/rules.ts';

function bfs(sim: Sim, targets: Set<number>): Dir | null {
  const h = sim.snake[0];
  const blocked = new Set<number>();
  // the tail end moves away this step, so it is safe to enter
  for (let i = 0; i < sim.snake.length - 1; i++) blocked.add(sim.snake[i].y * COLS + sim.snake[i].x);
  const start = h.y * COLS + h.x, first = new Map<number, Dir>(), q: number[] = [];
  for (const d of [0, 1, 2, 3] as Dir[]) {
    if ((d + 2) % 4 === sim.dir && sim.snake.length > 1) continue;
    const v = DIR_VEC[d], nx = (h.x + v.x + COLS) % COLS, ny = (h.y + v.y + ROWS) % ROWS, k = ny * COLS + nx;
    if (blocked.has(k) || first.has(k)) continue;
    first.set(k, d); q.push(k);
  }
  for (let qi = 0; qi < q.length; qi++) {
    const k = q[qi];
    if (targets.has(k)) return first.get(k)!;
    const x = k % COLS, y = Math.floor(k / COLS);
    for (const d of [0, 1, 2, 3] as Dir[]) {
      const v = DIR_VEC[d], nk = ((y + v.y + ROWS) % ROWS) * COLS + (x + v.x + COLS) % COLS;
      if (blocked.has(nk) || first.has(nk) || nk === start) continue;
      first.set(nk, first.get(k)!); q.push(nk);
    }
  }
  return null;
}
function freeSpace(sim: Sim, d: Dir) {
  const h = sim.snake[0], v = DIR_VEC[d], sx = (h.x + v.x + COLS) % COLS, sy = (h.y + v.y + ROWS) % ROWS;
  const blocked = new Set(sim.snake.slice(0, -1).map(p => p.y * COLS + p.x));
  if (blocked.has(sy * COLS + sx)) return -1;
  const seen = new Set([sy * COLS + sx]), q = [sy * COLS + sx];
  for (let i = 0; i < q.length && q.length < 300; i++) {
    const x = q[i] % COLS, y = Math.floor(q[i] / COLS);
    for (const dd of [0, 1, 2, 3] as Dir[]) {
      const vv = DIR_VEC[dd], nk = ((y + vv.y + ROWS) % ROWS) * COLS + (x + vv.x + COLS) % COLS;
      if (!blocked.has(nk) && !seen.has(nk)) { seen.add(nk); q.push(nk); }
    }
  }
  return seen.size;
}
const cellsOf = (b: { x: number; y: number }) => [b.y * COLS + b.x, b.y * COLS + b.x + 1, (b.y + 1) * COLS + b.x, (b.y + 1) * COLS + b.x + 1];

export function botRun(seed: string, hist: History, maxSteps = 20000) {
  const sim = new Sim(seed, hist), moves: Move[] = [];
  const seen: string[] = [];
  while (!sim.dead && sim.steps < maxSteps) {
    let d: Dir | null = null;
    if (sim.ring) d = bfs(sim, new Set(cellsOf(sim.ring)));
    if (d === null && sim.boost) d = bfs(sim, new Set(cellsOf(sim.boost)));
    if (d === null) d = bfs(sim, new Set(sim.foods.map(f => f.y * COLS + f.x)));
    // don't walk into a pocket smaller than the snake
    if (d !== null && freeSpace(sim, d) < sim.snake.length) d = null;
    if (d === null) {
      let best = -1;
      for (const c of [0, 1, 2, 3] as Dir[]) { if ((c + 2) % 4 === sim.dir) continue; const f = freeSpace(sim, c); if (f > best) { best = f; d = c; } }
    }
    const before = sim.dir, step = sim.steps;
    const ev = sim.step(d);
    if (sim.dir !== before) moves.push([step, sim.dir]);
    for (const e of ev) if (e.t === 'ringSpawn') seen.push(`${e.ring.name}@${sim.eaten}`);
  }
  return { result: sim.result(), moves, seen };
}
