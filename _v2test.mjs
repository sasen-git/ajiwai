import { chromium, devices } from 'playwright';

const B = 'http://127.0.0.1:8789';
const OUT = '/tmp/claude-1000/-home-sasenefrem-Art-Deco/9b070327-955b-4dca-8240-1594be9f46b2/scratchpad';
let bad = 0;
const check = (l, c, e = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${e ? `  ${e}` : ''}`); if (!c) bad++; };

const b = await chromium.launch({ args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('PAGE ERROR:', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE:', m.text().slice(0, 140)); });

await page.goto(`${B}/app.html`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => fetch('/api/auth/google', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ devEmail: 'rembrandt@seed.ajiw.ai' }),
}).then((r) => r.json()));
await page.goto(`${B}/app.html`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);

// ---- sign-up / profile wizard: the location cascade ----
await page.click('#profile-btn, [data-tab="profile"]').catch(() => {});
await page.waitForTimeout(800);
const editBtn = page.locator('#pf-edits button', { hasText: 'basics' });
if (await editBtn.count() === 0) {
  // profile tab may be reached another way; fall back to the account name button
  await page.click('#account-name').catch(() => {});
  await page.waitForTimeout(800);
}
await page.locator('#pf-edits button').first().click();
await page.waitForSelector('#wz-loc-country', { timeout: 10000 });
check('wizard location is a country dropdown', (await page.locator('#wz-loc-country option').count()) > 200,
  `${await page.locator('#wz-loc-country option').count()} countries`);
check('no free-text country box left', (await page.locator('#wz-country').count()) === 0);
await page.selectOption('#wz-loc-country', 'United States');
await page.waitForTimeout(200);
check('state appears in the wizard', await page.locator('#wz-loc-state').isVisible());
await page.selectOption('#wz-loc-state', 'NY');
await page.waitForTimeout(200);
const cityOpts = await page.locator('#wz-loc-city option').allTextContents();
check('city dropdown lists NY cities', cityOpts.includes('Hudson') && cityOpts.includes('Brooklyn'),
  `${cityOpts.length} options`);
await page.selectOption('#wz-loc-city', 'Hudson');
await page.waitForTimeout(150);
check('other box stays hidden for a listed city', await page.locator('#wz-loc-citytext').isHidden());
await page.selectOption('#wz-loc-city', 'Other');
await page.waitForTimeout(150);
check('Other opens a text box', await page.locator('#wz-loc-citytext').isVisible());
await page.fill('#wz-loc-citytext', 'Ornans');
await page.screenshot({ path: `${OUT}/v2-wizard.png` });
// save it and read it back
const saveBtn = page.locator('#wizard button', { hasText: /save|next|done/i }).last();
await saveBtn.click();
await page.waitForTimeout(1800);
const me = await page.evaluate(() => fetch('/api/me').then((r) => r.json()));
check('profile stored city and state', me.user?.city === 'Ornans, NY', me.user?.city);
check('profile stored country', me.user?.country === 'United States', me.user?.country);

// ---- upload studio: tags + city ----
await page.goto(`${B}/app.html`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
await page.click('#studio-btn');
await page.waitForSelector('#new-listing:visible', { timeout: 20000 });
await page.click('#new-listing');
await page.waitForSelector('#us-file-front', { state: 'attached', timeout: 10000 });
await page.setInputFiles('#us-file-front', 'art/10154.jpg');
await page.setInputFiles('#us-file-angle', 'art/10159.jpg');
await page.waitForTimeout(4000);
await page.click('#us-next'); await page.waitForTimeout(2000);
await page.click('#us-next');
await page.waitForSelector('#f-tags', { timeout: 25000 });

check('tag hint asks for five', (await page.locator('#f-taghint').textContent()).includes('Five or more'),
  await page.locator('#f-taghint').textContent());
await page.fill('#f-tags', 'quiet, blue');
await page.waitForTimeout(200);
check('hint counts what is missing', (await page.locator('#f-taghint').textContent()).includes('3 more'),
  await page.locator('#f-taghint').textContent());
check('chips preview the tags', (await page.locator('#f-tagchips i').count()) === 2);
await page.fill('#f-tags', 'quiet, blue, north light, figurative, small, blue');
await page.waitForTimeout(200);
check('duplicates collapse in the preview', (await page.locator('#f-tagchips i').count()) === 5);
check('hint stops nagging at five', !(await page.locator('#f-taghint').textContent()).includes('more and'),
  await page.locator('#f-taghint').textContent());

// the ships-from city is a dropdown now, with the artist's own city on top
const homeCity = await page.locator('#f-shipfrom-city optgroup').first().getAttribute('label');
check('the artist own city is offered first', homeCity === 'yours', String(homeCity));
await page.selectOption('#f-shipfrom-country', 'United States');
await page.waitForTimeout(200);
await page.selectOption('#f-shipfrom-state', 'NY');
await page.waitForTimeout(200);
const shipCities = await page.locator('#f-shipfrom-city option').allTextContents();
check('ships-from city is a dropdown', shipCities.includes('Beacon'), `${shipCities.length} options`);
await page.selectOption('#f-shipfrom-city', 'Beacon');

await page.fill('#f-title', 'Tagged study');
await page.fill('#f-w', '18'); await page.fill('#f-h', '24'); await page.fill('#f-price', '450');
await page.screenshot({ path: `${OUT}/v2-details.png` });
await page.click('#us-next');
await page.waitForSelector('.us-review', { timeout: 25000 });
const meta = await page.locator('.us-review-meta').textContent();
check('review lists the tags', meta.includes('quiet') && meta.includes('north light'), meta.replace(/\s+/g, ' ').slice(0, 160));
await page.click('#f-ai');
await page.click('#us-next');
await page.waitForTimeout(3000);

const saved = await page.evaluate(() => fetch('/api/listings').then((r) => r.json()));
const mine = (saved.listings || []).find((l) => l.title === 'Tagged study');
check('tags stored as JSON', mine?.tags === '["quiet","blue","north light","figurative","small"]', mine?.tags);
check('ship from composed with the picked city', mine?.ship_from === 'Beacon, NY, United States', mine?.ship_from);

// contact details in a tag are refused
const refused = await page.evaluate(() => fetch('/api/listings', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ action: 'save', fields: { title: 'x', tags: 'oil, call me 555-123-4567' } }),
}).then((r) => r.json().then((d) => ({ status: r.status, d }))));
check('a phone number in a tag is refused', refused.status === 422, JSON.stringify(refused.d).slice(0, 110));

await b.close();
console.log(bad ? `\n${bad} failing` : '\nall v2 checks pass');
process.exit(bad ? 1 : 0);
