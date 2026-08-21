// Fetch fine-art photography candidates for hand-picking into the gallery.
// Unsplash primary (better artistic quality); Pexels fallback. Reads keys from
// .dev.vars. Downloads images to photos/ + writes photos/candidates.json with
// attribution + Unsplash download_location (triggered later, only for picks).
//   node scripts/fetch-photos.mjs
import { writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(root, 'photos');
const vars = (() => { try { return readFileSync(path.join(root, '.dev.vars'), 'utf8'); } catch { return ''; } })();
const val = (k) => (vars.match(new RegExp(`^${k}=(.+)$`, 'm')) || [])[1]?.trim();
const UNSPLASH = val('UNSPLASH_ACCESS_KEY');
const PEXELS = val('PEXELS_API_KEY');
if (!UNSPLASH && !PEXELS) { console.error('No key in .dev.vars'); process.exit(1); }

const STYLES = {
  'bw-minimal': ['black and white fine art photography', 'minimalist monochrome', 'fine art nude form abstract'],
  'landscape': ['atmospheric landscape fog', 'long exposure seascape', 'moody mountain minimal'],
  'abstract-arch': ['abstract fine art photography', 'architecture minimal shadow', 'geometric light abstract'],
  'botanical': ['botanical fine art dark', 'still life flowers moody', 'single flower minimal photography'],
};

const useUnsplash = !!UNSPLASH;
console.log('provider:', useUnsplash ? 'unsplash' : 'pexels');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

async function search(q) {
  if (useUnsplash) {
    const r = await fetch(`https://api.unsplash.com/search/photos?query=${encodeURIComponent(q)}&per_page=8&content_filter=high`,
      { headers: { authorization: `Client-ID ${UNSPLASH}` } });
    if (r.status === 403) { console.log('  unsplash rate-limited'); return []; }
    const d = await r.json();
    return (d.results || []).map((p) => ({
      img: `${p.urls.raw}&w=1200&q=80&fit=max`,
      w: p.width, h: p.height,
      credit: p.user?.name, creditUrl: p.user?.links?.html, link: p.links?.html,
      download_location: p.links?.download_location,
    }));
  }
  const r = await fetch(`https://api.pexels.com/v1/search?query=${encodeURIComponent(q)}&per_page=8`,
    { headers: { authorization: PEXELS } });
  const d = await r.json();
  return (d.photos || []).map((p) => ({ img: p.src?.large, w: p.width, h: p.height, credit: p.photographer, link: p.url }));
}

const seen = new Set();
const cands = [];
let n = 0;
for (const [style, queries] of Object.entries(STYLES)) {
  for (const q of queries) {
    let hits = [];
    try { hits = await search(q); } catch (e) { console.log('  q failed', q, e.message); continue; }
    for (const h of hits) {
      if (!h.img || seen.has(h.img)) continue;
      seen.add(h.img);
      try {
        const res = await fetch(h.img);
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 25000) continue;
        n += 1;
        const name = `photo-${String(n).padStart(2, '0')}.jpg`;
        writeFileSync(path.join(OUT, name), buf);
        cands.push({ name, style, ...h, img: undefined });
      } catch { /* skip */ }
    }
    if (n >= 56) break;
  }
  if (n >= 56) break;
}
writeFileSync(path.join(OUT, 'candidates.json'), JSON.stringify(cands, null, 2));
console.log(`downloaded ${n} photo candidates to photos/`);
