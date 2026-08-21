// Builds the seed art catalog from the Met Museum open-access API.
// Only keeps works where isPublicDomain === true.
// Usage: node scripts/build-catalog.mjs
// Output: data/catalog.json + downloaded images in art/

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const API = 'https://collectionapi.metmuseum.org/public/collection/v1';
const OUT_DIR = new URL('..', import.meta.url).pathname;
const ART_DIR = path.join(OUT_DIR, 'art');
const DATA_DIR = path.join(OUT_DIR, 'data');

// Varied queries so the seed catalog spans subjects, palettes, and busyness levels.
const QUERIES = [
  'landscape', 'portrait', 'flowers', 'sea', 'city',
  'garden', 'night', 'mountain', 'still life', 'dance',
  'winter', 'river',
];
const PER_QUERY = 14;
const TARGET = 72;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await sleep(500 * (attempt + 1));
  }
  return null;
}

// Deterministic placeholder price (USD), roughly scaled by canvas area.
// Stands in for artist-set pricing until phase 2.
// Pixel size from a JPEG buffer (first SOF marker). The gallery pre-sizes its
// cards with these so images don't reflow the masonry as they stream in.
function jpegSize(buf) {
  let i = 2;
  while (i < buf.length - 9) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    if (m === 0xd8 || m === 0xff) { i += m === 0xd8 ? 2 : 1; continue; }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

export function placeholderPrice(id, widthCm, heightCm) {
  const areaM2 = widthCm && heightCm ? (widthCm * heightCm) / 10000 : 0.35;
  const vary = (id * 2654435761) % 4294967296 % 900;
  const raw = 150 + areaM2 * 1100 + vary;
  return Math.min(2950, Math.max(100, Math.round(raw / 25) * 25));
}

function overallDims(measurements) {
  if (!Array.isArray(measurements)) return null;
  const overall = measurements.find(
    (m) => m.elementName === 'Overall' && m.elementMeasurements?.Width && m.elementMeasurements?.Height
  );
  if (!overall) return null;
  return {
    widthCm: Math.round(overall.elementMeasurements.Width * 10) / 10,
    heightCm: Math.round(overall.elementMeasurements.Height * 10) / 10,
  };
}

async function main() {
  await mkdir(ART_DIR, { recursive: true });
  await mkdir(DATA_DIR, { recursive: true });

  const ids = [];
  const seen = new Set();
  for (const q of QUERIES) {
    const search = await getJson(
      `${API}/search?medium=Paintings&hasImages=true&q=${encodeURIComponent(q)}`
    );
    for (const id of (search?.objectIDs ?? []).slice(0, PER_QUERY)) {
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    await sleep(100);
  }
  console.log(`Candidate object IDs: ${ids.length}`);

  const catalog = [];
  for (const id of ids) {
    if (catalog.length >= TARGET) break;
    const obj = await getJson(`${API}/objects/${id}`);
    await sleep(60);
    if (!obj || !obj.isPublicDomain || !obj.primaryImageSmall) continue;

    const dims = overallDims(obj.measurements);
    const file = `${id}.jpg`;
    let px = null;
    try {
      const res = await fetch(obj.primaryImageSmall);
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 5000) continue; // skip broken/placeholder images
      await writeFile(path.join(ART_DIR, file), buf);
      px = jpegSize(buf);
    } catch {
      continue;
    }

    catalog.push({
      id,
      title: obj.title || 'Untitled',
      artist: obj.artistDisplayName || 'Unknown artist',
      date: obj.objectDate || '',
      medium: obj.medium || '',
      widthCm: dims?.widthCm ?? null,
      heightCm: dims?.heightCm ?? null,
      price: placeholderPrice(id, dims?.widthCm, dims?.heightCm),
      image: `art/${file}`,
      pxW: px?.w ?? null,
      pxH: px?.h ?? null,
      source: obj.objectURL,
      // Seeded inventory, not artist work: badged on Explore and removable in
      // one pass. Keep in step with scripts/tag-provenance.mjs.
      provenance: 'met',
      license: 'public-domain',
      rights: 'Met Museum Open Access (CC0). Public domain; free to display.',
      forSale: false,
    });
    console.log(`  [${catalog.length}/${TARGET}] ${obj.title} — ${obj.artistDisplayName || 'Unknown'}`);
  }

  await writeFile(
    path.join(DATA_DIR, 'catalog.json'),
    JSON.stringify({ version: 1, works: catalog }, null, 2)
  );
  console.log(`Done. Wrote ${catalog.length} works to data/catalog.json`);
}

// Only run when executed directly, not when imported for placeholderPrice().
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main();
}
