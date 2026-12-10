// Ring difficulty check: plays many runs with the test bot and reports how many Rings it gets.
// Run with: npm run bot   (optional argument: number of runs, default 200)
import { botRun } from './botlib.ts';
import { historyOf, newSeed } from '../shared/sim.ts';

const N = Number(process.argv[2] || 200);
const counts = [0, 0, 0, 0, 0], eaten: number[] = [];
// players keep history across five runs, like a compete set
for (let set = 0; set < N / 5; set++) {
  const past: { eaten: number; rings: number }[] = [];
  for (let k = 0; k < 5; k++) {
    const { result } = botRun(newSeed(), historyOf(past));
    counts[result.rings]++; eaten.push(result.eaten);
    past.push({ eaten: result.eaten, rings: result.rings });
  }
}
const total = counts.reduce((a, b) => a + b, 0);
eaten.sort((a, b) => a - b);
console.log(`runs: ${total}`);
counts.forEach((c, i) => console.log(`${i} Rings: ${c} (${(c / total * 100).toFixed(1)}%)`));
console.log(`signals eaten: median ${eaten[eaten.length >> 1]}, 90th percentile ${eaten[Math.floor(eaten.length * .9)]}`);
