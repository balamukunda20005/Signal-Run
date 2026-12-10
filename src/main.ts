// Signal Run by Ultrahuman: the game in the browser.
// The rules live in ../shared/sim.ts (also run by the server). This file draws the board, reads swipes and
// keys, plays sounds, and runs the pages: play, how to play, my runs, leaderboard, terms, entry and the guide.
import '@fontsource/geist-sans/400.css';
import '@fontsource/geist-sans/500.css';
import '@fontsource/geist-sans/600.css';
import './styles.css';
import ASSETS from './assets.json';
import { Sim, replay, historyOf, newSeed, better, dirOf, type Dir, type Move, type History, type SimEvent, type BoostItem, type RingItem } from '../shared/sim.ts';
import { COLS, ROWS, COMPETE_RUNS as TRIES, RING_COUNT as RING_N, type RingName, type BoostType } from '../shared/rules.ts';
import { api, ONLINE, setToken, ApiError, type Me, type ServerRun } from './api.ts';
import { initAnalytics, track, trackPage } from './analytics.ts';
initAnalytics();   // does nothing unless VITE_GA_ID is set

// ---------- data ----------
const BADGES: { id: string; color: string; svg: string }[] = ASSETS.badges;
const BOOST: Record<BoostType, { color: string; glyph: string }> = ASSETS.boost as any;
const SHOW_PRIZE = import.meta.env.VITE_SHOW_PRIZE === 'true';
const GAME_URL: string = import.meta.env.VITE_GAME_URL || '';   // not shown when sharing until the official Ultrahuman domain is live
const TURNSTILE_KEY: string = import.meta.env.VITE_TURNSTILE_SITEKEY || '';
// The competition's closing time, e.g. 2026-12-31T23:59:59+05:30. Must match CLOSES_AT in worker/wrangler.toml,
// which is what the server actually enforces. Used by the terms and the leaderboard's "Competition closes…" line.
const CLOSES_AT: string = import.meta.env.VITE_CLOSES_AT || '';
/** The calendar date as written in the setting (e.g. "31 December 2026"), whatever the player's own time zone. */
const closingDate = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso); if (!m) return '';
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};
// the uploaded ring outline (Ring.svg), drawn in the four Ring PRO finishes (to be swapped for official renders)
const RING_D = 'M9 0C13.9706 0 18 4.02944 18 9C18 13.9706 13.9706 18 9 18C4.02944 18 0 13.9706 0 9C0 4.02944 4.02944 0 9 0ZM9 1.8C5.02355 1.8 1.8 5.02355 1.8 9C1.8 12.9765 5.02355 16.2 9 16.2C12.9765 16.2 16.2 12.9765 16.2 9C16.2 5.02355 12.9765 1.8 9 1.8ZM13.0495 14.4008C11.9215 15.248 10.5194 15.75 9 15.75C7.48072 15.75 6.07868 15.2481 4.95065 14.401L13.0495 14.4008Z';
interface RingLook { name: RingName; label: string; a: string; c: string; s: string }
const RINGS: RingLook[] = [
  { name: 'silver', label: 'Space Silver', a: '#B4BCC4', c: '#6B737B', s: '#F2F4F6' },
  { name: 'gold', label: 'Bionic Gold', a: '#D9A43C', c: '#8F6417', s: '#F8E1A0' },
  { name: 'black', label: 'Aster Black', a: '#2C2C30', c: '#050506', s: '#9A9DA3' },
  { name: 'titanium', label: 'Raw Titanium', a: '#857D72', c: '#4A443D', s: '#DCD5CA' },
];
const ringLook = (n: RingName) => RINGS.find(r => r.name === n)!;
const BOOST_INFO: Record<BoostType, { name: string; short: string; anim: string }> = {
  heart: { name: 'heart', short: '+250 points', anim: 'b-beat' },
  caffeine: { name: 'caffeine', short: 'Speed up · 2× points', anim: 'b-jit' },
  sleep: { name: 'sleep', short: 'Slow down · 6s', anim: 'b-sway' },
};

// ---------- helpers ----------
const $ = (s: string): any => document.querySelector(s);
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const rand = () => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] / 4294967296; };   // effects only, never rules

// ---------- saved state ----------
// A run as shown in the game (from this browser, or from the server when online).
interface RunRec { score: number; rings: number; ringNames: RingName[]; eaten: number; len: number; bestCombo: number; timeMs: number; at: number; ended: string }
interface Live { runId: string | null; seed: string; hist: History; moves: Move[]; steps: number; at: number }
interface Store {
  mute: boolean; vibe?: boolean; theme?: 'light' | 'dark'; mode: 'practice' | 'comp';
  sess: { v: number; runs: RunRec[]; live: Live | null; done: boolean };
  prac: { v: number; plays: number; runs: RunRec[]; best: RunRec | null };
  ob: { v?: number; done?: boolean; terms?: string; termsAt?: string };
  token?: string; me?: { name: string }; device?: string;
  pending?: { runId: string; moves: Move[]; steps: number; ended: 'crash' | 'quit' | 'reload'; claimed: number } | null;
}
const KEY = ONLINE ? 'signalrun-live' : 'signalrun-v4';
const SESS_V = 8, OB_V = 4, PRAC_V = 3;
let store: Store = { mute: false, mode: 'practice', sess: null as any, prac: null as any, ob: {} };
try { Object.assign(store, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { /* private mode */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { /* storage full or blocked */ } };
const newSession = () => { store.sess = { v: SESS_V, runs: [], live: null, done: false }; save(); };
const newPractice = () => { store.prac = { v: PRAC_V, plays: 0, runs: [], best: null }; };
const isComp = () => store.mode === 'comp';
const bestOf = (runs: RunRec[]) => runs.reduce<RunRec | null>((m, r) => (!m || better(r, m) ? r : m), null);
const bestRun = () => bestOf(store.sess.runs);
if (!store.device) store.device = newSeed();
if (store.token) setToken(store.token);
let me: Me | null = null;   // the server's view of this player (online only)

// ---------- sound ----------
let AC: AudioContext | null = null;
function tone(f1: number, f2: number, dur: number, type: OscillatorType = 'triangle', vol = .08, delay = 0) {
  if (store.mute) return;
  try {
    AC = AC || new (window.AudioContext || (window as any).webkitAudioContext)();
    const t = AC.currentTime + delay, o = AC.createOscillator(), g = AC.createGain();
    o.type = type; o.frequency.setValueAtTime(f1, t); o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    o.connect(g).connect(AC.destination); o.start(t); o.stop(t + dur + .02);
  } catch (e) { /* no audio */ }
}
const sfx = {
  eat: (c: number) => tone(560 + c * 90, 840 + c * 120, .07),
  boost: () => { tone(500, 1000, .14, 'sine', .08); tone(750, 1500, .14, 'sine', .05, .06); },
  ring: () => { [880, 1108, 1318, 1760].forEach((f, i) => tone(f, f * 1.01, .22, 'triangle', .07, i * .07)); },
  ringOut: () => tone(700, 300, .3, 'sine', .05),
  die: () => tone(300, 70, .45, 'sawtooth', .06),
  tick: () => tone(660, 660, .08, 'sine', .05),
  go: () => tone(880, 1320, .16, 'sine', .07),
};
// vibration (Android; iPhones ignore it). Off when the player turns it off in the menu.
const canBuzz = 'vibrate' in navigator;
function buzz(p: number | number[]) { if (store.vibe === false || !canBuzz) return; try { navigator.vibrate(p); } catch (e) { /* ignore */ } }
// short spoken updates for screen readers
function say(text: string) { const el = $('#sr'); el.textContent = ''; setTimeout(() => { el.textContent = text; }, 30); }

// ---------- images for the tail ----------
const IMG: Record<string, HTMLImageElement> = {};
for (const b of BADGES) { const im = new Image(); im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(b.svg); IMG[b.id] = im; }

// ---------- DOM ----------
const card = $('#card'), board = $('#board'), cv: HTMLCanvasElement = $('#cv'), ctx = cv.getContext('2d')!;
const itemsEl = $('#items'), fxEl = $('#fx');
type Mode = 'intro' | 'count' | 'play' | 'pause' | 'over' | 'busy';
let mode: Mode = 'intro', W = 0, cell = 0;

// One run in progress: the shared simulation plus what only the screen needs.
interface Run {
  sim: Sim; t: number; comp: boolean; runId: string | null; seed: string; hist: History; moves: Move[];
  q: Dir[]; acc: number; deadClock: number; over: boolean; praised: number; at: number;
  eatFx: { id: string; x: number; y: number; t: number; dur: number } | null;
  els: Map<BoostItem | RingItem, HTMLElement>; cdT?: number; lastSave: number; lastCkpt: number;
}
let S: Run | null = null;
const now = () => (S ? S.sim.time + S.acc : 0);   // game time, including the part of a step already shown

const HASH: Record<string, string> = { intro: '', how: 'how-to-play', session: 'my-runs', leaders: 'leaderboard', terms: 'terms', enter: 'enter', game: 'play', over: 'play' };
const FROM_HASH: Record<string, string> = { 'how-to-play': 'how', 'my-runs': 'session', leaderboard: 'leaders', terms: 'terms', play: 'game' };
function syncHash(id: string, replace?: boolean) {
  const want = HASH[id] ?? '', cur = location.hash.slice(1);
  if (want === cur) return;
  try { const url = want ? '#' + want : location.pathname + location.search; replace ? history.replaceState(null, '', url) : history.pushState(null, '', url); } catch (e) { /* sandboxed */ }
}
const PAGE_NAME: Record<string, string> = { intro: 'home', game: 'game', over: 'results', session: 'my runs', how: 'how to play', terms: 'terms', enter: 'entry form', leaders: 'leaderboard' };   // names shown in GA4
const inTry = () => !!S && !S.over && ['play', 'pause', 'count'].includes(mode);
function show(id: string, fromPop?: boolean) {
  if ((mode === 'play' || mode === 'count') && id !== 'game') pause(true);
  if ((mode === 'play' || mode === 'pause' || mode === 'count') && id === 'intro') id = 'game';
  if (id === 'leaders' && !ONLINE) id = 'intro';
  if (isComp() && store.sess.done && id === 'intro') id = 'session';
  for (const s of document.querySelectorAll<HTMLElement>('.sec')) s.hidden = s.id !== id;
  const nav = id === 'game' || id === 'over' ? 'intro' : id === 'enter' ? 'intro' : id;
  for (const b of document.querySelectorAll<HTMLElement>('[data-go]')) if (b.closest('.links,.menu')) b.setAttribute('aria-current', String(b.dataset.go === nav));
  if (id === 'session') renderSession();
  if (id === 'leaders') renderLeaders();
  if (id === 'terms') { $('#termsPage').innerHTML = TERMS_HTML; $('#termsAgreed').textContent = store.ob.terms === TERMS_V && store.ob.termsAt ? `You accepted these terms on ${new Date(store.ob.termsAt).toLocaleDateString()}.` : ''; }
  if (id === 'intro') renderIntro();
  if (id === 'enter') renderEnter();
  card.classList.toggle('playing', id === 'game');
  document.documentElement.dataset.page = id;   // lets CSS place the tagline per page (under the card on the leaderboard)
  document.documentElement.classList.toggle('ingame', id === 'game');   // no pull-to-refresh or page scroll while playing
  if (id === 'game') requestAnimationFrame(resize);
  if (!fromPop) syncHash(id, id === 'over');
  trackPage(PAGE_NAME[id] || id);   // after the address changes, so GA4 records the right one
  closeMenu();
}
const ringSvg = (r: { name?: string; a: string } | null, size = 22) => `<svg viewBox="-1 -1 20 20" width="${size}" height="${size}" aria-hidden="true">${r ? `<path d="${RING_D}" fill-rule="evenodd" fill="${r.a}"${r.name === 'black' ? ' style="stroke:var(--edge)" stroke-width=".7"' : r.name === 'silver' ? ' style="stroke:var(--sedge)" stroke-width=".6"' : ''}/>` : `<circle cx="9" cy="9" r="8" fill="none" style="stroke:var(--dash)" stroke-width="1.2" stroke-dasharray="2.2 2.2"/>`}</svg>`;   // empty slot = dashed outline
const ringsHtml = (got: RingName[] = []) => RINGS.map(r => ringSvg(got.includes(r.name) ? r : null)).join('');   // one slot per finish, lit once collected

function refreshChrome() {
  const ss = store.sess, left = TRIES - ss.runs.length;
  $('#triesPill').textContent = !isComp() ? 'practice' : ss.done ? 'no runs left' : `${left} ${left === 1 ? 'run' : 'runs'} left`;
  $('#mPlay').textContent = !isComp() ? 'practice' : ss.done ? 'finished' : `run ${ss.runs.length + 1} of 5`;
  const br = bestRun(); $('#mTries').textContent = br ? `best: ${br.rings}/4 Rings` : '';
  $('#mLeaders').textContent = me && me.rank ? `you: #${me.rank}` : '';
  const m = store.mute; $('#snd').setAttribute('aria-pressed', String(m)); $('#snd').setAttribute('aria-label', m ? 'Unmute sound' : 'Mute sound');
  $('#snd .w').style.display = m ? 'none' : ''; $('#snd .x').style.display = m ? '' : 'none';
  $('#mSndState').textContent = m ? 'off' : 'on';
}
/** Online only, once the server has said (signed-in players): 'closed' after CLOSES_AT, 'soon' before OPENS_AT. */
function notOpen(): 'closed' | 'soon' | null {
  if (!ONLINE || !me || me.open) return null;
  return me.closesAt && Date.now() >= Date.parse(me.closesAt) ? 'closed' : 'soon';
}
function renderIntro() {
  const ss = store.sess, used = ss.runs.length, comp = isComp();
  for (const b of document.querySelectorAll<HTMLElement>('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === store.mode));
  $('#introLede').innerHTML = comp
    ? 'Five runs. Only your best counts.' + (SHOW_PRIZE ? '<br>Finish in the top five on the leaderboard to win an Ultrahuman Ring PRO.' : '')
    : 'Play as often as you like. Practice won’t use up your five competition runs.';
  $('#triesLab').textContent = comp ? 'runs left' : 'runs played';
  $('#triesDots').innerHTML = comp
    ? Array.from({ length: TRIES }, (_, i) => `<i class="${i < used ? 'used' : i === used ? 'now' : ''}"></i>`).join('')
    : `<b class="num">${store.prac.plays}</b>`;
  const br = comp ? bestRun() : store.prac.best;
  $('#ringSlots').innerHTML = ringsHtml(br ? br.ringNames : []);
  $('#ringSlots').setAttribute('aria-label', `Best run: ${br ? br.rings : 0}/4 Rings collected`);
  $('#introTotal').textContent = br ? br.score.toLocaleString() : '0';
  const shut = comp && !ss.done ? notOpen() : null;   // before entry the button also says "let’s play"; tapping it opens the entry form
  $('#playLabel').textContent = comp ? (ss.done ? 'view final result' : shut === 'closed' ? 'competition closed' : shut === 'soon' ? 'opens soon' : 'let’s play') : 'start practice';
  $('#playSub').textContent = comp ? (ss.done ? 'All five runs complete.' : shut === 'closed' ? 'Thanks for playing. Practice stays open.' : shut === 'soon' ? 'Practice while you wait.' : `${TRIES - used} ${TRIES - used === 1 ? 'run' : 'runs'} left`) : 'unlimited runs';
  $('#playBtn').setAttribute('aria-label', $('#playLabel').textContent);
  $('#introLb').hidden = !(comp && ONLINE);
}

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  W = board.clientWidth; cell = W / COLS;
  cv.width = Math.round(W * dpr); cv.height = Math.round(W * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
new ResizeObserver(resize).observe(board);

// ---------- a run ----------
async function newTry() {
  const ss = store.sess, comp = isComp();
  if (mode === 'busy') return;
  if (comp && ss.done) return show('session');
  if (comp && notOpen()) { toast(notOpen() === 'closed' ? 'The competition has closed.' : 'The competition hasn’t started yet.'); return; }
  if (store.ob.terms !== TERMS_V) return openOnboarding(OB_STEPS.length - 1, newTry);   // must agree to the terms first
  if (comp && ONLINE && !store.token) return show('enter');
  let runId: string | null = null, seed = newSeed();
  let hist = historyOf((comp ? ss.runs : store.prac.runs).map(r => ({ eaten: r.eaten, rings: r.rings })));
  if (comp && ONLINE) {
    // the server deals the run: it hands out the seed and counts the run as used from now on
    mode = 'busy'; setBusy(true);
    try {
      await flushPending();
      let r: Awaited<ReturnType<typeof api.start>>;
      try { r = await api.start(); }
      catch (e) {
        // a run is still going on another phone or tab: starting here ends it (it counts as far as it got)
        if (!(e instanceof ApiError && e.code === 'run_in_progress')) throw e;
        if (!confirm(`${e.message} It will count as far as it got.\n\nStart a new run here?`)) { mode = 'intro'; setBusy(false); renderIntro(); return; }
        r = await api.start(true);
      }
      runId = r.runId; seed = r.seed; hist = r.hist;
    } catch (e) {
      mode = 'intro'; setBusy(false);
      return handleApiError(e, 'start');
    }
    setBusy(false);
  }
  const t = ss.runs.length;
  itemsEl.innerHTML = ''; fxEl.innerHTML = '';
  S = {
    sim: new Sim(seed, hist), t, comp, runId, seed, hist, moves: [], q: [], acc: 0, deadClock: 0, over: false,
    praised: 1, at: Date.now(), eatFx: null, els: new Map(), lastSave: 0, lastCkpt: 0,
  };
  if (comp) { ss.live = { runId, seed, hist, moves: [], steps: 0, at: S.at }; save(); }   // practice runs are not tracked
  track('run_start', comp ? { mode: 'compete', run_number: t + 1 } : { mode: 'practice' });
  $('#hudLeft').textContent = comp ? `run ${t + 1} of 5` : 'practice';
  $('#hudRings').innerHTML = ringsHtml([]); $('#hudRings').setAttribute('aria-label', '0/4 Rings collected');
  mode = 'count'; $('#veil').hidden = true; updateHud(); show('game'); refreshChrome();
  countdown(() => say(comp ? `Run ${t + 1} of 5. Go.` : 'Practice. Go.'));
}
function setBusy(b: boolean) {
  for (const id of ['#playBtn', '#nextBtn']) $(id).disabled = b;
  if (b) { $('#playSub').textContent = 'starting…'; $('#nextSub').textContent = 'starting…'; }
}
// ckpt: also send the progress to the server: 'auto' about every 30s of play, 'now' (pause), 'closing' (tab hidden or closing)
function saveLive(force = false, ckpt: 'auto' | 'now' | 'closing' = 'auto') {
  const L = store.sess.live; if (!L || !S || !S.comp) return;
  if (ckpt !== 'auto' || S.sim.time - S.lastCkpt >= 30000) checkpoint(ckpt === 'closing');
  if (!force && S.sim.time - S.lastSave < 2000) return;
  S.lastSave = S.sim.time; L.moves = S.moves; L.steps = S.sim.steps; save();
}
/** Tell the server how far this compete run has got, so it still counts if it's never finished (phone killed the tab,
 *  or a new run was started on another device). Best effort: a failed checkpoint changes nothing. */
function checkpoint(closing = false) {
  if (!ONLINE || !S || !S.comp || !S.runId || S.over || S.sim.dead || !S.sim.steps) return;
  S.lastCkpt = S.sim.time;
  api.checkpoint(S.runId, { moves: S.moves, steps: S.sim.steps }, closing).catch(() => { /* best effort */ });
}

// ---------- pickups on the board (DOM layer) ----------
function placeItem(it: BoostItem | RingItem, svg: string) {
  const el = document.createElement('div');
  el.className = 'item';
  el.style.cssText = `left:${it.x / COLS * 100}%;top:${it.y / ROWS * 100}%;width:${2 / COLS * 100}%;height:${2 / ROWS * 100}%`;
  el.innerHTML = svg; itemsEl.append(el); S!.els.set(it, el);
}
function dropItem(it: BoostItem | RingItem, how: string) {
  const el = S!.els.get(it); if (!el) return; S!.els.delete(it);
  el.classList.add(how); setTimeout(() => el.remove(), 450);
}
// boosters and rings share one pickup treatment: a solid body with a darker base, a slow hover over a
// soft shadow, a ripple in the item's own shape, and a glint across the face. Ending items blink.
const shade = (hex: string, k: number) => '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');
let clipN = 0;
const pickup = (body: (id: string) => string, ripple: string, clipShape: string) => {
  const id = 'pk' + (clipN++);
  return `<svg viewBox="-5 -5 28 28" aria-hidden="true"><defs><clipPath id="${id}">${clipShape}</clipPath></defs>`
    + `<ellipse class="shadow" cx="9" cy="21.2" rx="7.5" ry="1.7" fill="#000"/>`
    + `<g class="ripple">${ripple}</g><g class="ripple r2">${ripple}</g>`
    + `<g class="bob">${body(id)}</g></svg>`;
};
const glint = (id: string) => `<g clip-path="url(#${id})"><rect class="glint" x="-9" y="-3" width="4.5" height="24" fill="#fff" opacity=".55" transform="skewX(-22)"/></g>`;
function boostSvg(type: BoostType) {
  const b = BOOST[type], c = b.color, an = BOOST_INFO[type].anim;
  const extra = type === 'caffeine'
    ? `<g class="steam" fill="none" stroke="${c}" stroke-width=".9" stroke-linecap="round"><path d="M7.3 -.6c-.9-1 .9-1.7 0-2.8"/><path d="M10.6 -.6c-.9-1 .9-1.7 0-2.8"/></g>`
    : type === 'sleep'
      ? `<g class="zz" fill="none" stroke="${c}" stroke-width=".9" stroke-linecap="round" stroke-linejoin="round"><path d="M15.2 -1.6h2.2l-2.2 2.2h2.2"/><path d="M18.4 -4.4h1.6l-1.6 1.6h1.6"/></g>` : '';
  return pickup(id => `<rect y="1.6" width="18" height="18" rx="4.5" fill="${shade(c, .55)}"/><rect width="18" height="18" rx="4.5" fill="${c}"/>`
      + glint(id)
      + `<rect x=".9" y=".9" width="16.2" height="16.2" rx="3.6" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="1.1"/><g class="${an}">${b.glyph}</g>${extra}`,
    `<rect width="18" height="18" rx="4.5" fill="none" stroke="${c}" stroke-width="1.2"/>`,
    `<rect width="18" height="18" rx="4.5"/>`);
}
function ringItemSvg(r: RingLook) {
  const star = (x: number, y: number, k: number) => `<path class="spark" d="M${x} ${y - 2 * k}l${.7 * k} ${1.3 * k} ${1.3 * k} ${.7 * k}-${1.3 * k} ${.7 * k}-${.7 * k} ${1.3 * k}-${.7 * k}-${1.3 * k}-${1.3 * k}-${.7 * k} ${1.3 * k}-${.7 * k}z" fill="${r.s}" stroke="${r.c}" stroke-width=".3"/>`;
  return pickup(id => `<path d="${RING_D}" fill-rule="evenodd" fill="${r.c}" transform="translate(0 1.3)"/><path d="${RING_D}" fill-rule="evenodd" fill="${r.a}"/>` + glint(id) + star(16.5, 0, 1) + star(.5, 15.5, .8),
    `<circle cx="9" cy="9" r="9" fill="none" stroke="${r.a === '#2C2C30' ? '#2C2C30' : r.c}" stroke-width="1.2"/>`,
    `<path d="${RING_D}" fill-rule="evenodd" clip-rule="evenodd"/>`);
}
function confetti(x: number, y: number, colors: string[], n = 18) {
  for (let i = 0; i < n; i++) {
    const el = document.createElement('i'), a = rand() * Math.PI * 2, d = 40 + rand() * 70;
    el.className = 'cf';
    el.style.cssText = `left:${(x + 1) / COLS * 100}%;top:${(y + 1) / ROWS * 100}%;background:${colors[i % colors.length]};--dx:${Math.cos(a) * d}px;--dy:${Math.sin(a) * d}px;--r:${rand() * 540 - 270}deg`;
    fxEl.append(el); setTimeout(() => el.remove(), 1000);
  }
}
function floatText(x: number, y: number, text: string, big?: boolean) {
  const el = document.createElement('span');
  el.className = 'pt num' + (big ? ' big' : ''); el.textContent = text;
  el.style.left = (x + .5) / COLS * 100 + '%'; el.style.top = (y + .5) / ROWS * 100 + '%';
  fxEl.append(el); setTimeout(() => el.remove(), 950);
}
let toastT = 0;
function toast(text: string, top?: boolean) {
  const el = $('#toast'); el.textContent = text; el.classList.toggle('top', !!top); el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  clearTimeout(toastT); toastT = window.setTimeout(() => el.classList.remove('show'), 1800);
}

// ---------- one move ----------
function doStep() {
  const R = S!, sim = R.sim, before = sim.dir, idx = sim.steps;
  const ev = sim.step(R.q.length ? R.q.shift()! : null);
  if (sim.dir !== before) R.moves.push([idx, sim.dir]);   // the moves are what the server replays
  for (const e of ev) onEvent(e);
}
function onEvent(e: SimEvent) {
  const R = S!, sim = R.sim;
  switch (e.t) {
    case 'eat': {
      const f = e.food;
      R.eatFx = { id: f.id, x: f.x, y: f.y, t: sim.time, dur: sim.effInterval() };   // shrinks while the head glides in
      buzz(12);
      floatText(f.x, f.y, '+' + e.pts + (e.combo > 1 ? ` ×${e.combo}` : ''));
      if (e.combo > R.praised) { const w = ({ 2: 'nice!', 3: 'great!', 4: 'amazing!' } as Record<number, string>)[e.combo]; if (w) setTimeout(() => floatText(f.x, f.y - 1, w, true), 120); }
      R.praised = e.combo;
      sfx.eat(e.combo); saveLive();
      break;
    }
    case 'boostSpawn': placeItem(e.boost, boostSvg(e.boost.type)); break;
    case 'boostExpire': dropItem(e.boost, 'fadeout'); break;
    case 'boostTake': {
      const b = e.boost; dropItem(b, 'gone'); sfx.boost(); buzz(30);
      if (b.type === 'heart') { floatText(b.x + .5, b.y + .5, '+250', true); toast('Heart boost · +250 points'); }
      if (b.type === 'caffeine') toast('Caffeine kick · Speed up · 2× points');
      if (b.type === 'sleep') toast('Power nap · Slow down for 6s');
      saveLive(true);
      break;
    }
    case 'ringSpawn': {
      const r = ringLook(e.ring.name), secs = Math.round(e.ring.life / 1000);
      placeItem(e.ring, ringItemSvg(r));
      toast(`${r.label} · ${secs}s to collect`, e.ring.y >= ROWS / 2); say(`${r.label} is here. ${secs} seconds to collect.`); sfx.ring();
      break;
    }
    case 'ringTake': {
      const it = e.ring, r = ringLook(it.name), n = e.count;
      dropItem(it, 'gone'); floatText(it.x + .5, it.y + .5, '+500', true);
      track('ring_collect', { ring: it.name, count: n, mode: R.comp ? 'compete' : 'practice' });
      buzz(e.all ? [60, 40, 60, 40, 180] : [40, 30, 80]);
      confetti(it.x, it.y, e.all ? ['#B4BCC4', '#D9A43C', '#2C2C30', '#857D72', '#C83194', '#31C8BE'] : [r.a, r.s, r.c], e.all ? 40 : 18);
      if (e.all) { toast('All four Ultrahuman Rings collected. Keep scoring!'); card.classList.remove('glow'); void card.offsetWidth; card.classList.add('glow'); }
      else toast(`${r.label} collected!`);
      say(e.all ? 'All four Ultrahuman Rings collected. Keep scoring!' : `${r.label} collected! ${n}/4 Rings collected.`);
      $('#hudRings').innerHTML = ringsHtml(sim.rings); $('#hudRings').setAttribute('aria-label', `${n}/4 Rings collected`); sfx.ring();
      saveLive(true); refreshChrome();
      break;
    }
    case 'ringMiss': dropItem(e.ring, 'fadeout'); sfx.ringOut(); toast('Missed it? It’ll be back.'); break;
    case 'die':
      sfx.die(); buzz([90, 50, 140]); toast('game over');
      card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
      saveLive(true);
      setTimeout(() => endTry('crash'), 750);
      break;
  }
}

// ---------- end of a run ----------
const asRec = (r: ReturnType<Sim['result']>, at: number, ended: string): RunRec =>
  ({ score: r.score, rings: r.rings, ringNames: r.ringNames, eaten: r.eaten, len: r.len, bestCombo: r.bestCombo, timeMs: r.timeMs, at, ended });
const fromServer = (r: ServerRun): RunRec => ({ score: r.score, rings: r.rings, ringNames: r.ringNames, eaten: r.eaten, len: r.len, bestCombo: r.bestCombo, timeMs: r.timeMs, at: r.at, ended: r.ended });

function endTry(how: 'crash' | 'quit') {
  if (!S || S.over) return;
  const R = S; R.over = true; mode = 'over';
  const ss = store.sess, P = store.prac, prevBest = R.comp ? bestRun() : P.best;
  const res = R.sim.result(), run = asRec(res, R.at, how);
  track('run_end', { mode: R.comp ? 'compete' : 'practice', score: res.score, rings: res.rings, signals: res.eaten, ended: how, seconds: Math.round(res.timeMs / 1000) });
  if (R.comp) {
    ss.runs.push(run); ss.live = null; if (ss.runs.length >= TRIES) ss.done = true;
    if (ONLINE && R.runId) { store.pending = { runId: R.runId, moves: R.moves, steps: res.steps, ended: how, claimed: res.score }; flushPending(); }
  } else { P.plays++; P.runs.push(run); P.runs = P.runs.slice(-20); if (!prevBest || better(run, prevBest)) P.best = run; }
  save(); refreshChrome();
  const sim = R.sim, n = res.rings, left = TRIES - ss.runs.length, end = R.comp && ss.done;
  const improved = !!prevBest && better(run, prevBest);   // only a real improvement on an earlier best counts as new
  const b = R.comp ? bestRun() : P.best, bestLine = b && b !== run ? `Your best run: ${b.rings} ${b.rings === 1 ? 'Ring' : 'Rings'}, ${b.score.toLocaleString()} points.` : '';
  const ringLine = `${n}/4 Rings collected.`;
  // a near miss only when a Ring was genuinely close: on the board at the end, or missed in the last 5 seconds
  const closeName = sim.ring ? sim.ring.name : sim.lastMiss && sim.time - sim.lastMiss.at < 5000 ? sim.lastMiss.name : null;
  const close = closeName ? ringLook(closeName) : null;
  let head: string, lines: string[];
  if (end) { head = 'That’s a wrap.'; lines = [improved ? 'New personal best!' : ringLine, 'All five runs complete.']; }
  else if (!prevBest && n === RING_N) { head = 'Run complete.'; lines = ['All four Rings. Nicely done.']; }
  else if (improved && n === RING_N) { head = R.comp ? 'New personal best!' : 'New practice best!'; lines = ['All four Rings. Nicely done.']; }
  else if (improved) { head = R.comp ? 'New personal best!' : 'New practice best!'; lines = [ringLine]; }
  else if (close && n < RING_N) { head = 'So close.'; lines = [`You almost had ${close.label}.`, R.comp ? bestLine : ringLine]; }
  else { head = 'Run complete.'; lines = R.comp ? [ringLine, bestLine] : [ringLine]; }
  $('#overLabel').textContent = R.comp ? `run ${R.t + 1} of 5` : 'practice';
  $('#overHead').textContent = head;
  $('#overScore').textContent = res.score.toLocaleString();
  $('#overNote').innerHTML = lines.filter(Boolean).map(l => `<span>${l}</span>`).join('');
  say(`${head} ${res.score} points. ${lines.filter(Boolean).join(' ')}`);
  $('#sTotal').innerHTML = `<span class="rings">${ringsHtml(res.ringNames)}</span>`; $('#sTotal').setAttribute('aria-label', ringLine); $('#sLen').textContent = res.len;
  $('#sCombo').textContent = res.bestCombo + '×'; $('#sTime').textContent = Math.round(res.timeMs / 1000) + 's';
  $('#nextLabel').textContent = !R.comp ? 'play again' : end ? 'view final result' : 'next run';
  $('#nextSub').textContent = !R.comp ? 'unlimited runs' : end ? 'All five runs complete.' : `${left} ${left === 1 ? 'run' : 'runs'} left`;
  $('#nextBtn').dataset.act = end ? 'final' : 'start'; $('#nextBtn').setAttribute('aria-label', $('#nextLabel').textContent);
  $('#overTries').textContent = R.comp ? 'my runs' : 'back'; $('#overTries').dataset.go = R.comp ? 'session' : 'intro';
  $('#overTries').hidden = !!end;
  $('#overSync').textContent = R.comp && ONLINE ? 'Saving to the leaderboard…' : '';
  show('over');
}

// ---------- the competition server ----------
let flushing: Promise<void> | null = null;
/** Send a finished (or interrupted) compete run. Kept on the phone until the server has it. */
function flushPending(): Promise<void> {
  if (!ONLINE || !store.pending) return Promise.resolve();
  if (flushing) return flushing;
  const p = store.pending;
  flushing = api.finish(p.runId, { moves: p.moves, steps: p.steps, ended: p.ended, claimed: p.claimed })
    .then(r => {
      store.pending = null; applyMe(r.me); save();
      const msg = r.replaced ? 'This run ended because a new run was started on another device or tab.'
        : r.counted === false ? (r.why === 'late' ? 'The competition had closed, so this run doesn’t count.' : 'This run couldn’t be counted. Contact us if you think this is a mistake.')
        : r.me.rank ? `Saved. Your leaderboard rank: #${r.me.rank}` : 'Saved to the leaderboard.';
      if (!$('#over').hidden) $('#overSync').textContent = msg;
    })
    .catch(e => {
      const final = e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429;   // the server will never take it
      if (final) { store.pending = null; save(); setTimeout(syncMe, 0); }   // e.g. the game was updated mid-run: the server gives the run back
      if (!$('#over').hidden) $('#overSync').textContent = e instanceof ApiError && e.status === 0 ? 'Offline. Your run will be saved when you’re back online.' : final ? e.message : '';
    })
    .finally(() => { flushing = null; });
  return flushing;
}
function applyMe(m: Me) {
  me = m;
  const ss = store.sess;
  ss.runs = m.runs.map(fromServer); ss.done = m.done;
  save(); refreshChrome();
  if (!$('#intro').hidden) renderIntro();
  if (!$('#session').hidden) renderSession();
}
/** The server no longer knows this entry (for example, test data was cleared): forget the token and the local copy
 *  of the compete runs too, so the page doesn't show runs the server has no record of. The server is the record. */
function signedOut() {
  store.token = undefined; store.me = undefined; store.pending = null; setToken(''); me = null;
  newSession();   // saves
  refreshChrome();
  if (!$('#intro').hidden) renderIntro();
  if (!$('#session').hidden) show('intro');
}
async function syncMe() {
  if (!ONLINE || !store.token) return;
  try { await flushPending(); applyMe(await api.me()); }
  catch (e) {
    if (e instanceof ApiError && e.status === 401) signedOut();   // entry no longer valid
  }
}
function handleApiError(e: unknown, where: string) {
  const err = e as ApiError;
  if (err.status === 401) { signedOut(); show('enter'); return; }
  if (err.code === 'no_runs_left') { syncMe().then(() => show('session')); return; }
  toast(err.message || 'Something went wrong.'); $('#playSub').textContent = err.message || ''; console.warn(where, e);
  renderIntro();
}
/** A compete run interrupted by a reload or a closed tab counts, as far as it got. */
function recoverAbandoned() {
  const ss = store.sess, L = ss.live; if (!L) return;
  ss.live = null;
  if (ONLINE && L.runId) { store.pending = { runId: L.runId, moves: L.moves, steps: L.steps, ended: 'reload', claimed: 0 }; save(); flushPending(); return; }
  const r = replay(L.seed, L.hist, L.moves, L.steps);
  ss.runs.push(asRec(r, L.at, 'reload')); if (ss.runs.length >= TRIES) ss.done = true; save();
}

// ---------- countdown and pause ----------
// 3-2-1 before every run and every resume; turns made during it are kept
function countdown(done?: () => void) {
  mode = 'count'; const el = $('#count'); let n = 3; clearTimeout(S!.cdT);
  const pop = (t: string | number) => { el.textContent = t; el.hidden = false; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); };
  const tick = () => {
    if (mode !== 'count') { el.hidden = true; return; }
    if (n > 0) { pop(n); sfx.tick(); n--; S!.cdT = window.setTimeout(tick, 550); }
    else { pop('go!'); sfx.go(); S!.cdT = window.setTimeout(() => { el.hidden = true; if (mode === 'count') { mode = 'play'; last = performance.now(); if (done) done(); } }, 380); }
  };
  tick();
}
function pause(onp: boolean) {
  if (!S || S.sim.dead || S.over) return;
  if (onp && (mode === 'play' || mode === 'count')) { clearTimeout(S.cdT); $('#count').hidden = true; mode = 'pause'; $('#veilWarn').hidden = !S.comp; $('#veil').hidden = false; saveLive(true, 'now'); say('Paused'); }
  else if (!onp && mode === 'pause') { $('#veil').hidden = true; show('game'); countdown(); }
}

// ---------- HUD ----------
function updateHud() {
  const R = S!, sim = R.sim, t = now();
  $('#score').textContent = sim.score.toLocaleString();
  $('#len').textContent = sim.snake.length;
  const chips: string[] = [];
  if (sim.combo > 1 && t - sim.lastEat <= 3000) chips.push(`${sim.combo}× combo · ${((3000 - (t - sim.lastEat)) / 1000).toFixed(1)}s`);
  if (sim.on('caf', t)) chips.push(`Caffeine · ${((sim.fx.caf - t) / 1000).toFixed(1)}s left`);
  if (sim.on('sleep', t)) chips.push(`Power nap · ${((sim.fx.sleep - t) / 1000).toFixed(1)}s left`);
  const html = chips.map(c => `<span>${c}</span>`).join('');
  if ($('#pw').innerHTML !== html) $('#pw').innerHTML = html;
  updateMeter(t);
}
// "almost there" meter: shows roughly how close the next Ring is, never the exact moment and never which finish
function updateMeter(t: number) {
  const sim = S!.sim, fill = $('#rmFill'), txt = $('#rmText');
  let w: number, label: string, c = 'var(--ci)', live = false;
  if (sim.rings.length >= RING_N) { w = 1; label = 'All four Rings collected · keep scoring'; }
  else if (sim.ring) { const r = ringLook(sim.ring.name); w = 1; c = r.name === 'black' ? '#9A9DA3' : r.a; label = `${r.label} · ${Math.max(0, (sim.ring.until - t) / 1000).toFixed(1)}s left`; live = true; }
  else if (sim.ringDue !== null) { w = .96; label = 'Next Ring · almost here'; live = true; }
  else {
    const p = sim.meter(); w = sim.rings.length === 0 ? p * .9 : Math.min(.9, Math.pow(p, .85) * .9);
    label = `Next Ring · ${p < .4 ? 'incoming' : p < .75 ? 'getting closer' : 'almost here'}`;
  }
  fill.style.width = (w * 100).toFixed(1) + '%'; fill.style.background = c;
  if (txt.textContent !== label) txt.textContent = label;
  $('#rmeter').classList.toggle('live', live);
}

// ---------- drawing ----------
function rr(x: number, y: number, w: number, h: number, r: number) { ctx.beginPath(); w = Math.max(0, w); h = Math.max(0, h); r = Math.max(0, Math.min(r, w / 2, h / 2)); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }
function drawBadge(id: string, x: number, y: number, size: number) {
  const im = IMG[id];
  if (im && im.complete && im.naturalWidth) ctx.drawImage(im, x, y, size, size);
  else { ctx.fillStyle = (BADGES.find(b => b.id === id) || { color: '#999' }).color; rr(x, y, size, size, size * .22); ctx.fill(); }
}
function draw(frameNow: number) {
  if (cell < 4) { resize(); if (cell < 4) return; }
  ctx.clearRect(0, 0, W, W);
  ctx.fillStyle = 'rgba(0,0,0,.07)';
  for (let y = 1; y < ROWS; y++) for (let x = 1; x < COLS; x++) ctx.fillRect(x * cell - .75, y * cell - .75, 1.5, 1.5);
  if (!S) return;
  const R = S, sim = R.sim, t = now();
  for (const f of sim.foods) {
    const k = .86 + .06 * Math.sin(frameNow / 180 + f.x), sz = cell * k;
    drawBadge(f.id, f.x * cell + (cell - sz) / 2, f.y * cell + (cell - sz) / 2, sz);
  }
  const E = R.eatFx;
  if (E && t - E.t < E.dur) { const sz = cell * .86 * (1 - (t - E.t) / E.dur); drawBadge(E.id, E.x * cell + (cell - sz) / 2, E.y * cell + (cell - sz) / 2, sz); }
  // glide: each segment slides from where it was to where it is now
  const a = sim.dead ? 1 : Math.min(1, R.acc / sim.effInterval());
  const at = (i: number) => {
    const c = sim.snake[i], p = sim.prev && sim.prev[i];
    if (!p) return [c];
    const dx = c.x - p.x, dy = c.y - p.y;
    if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) return [{ x: p.x + dx * a, y: p.y + dy * a }];
    const ux = dx > 1 ? -1 : dx < -1 ? 1 : dx, uy = dy > 1 ? -1 : dy < -1 ? 1 : dy;   // crossed a wall
    return [{ x: p.x + ux * a, y: p.y + uy * a }, { x: c.x - ux * (1 - a), y: c.y - uy * (1 - a) }];
  };
  const flash = sim.dead && Math.floor(R.deadClock / 90) % 2 === 0;
  for (let i = sim.snake.length - 1; i >= 1; i--) for (const p of at(i)) {
    const pad = 1.2, sz = cell - pad * 2;
    if (flash) { ctx.fillStyle = '#E3E3DF'; rr(p.x * cell + pad, p.y * cell + pad, sz, sz, sz * .24); ctx.fill(); continue; }
    const id = sim.segs[i];
    if (id) drawBadge(id, p.x * cell + pad, p.y * cell + pad, sz);
  }
  // head: dark tile with eyes; a ring of the active booster's colour
  const v = [{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }][sim.dir];
  for (const h of at(0)) {
    ctx.fillStyle = flash ? '#E3E3DF' : '#141414'; rr(h.x * cell + .8, h.y * cell + .8, cell - 1.6, cell - 1.6, cell * .26); ctx.fill();
    const act = sim.on('caf', t) ? BOOST.caffeine.color : sim.on('sleep', t) ? BOOST.sleep.color : null;
    if (act && !sim.dead) { ctx.strokeStyle = act; ctx.lineWidth = 2.5; ctx.globalAlpha = .6 + .4 * Math.sin(frameNow / 100); rr(h.x * cell - 2.5, h.y * cell - 2.5, cell + 5, cell + 5, cell * .38); ctx.stroke(); ctx.globalAlpha = 1; }
    const cx = (h.x + .5) * cell, cy = (h.y + .5) * cell, ex = v.y !== 0 ? cell * .2 : 0, ey = v.x !== 0 ? cell * .2 : 0;
    for (const s of [-1, 1]) {
      const x = cx + v.x * cell * .14 + ex * s, y = cy + v.y * cell * .14 + ey * s;
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, cell * .13, 0, 7); ctx.fill();
      ctx.fillStyle = '#0A0A0A'; ctx.beginPath(); ctx.arc(x + v.x * cell * .04, y + v.y * cell * .04, cell * .065, 0, 7); ctx.fill();
    }
  }
}

// ---------- loop ----------
let last = performance.now();
function frame(frameNow: number) {
  requestAnimationFrame(frame);   // schedule first, so one bad frame can never stop the game
  const dt = Math.min(100, frameNow - last); last = frameNow;
  if (S && !S.over) {
    const sim = S.sim;
    if (sim.dead) S.deadClock += dt;
    else if (mode === 'play') {
      S.acc += dt;
      let iv = sim.effInterval();
      while (S.acc >= iv && !sim.dead) { S.acc -= iv; doStep(); iv = sim.effInterval(); }
      if (!sim.dead) {
        const t = now();
        for (const [it, el] of S.els) el.classList.toggle('ending', it.until - t < 2500);
        updateHud();
      }
    }
  }
  if (S && (mode === 'play' || mode === 'pause' || mode === 'count' || (S.sim.dead && !S.over))) draw(frameNow);
}
requestAnimationFrame(frame);

// ---------- input ----------
const KEYS: Record<string, Dir> = { ArrowUp: 0, ArrowRight: 1, ArrowDown: 2, ArrowLeft: 3, w: 0, d: 1, s: 2, a: 3, W: 0, D: 1, S: 2, A: 3 };
function turn(d: Dir) {
  if (!S || (mode !== 'play' && mode !== 'count')) return;
  const lastDir = S.q.length ? S.q[S.q.length - 1] : S.sim.dir;
  if (d === lastDir || (d + 2) % 4 === lastDir) return;
  if (S.q.length < 3) S.q.push(d);
}
addEventListener('keydown', e => {
  const k = KEYS[e.key];
  if (k !== undefined) { if (mode === 'play' || mode === 'count') { e.preventDefault(); turn(k); } return; }
  if (e.key === ' ' || e.key === 'Escape' || e.key === 'p') {
    if (mode === 'play' || mode === 'count') { e.preventDefault(); pause(true); }
    else if (mode === 'pause' && e.key !== 'Escape') { e.preventDefault(); pause(false); }
  }
  if (e.key === 'Enter' && !(e.target as HTMLElement).closest('button,input,form') && (mode === 'intro' || mode === 'over') && !$('#intro').hidden && !(isComp() && store.sess.done)) { e.preventDefault(); newTry(); }
});
// swipe anywhere on the screen while playing; the page itself never scrolls or refreshes then
let tx = 0, ty = 0, touching = false;
const playingNow = () => inTry() && !$('#game').hidden;
document.addEventListener('touchstart', e => {
  touching = false;
  if (!playingNow() || (e.target as HTMLElement).closest('button,a,#menu,.ob')) return;
  const t = e.touches[0]; tx = t.clientX; ty = t.clientY; touching = true;
}, { passive: true });
document.addEventListener('touchmove', e => {
  if (!playingNow()) return;
  e.preventDefault();
  if (!touching) return;
  const t = e.touches[0], dx = t.clientX - tx, dy = t.clientY - ty;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 20) return;
  if (Math.abs(dx) > Math.abs(dy)) turn(dirOf(Math.sign(dx), 0)); else turn(dirOf(0, Math.sign(dy)));
  tx = t.clientX; ty = t.clientY;
}, { passive: false });
document.addEventListener('touchend', () => { touching = false; });
// the phone's back button: moves between pages; during a run it pauses instead of leaving
addEventListener('popstate', () => {
  if (!$('#ob').hidden) { try { history.pushState(null, '', location.href); } catch (e) { /* sandboxed */ } return; }
  if (inTry()) { pause(true); syncHash('game'); toast('paused · tap to keep playing'); return; }
  const id = FROM_HASH[location.hash.slice(1)] || 'intro';
  if (mode === 'over') mode = 'intro';
  show(id === 'game' ? 'intro' : id, true);
  if (id === 'game') syncHash('intro', true);
});
// leaving or reloading during a compete run uses it up, so the browser asks first
addEventListener('beforeunload', e => { if (inTry() && S!.comp) { saveLive(true); e.preventDefault(); e.returnValue = ''; } });
addEventListener('pagehide', () => { if (inTry() && S!.comp) saveLive(true, 'closing'); });
board.addEventListener('click', () => { if (mode === 'pause') pause(false); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { pause(true); if (S && !S.over) saveLive(true, 'closing'); }
  else if (ONLINE && store.pending) flushPending();
});
addEventListener('online', () => { flushPending(); });

document.addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null; if (!b || b.getAttribute('type') === 'submit') return;
  if (b.dataset.act === 'start') newTry();
  else if (b.dataset.act === 'final') show('session');
  else if (b.dataset.act === 'tour') replayGuide();
  else if (b.dataset.go) { if (mode === 'over') mode = 'intro'; show(b.dataset.go); }
});
document.querySelectorAll<HTMLElement>('[data-mode]').forEach(b => b.addEventListener('click', () => { store.mode = b.dataset.mode as Store['mode']; save(); refreshChrome(); show('intro'); }));
$('#pauseBtn').addEventListener('click', (e: Event) => { e.stopPropagation(); pause(mode === 'play'); });
$('#resumeBtn').addEventListener('click', (e: Event) => { e.stopPropagation(); pause(false); });
$('#quitBtn').addEventListener('click', (e: Event) => { e.stopPropagation(); if (mode === 'pause') { $('#veil').hidden = true; endTry('quit'); } });
const toggleSound = () => { store.mute = !store.mute; save(); refreshChrome(); };
$('#mVibe').hidden = !canBuzz;
const refreshVibe = () => { $('#mVibeState').textContent = store.vibe === false ? 'off' : 'on'; };
$('#mVibe').addEventListener('click', (e: Event) => { e.stopPropagation(); store.vibe = store.vibe === false; save(); refreshVibe(); if (store.vibe) buzz(30); });
refreshVibe();
// theme: follows the phone until the player picks one; remembered after that
const darkNow = () => store.theme ? store.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
function applyTheme() {
  if (store.theme) document.documentElement.dataset.theme = store.theme; else delete document.documentElement.dataset.theme;
  const d = darkNow();
  $('#themeBtn .moon').style.display = d ? 'none' : ''; $('#themeBtn .sun').style.display = d ? '' : 'none';
  $('#themeBtn').setAttribute('aria-label', d ? 'Switch to light mode' : 'Switch to dark mode');
  $('#mThemeState').textContent = d ? 'dark' : 'light';
}
const toggleTheme = () => { store.theme = darkNow() ? 'light' : 'dark'; save(); applyTheme(); };
$('#themeBtn').addEventListener('click', toggleTheme);
$('#mTheme').addEventListener('click', (e: Event) => { e.stopPropagation(); toggleTheme(); });
try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (!store.theme) applyTheme(); }); } catch (e) { /* old browsers */ }
applyTheme();
$('#snd').addEventListener('click', toggleSound);
$('#mSnd').addEventListener('click', (e: Event) => { e.stopPropagation(); toggleSound(); });

// hamburger
function closeMenu() { $('#menu').hidden = true; $('#hb').setAttribute('aria-expanded', 'false'); $('#hb').setAttribute('aria-label', 'Open menu'); }
$('#hb').addEventListener('click', (e: Event) => {
  e.stopPropagation();
  const open = $('#menu').hidden;
  if (open && mode === 'play') pause(true);
  $('#menu').hidden = !open; $('#hb').setAttribute('aria-expanded', String(open)); $('#hb').setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
});
document.addEventListener('click', e => { if (!(e.target as HTMLElement).closest('#menu,#hb')) closeMenu(); });
addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });

// ---------- my runs ----------
function renderSession() {
  const ss = store.sess, runs = ss.runs, max = Math.max(1, ...runs.map(r => r.score)), br = bestRun();
  $('#sesLabel').textContent = ss.done ? 'Your best of five.' : `compete · best run so far · ${runs.length} of 5 used`;
  $('#sesTotal').textContent = br ? (ss.done ? `${br.score.toLocaleString()} points` : br.score.toLocaleString()) : '0';
  $('#sesRings').innerHTML = ringsHtml(br ? br.ringNames : []);
  $('#sesRingNote').textContent = !br ? 'no runs yet' : ss.done ? `${br.rings}/4 Ultrahuman Rings collected` : `${br.rings}/4 Rings collected`;
  $('#sesDone').hidden = !ss.done;
  $('#runs').innerHTML = Array.from({ length: TRIES }, (_, i) => {
    const r = runs[i];
    if (!r) return `<div class="runrow todo"><span>run ${i + 1}</span><span class="track"></span><span class="v">–</span><span></span></div>`;
    return `<div class="runrow${r === br ? ' best' : ''}"><span>run ${i + 1}</span><span class="track"><i style="width:${Math.max(2, r.score / max * 100)}%"></i></span><span class="v num">${r.score.toLocaleString()}</span><span class="rings mini3">${ringsHtml(r.ringNames || [])}</span></div>`;
  }).join('');
  $('#copyBtn').hidden = !ss.done;
  $('#toPractice').hidden = !ss.done;
  $('#sesLb').hidden = !(ONLINE && ss.done);
  $('#resetBtn').hidden = !ss.done || ONLINE;   // testing only, and never with the real server
  $('#sesBack').hidden = ss.done;
  $('#copied').textContent = '';
}
// ---------- share card ----------
// One story-sized image (1080×1920) of the best run, drawn on a canvas in the player's theme, styled as a collectible card:
// an art panel (like the onboarding) with signals and the four Rings, then the score, the name and two stats.
// Nothing is uploaded; the phone's share sheet sends the image.
const CW = 1080, CH = 1920;
const shareText = (br: RunRec) => `Signal Run by Ultrahuman\n${br.score.toLocaleString()} points\n${br.rings}/4 Ultrahuman Rings collected\n\nThink you can beat my score?`;
// Leaderboard standing: exact rank inside the top 100, then bands, then a percentage (same rule as the leaderboard page).
function cardRank(): string {
  if (!ONLINE || !store.token || !me || !me.rank) return '';
  if (me.rank <= 100) return `#${me.rank}`;
  if (me.rank <= 500) return `Top ${Math.ceil(me.rank / 100) * 100}`;
  return `Top ${Math.max(1, Math.ceil(me.rank / Math.max(me.players, me.rank) * 100))}%`;
}
async function drawCard(): Promise<HTMLCanvasElement> {
  try { await Promise.all([document.fonts.load('500 100px "Geist Sans"'), document.fonts.load('400 100px "Geist Sans"')]); } catch (e) { /* system font */ }
  const dark = darkNow(), br = bestRun()!, name = ONLINE ? store.me?.name || '' : '', rank = cardRank();
  const C = dark
    ? { bg: '#0B0B0B', card: '#161616', ink: '#F2F2F2', mute: 'rgba(255,255,255,.6)', box: 'rgba(255,255,255,.06)', line: 'rgba(255,255,255,.1)', art: '#F4F4F1' }
    : { bg: '#F1F1EE', card: '#FFFFFF', ink: '#0D0D0D', mute: 'rgba(10,10,10,.56)', box: 'rgba(10,10,10,.045)', line: 'rgba(10,10,10,.08)', art: '#F1F1EC' };
  const cv = document.createElement('canvas'); cv.width = CW; cv.height = CH;
  const g = cv.getContext('2d')!;
  const text = (s: string, x: number, y: number, size: number, weight: 400 | 500, color: string, align: CanvasTextAlign = 'left', track = -.02) => {
    g.font = `${weight} ${size}px "Geist Sans", Geist, -apple-system, system-ui, sans-serif`;
    g.fillStyle = color; g.textAlign = align; g.textBaseline = 'alphabetic';
    if ('letterSpacing' in g) (g as any).letterSpacing = `${(size * track).toFixed(1)}px`;
    g.fillText(s, x, y);
  };
  const box = (x: number, y: number, w: number, h: number, r: number, fill: string) => { g.fillStyle = fill; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
  // the art panel is always light (like the onboarding and the game board), so Rings use their light-board edges
  const ring = (name: RingName | null, x: number, y: number, size: number) => {
    g.save(); g.translate(x, y); g.scale(size / 20, size / 20); g.translate(1, 1);
    if (name) {
      const p = new Path2D(RING_D); g.fillStyle = ringLook(name).a; g.fill(p, 'evenodd');
      if (name === 'silver') { g.strokeStyle = 'rgba(0,0,0,.28)'; g.lineWidth = .6; g.stroke(p); }
    } else { g.beginPath(); g.arc(9, 9, 8, 0, Math.PI * 2); g.strokeStyle = 'rgba(10,10,10,.28)'; g.lineWidth = 1.2; g.setLineDash([2.2, 2.2]); g.stroke(); }
    g.restore();
  };
  // the snake's head, as drawn in the game
  const head = (x: number, y: number, s: number, body: string, eye: string, pupil: string) => {
    box(x, y, s, s, s * .25, body);
    for (const cy of [.344, .656]) {
      g.fillStyle = eye; g.beginPath(); g.arc(x + s * .611, y + s * cy, s * .128, 0, Math.PI * 2); g.fill();
      g.fillStyle = pupil; g.beginPath(); g.arc(x + s * .65, y + s * cy, s * .061, 0, Math.PI * 2); g.fill();
    }
  };

  g.fillStyle = C.bg; g.fillRect(0, 0, CW, CH);
  // corner labels (below Instagram's top bar, which covers about 250px)
  text('signal run', 96, 320, 40, 500, C.ink, 'left', -.03);
  text('2026', CW - 96, 320, 40, 400, C.mute, 'right');

  // the card
  const X = 120, Y = 410, W = 840, H = 1110;
  box(X, Y, W, H, 64, C.card);
  g.strokeStyle = C.line; g.lineWidth = 3; g.beginPath(); g.roundRect(X + 1.5, Y + 1.5, W - 3, H - 3, 63); g.stroke();
  // art panel: a short snake of signals and the four Rings
  const AX = X + 28, AY = Y + 28, AW = W - 56, AH = 600;
  box(AX, AY, AW, AH, 44, C.art);
  const ids = BADGES.slice(0, 6).map(b => b.id), s = 84, gap = 10, sw = 7 * s + 6 * gap, sx = (CW - sw) / 2, sy = AY + 150;
  ids.forEach((id, i) => { const im = IMG[id]; if (im && im.complete && im.naturalWidth) g.drawImage(im, sx + i * (s + gap), sy, s, s); });
  head(sx + 6 * (s + gap), sy, s, '#141414', '#FFFFFF', '#0A0A0A');
  const rs = 132, rg = 30, rw = 4 * rs + 3 * rg, rx = (CW - rw) / 2;
  RINGS.forEach((r, i) => ring(br.ringNames.includes(r.name) ? r.name : null, rx + i * (rs + rg), sy + s + 70, rs));
  // tabs cut into the top and bottom edges of the art panel
  const tab = (label: string, cy: number) => {
    g.font = `500 38px "Geist Sans", Geist, -apple-system, system-ui, sans-serif`;
    if ('letterSpacing' in g) (g as any).letterSpacing = '-0.8px';
    const tw = g.measureText(label).width + 96;
    box((CW - tw) / 2, cy - 46, tw, 92, 46, C.card);
    text(label, CW / 2, cy + 13, 38, 500, C.ink, 'center');
  };
  tab('best of five', AY + 18);
  tab(`${br.rings}/4 Ultrahuman Rings`, AY + AH - 18);

  // score, then who
  const L = X + 64;
  text(`${br.score.toLocaleString()} points`, L, AY + AH + 150, 100, 500, C.ink, 'left', -.045);
  head(L, AY + AH + 196, 56, C.ink, C.card, C.ink);
  text(name || 'Signal Run by Ultrahuman', L + 80, AY + AH + 238, 40, 400, C.mute);

  // two stats in a box, like the reference card's footer
  const BX = X + 28, BY = Y + H - 28 - 170, BW = W - 56;
  box(BX, BY, BW, 170, 40, C.box);
  g.fillStyle = C.line; g.fillRect(CW / 2 - 1.5, BY + 36, 3, 98);
  const stat = (label: string, value: string, x: number) => { text(label, x, BY + 66, 34, 400, C.mute); text(value, x, BY + 132, 54, 500, C.ink, 'left', -.03); };
  stat('Signals collected', br.eaten.toLocaleString(), BX + 40);
  stat(rank ? 'Leaderboard' : 'Best combo', rank || `${br.bestCombo}×`, CW / 2 + 40);

  // footer (above Instagram's bottom bar)
  text('Think you can beat it?', CW / 2, 1640, 54, 500, C.ink, 'center', -.03);
  return cv;
}
const toBlob = (cv: HTMLCanvasElement) => new Promise<Blob>((ok, no) => cv.toBlob(b => (b ? ok(b) : no(new Error('Could not make the image.'))), 'image/png'));

let shareFile: File | null = null, shareUrl = '';
async function openShare() {
  const br = bestRun(); if (!br) return;
  $('#shareMsg').textContent = '';
  try {
    const blob = await toBlob(await drawCard());
    shareFile = new File([blob], 'signal-run.png', { type: 'image/png' });
    if (shareUrl) URL.revokeObjectURL(shareUrl);
    shareUrl = URL.createObjectURL(blob); ($('#shareImg') as HTMLImageElement).src = shareUrl;
  } catch (e) { $('#copied').textContent = (e as Error).message; return; }
  $('#shareGo').textContent = navigator.canShare && navigator.canShare({ files: [shareFile] }) ? 'share' : 'save image';
  ($('#shareDlg') as HTMLDialogElement).showModal();
  track('share_open');
}
$('#shareGo').addEventListener('click', async () => {
  const br = bestRun(); if (!br || !shareFile) return;
  const file = shareFile, txt = shareText(br);
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], text: txt }); ($('#shareDlg') as HTMLDialogElement).close(); track('share', { method: 'share_sheet', content_type: 'result_card' }); }
    catch (e) { if ((e as Error).name !== 'AbortError') $('#shareMsg').textContent = 'Sharing didn’t work. Try saving the image instead.'; }
    return;
  }
  // computers and browsers that can't share images: save the image and copy the text
  track('share', { method: 'save_image', content_type: 'result_card' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  try { await navigator.clipboard.writeText(txt); $('#shareMsg').textContent = 'Image saved. Text copied too.'; }
  catch (e) { $('#shareMsg').textContent = 'Image saved.'; }
});
$('#shareClose').addEventListener('click', () => ($('#shareDlg') as HTMLDialogElement).close());
$('#shareDlg').addEventListener('click', (e: MouseEvent) => { if (e.target === e.currentTarget) (e.currentTarget as HTMLDialogElement).close(); });   // tap outside to close
$('#copyBtn').addEventListener('click', openShare);
$('#toPractice').addEventListener('click', () => { store.mode = 'practice'; save(); refreshChrome(); show('intro'); });
$('#resetBtn').addEventListener('click', () => { newSession(); S = null; mode = 'intro'; store.mode = 'comp'; save(); refreshChrome(); show('intro'); });   // testing only: offline builds

// ---------- leaderboard ----------
async function renderLeaders() {
  // Only the prize line sits under the tagline; without it (prize hidden) the space stays empty.
  $('#lbLede').textContent = SHOW_PRIZE ? 'Finish in the top five to win an Ultrahuman Ring PRO.' : '';
  $('#lbLede').hidden = !SHOW_PRIZE;
  $('#lbList').innerHTML = '<p class="small">Loading…</p>';
  try {
    const b = await api.leaderboard();
    $('#lbList').innerHTML = b.top.length
      ? `<div class="lbrow lbhead small"><span>Rank</span><span>Player</span><span>Rings</span><span>Score</span></div>`
        + b.top.map(l => `<div class="lbrow${l.rank <= 5 ? ' top' : ''}"><span class="num">${l.rank}</span><span class="lbname">${esc(l.name)}</span><span class="rings mini3">${ringsHtml(l.ringNames)}</span><span class="num">${l.score.toLocaleString()}</span></div>`).join('')
      : '<p class="small">No runs yet. Be the first.</p>';
    if (CLOSES_AT && b.closesAt && Date.parse(CLOSES_AT) !== Date.parse(b.closesAt)) console.warn('[Signal Run] VITE_CLOSES_AT and the server CLOSES_AT differ', CLOSES_AT, b.closesAt);
    const closes = closingDate(CLOSES_AT || b.closesAt || '');
    if (closes) $('#lbClose').textContent = `Competition closes ${closes}.`;
  } catch (e) { $('#lbList').innerHTML = `<p class="small">${esc((e as Error).message)}</p>`; }
  // Players in the top 100 already see themselves in the list, so the line below it is only for everyone else:
  // ranks 101–500 as "top 200…500", beyond that as a percentage of all players.
  const br = bestRun(), band = store.token && me ? rankBand(me.rank, me.players) : '';
  $('#lbMe').innerHTML = band && br
    ? `<span class="small">You’re in the <b class="num">${band}</b>.</span><span class="small">Your best run: ${br.rings}/4 Rings · ${br.score.toLocaleString()} points</span>`
    : '';
}
function rankBand(rank: number | null, players: number): string {
  if (!rank || rank <= 100) return '';
  if (rank <= 500) return `top ${Math.ceil(rank / 100) * 100}`;
  return `top ${Math.max(1, Math.ceil(rank / Math.max(players, rank) * 100))}% of players`;
}

// ---------- entering the competition (online only) ----------
let tsWidget: string | null = null, tsToken = '', tsState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle', tsWhy = '';
// The bot check (Cloudflare Turnstile). Loaded only on the entry form, and only when a site key is set.
// If it can't load or errors, say so plainly instead of leaving an empty space.
function tsFail(why: string) { tsState = 'failed'; tsWhy = why; tsToken = ''; $('#fErr').textContent = why; }
// Cloudflare's script, once loaded. Checked by its render function, not just window.turnstile: browsers expose any
// element with id="turnstile" as window.turnstile, which once made the game skip loading the script (hence #tsBox).
const turnstileApi = () => { const t = (window as any).turnstile; return t && typeof t.render === 'function' ? t : null; };
function loadTurnstile() {
  if (!TURNSTILE_KEY || tsWidget || tsState === 'loading') return;
  tsState = 'loading';
  const render = () => {
    try {
      const ts = turnstileApi();
      if (!ts) throw new Error('Turnstile script loaded but not available');
      tsWidget = ts.render('#tsBox', {
        sitekey: TURNSTILE_KEY, theme: darkNow() ? 'dark' : 'light', size: 'flexible', appearance: 'always',
        callback: (t: string) => { tsToken = t; tsState = 'ready'; if (tsWhy) { tsWhy = ''; $('#fErr').textContent = ''; } },
        'expired-callback': () => { tsToken = ''; },
        'timeout-callback': () => { tsToken = ''; },
        'error-callback': (code: string) => {
          // 110200 = this address isn't on the widget's hostname list (see the Turnstile widget settings)
          tsFail(String(code).startsWith('1102') ? `The security check isn’t set up for ${location.hostname}. Please use the main game address.` : `The security check didn’t load (code ${code}). Please reload the page and try again.`);
          return true;
        },
      });
      tsState = 'ready';
    } catch (e) {
      console.error('[Signal Run] Turnstile render failed', e, { sitekey: TURNSTILE_KEY, hasTurnstile: !!(window as any).turnstile });
      tsFail(`The security check didn’t load. Please reload the page and try again. (${(e as Error)?.message || e})`);
    }
  };
  if (turnstileApi()) return render();
  const s = document.createElement('script');
  s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; s.async = true;
  s.onload = render;
  s.onerror = (ev) => { console.error('[Signal Run] Turnstile script blocked', ev); tsFail('The security check couldn’t load. If you use a content blocker, Private Relay or a VPN, turn it off for this page or try another browser.'); };
  document.head.append(s);
}
function renderEnter() {
  $('#enterLede').textContent = SHOW_PRIZE ? 'Five runs. Five Ultrahuman Ring PROs to win.' : 'Five runs. Only your best counts.';
  $('#fErr').textContent = tsState === 'failed' ? tsWhy : '';
  loadTurnstile();
  if (matchMedia('(pointer: fine)').matches) setTimeout(() => $('#fName').focus(), 50);
}
$('#enterForm').addEventListener('submit', async (e: Event) => {
  e.preventDefault();
  const name = ($('#fName').value as string).trim(), email = ($('#fEmail').value as string).trim(), adult = $('#fAdult').checked as boolean;
  const err = (t: string) => { $('#fErr').textContent = t; };
  if (name.length < 2 || name.length > 20) return err('Pick a leaderboard name of 2 to 20 characters.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return err('Check your email address.');
  if (!adult) return err('Please confirm you are 18 or older and agree to the Terms and Conditions.');
  if (TURNSTILE_KEY && !tsToken) {
    if (tsState === 'failed') return err(tsWhy);
    return err(tsWidget ? 'One moment: the security check above is still running.' : 'One moment: the security check is loading.');
  }
  $('#fGo').disabled = true; err('');
  try {
    const r = await api.enter({ name, email, adult, terms: TERMS_V, turnstile: tsToken || undefined, device: store.device! });
    store.token = r.token; setToken(r.token); store.me = { name: r.me.name }; save();
    track('sign_up', { method: 'compete' });   // GA4's standard event for a new entry (also fires when an email brings an entry back)
    if (r.me.name.toLowerCase() !== name.replace(/\s+/g, ' ').toLowerCase()) toast(`Welcome back. You entered as ${r.me.name}.`, true);   // same email, earlier name
    applyMe(r.me);
    show('intro');
    if (!r.me.done) newTry();
  } catch (e2) {
    err((e2 as Error).message);
    if (TURNSTILE_KEY && tsWidget) { turnstileApi()?.reset(tsWidget); tsToken = ''; }
  } finally { $('#fGo').disabled = false; }
});

// ---------- terms (plain-English draft: legal team to fill the marked parts and approve) ----------
const TERMS_V = 'draft-2026-12-10';
const TERMS_HTML = `<div class="draft">Draft for legal approval. The marked parts must be completed before publication.</div>
<h4>1. Eligibility</h4><p>Signal Run is organised by Ultrahuman Healthcare Private Limited (“Ultrahuman”). The competition is open worldwide to individuals aged 18 or older, where participation is permitted by local law. Entry is free. No purchase is necessary.</p>
<h4>2. Competition period</h4><p>The competition opens on <mark>[launch date and time]</mark> and closes on ${closingDate(CLOSES_AT) || '<mark>[closing date]</mark>'} at <mark>[closing time and time zone]</mark>. Only eligible competition runs completed before the deadline count.</p>
<h4>3. How to play</h4><p>Practice is unlimited and does not count towards the competition. Each participant has five competition runs, with the same starting speed for all players. Collect up to four distinct virtual Ultrahuman Rings (Space Silver, Bionic Gold, Aster Black and Raw Titanium) in any order during a single run. Only your best run counts. Ending a run early or refreshing the page uses up that run.</p>
<h4>4. Ranking and fair play</h4><p>Results are ranked by the number of Rings collected, followed by the score in that run. If both are tied, the earlier result ranks higher. Enter a leaderboard name and email address before your first competition run. One entry per person: entering more than once, or using more than one email address, may lead to disqualification. Your best eligible result will be recorded on the leaderboard. All results are subject to verification. Ultrahuman may disqualify entries that violate the rules or compromise fair play.</p>
<h4>5. Prizes</h4><p>The top five eligible players on the final leaderboard will each receive an Ultrahuman Ring PRO, subject to verification of their results. Winners will be contacted at the email address they entered after the competition closes and must reply within <mark>[claim period]</mark>. Unclaimed prizes may be awarded to the next eligible participant. In-game Rings are virtual collectibles, not physical prizes.</p>
<h4>6. Privacy</h4><p>Your leaderboard name, Ring count and score will be displayed on the leaderboard. Your email address will remain private and will be used to administer the competition and contact winners. Personal information will be handled in accordance with Ultrahuman’s applicable Privacy Policy.</p>
<h4>7. Changes and contact</h4><p>If necessary, Ultrahuman may modify or suspend the competition for technical, legal or security reasons. Material changes will be communicated through the game. For questions, contact <mark>[approved contact email]</mark>.</p>
<p>By entering, you agree to these Terms and Conditions.</p>`;

// ---------- onboarding ----------
const img = (id: string, cls = 't18') => `<img class="${cls}" alt="" src="${IMG[id].src}">`;
const head18 = `<svg class="t18" viewBox="0 0 18 18" aria-hidden="true"><rect width="18" height="18" rx="4.5" fill="#141414"/><circle cx="11" cy="6.2" r="2.3" fill="#fff"/><circle cx="11" cy="11.8" r="2.3" fill="#fff"/><circle cx="11.7" cy="6.2" r="1.1" fill="#0A0A0A"/><circle cx="11.7" cy="11.8" r="1.1" fill="#0A0A0A"/></svg>`;
const B6 = () => BADGES.slice(0, 6).map(b => b.id);
const ringCell = (r: RingLook, size = 56) => `<div class="obring"><div style="position:relative;width:${size}px;height:${size}px"><div class="item" style="position:absolute;inset:0">${ringItemSvg(r)}</div></div><span>${r.label}</span></div>`;
interface ObStep { title: string; body: string; art: (() => string) | null; terms?: boolean }
const OB_STEPS: ObStep[] = [
  { title: 'Remember Snake?', body: '<span>Meet Signal Run. The arcade classic, reimagined by Ultrahuman.</span><span>Collect signals from the Ultrahuman app to grow your snake and earn points. Pass through walls, but don’t hit your own tail.</span><span><b>Your goal:</b> collect all four Ultrahuman Rings.</span>',
    art: () => `<div style="display:flex;flex-direction:column;align-items:center;gap:18px"><div class="trow">${B6().map(i => img(i)).join('')}${head18}</div><div class="trow" style="gap:10px">${RINGS.map(r => ringSvg(r, 30)).join('')}</div></div>` },
  { title: 'Good things come in fours.', body: '<span>Collect all four Ultrahuman Rings.</span><span>Every signal brings you closer to another Ring. Watch the meter and be quick. Each Ring only appears for a few seconds.</span><span>Missed one? It’ll be back.</span>',
    art: () => `<div class="obrings">${RINGS.map(r => ringCell(r)).join('')}</div>` },
  { title: 'A little extra boost.', body: 'Catch your boosters before they disappear.',
    art: () => `<div class="obboost">${(['heart', 'caffeine', 'sleep'] as BoostType[]).map(k => `<div><div class="bigpick" style="width:72px;height:72px"><div class="item">${boostSvg(k)}</div></div><b>${BOOST_INFO[k].name}</b><span>${BOOST_INFO[k].short}</span></div>`).join('')}</div>` },
  { title: 'Warm up or go for it.', body: '<span><b>Practice</b><br>Unlimited runs. Find your rhythm.</span><span><b>Compete</b><br>Five runs. Only your best counts. Collect the most Rings, then aim for the highest score.</span><span>Ending a competition run early or refreshing the page uses up that run.</span>',
    art: () => `<div style="display:flex;flex-direction:column;align-items:center;gap:16px"><div class="mockseg"><span style="animation:none">practice</span><span style="animation:none;background:#fff;color:#0A0A0A">compete</span></div><div class="tryset"><div class="sq" style="gap:5px;font-size:11px">${([['1,240', ['silver']], ['3,980', ['gold', 'titanium']], ['820', []], ['5,610', ['black', 'silver', 'titanium']], ['2,100', ['gold']]] as [string, RingName[]][]).map(([v, got], i) => `<div style="${i === 3 ? 'outline:2px solid #0A0A0A;outline-offset:5px;border-radius:8px' : ''}"><span class="rings" style="gap:1px">${RINGS.map(r => ringSvg(got.includes(r.name) ? r : { a: 'rgba(0,0,0,.15)' }, 9)).join('')}</span>${v}</div>`).join('')}</div></div></div>` },
  { title: 'Before you play.', terms: true, body: 'Please read and accept the terms and conditions to get started.', art: null },
];
let obI = 0, obAfter: (() => void) | null = null;
function openOnboarding(at = 0, after: (() => void) | null = null) {
  obI = at; obAfter = after; $('#ob').hidden = false; closeMenu();
  if (mode === 'play') pause(true);
  renderOb(); if (matchMedia('(pointer: fine)').matches) setTimeout(() => $('#obNext').focus(), 50);
}
function renderOb() {
  const st = OB_STEPS[obI], n = OB_STEPS.length, agreed = store.ob.terms === TERMS_V;
  $('#obCount').textContent = `${obI + 1} of ${n}`;
  track('tutorial_step', { step: obI + 1 });   // shows where players drop out of the guide
  $('#obProg').innerHTML = OB_STEPS.map((_, i) => `<i class="${i <= obI ? 'on' : ''}"></i>`).join('');
  $('#obTitle').textContent = st.title; $('#obBody').innerHTML = st.body;
  $('#obArt').hidden = !st.art; $('#obArt').innerHTML = st.art ? st.art() : '';
  $('#obExtra').innerHTML = st.terms ? `<div class="ob-terms terms-text">${TERMS_HTML}</div><label class="agree" style="margin-top:12px"><input type="checkbox" id="obAgree"${agreed ? ' checked' : ''}> <span>I have read and agree to the terms and conditions.</span></label>` : '';
  $('#obBack').hidden = obI === 0;
  $('#obSkip').hidden = !!st.terms;
  $('#obNext').textContent = st.terms ? 'agree & continue' : obI === n - 2 ? 'next: terms' : 'next';
  $('#obNext').disabled = !!st.terms && !agreed;
  if (st.terms) $('#obAgree').addEventListener('change', (e: Event) => { $('#obNext').disabled = !(e.target as HTMLInputElement).checked; });
  $('#obCard').scrollTop = 0;
}
function obGo(d: number) {
  const st = OB_STEPS[obI];
  if (d > 0 && st.terms) {
    if (!$('#obAgree').checked) return;
    store.ob.terms = TERMS_V; store.ob.termsAt = new Date().toISOString(); store.ob.done = true; save();
    track('tutorial_complete');
    $('#ob').hidden = true;
    const after = obAfter; obAfter = null;
    if (after) after();
    return;
  }
  obI = Math.max(0, Math.min(OB_STEPS.length - 1, obI + d)); renderOb();
}
$('#obNext').addEventListener('click', () => obGo(1));
$('#obBack').addEventListener('click', () => obGo(-1));
$('#obSkip').addEventListener('click', () => { obI = OB_STEPS.length - 1; renderOb(); });
addEventListener('keydown', e => {
  if ($('#ob').hidden) return;
  if (e.key === 'ArrowRight') { e.preventDefault(); e.stopImmediatePropagation(); obGo(1); }
  if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopImmediatePropagation(); obGo(-1); }
}, true);
let osx = 0, osy = 0;
$('#obCard').addEventListener('touchstart', (e: TouchEvent) => { osx = e.touches[0].clientX; osy = e.touches[0].clientY; }, { passive: true });
$('#obCard').addEventListener('touchend', (e: TouchEvent) => {
  const t = e.changedTouches[0], dx = t.clientX - osx, dy = t.clientY - osy;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && !(e.target as HTMLElement).closest('.ob-terms')) obGo(dx < 0 ? 1 : -1);
});
function replayGuide() {
  if (mode === 'play' || mode === 'count') pause(true);
  show('intro'); openOnboarding(0);
}

// ---------- start ----------
// how to play: goal, four one-line rules, booster tiles
const ico = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
$('#howRings').innerHTML = RINGS.map(r => ringSvg(r)).join('');
$('#howRules').innerHTML = [
  [ico('<path d="M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4"/>'), 'Swipe to steer or use the arrow keys.'],
  [`<img alt="" src="${IMG[BADGES[0].id].src}">`, 'Collect signals to grow your snake and earn points.'],
  [ico('<path d="M3 12h7M14 12h7M7 8l-4 4 4 4M17 8l4 4-4 4"/><path d="M12 4v16" stroke-dasharray="2 2.5"/>'), 'Pass through walls. Just don’t bite your own tail.'],
  [ico('<rect x="3" y="10" width="18" height="4" rx="2"/><path d="M3 12h10" stroke-width="4"/>'), 'Watch the meter for the next Ring. Catch it before it disappears.'],
].map(([i, t]) => `<li><span class="ri">${i}</span><span>${t}</span></li>`).join('');
$('#boostList').innerHTML = (['heart', 'caffeine', 'sleep'] as BoostType[]).map(k => `<div class="bt"><span class="pk">${boostSvg(k)}</span><b>${BOOST_INFO[k].name}</b>${BOOST_INFO[k].short}</div>`).join('');
$('#legend').innerHTML = (['heart', 'caffeine', 'sleep'] as BoostType[]).map(k => `<div class="lg"><span class="pk">${boostSvg(k)}</span><span><b>${BOOST_INFO[k].name}</b>${BOOST_INFO[k].short}</span></div>`).join('');
// online-only pieces
for (const el of document.querySelectorAll<HTMLElement>('.online')) el.hidden = !ONLINE;
$('#footLocal').hidden = ONLINE;
if (!store.sess || store.sess.v !== SESS_V) newSession();
if (!store.prac || store.prac.v !== PRAC_V) newPractice();   // rules changed: start fresh
if (store.ob.v !== OB_V) store.ob = { v: OB_V };              // and show the new guide
// online, compete runs only exist on the server: with no sign-in, any runs kept here are leftovers (e.g. from
// before test data was cleared), so start clean. Practice runs are untouched.
if (ONLINE && !store.token && (store.sess.runs.length || store.sess.live || store.sess.done)) { store.pending = null; newSession(); }
recoverAbandoned();
refreshChrome();
show(store.sess.done && isComp() ? 'session' : 'intro');
const startAt = FROM_HASH[location.hash.slice(1)];
if (startAt && startAt !== 'game') show(startAt, true); else if (location.hash) syncHash(store.sess.done && isComp() ? 'session' : 'intro', true);
if (!store.ob.done) openOnboarding(0);
syncMe();

// test hook: only in development builds
if (import.meta.env.DEV || import.meta.env.MODE === 'test') (window as any).__sr = { get S() { return S; }, get store() { return store; }, get mode() { return mode; }, newTry, endTry, replay };
