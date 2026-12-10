// The preview build is one self-contained file: put the icons inside it too.
import { readFileSync, writeFileSync } from 'node:fs';
const f = 'dist-preview/index.html';
let html = readFileSync(f, 'utf8');
const svg = readFileSync('public/icon.svg', 'utf8'), png = readFileSync('public/apple-touch-icon.png').toString('base64');
html = html.replace('href="/icon.svg"', `href="data:image/svg+xml,${encodeURIComponent(svg)}"`)
  .replace('href="/apple-touch-icon.png"', `href="data:image/png;base64,${png}"`);
writeFileSync(f, html);
console.log('icons inlined into', f);
