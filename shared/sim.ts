// Signal Run simulation: the whole game, without any drawing.
//
// Deterministic: the same seed, history and moves always give exactly the same run. The game in the browser
// and the competition server run this same file, so the server can replay a submitted run and work out the
// score itself instead of trusting the number the browser sends.
//
// Time inside a run is "game time": it only moves forward one step at a time, by that step's length.
// Every timer (Ring and booster waits, how long they stay, combo windows, caffeine and sleep) uses game time,
// so pausing, slow phones and dropped frames never change the outcome.

import {
  COLS, ROWS, SPEED, SIGNAL_IDS, COMBO_WINDOW_MS, COMBO_MAX, BOOST, RING_NAMES, RING_COUNT, RING_POINTS,
  RING_LIFE_MS, RING_AWAY, RING_GAPS, RING_BACK, RING_FIRST_DELAY_MS, RING_LATER_DELAY_MS, RING_RETRY_MS,
  type BoostType, type RingName,
} from './rules.ts';

// ---------- seeded randomness ----------
/** sfc32: a small, fast generator with good statistics. Seeded from a hex string. */
export function makeRng(seedHex: string): () => number {
  const h = seedHex.replace(/[^0-9a-f]/gi, '').padEnd(32, '0').slice(0, 32);
  let a = parseInt(h.slice(0, 8), 16) >>> 0, b = parseInt(h.slice(8, 16), 16) >>> 0;
  let c = parseInt(h.slice(16, 24), 16) >>> 0, d = parseInt(h.slice(24, 32), 16) >>> 0;
  if ((a | b | c | d) === 0) a = 0x9e3779b9;
  const next = () => {
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = ((c << 21) | (c >>> 11)) >>> 0;
    c = (c + t) >>> 0;
    return t / 4294967296;
  };
  for (let i = 0; i < 15; i++) next();   // warm up
  return next;
}

/** A new random seed (for practice runs and for the server). */
export function newSeed(): string {
  const a = new Uint32Array(4); crypto.getRandomValues(a);
  return Array.from(a, x => x.toString(16).padStart(8, '0')).join('');
}

// ---------- types ----------
export type Dir = 0 | 1 | 2 | 3;   // up, right, down, left
export const DIR_VEC: Record<Dir, { x: number; y: number }> = { 0: { x: 0, y: -1 }, 1: { x: 1, y: 0 }, 2: { x: 0, y: 1 }, 3: { x: -1, y: 0 } };
export const dirOf = (x: number, y: number): Dir => (y < 0 ? 0 : x > 0 ? 1 : y > 0 ? 2 : 3);

/** What the player has done before in this mode; nudges the Ring timing a little. */
export interface History { runs: number; avgEaten: number; bestRings: number }
export const NO_HISTORY: History = { runs: 0, avgEaten: 20, bestRings: 0 };

export interface Cell { x: number; y: number }
export interface Food extends Cell { id: string }
export interface BoostItem extends Cell { type: BoostType; until: number }
export interface RingItem extends Cell { name: RingName; until: number; life: number }

export type SimEvent =
  | { t: 'eat'; food: Food; pts: number; combo: number }
  | { t: 'boostSpawn'; boost: BoostItem }
  | { t: 'boostTake'; boost: BoostItem }
  | { t: 'boostExpire'; boost: BoostItem }
  | { t: 'ringSpawn'; ring: RingItem }
  | { t: 'ringTake'; ring: RingItem; count: number; all: boolean }
  | { t: 'ringMiss'; ring: RingItem }
  | { t: 'die' };

export interface RunResult {
  score: number; rings: number; ringNames: RingName[]; eaten: number; len: number;
  bestCombo: number; timeMs: number; steps: number; dead: boolean; boosts: number;
}

// ---------- the ring plan ----------
/** Signals needed for each Ring, counted from the previous Ring, nudged by the player's history. */
export function ringPlan(hist: History, rnd: () => number): number[] {
  const ri = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const p = RING_GAPS.map(([lo, hi]) => ri(lo, hi));
  if (hist.runs >= 2 && hist.avgEaten < 15) p[1] -= 4;   // keeps crashing early: let them see a second Ring
  if (hist.bestRings >= 2) p[1] += 3;                     // already got two before: the second is scarcer
  if (hist.bestRings >= 3) p[3] += 6;                     // already got three: the fourth is harder
  if (hist.bestRings >= 4) p[3] += 8;                     // already has all four: a second full set is harder still
  return p;
}

/** Summarise past runs (each with eaten and rings) into a History. */
export function historyOf(runs: { eaten?: number; rings?: number }[]): History {
  if (!runs.length) return { ...NO_HISTORY };
  return {
    runs: runs.length,
    avgEaten: runs.reduce((a, r) => a + (r.eaten || 0), 0) / runs.length,
    bestRings: Math.max(0, ...runs.map(r => r.rings || 0)),
  };
}

// ---------- the simulation ----------
export class Sim {
  readonly rnd: () => number;
  snake: Cell[] = [{ x: 5, y: 8 }];
  /** Tail contents, parallel to snake: index 0 is the head (null), then the signals eaten, newest first. */
  segs: (string | null)[] = [null];
  dir: Dir = 1;
  foods: Food[] = [];
  boost: BoostItem | null = null;
  ring: RingItem | null = null;
  score = 0; eaten = 0; combo = 1; bestCombo = 1; lastEat = -1e9; boosts = 0;
  interval: number = SPEED.start;
  time = 0; steps = 0;
  fx = { caf: 0, sleep: 0 };
  dead = false;
  rings: RingName[] = [];
  plan: number[];
  gapStart = 0; ringAt = 0; ringDue: number | null = null; ringMissed = 0;
  lastMiss: { name: RingName; at: number } | null = null;
  boostAt: number; boostDue: number | null = null;
  /** The previous position of every segment, for smooth drawing. */
  prev: Cell[] | null = null;

  constructor(seed: string, hist: History = NO_HISTORY) {
    this.rnd = makeRng(seed);
    this.plan = ringPlan(hist, this.rnd);
    this.ringAt = this.plan[0];
    this.boostAt = this.ri(BOOST.firstAfter[0], BOOST.firstAfter[1]);
    this.placeFood(); this.placeFood();
  }

  private ri(lo: number, hi: number) { return lo + Math.floor(this.rnd() * (hi - lo + 1)); }
  private range(lo: number, hi: number) { return lo + this.rnd() * (hi - lo); }
  private pick<T>(a: readonly T[]): T { return a[Math.floor(this.rnd() * a.length)]; }

  on(k: 'caf' | 'sleep', t = this.time) { return this.fx[k] > t; }
  /** Milliseconds per step right now (boosters change it). */
  effInterval(t = this.time) { return this.interval * (this.on('sleep', t) ? BOOST.sleepSlow : 1) * (this.on('caf', t) ? BOOST.caffeineFast : 1); }
  /** Points multiplier from the current speed: 1 at the start, up to 5 near top speed. */
  tier() { return Math.max(1, Math.min(5, 1 + Math.round((190 - this.interval) / 34))); }

  private inBox(x: number, y: number, b: Cell | null) { return !!b && x >= b.x && x < b.x + 2 && y >= b.y && y < b.y + 2; }
  private taken(x: number, y: number) {
    return this.snake.some(p => p.x === x && p.y === y) || this.foods.some(f => f.x === x && f.y === y)
      || this.inBox(x, y, this.boost) || this.inBox(x, y, this.ring);
  }
  private placeFood() {
    const opts: Cell[] = [];
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) if (!this.taken(x, y)) opts.push({ x, y });
    if (!opts.length) return;
    const onBoard = new Set(this.foods.map(f => f.id));
    const id = this.pick(SIGNAL_IDS.filter(s => !onBoard.has(s)));
    const c = this.pick(opts);
    this.foods.push({ x: c.x, y: c.y, id });
  }
  /** A free 2x2 spot, one cell in from the walls, between `away` and `far` cells from the head. */
  private freeBox(away: number, far = 99): Cell | null {
    const h = this.snake[0], opts: Cell[] = [];
    for (let y = 1; y < ROWS - 2; y++) for (let x = 1; x < COLS - 2; x++) {
      const d = Math.max(Math.abs(x + .5 - h.x), Math.abs(y + .5 - h.y));
      if (d < away || d > far) continue;
      if (this.taken(x, y) || this.taken(x + 1, y) || this.taken(x, y + 1) || this.taken(x + 1, y + 1)) continue;
      opts.push({ x, y });
    }
    return opts.length ? this.pick(opts) : null;
  }

  /** Turn, unless it would reverse straight back or keep the same direction. */
  turn(d: Dir) {
    if (d === this.dir || (d + 2) % 4 === this.dir) return false;
    this.dir = d; return true;
  }

  /** One step: optionally turn first, then move. Returns what happened, in order. */
  step(turnTo: Dir | null = null): SimEvent[] {
    const ev: SimEvent[] = [];
    if (this.dead) return ev;
    if (turnTo !== null) this.turn(turnTo);
    this.time += this.effInterval();
    this.steps++;
    this.prev = this.snake.map(p => ({ x: p.x, y: p.y }));
    // walls let you through: leave one side, come back on the opposite side
    const v = DIR_VEC[this.dir], h = this.snake[0];
    const nx = (h.x + v.x + COLS) % COLS, ny = (h.y + v.y + ROWS) % ROWS;
    const eating = this.foods.find(f => f.x === nx && f.y === ny);
    const body = eating ? this.snake : this.snake.slice(0, -1);
    if (body.some(p => p.x === nx && p.y === ny)) { this.dead = true; ev.push({ t: 'die' }); return ev; }
    this.snake.unshift({ x: nx, y: ny });
    if (!eating) this.snake.pop(); else this.eat(eating, ev);
    if (this.boost && this.inBox(nx, ny, this.boost)) this.takeBoost(ev);
    if (this.ring && this.inBox(nx, ny, this.ring)) this.takeRing(ev);
    this.timers(ev);
    return ev;
  }

  private eat(f: Food, ev: SimEvent[]) {
    this.foods = this.foods.filter(o => o !== f);
    this.combo = this.time - this.lastEat <= COMBO_WINDOW_MS ? Math.min(COMBO_MAX, this.combo + 1) : 1;
    this.lastEat = this.time; this.bestCombo = Math.max(this.bestCombo, this.combo);
    const pts = Math.round(10 * this.tier() * this.combo * (this.on('caf') ? BOOST.caffeineMultiplier : 1));
    this.score += pts;
    this.segs.splice(1, 0, f.id);   // the new block sits right behind the head
    this.eaten++;
    this.checkRingDue();
    if (!this.boost && this.boostDue === null && this.eaten >= this.boostAt) this.boostDue = this.time + this.range(BOOST.delayMs[0], BOOST.delayMs[1]);
    this.interval = Math.max(SPEED.floor, SPEED.start - SPEED.step * Math.floor(this.eaten / SPEED.every));
    this.placeFood();
    ev.push({ t: 'eat', food: f, pts, combo: this.combo });
  }
  private takeBoost(ev: SimEvent[]) {
    const b = this.boost!; this.boost = null; this.boosts++;
    if (b.type === 'heart') this.score += BOOST.heartPoints;
    if (b.type === 'caffeine') { this.fx.caf = this.time + BOOST.effectMs; this.fx.sleep = 0; }
    if (b.type === 'sleep') { this.fx.sleep = this.time + BOOST.effectMs; this.fx.caf = 0; }
    this.boostAt = this.eaten + this.ri(BOOST.nextAfter[0], BOOST.nextAfter[1]);
    ev.push({ t: 'boostTake', boost: b });
  }
  private takeRing(ev: SimEvent[]) {
    const r = this.ring!; this.ring = null;
    this.rings.push(r.name); this.lastMiss = null;
    this.score += RING_POINTS;
    const n = this.rings.length, all = n === RING_COUNT;
    if (!all) { this.gapStart = this.eaten; this.ringAt = this.eaten + this.plan[n]; }
    ev.push({ t: 'ringTake', ring: r, count: n, all });
  }
  /** Once enough signals are eaten, the Ring comes after a short random wait: quick for the first, unpredictable after. */
  private checkRingDue() {
    if (this.ring || this.ringDue !== null || this.rings.length >= RING_COUNT || this.eaten < this.ringAt) return;
    const [lo, hi] = this.rings.length === 0 ? RING_FIRST_DELAY_MS : RING_LATER_DELAY_MS;
    this.ringDue = this.time + this.range(lo, hi);
  }
  private timers(ev: SimEvent[]) {
    const t = this.time;
    if (!this.boost && this.boostDue !== null && t >= this.boostDue) {
      const spot = this.freeBox(3);
      if (!spot) this.boostDue = t + BOOST.retryMs;
      else {
        this.boostDue = null;
        const r = this.rnd(), type: BoostType = r < BOOST.odds.heart ? 'heart' : r < BOOST.odds.heart + BOOST.odds.caffeine ? 'caffeine' : 'sleep';
        this.boost = { x: spot.x, y: spot.y, type, until: t + BOOST.lifeMs };
        ev.push({ t: 'boostSpawn', boost: this.boost });
      }
    }
    if (this.boost && t >= this.boost.until) {
      const b = this.boost; this.boost = null;
      this.boostAt = this.eaten + this.ri(BOOST.nextAfter[0], BOOST.nextAfter[1]);
      ev.push({ t: 'boostExpire', boost: b });
    }
    if (!this.ring && this.ringDue !== null && t >= this.ringDue) {
      const i = this.rings.length, [near, far] = RING_AWAY[i];
      const spot = this.freeBox(near, far) || this.freeBox(3);
      if (!spot) this.ringDue = t + RING_RETRY_MS;
      else {
        // any order: whichever finish appears is picked from the ones not collected yet, never announced in advance
        const name = this.pick(RING_NAMES.filter(n => !this.rings.includes(n))), life = RING_LIFE_MS[i];
        this.ring = { x: spot.x, y: spot.y, name, until: t + life, life };
        this.ringDue = null;
        ev.push({ t: 'ringSpawn', ring: this.ring });
      }
    }
    if (this.ring && t >= this.ring.until) {
      const r = this.ring; this.ring = null; this.ringMissed++; this.lastMiss = { name: r.name, at: t };
      this.gapStart = this.eaten; this.ringAt = this.eaten + this.ri(RING_BACK[0], RING_BACK[1]);   // a Ring comes back, after more signals
      ev.push({ t: 'ringMiss', ring: r });
    }
  }

  /** How close the next Ring is (0..1), for the "almost there" meter. Never exact, never which finish. */
  meter() {
    if (this.rings.length >= RING_COUNT) return 1;
    return Math.max(0, Math.min(1, (this.eaten - this.gapStart) / Math.max(1, this.ringAt - this.gapStart)));
  }

  result(): RunResult {
    return {
      score: this.score, rings: this.rings.length, ringNames: this.rings.slice(), eaten: this.eaten, len: this.snake.length,
      bestCombo: this.bestCombo, timeMs: Math.round(this.time), steps: this.steps, dead: this.dead, boosts: this.boosts,
    };
  }
}

// ---------- moves: what the browser sends, what the server replays ----------
/** A turn applied at a given step: [step index, direction]. */
export type Move = [number, Dir];

/** Replay a run from its seed, history and moves. Stops at a crash or after `steps` steps. */
export function replay(seed: string, hist: History, moves: Move[], steps: number): RunResult {
  const sim = new Sim(seed, hist);
  let m = 0;
  for (let i = 0; i < steps && !sim.dead; i++) {
    let turnTo: Dir | null = null;
    while (m < moves.length && moves[m][0] === i) { turnTo = moves[m][1]; m++; }
    sim.step(turnTo);
  }
  return sim.result();
}

/** Check a list of moves is well formed: increasing step numbers, valid directions. */
export function validMoves(moves: unknown, maxSteps: number): moves is Move[] {
  if (!Array.isArray(moves)) return false;
  let last = -1;
  for (const mv of moves) {
    if (!Array.isArray(mv) || mv.length !== 2) return false;
    const [s, d] = mv;
    if (!Number.isInteger(s) || s <= last || s < 0 || s >= maxSteps) return false;
    if (d !== 0 && d !== 1 && d !== 2 && d !== 3) return false;
    last = s;
  }
  return true;
}

/** Ranking: most Rings in one run, then that run's score, then the earlier run. */
export function better(a: { rings: number; score: number; at: number }, b: { rings: number; score: number; at: number }) {
  if (a.rings !== b.rings) return a.rings > b.rings;
  if (a.score !== b.score) return a.score > b.score;
  return a.at < b.at;
}
