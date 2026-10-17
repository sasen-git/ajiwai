// Layout-only auth regression. All API/Google responses are fixtures: no email
// is sent, invite redeemed or account created, even if SMOKE_BASE is remote.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const base = process.env.SMOKE_BASE || 'http://localhost:8642';
const output = join(tmpdir(), 'ajiwai-auth-layout');
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
let passed = 0;
const failures = [];
function check(name, ok) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failures.push(name); console.error(`FAIL ${name}`); }
}
const longEmail = 'artist.with.a.very.long.studio.address.for.correspondence@independent-artists.example.com';
try {
  for (const surface of ['home', 'app']) {
    for (const [width, height, textScale] of [[390, 844, 1], [320, 568, 1], [390, 400, 2], [1280, 800, 2]]) {
      const label = `${surface} ${width}×${height} text ${textScale}×`;
      const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
      const page = await ctx.newPage(), errors = [];
      page.setDefaultTimeout(15000);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('https://accounts.google.com/gsi/client', (route) => route.fulfill({
        contentType: 'text/javascript', body: `window.google={accounts:{id:{initialize(){},
          renderButton(el){const b=document.createElement('button');b.textContent='Continue with Google';el.append(b)},disableAutoSelect(){}}}};`,
      }));
      await page.route('**/api/**', (route) => {
        const path = new URL(route.request().url()).pathname;
        const verify = path === '/api/auth/email' && route.request().postDataJSON()?.step === 'verify';
        const data = path === '/api/me' ? { user: null } : path === '/api/likes' ? { ids: [] }
          : verify ? { message: 'That code has expired. Please request a new code and try again.' } : {};
        return route.fulfill({ status: verify ? 400 : 200, contentType: 'application/json', body: JSON.stringify(data) });
      });
      await page.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
      await page.goto(`${base}${surface === 'home' ? '/?signin=1' : '/app?tab=gallery'}`, { waitUntil: 'domcontentloaded' });
      if (surface === 'app') await page.locator('#signin-btn').click();
      await page.locator('#email-options > summary').click();
      await page.locator('#email-input').waitFor();
      await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, textScale);
      await page.locator('#email-input').fill(width === 390 && textScale === 1 ? 'artist@example.com' : longEmail);
      await page.locator('#email-go').click();
      await page.locator('#email-code').waitFor();
      const geometry = await page.evaluate(() => {
        const rect = (id) => document.getElementById(id).getBoundingClientRect();
        const note = document.getElementById('email-sent-note'), code = rect('email-code');
        const card = document.querySelector('.auth-card'), r = card.getBoundingClientRect();
        return { gap: code.top - note.getBoundingClientRect().bottom,
          fits: note.scrollWidth <= note.clientWidth + 1 && card.scrollWidth <= card.clientWidth + 1,
          bounded: r.top >= -1 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1,
          focus: document.activeElement.id };
      });
      check(`${label}: verification message has breathing room above focused input`, geometry.gap >= 8);
      check(`${label}: complete email and controls wrap inside card`, geometry.fits);
      check(`${label}: card stays within viewport`, geometry.bounded);
      check(`${label}: code field keeps focus`, geometry.focus === 'email-code');
      await page.locator('#email-code').fill('123456');
      await page.locator('#email-verify').click();
      await page.locator('#email-error').filter({ hasText: 'expired' }).waitFor();
      check(`${label}: failed verification preserves code and shows recovery`, await page.locator('#email-code').inputValue() === '123456');
      await page.locator('#email-restart').scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, `${surface}-${width}-${height}-${textScale}.png`) });
      await page.locator('#email-restart').click();
      check(`${label}: change-email action remains reachable`, await page.locator('#email-input').isVisible());
      await page.locator('#email-input').press('Escape');
      await page.locator('#auth-pop').waitFor({ state: 'hidden' });
      check(`${label}: Escape releases dialog`, !await page.locator('#auth-pop').isVisible());
      check(`${label}: no browser errors`, !errors.length);
      await ctx.close();
    }
  }
  // Ordinary sign-in must offer the demo without making a newcomer scroll.
  for (const surface of ['home', 'app']) {
    for (const [width, height] of [[390, 844], [320, 568], [1280, 800]]) {
      const label = `compact ${surface} ${width}×${height}`;
      const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
      const page = await ctx.newPage();
      await page.route('https://accounts.google.com/gsi/client', (route) => route.fulfill({
        contentType: 'text/javascript', body: `window.google={accounts:{id:{initialize(o){window.googleCallback=o.callback},
          renderButton(el){const b=document.createElement('button');b.textContent='Continue with Google';b.onclick=()=>window.googleCallback({credential:'fixture'});el.append(b)},disableAutoSelect(){}}}};`,
      }));
      let finishSend;
      const sendGate = new Promise((resolve) => { finishSend = resolve; });
      await page.route('**/api/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/auth/email') await sendGate;
        const rejected = path === '/api/auth/google';
        const data = rejected ? { error: 'invite_required', message: 'Please check your invitation code.' }
          : path === '/api/me' ? { user: null } : path === '/api/likes' ? { ids: [] } : {};
        await route.fulfill({ status: rejected ? 400 : 200, contentType: 'application/json', body: JSON.stringify(data) });
      });
      await page.goto(`${base}${surface === 'home' ? '/?signin=1' : '/app?tab=gallery'}`, { waitUntil: 'domcontentloaded' });
      if (surface === 'app') await page.locator('#signin-btn').click();
      await page.locator('#demo-view-btn').waitFor();
      check(`${label}: optional fields start collapsed`, !await page.locator('#invite-input').isVisible() && !await page.locator('#email-input').isVisible());
      check(`${label}: demo fits without card scrolling`, await page.locator('#demo-view-btn').evaluate((el) => {
        const r = el.getBoundingClientRect(), card = el.closest('.auth-card'), c = card.getBoundingClientRect();
        return card.scrollTop === 0 && r.bottom <= c.bottom && r.bottom <= innerHeight && r.top >= c.top;
      }));
      await page.screenshot({ path: join(output, `compact-${surface}-${width}.png`) });
      const invite = page.locator('#invite-options > summary');
      await invite.focus();
      await invite.press('Enter');
      await page.locator('#invite-input').fill('AJW-FIXTURE');
      await invite.click();
      await invite.click();
      check(`${label}: keyboard disclosure preserves invitation`, await page.locator('#invite-input').inputValue() === 'AJW-FIXTURE');
      await page.locator('#invite-go').click();
      check(`${label}: applied invitation stays ready and focus stays visible`, await page.locator('#invite-ok').isVisible() && await page.locator('#invite-change').evaluate((el) => el === document.activeElement));
      await page.locator('#gsi-button button').click();
      await page.locator('#invite-error').filter({ hasText: 'check your invitation' }).waitFor();
      check(`${label}: rejected invitation reopens and focuses its field`, await page.locator('#invite-input').isVisible() && await page.locator('#invite-input').evaluate((el) => el === document.activeElement));
      await invite.click();
      const email = page.locator('#email-options > summary');
      await email.click();
      await page.locator('#email-input').fill('artist@example.com');
      await page.locator('#email-go').click();
      await email.click();
      finishSend();
      await page.locator('#email-code').waitFor();
      check(`${label}: response reopens collapsed email path`, await page.locator('#email-code').evaluate((el) => el === document.activeElement));
      await email.click();
      await page.locator('#demo-view-btn').click();
      await page.waitForURL(/artist=demo-vangogh/);
      check(`${label}: demo still opens the visitor gallery`, page.url().includes('artist=demo-vangogh'));
      await ctx.close();
    }
  }
  // The hero's room and analysis must move with the document when iOS focus or
  // a visitor scrolls the page. Use the real animation, not a positioned fixture.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.route('**/api/**', (route) => route.fulfill({ contentType: 'application/json', body: '{"user":null}' }));
  await page.route('https://accounts.google.com/**', (route) => route.abort());
  await page.goto(base);
  await page.locator('#stage.on .anno.in').first().waitFor();
  // Approximate the smaller available height while a phone keyboard is open.
  await page.setViewportSize({ width: 390, height: 400 });
  // Give old and fixed implementations the same scroll range. Safari can
  // scroll for keyboard focus independently of Chromium's layout viewport.
  await page.evaluate(() => { document.body.style.minHeight = '1200px'; });
  await page.waitForTimeout(100);
  const before = await page.locator('#stage-inner').boundingBox();
  await page.evaluate(() => scrollTo(0, 90));
  const after = await page.locator('#stage-inner').boundingBox();
  const scroll = await page.evaluate(() => scrollY);
  check('hero: document really scrolled for the regression', scroll > 20);
  check('hero: room analysis scrolls with the heading, not over it', Math.abs(before.y - after.y - scroll) < 2);
  await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
  await page.waitForTimeout(100); // Let ResizeObserver deliver text reflow.
  const hero = await page.locator('.hero-head').boundingBox();
  const stage = await page.locator('#stage-inner').boundingBox();
  check('hero: enlarged text remains above the room analysis', stage.y >= hero.y + hero.height + 16);
  check('hero: enlarged heading wraps within the viewport', await page.locator('.hero-head h1').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.screenshot({ path: join(output, 'home-enlarged-scrolled.png') });
  await ctx.close();
} finally { await browser.close(); }
console.log(`${passed} passed, ${failures.length} failed. Screenshots: ${output}`);
assert.deepEqual(failures, [], 'Auth layout regressions');
