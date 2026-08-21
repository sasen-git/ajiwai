// Turn Sasen's photo picks into a sellable photography collection:
// copy the picked files to gallery/, generate title + price + medium, keep the
// photographer credit, and trigger Unsplash's download endpoint (attribution
// compliance) for each pick. Writes gallery/photos.json.
//   (dev server running on :8788) node scripts/build-gallery.mjs
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync } from 'node:fs';
import path from 'node:path';

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(root, 'gallery');
const vars = (() => { try { return readFileSync(path.join(root, '.dev.vars'), 'utf8'); } catch { return ''; } })();
const UNSPLASH = (vars.match(/^UNSPLASH_ACCESS_KEY=(.+)$/m) || [])[1]?.trim();

const picks = (await (await fetch('http://127.0.0.1:8788/api/photo-picks')).json()).picks || [];
const cands = JSON.parse(readFileSync(path.join(root, 'photos/candidates.json'), 'utf8'));
const byName = Object.fromEntries(cands.map((c) => [c.name, c]));
if (!picks.length) { console.error('no picks found'); process.exit(1); }

const TITLES = {
  'bw-minimal': ['Monochrome', 'Quiet Contrast', 'Grain & Light', 'Study in Grey', 'Noir', 'Silhouette', 'Ashen', 'Between Shadows'],
  landscape: ['Atmosphere', 'Distant Shore', 'Fog Line', 'Still Water', 'Horizon', 'First Light', 'Low Cloud', 'Tidewater'],
  'abstract-arch': ['Form', 'Shadow Play', 'Geometry', 'Current', 'Flux', 'Concrete', 'Interval', 'Fold'],
  botanical: ['In Bloom', 'Stem', 'Petal Study', 'Quiet Botanic'],
};
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
const STYLE_TAGS = {
  'bw-minimal': ['Photography', 'Black & white', 'Minimalist'],
  landscape: ['Photography', 'Landscape', 'Atmospheric'],
  'abstract-arch': ['Photography', 'Abstract', 'Architectural'],
  botanical: ['Photography', 'Botanical'],
};

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const counts = {};
const out = [];
let i = 0;
for (const name of picks) {
  const c = byName[name] || {};
  const style = c.style || 'abstract-arch';
  const pool = TITLES[style] || TITLES['abstract-arch'];
  counts[style] = (counts[style] || 0) + 1;
  const title = `${pool[(counts[style] - 1) % pool.length]} ${ROMAN[Math.floor((counts[style] - 1) / pool.length) % ROMAN.length]}`;
  const priceCents = (140 + ((i * 53) % 46) * 12) * 100; // $140–$692, deterministic, varied
  copyFileSync(path.join(root, 'photos', name), path.join(OUT, name));
  out.push({
    id: `photo-${name.replace(/\D/g, '')}`, file: name, title,
    artist: c.credit || 'Unknown', priceCents, medium: 'photograph',
    styles: STYLE_TAGS[style] || ['Photography'],
    credit: c.credit || '', creditUrl: c.creditUrl || '', link: c.link || '',
  });
  // Unsplash attribution: trigger the download endpoint on use
  if (UNSPLASH && c.download_location) {
    try { await fetch(c.download_location, { headers: { authorization: `Client-ID ${UNSPLASH}` } }); }
    catch { /* rate-limited — fine, retry later */ }
  }
  i += 1;
}
writeFileSync(path.join(OUT, 'photos.json'), JSON.stringify(out, null, 2));
console.log(`built gallery: ${out.length} works → gallery/photos.json (styles: ${JSON.stringify(counts)})`);
