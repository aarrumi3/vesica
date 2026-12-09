// Builds dist/vesica-standalone.html: a single file that runs entirely in the browser (local mode).
// Server features (accounts, URL capture, PDFs, AI, sharing, lab) need the server and are hidden there.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('public/index.html');
const body = html.split('<body>')[1].split('<script')[0]
  .replace(/<nav class="nav"[\s\S]*?<\/nav>/, '')
  .replace('<span id="acct"></span>', '');
const fonts = html.match(/<link rel="stylesheet" href="https:\/\/fonts[^>]+>/)[0];
const out = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Vesica Casebook</title><meta name="color-scheme" content="dark">
${fonts}
<style>${read('public/styles.css')}</style></head><body>
${body}
<script src="https://cdnjs.cloudflare.com/ajax/libs/cytoscape/3.28.1/cytoscape.min.js"></script>
<script>${read('public/engine.js')}</script>
<script>${read('public/app.js')}</script>
<script>${read('public/platform.js')}</script>
</body></html>`;
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist/vesica-standalone.html'), out);
fs.mkdirSync(path.join(root, 'docs/demo'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs/demo/index.html'), out);
console.log('Wrote dist/vesica-standalone.html', (out.length / 1024).toFixed(0) + ' KB');
