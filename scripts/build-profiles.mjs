// Precomputes colour/busyness profiles for every catalogue work so the app
// starts instantly (no per-visit analysis). Runs the app's OWN analyzeImage
// in headless Chromium, so shipped profiles are identical to what the client
// would compute.
//
// Requirements: the dev server running (npm run serve) and playwright
// installed (npm i -D playwright && npx playwright install chromium).
// Usage: node scripts/build-profiles.mjs

import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.APP_URL ?? 'http://localhost:8642';

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto(BASE, { waitUntil: 'domcontentloaded' });

const profiles = await page.evaluate(async () => {
  const { analyzeImage } = await import('/js/color.js');
  const { works } = await (await fetch('/data/catalog.json')).json();
  const out = {};
  for (const meta of works) {
    const img = new Image();
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = rej;
      img.src = meta.image;
    }).catch(() => null);
    if (!img.naturalWidth) continue;
    const p = analyzeImage(img, 128);
    out[meta.id] = {
      b: p.busyness,
      p: p.palette.map((c) => [c.r, c.g, c.b, Math.round(c.weight * 1000) / 1000]),
    };
  }
  return out;
});

writeFileSync(
  new URL('../data/profiles.json', import.meta.url),
  JSON.stringify({ version: 1, profiles })
);
console.log(`Wrote ${Object.keys(profiles).length} profiles to data/profiles.json`);
await browser.close();
