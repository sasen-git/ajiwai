import { chromium } from 'playwright';

const B = 'http://127.0.0.1:8789';
const OUT = '/tmp/claude-1000/-home-sasenefrem-Art-Deco/9b070327-955b-4dca-8240-1594be9f46b2/scratchpad';
let bad = 0;
const check = (l, c, e = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${e ? `  ${e}` : ''}`); if (!c) bad++; };

const b = await chromium.launch({ args: ['--no-sandbox'] });
const page = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
page.on('pageerror', (e) => console.log('PAGE ERROR:', e.message));

await page.goto(`${B}/app.html?tab=gallery`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.gallery-item img', { timeout: 25000 });
const all = await page.locator('.gallery-item').count();

const card = page.locator('.gallery-item', { hasText: 'Tagged study' }).first();
check('the tagged listing is in Explore', (await card.count()) === 1);
await card.click();
await page.waitForSelector('#art-pop-body', { timeout: 10000 });
await page.waitForTimeout(700);
const tags = await page.locator('.art-tag').allTextContents();
check('tags show on the artwork', tags.length === 5, JSON.stringify(tags));
await page.screenshot({ path: `${OUT}/tags-panel.png` });

await page.locator('.art-tag', { hasText: 'north light' }).click();
await page.waitForTimeout(800);
check('the modal closed and Explore is showing', await page.locator('#gallery-view').isVisible());
check('a live filter chip appears', await page.locator('#explore-tagchip').isVisible());
check('the chip names the tag', (await page.locator('#explore-tagchip span').textContent()) === 'north light');
const filtered = await page.locator('.gallery-item').count();
check('the grid narrows to that tag', filtered === 1 && filtered < all, `${all} -> ${filtered}`);
await page.screenshot({ path: `${OUT}/tags-filtered.png` });

await page.click('#explore-tagchip');
await page.waitForTimeout(600);
check('clearing the chip restores the grid', (await page.locator('.gallery-item').count()) === all,
  `${await page.locator('.gallery-item').count()} of ${all}`);
check('the chip is gone', await page.locator('#explore-tagchip').isHidden());

await b.close();
console.log(bad ? `\n${bad} failing` : '\nall tag flow checks pass');
process.exit(bad ? 1 : 0);
