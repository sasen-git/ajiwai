#!/usr/bin/env node
// Builds the Van Gogh demo-artist assets: his storefront works, his avatar,
// the room you can open in Match My Room, and the artists he follows.
//
// Every work is public domain (Van Gogh died in 1890); sources are the Met
// open-access API, the Art Institute of Chicago (CC0), and Wikimedia Commons.
// Output: demo-art/*.webp + data/vangogh.json
//
// Usage: node scripts/build-vangogh-demo.mjs

import sharp from 'sharp';
import { mkdirSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'demo-art');
mkdirSync(OUT, { recursive: true });

const met = (id) => ({ kind: 'met', id });
const aic = (id) => ({ kind: 'aic', id });
const wc = (file) => ({ kind: 'commons', file });

// His storefront. Prices are plausible marketplace prices for the demo, not
// valuations — the point is to show what a listing looks like. `sold` marks
// The Red Vineyard: the one painting known to have sold in his lifetime.
const WORKS = [
  { slug: 'starry-night', title: 'The Starry Night', year: '1889', price: 9800,
    wCm: 73.7, hCm: 92.1, place: 'Saint-Rémy-de-Provence',
    note: 'Painted from the window of my room at the asylum, before sunrise. The morning star was very large.',
    // NB: the near-identical Commons file prefixed "Vincent_van_Gogh_-_" is the
    // Rhône painting, not this one. Verified visually.
    src: wc('VanGogh-starry_night_ballance1.jpg') },
  { slug: 'sunflowers', title: 'Sunflowers', year: '1888', price: 8600,
    wCm: 73, hCm: 95, place: 'Arles',
    note: 'For the room Gauguin would sleep in. Yellow on yellow, painted in a week of good weather.',
    src: wc('Vincent_van_Gogh_-_Sunflowers_(1888,_National_Gallery_London).jpg') },
  { slug: 'cafe-terrace', title: 'Café Terrace at Night', year: '1888', price: 7400,
    wCm: 65, hCm: 81, place: 'Arles',
    note: 'Night is more alive and more richly coloured than day. No black in it anywhere.',
    src: wc('Van_Gogh_-_Terrasse_des_Cafés_an_der_Place_du_Forum_in_Arles_am_Abend1.jpeg') },
  { slug: 'irises', title: 'Irises', year: '1889', price: 8200,
    wCm: 92.7, hCm: 71.1, place: 'Saint-Rémy-de-Provence',
    note: 'The first thing I painted after arriving at the asylum, from the garden there.',
    src: wc('Irises-Vincent_van_Gogh.jpg') },
  { slug: 'wheatfield-cypresses', title: 'Wheat Field with Cypresses', year: '1889', price: 7900,
    wCm: 93.4, hCm: 73.2, place: 'Saint-Rémy-de-Provence',
    note: 'The cypresses still occupy me. They are as beautiful of line and proportion as an Egyptian obelisk.',
    src: met(436535) },
  { slug: 'almond-blossom', title: 'Almond Blossom', year: '1890', price: 8900,
    wCm: 92, hCm: 73.5, place: 'Saint-Rémy-de-Provence',
    note: 'For my brother’s newborn son, who carries my name. Branches against a blue sky.',
    src: wc('Vincent_van_Gogh_-_Almond_blossom_-_Google_Art_Project.jpg') },
  { slug: 'starry-rhone', title: 'Starry Night Over the Rhône', year: '1888', price: 7200,
    wCm: 92, hCm: 72.5, place: 'Arles',
    note: 'Painted on the riverbank at night, with candles on the brim of my hat to see the canvas.',
    src: wc('Starry_Night_Over_the_Rhone.jpg') },
  { slug: 'wheatfield-crows', title: 'Wheatfield with Crows', year: '1890', price: 6800,
    wCm: 103, hCm: 50.5, place: 'Auvers-sur-Oise',
    note: 'Vast fields of wheat under troubled skies. I did not need to go out of my way to express sadness.',
    src: wc('Vincent_van_Gogh_-_Wheatfield_with_crows_-_Google_Art_Project.jpg') },
  { slug: 'potato-eaters', title: 'The Potato Eaters', year: '1885', price: 5400,
    wCm: 114, hCm: 82, place: 'Nuenen',
    note: 'They have dug the earth with the same hands they put in the dish. It speaks of manual labour, and of a meal honestly earned.',
    src: wc('Vincent_van_Gogh_-_The_potato_eaters_-_Google_Art_Project.jpg') },
  { slug: 'la-berceuse', title: 'La Berceuse (Woman Rocking a Cradle)', year: '1889', price: 6100,
    wCm: 73.7, hCm: 92.7, place: 'Arles',
    note: 'I imagined it hung in a fisherman’s cabin, so that sailors far from home might feel rocked again.',
    src: met(437984) },
  { slug: 'shoes', title: 'Shoes', year: '1888', price: 4200,
    wCm: 55.2, hCm: 45.7, place: 'Arles',
    note: 'A worn pair, bought at a flea market and walked through the mud until they were mine.',
    src: met(436533) },
  { slug: 'roses', title: 'Roses', year: '1890', price: 6600,
    wCm: 74, hCm: 93, place: 'Saint-Rémy-de-Provence',
    note: 'Painted in the last days at the asylum, working on large bouquets to steady myself for leaving.',
    src: met(436534) },
  { slug: 'self-portrait-straw-hat', title: 'Self-Portrait with a Straw Hat', year: '1887', price: 5800,
    wCm: 31.8, hCm: 40.6, place: 'Paris',
    note: 'I am looking for it in myself: what a man is, and what is in his eyes.',
    src: met(436532) },
  { slug: 'red-vineyard', title: 'The Red Vineyard', year: '1888', price: 4800, sold: true,
    wCm: 93, hCm: 75, place: 'Arles',
    note: 'Sold to the painter Anna Boch for 400 francs — the one that found a home while I was alive.',
    src: wc('Vincent_van_Gogh_-_Red_Vineyard_at_Arles_(1888).jpg') },
];

const AVATAR = aic(80607);          // Self-Portrait, 1887 (AIC, CC0)
// The demo room is a hyperrealistic recreation of the Arles bedroom that Sasen
// made; it lives in the repo, so it is converted rather than downloaded.
const ROOM_SRC = join(OUT, 'Bedroom_Van_Gogh_AI.png');

// The artists he actually loved, with what he said or did about them.
const FOLLOWS = [
  { id: 'vg-millet', name: 'Jean-François Millet', location: 'Barbizon, France',
    bio: 'Painted peasants as if they were saints. I copied his Sower over and over, the way one plays Beethoven.',
    tags: ['Barbizon school', 'Peasant life', 'The Sower', 'My north star'],
    img: wc('Jean-François_Millet_by_Nadar,_Metropolitan_Museum_copy.jpg') },
  { id: 'vg-hiroshige', name: 'Utagawa Hiroshige', location: 'Edo, Japan',
    bio: 'His prints taught me flat colour and courage of line. I painted two of them in oil to learn the hand.',
    tags: ['Ukiyo-e', 'Woodblock prints', 'Rain and snow', 'Japonisme'],
    img: wc('Memorial_Portrait_of_Utagawa_Hiroshige_(5765350019).jpg') },
  { id: 'vg-delacroix', name: 'Eugène Delacroix', location: 'Paris, France',
    bio: 'He knew that colour is not decoration but feeling. Blue and orange, red and green — his laws, my practice.',
    tags: ['Romanticism', 'Colour theory', 'Complementaries', 'Pietà'],
    img: wc('Félix_Nadar_1820-1910_portraits_Eugène_Delacroix_restored.jpg') },
  { id: 'vg-mauve', name: 'Anton Mauve', location: 'The Hague, Netherlands',
    bio: 'My cousin by marriage and my first real teacher. He put the first brush of oil paint in my hand.',
    tags: ['Hague School', 'Watercolour', 'Sheep and dunes', 'Taught me oils'],
    img: wc('AntonMauve.jpg') },
  { id: 'vg-monticelli', name: 'Adolphe Monticelli', location: 'Marseille, France',
    bio: 'He laid paint on thick as a mason. People called him mad; I think he simply saw more colour than they did.',
    tags: ['Impasto', 'Flower pieces', 'Provence', 'Misunderstood'],
    img: wc('Adolphe_Monticelli.jpg') },
  { id: 'vg-gauguin', name: 'Paul Gauguin', location: 'Pont-Aven, France',
    bio: 'We painted side by side in the yellow house for nine weeks. It ended badly, and I would still do it again.',
    tags: ['Post-Impressionist', 'Cloisonnism', 'The Yellow House', 'Nine weeks'],
    img: wc('Paul_Gauguin_1891.png') },
];

// --- fetching -----------------------------------------------------------
// AIC asks API users to identify themselves with their own header too
const UA = {
  'user-agent': 'ajiwai-demo-builder/1.0 (sasen.efrem@ordaos.bio)',
  'AIC-User-Agent': 'ajiwai-demo-builder/1.0 (sasen.efrem@ordaos.bio)',
};

async function urlFor(src) {
  if (src.kind === 'met') {
    const r = await fetch(`https://collectionapi.metmuseum.org/public/collection/v1/objects/${src.id}`);
    const o = await r.json();
    if (!o.isPublicDomain) throw new Error(`met ${src.id} not public domain`);
    return o.primaryImage || o.primaryImageSmall;
  }
  if (src.kind === 'aic') {
    const r = await fetch(`https://api.artic.edu/api/v1/artworks/${src.id}?fields=id,title,image_id,is_public_domain`);
    const { data } = await r.json();
    if (!data.is_public_domain) throw new Error(`aic ${src.id} not public domain`);
    return `https://www.artic.edu/iiif/2/${data.image_id}/full/1686,/0/default.jpg`;
  }
  return 'https://commons.wikimedia.org/wiki/Special:FilePath/'
    + encodeURIComponent(src.file) + '?width=1800';
}

async function grab(src, outName, { width = 1400, quality = 82 } = {}) {
  const url = await urlFor(src);
  const res = await fetch(url, { headers: UA, redirect: 'follow' });
  if (!res.ok) throw new Error(`${outName}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const img = sharp(buf).rotate();
  const meta = await img.metadata();
  await img.resize({ width, withoutEnlargement: true })
    .webp({ quality }).toFile(join(OUT, outName));
  return { pxW: meta.width, pxH: meta.height };
}

// --- build --------------------------------------------------------------
const manifest = { version: 1, works: [], follows: [] };

for (const w of WORKS) {
  const file = `vg-${w.slug}.webp`;
  const { pxW, pxH } = await grab(w.src, file);
  manifest.works.push({
    id: `vg-${w.slug}`, title: w.title, year: w.year,
    priceCents: w.price * 100, sold: !!w.sold,
    widthCm: w.wCm, heightCm: w.hCm, place: w.place, note: w.note,
    medium: 'Oil on canvas', image: `demo-art/${file}`,
    aspect: +(pxW / pxH).toFixed(4),
  });
  console.log('work:', w.title);
}

await grab(AVATAR, 'vg-avatar.webp', { width: 640 });
console.log('avatar: Self-Portrait, 1887');

// the room keeps more resolution — Match My Room works on it directly
await sharp(ROOM_SRC).resize({ width: 1600, withoutEnlargement: true })
  .webp({ quality: 88 }).toFile(join(OUT, 'vg-room-bedroom.webp'));
console.log('room: the Arles bedroom (local recreation)');

for (const f of FOLLOWS) {
  const file = `vg-follow-${f.id.replace('vg-', '')}.webp`;
  await grab(f.img, file, { width: 400, quality: 80 });
  manifest.follows.push({ id: f.id, name: f.name, location: f.location,
    bio: f.bio, tags: f.tags, avatar: `demo-art/${file}` });
  console.log('follows:', f.name);
}

writeFileSync(join(ROOT, 'data', 'vangogh.json'), JSON.stringify(manifest, null, 2));
console.log(`\n${manifest.works.length} works · ${manifest.follows.length} follows · data/vangogh.json`);
