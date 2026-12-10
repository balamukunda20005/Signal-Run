// Signal Run game rules: every number that decides how a run plays.
// Shared by the game (src/) and the competition server (worker/), so both always agree.
// Changing anything here changes how runs replay: bump RULES_VERSION when you do.

export const RULES_VERSION = 1;

export const COLS = 16;
export const ROWS = 16;
export const COMPETE_RUNS = 5;

/** One starting speed for everyone. The snake speeds up as it eats. Milliseconds per step. */
export const SPEED = { start: 140, step: 6, floor: 70, every: 5 } as const;

/** Signals: the 27 app icons used as food, in a fixed order (the order matters for replays). */
export const SIGNAL_IDS = [
  'Badge01', 'Badge02', 'Badge04', 'Badge05', 'Badge06', 'Badge07', 'Badge08', 'Badge11', 'Badge12',
  'Badge13', 'Badge14', 'Badge15', 'Badge16', 'Badge17', 'Badge18', 'Badge19', 'Badge20', 'Badge21',
  'Badge22', 'Badge23', 'Badge24', 'Badge25', 'Badge26', 'Badge27', 'Badge28', 'Badge29', 'Badge31',
] as const;

export const COMBO_WINDOW_MS = 3000;
export const COMBO_MAX = 4;

/** Boosters: one at a time, earned by eating. */
export type BoostType = 'heart' | 'caffeine' | 'sleep';
export const BOOST = {
  lifeMs: 8000,           // time on the board
  firstAfter: [4, 8],     // signals before the first booster
  nextAfter: [6, 11],     // signals between boosters
  delayMs: [500, 3000],   // wait after the count is reached
  retryMs: 1500,          // no free 2x2 spot: try again after this
  effectMs: 6000,         // caffeine and sleep
  heartPoints: 250,
  odds: { heart: .4, caffeine: .3 },   // sleep gets the rest
  sleepSlow: 1.6,
  caffeineFast: .7,
  caffeineMultiplier: 2,
} as const;

/** The four Ultrahuman Rings, collected in any order. */
export type RingName = 'silver' | 'gold' | 'black' | 'titanium';
export const RING_NAMES: RingName[] = ['silver', 'gold', 'black', 'titanium'];
export const RING_COUNT = 4;
export const RING_POINTS = 500;
export const RING_LIFE_MS = [10000, 8000, 7000, 6000];                 // 1st, 2nd, 3rd, 4th Ring of a run
export const RING_AWAY: [number, number][] = [[3, 6], [5, 99], [6, 99], [6, 99]];   // distance from the head
export const RING_GAPS: [number, number][] = [[3, 6], [12, 18], [16, 24], [16, 24]];  // signals since the previous Ring
export const RING_BACK: [number, number] = [10, 18];                    // a missed Ring comes back after this many signals
export const RING_FIRST_DELAY_MS: [number, number] = [300, 1500];
export const RING_LATER_DELAY_MS: [number, number] = [1000, 8000];
export const RING_RETRY_MS = 1000;

/** Safety limits for replays on the server. */
export const MAX_STEPS = 40000;   // about 1.5 hours at the slowest speed
export const MAX_MOVES = 20000;
