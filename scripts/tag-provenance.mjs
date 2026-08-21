// Stamp provenance + licence onto every piece of SEEDED artwork imagery, so the
// placeholder inventory we shipped before real artists arrived is labelled at
// the data layer and can be pulled in one pass later.
//
//   data/catalog.json   -> met    Met Museum Open Access, public domain
//   data/vangogh.json   -> demo   public domain Van Gogh (Met / AIC / Wikimedia)
//   gallery/photos.json -> stock  Unsplash / Pexels photographs, licensed stock
//
// Anything uploaded by a real artist is 'artist' and lives in D1, never here.
// Run: node scripts/tag-provenance.mjs
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

const TAGS = {
  'data/catalog.json': {
    key: 'works',
    provenance: 'met',
    license: 'public-domain',
    rights: 'Met Museum Open Access (CC0). Public domain; free to display.',
    forSale: false,
  },
  'data/vangogh.json': {
    key: 'works',
    provenance: 'demo',
    license: 'public-domain',
    rights: 'Demo artist account. Public-domain Van Gogh works from the Met, '
      + 'the Art Institute of Chicago (CC0) and Wikimedia Commons.',
    forSale: false,
  },
  'gallery/photos.json': {
    key: null, // this file is a bare array
    provenance: 'stock',
    license: 'stock-licensed',
    rights: 'Unsplash/Pexels licensed photograph. NOT an artwork for sale — the '
      + 'listed price is synthetic placeholder data. Hidden from Explore.',
    forSale: false,
  },
};

let touched = 0;
for (const [rel, tag] of Object.entries(TAGS)) {
  const file = path.join(root, rel);
  if (!existsSync(file)) { console.log(`skip (missing) ${rel}`); continue; }
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const list = tag.key ? data[tag.key] : data;
  if (!Array.isArray(list)) { console.log(`skip (unexpected shape) ${rel}`); continue; }
  for (const item of list) {
    item.provenance = tag.provenance;
    item.license = tag.license;
    item.rights = tag.rights;
    item.forSale = tag.forSale;
  }
  if (tag.key) data.provenance = tag.provenance;
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`tagged ${list.length.toString().padStart(3)} items in ${rel} -> ${tag.provenance}`);
  touched += list.length;
}
console.log(`\n${touched} seeded items tagged. Real artist uploads are 'artist' and live in D1.`);
