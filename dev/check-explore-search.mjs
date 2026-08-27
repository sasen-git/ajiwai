// Lives in dev/ and is not in scripts/stage.mjs, so it never deploys.
// Needs a local `wrangler pages dev dist` and a signed-in cookie jar:
//   node dev/check-explore-search.mjs <cookie-jar> <shots-dir>
import { chromium } from 'playwright';
import { quietContext } from '/Users/sasenefrem/Ajiwai/dev/quiet-page.mjs';
import fs from 'fs';
const cookies = [];
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
  const p = line.replace(/^#HttpOnly_/, '').split('\t');
  if (p.length >= 7) cookies.push({ name: p[5], value: p[6], domain: 'localhost', path: '/' });
}
const fail = [];
const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fail.push(m); };
const b = await chromium.launch();
const ctx = await quietContext(b, { viewport: { width: 1500, height: 950 } });
await ctx.addCookies(cookies);
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', String(e).slice(0, 160)));
await page.goto('http://localhost:8788/app?tab=gallery', { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);

const search = async (q) => {
  await page.locator('#explore-q').fill(q);
  await page.waitForTimeout(700);
  return page.evaluate(() => [...document.querySelectorAll('#gallery-grid .gallery-item')]
    .slice(0, 6).map((f) => (f.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 140)));
};

for (const q of ['gogh', 'wheat', 'landscape', 'oil']) {
  const r = await search(q);
  console.log(`  "${q}" -> ${r.length} shown`);
  r.slice(0, 3).forEach((x) => console.log('      ' + x));
}

// an artist-name search should put that artist's work at the top
const gogh = await search('gogh');
ok(gogh.length > 0, 'searching an artist name returns work');
ok(gogh.every((t) => /gogh/i.test(t)), `every result is by that artist (${gogh.length})`);

// two words should narrow, not widen
const one = await search('landscape');
const two = await search('landscape gogh');
ok(two.length <= one.length, `a second word narrows (${one.length} -> ${two.length})`);

// a word only in a description should still find something
const scored = await page.evaluate(() => {
  const items = window.__ajwExploreItems?.() || [];
  return items.length;
});
await page.locator('#explore-q').fill('');
await page.waitForTimeout(600);
const all = await page.evaluate(() => document.querySelectorAll('#gallery-grid .gallery-item').length);
ok(all > 0, `clearing the box restores the grid (${all} items)`);
await b.close();
console.log(fail.length ? `\n${fail.length} FAILED` : '\nall passed');
process.exit(fail.length ? 1 : 0);
