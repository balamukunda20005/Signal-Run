import { describe, it, expect } from 'vitest';
import { Sim, replay, validMoves, makeRng, historyOf, NO_HISTORY, better, type Move } from '../shared/sim.ts';
import { RING_COUNT } from '../shared/rules.ts';
import { botRun } from './botlib.ts';

const seeds = Array.from({ length: 12 }, (_, i) => (0x1234567 * (i + 1)).toString(16).padStart(8, '0').repeat(4));

describe('seeded randomness', () => {
  it('repeats exactly for the same seed and differs for others', () => {
    const a = makeRng(seeds[0]), b = makeRng(seeds[0]), c = makeRng(seeds[1]);
    const xs = Array.from({ length: 50 }, () => a()), ys = Array.from({ length: 50 }, () => b()), zs = Array.from({ length: 50 }, () => c());
    expect(xs).toEqual(ys);
    expect(xs).not.toEqual(zs);
    expect(xs.every(x => x >= 0 && x < 1)).toBe(true);
  });
});

describe('simulation', () => {
  it('starts as just the head with two signals on the board', () => {
    const s = new Sim(seeds[0]);
    expect(s.snake.length).toBe(1);
    expect(s.foods.length).toBe(2);
    expect(new Set(s.foods.map(f => f.id)).size).toBe(2);
  });
  it('walls wrap around', () => {
    const s = new Sim(seeds[0]);
    s.foods = [];   // keep the row clear
    for (let i = 0; i < 11; i++) s.step();
    expect(s.dead).toBe(false);
    expect(s.snake[0].x).toBe(0);
  });
  it('cannot reverse straight back', () => {
    const s = new Sim(seeds[0]);
    expect(s.turn(3)).toBe(false);
    expect(s.turn(0)).toBe(true);
  });
  it('only biting your own tail ends a run', () => {
    const s = new Sim(seeds[2]);
    s.snake = [{ x: 5, y: 5 }, { x: 4, y: 5 }, { x: 4, y: 6 }, { x: 5, y: 6 }, { x: 6, y: 6 }];
    s.segs = [null, 'a', 'b', 'c', 'd']; s.foods = [];
    s.turn(2);
    const ev = s.step();
    expect(ev.some(e => e.t === 'die')).toBe(true);
  });
});

describe('replays', () => {
  it('a bot run replays to exactly the same result, every time', () => {
    for (const seed of seeds.slice(0, 6)) {
      const hist = { runs: 2, avgEaten: 30, bestRings: 1 };
      const { result, moves } = botRun(seed, hist, 6000);
      expect(validMoves(moves, result.steps + 1)).toBe(true);
      const again = replay(seed, hist, moves, result.steps);
      expect(again).toEqual(result);
    }
  });
  it('the score cannot be changed without changing the moves', () => {
    const { result, moves } = botRun(seeds[3], NO_HISTORY, 4000);
    const tampered = moves.slice(0, Math.max(1, moves.length - 3)) as Move[];
    const r2 = replay(seeds[3], NO_HISTORY, tampered, result.steps);
    expect(r2.steps <= result.steps).toBe(true);
    expect(r2).not.toEqual(result);
  });
  it('a different seed gives a different run', () => {
    const a = botRun(seeds[4], NO_HISTORY, 3000), b = botRun(seeds[5], NO_HISTORY, 3000);
    expect(a.result).not.toEqual(b.result);
  });
  it('rejects badly formed moves', () => {
    expect(validMoves([[0, 1], [0, 2]], 100)).toBe(false);
    expect(validMoves([[5, 4]], 100)).toBe(false);
    expect(validMoves([[200, 1]], 100)).toBe(false);
    expect(validMoves('x', 100)).toBe(false);
    expect(validMoves([[0, 0], [3, 1]], 100)).toBe(true);
  });
});

describe('rules', () => {
  it('collects Rings in any order and each finish only once', () => {
    let full = 0;
    const orders = new Set<string>();
    for (const seed of seeds) {
      const { result } = botRun(seed, NO_HISTORY, 20000);
      expect(new Set(result.ringNames).size).toBe(result.ringNames.length);
      expect(result.rings).toBeLessThanOrEqual(RING_COUNT);
      if (result.rings) orders.add(result.ringNames[0]);
      if (result.rings === RING_COUNT) full++;
    }
    expect(orders.size).toBeGreaterThan(1);   // the first Ring isn't always the same finish
    expect(full).toBeLessThan(seeds.length);  // a full set stays rare
  }, 120000);
  it('history and ranking', () => {
    expect(historyOf([])).toEqual(NO_HISTORY);
    expect(historyOf([{ eaten: 10, rings: 1 }, { eaten: 30, rings: 3 }])).toEqual({ runs: 2, avgEaten: 20, bestRings: 3 });
    expect(better({ rings: 2, score: 100, at: 5 }, { rings: 1, score: 9000, at: 1 })).toBe(true);
    expect(better({ rings: 2, score: 100, at: 5 }, { rings: 2, score: 100, at: 1 })).toBe(false);
  });
});
