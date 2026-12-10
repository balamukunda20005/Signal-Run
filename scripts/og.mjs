// Saves social/og.html as public/og.png (1200×630), the image shown in link previews.
// Starts a temporary Vite dev server (production settings, so the closing date matches), screenshots the page with
// headless Google Chrome, then stops the server. Usage: npm run og   (set CHROME=/path/to/chrome if it lives elsewhere)
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 5199, URL = `http://localhost:${PORT}/social/og.html`, OUT = 'public/og.png';
if (!existsSync(CHROME)) { console.error(`Chrome not found at ${CHROME}. Set CHROME=/path/to/chrome.`); process.exit(1); }

const vite = spawn('npx', ['vite', '--mode', 'production', '--port', String(PORT), '--strictPort', '--bypass-lock'], { stdio: 'ignore' });
try {
  for (let i = 0; ; i++) {   // wait for the dev server
    try { if ((await fetch(URL)).ok) break; } catch { /* not up yet */ }
    if (i > 60) throw new Error('The dev server did not start.');
    await new Promise(r => setTimeout(r, 500));
  }
  // virtual-time-budget gives fonts and icons time to load before the screenshot
  execFileSync(CHROME, ['--headless=new', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1200,630',
    '--virtual-time-budget=5000', `--screenshot=${OUT}`, URL], { stdio: 'ignore' });
  console.log(`Saved ${OUT} (${Math.round(statSync(OUT).size / 1024)} KB)`);
} finally { vite.kill(); }
