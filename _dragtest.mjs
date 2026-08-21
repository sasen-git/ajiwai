import { chromium, devices } from 'playwright';

const B = 'http://127.0.0.1:8789';
const OUT = '/tmp/claude-1000/-home-sasenefrem-Art-Deco/9b070327-955b-4dca-8240-1594be9f46b2/scratchpad';
let bad = 0;
const check = (l, c, e = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${e ? `  ${e}` : ''}`); if (!c) bad++; };

const b = await chromium.launch({ args: ['--no-sandbox'] });

async function signIn(page) {
  await page.goto(`${B}/app.html`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => fetch('/api/auth/google', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ devEmail: 'rembrandt@seed.ajiw.ai' }),
  }).then((r) => r.json()));
}

// Six photos, three seconds apart, so the time-gap grouping lands them all in
// one piece and the only way to split them up is by hand.
const FILES = ['art/10154.jpg', 'art/10159.jpg', 'art/10381.jpg', 'art/10480.jpg', 'art/10946.jpg'];

async function openBulk(page) {
  await page.goto(`${B}/app.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  await page.click('#studio-btn');
  await page.waitForSelector('#bulk-listing:visible', { timeout: 20000 });
  await page.click('#bulk-listing');
  await page.waitForSelector('#bu-files', { state: 'attached', timeout: 10000 });
  await page.setInputFiles('#bu-files', FILES);
  await page.waitForTimeout(2500);
  await page.click('#bu-next');
  await page.waitForSelector('.bu-shot', { timeout: 15000 });
}

const layout = (page) => page.evaluate(() => [...document.querySelectorAll('.bu-piece')]
  .map((p) => [...p.querySelectorAll('.bu-shot img')].map((i) => i.src.split('/').pop().slice(0, 12))));

// ---- desktop: mouse drag ----
{
  const page = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  page.on('pageerror', (e) => console.log('PAGE ERROR:', e.message));
  await signIn(page);
  await openBulk(page);

  const before = await layout(page);
  check('photos are grouped to start with', before.flat().length === FILES.length,
    JSON.stringify(before));
  check('every photo has a drag handle', (await page.locator('.bu-grip').count()) === FILES.length);
  check('a new-piece drop zone exists', await page.locator('.bu-newpiece').isVisible());
  await page.screenshot({ path: `${OUT}/drag-before.png` });

  // drag the LAST photo of the first piece onto the new-piece zone
  const grips = page.locator('.bu-shot .bu-grip');
  const lastGrip = grips.nth(await grips.count() - 1);
  const g = await lastGrip.boundingBox();
  const zone = await page.locator('.bu-newpiece').boundingBox();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + 40, g.y + 40, { steps: 5 });
  check('a ghost follows the pointer', (await page.locator('.bu-ghost').count()) === 1);
  await page.mouse.move(zone.x + zone.width / 2, zone.y + zone.height / 2, { steps: 8 });
  check('the drop zone lights up', await page.locator('.bu-newpiece.drop-into').count() === 1);
  await page.screenshot({ path: `${OUT}/drag-during.png` });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const after = await layout(page);
  check('the photo became a piece of its own', after.length === before.length + 1,
    `${before.length} pieces -> ${after.length}`);
  check('nothing was lost', after.flat().length === FILES.length, JSON.stringify(after));
  check('the ghost is gone', (await page.locator('.bu-ghost').count()) === 0);

  // drag the first photo of piece 1 to the end of piece 1: it stops being the front
  const p1 = await layout(page);
  const firstShot = p1[0][0];
  if (p1[0].length > 1) {
    const gr = page.locator('.bu-piece').first().locator('.bu-grip').first();
    const gb = await gr.boundingBox();
    const target = await page.locator('.bu-piece').first().locator('.bu-shot').last().boundingBox();
    await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width - 4, target.y + target.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    const p2 = await layout(page);
    check('reordering inside a piece changes the front shot', p2[0][0] !== firstShot,
      `${firstShot} -> ${p2[0][0]}`);
    check('still nothing lost', p2.flat().length === FILES.length);
  }
  await page.screenshot({ path: `${OUT}/drag-after.png` });
  await page.close();
}

// ---- phone: touch drag, and the page must still scroll ----
{
  const page = await (await b.newContext({ ...devices['iPhone 13'], hasTouch: true })).newPage();
  page.on('pageerror', (e) => console.log('PAGE ERROR (m):', e.message));
  await signIn(page);
  await openBulk(page);
  const before = await layout(page);
  const grip = page.locator('.bu-shot .bu-grip').first();
  const gb = await grip.boundingBox();
  const zone = await page.locator('.bu-newpiece').boundingBox();
  // Playwright's touchscreen has no drag, so drive the pointer events directly
  await page.evaluate(async ([from, to]) => {
    const el = document.querySelector('.bu-shot .bu-grip');
    const ev = (type, x, y) => el.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', clientX: x, clientY: y,
    }));
    ev('pointerdown', from.x, from.y);
    await new Promise((r) => setTimeout(r, 30));
    ev('pointermove', from.x + 20, from.y + 20);
    await new Promise((r) => setTimeout(r, 30));
    ev('pointermove', to.x, to.y);
    await new Promise((r) => setTimeout(r, 30));
    ev('pointerup', to.x, to.y);
  }, [{ x: gb.x + gb.width / 2, y: gb.y + gb.height / 2 },
    { x: zone.x + zone.width / 2, y: zone.y + zone.height / 2 }]);
  await page.waitForTimeout(500);
  const after = await layout(page);
  check('touch drag moves a photo', after.length === before.length + 1,
    `${before.length} -> ${after.length}`);
  const grabsScroll = await page.locator('.bu-shot img').first()
    .evaluate((el) => getComputedStyle(el).touchAction);
  check('only the handle claims the touch', grabsScroll !== 'none', `img touch-action: ${grabsScroll}`);
  const handleAction = await grip.evaluate((el) => getComputedStyle(el).touchAction);
  check('the handle claims it', handleAction === 'none', `grip touch-action: ${handleAction}`);
  await page.screenshot({ path: `${OUT}/drag-mobile.png` });
  await page.close();
}

await b.close();
console.log(bad ? `\n${bad} failing` : '\nall drag checks pass');
process.exit(bad ? 1 : 0);
