// Fetch candidate interior photos into rooms/ using a Pexels or Unsplash key
// read from .dev.vars (never hard-coded). Downloads landscape photos at a
// usable size; a second pass (filter-rooms.mjs) keeps only the blank-wall ones.
//   node scripts/fetch-rooms.mjs
import { writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(root, 'rooms');
const vars = (() => { try { return readFileSync(path.join(root, '.dev.vars'), 'utf8'); } catch { return ''; } })();
const val = (k) => (vars.match(new RegExp(`^${k}=(.+)$`, 'm')) || [])[1]?.trim();
const PEXELS = val('PEXELS_API_KEY');
const UNSPLASH = val('UNSPLASH_ACCESS_KEY');
if (!PEXELS && !UNSPLASH) { console.error('No PEXELS_API_KEY or UNSPLASH_ACCESS_KEY in .dev.vars'); process.exit(1); }

const QUERIES = [
  'living room blank wall', 'minimalist living room', 'scandinavian living room',
  'modern bedroom wall', 'empty wall living room sofa', 'bedroom minimalist interior',
  'living room couch wall', 'neutral living room interior',
];
const provider = PEXELS ? 'pexels' : 'unsplash';
console.log(`provider: ${provider}`);

async function search(q) {
  if (PEXELS) {
    const r = await fetch(`https://api.pexels.com/v1/search?query=${encodeURIComponent(q)}&orientation=landscape&per_page=12`,
      { headers: { authorization: PEXELS } });
    const d = await r.json();
    return (d.photos || []).map((p) => ({ url: p.src?.large2x || p.src?.large, id: `px-${p.id}`, credit: p.photographer }));
  }
  const r = await fetch(`https://api.unsplash.com/search/photos?query=${encodeURIComponent(q)}&orientation=landscape&per_page=12`,
    { headers: { authorization: `Client-ID ${UNSPLASH}` } });
  const d = await r.json();
  return (d.results || []).map((p) => ({ url: `${p.urls?.raw}&w=1400&q=80`, id: `us-${p.id}`, credit: p.user?.name }));
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const seen = new Set();
const credits = [];
let n = 0;
for (const q of QUERIES) {
  let hits = [];
  try { hits = await search(q); } catch (e) { console.log('  query failed', q, e.message); continue; }
  for (const h of hits) {
    if (!h.url || seen.has(h.id)) continue;
    seen.add(h.id);
    try {
      const res = await fetch(h.url);
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 30000) continue;
      n += 1;
      const name = `cand-${String(n).padStart(2, '0')}.jpg`;
      writeFileSync(path.join(OUT, name), buf);
      credits.push({ name, credit: h.credit, provider });
      if (n % 5 === 0) console.log(`  …${n}`);
    } catch { /* skip */ }
  }
  if (n >= 40) break;
}
writeFileSync(path.join(OUT, 'credits.json'), JSON.stringify(credits, null, 2));
console.log(`downloaded ${n} candidates to rooms/  (credits.json written)`);
