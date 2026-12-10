// Draws the social preview: a short snake of real signals rising from the bottom, its head reaching for a Gold Ring.
// Saved to public/og.png by `npm run og` (scripts/og.mjs). Uses the game's own icons, Ring shape and font.
import '@fontsource/geist-sans/400.css';
import '@fontsource/geist-sans/500.css';
import ASSETS from '../src/assets.json';

// the Ring outline from Ring.svg (same as RING_D in src/main.ts)
const RING_D = 'M9 0C13.9706 0 18 4.02944 18 9C18 13.9706 13.9706 18 9 18C4.02944 18 0 13.9706 0 9C0 4.02944 4.02944 0 9 0ZM9 1.8C5.02355 1.8 1.8 5.02355 1.8 9C1.8 12.9765 5.02355 16.2 9 16.2C12.9765 16.2 16.2 12.9765 16.2 9C16.2 5.02355 12.9765 1.8 9 1.8ZM13.0495 14.4008C11.9215 15.248 10.5194 15.75 9 15.75C7.48072 15.75 6.07868 15.2481 4.95065 14.401L13.0495 14.4008Z';
const HEAD = '<svg viewBox="0 0 18 18"><rect width="18" height="18" rx="4.5" fill="#141414"/><circle cx="11" cy="6.2" r="2.3" fill="#fff"/><circle cx="11" cy="11.8" r="2.3" fill="#fff"/><circle cx="11.7" cy="6.2" r="1.1" fill="#0A0A0A"/><circle cx="11.7" cy="11.8" r="1.1" fill="#0A0A0A"/></svg>';
const badges: { id: string; svg: string }[] = (ASSETS as any).badges;

// cells from the tail (entering from below the image) to the head; 72px blocks on an 82px grid, like the game board
const S = 72, G = 82, X = 240;
const cells: [number, number][] = [
  [X, 650], [X, 568], [X, 486], [X, 404],
  [X + G, 404], [X + 2 * G, 404], [X + 3 * G, 404],
  [X + 3 * G, 322], [X + 4 * G, 322], [X + 5 * G, 322], [X + 6 * G, 322],
];
const head: [number, number] = [X + 7 * G, 322];
const icon = (svg: string, x: number, y: number) =>
  `<img alt="" style="left:${x}px;top:${y}px;width:${S}px;height:${S}px" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}">`;

let html = cells.map(([x, y], i) => icon(badges[i % badges.length].svg, x, y)).join('');
html += `<div style="position:absolute;left:${head[0]}px;top:${head[1]}px;width:${S}px;height:${S}px">${HEAD}</div>`;
// the Gold Ring just ahead of the head, with the darker under-layer the game draws for depth
const R = 160, ry = head[1] + S / 2 - R / 2;
html += `<svg viewBox="-1 -1 20 21" style="position:absolute;left:${head[0] + S + 40}px;top:${ry}px;width:${R}px;height:${R * 21 / 20}px" aria-hidden="true">
  <path d="${RING_D}" fill-rule="evenodd" fill="#8F6417" transform="translate(0 1.1)"/><path d="${RING_D}" fill-rule="evenodd" fill="#D9A43C"/></svg>`;
document.getElementById('snake')!.innerHTML = html;

// the closing date from the same build setting the game uses (VITE_CLOSES_AT)
const closes = import.meta.env.VITE_CLOSES_AT as string | undefined;
const d = closes ? new Date(closes) : null;
document.getElementById('year')!.textContent = `[${d ? d.getFullYear() : new Date().getFullYear()}]`;
if (d && !isNaN(+d)) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(closes!)!;   // the date as written, whatever this machine's time zone
  const month = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+m[2] - 1];
  document.getElementById('closes')!.innerHTML = `competition closes<br>${+m[3]} ${month} ${m[1]}`;
}

// tell the save script the page is ready once fonts and icons have loaded
Promise.all([document.fonts.ready, ...Array.from(document.images).map(im => im.decode().catch(() => {}))])
  .then(() => { document.body.dataset.ready = '1'; });
