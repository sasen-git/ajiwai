// Public introduction only. All API responses and Google are local fixtures;
// no account, invite, email, consent or production data is written.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const base = process.env.SMOKE_BASE || 'http://localhost:8642';
const browser = await chromium.launch();
const output = join(tmpdir(), 'ajiwai-onboarding');
await mkdir(output, { recursive: true });
let passed = 0;
function check(name, value) { assert.ok(value, name); passed++; console.log(`PASS ${name}`); }
async function scene(options = {}) {
  const ctx = await browser.newContext({ viewport: options.viewport || { width: 390, height: 844 },
    reducedMotion: options.motion || 'reduce' });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://accounts.google.com/gsi/client', (route) => route.fulfill({
    contentType: 'text/javascript', body: `window.google={accounts:{id:{initialize(o){this.o=o},
      renderButton(el){const b=document.createElement('button');b.textContent='Continue with Google';
      b.onclick=()=>this.o.callback({credential:'fixture-only'});el.append(b)},disableAutoSelect(){}}}};`,
  }));
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const data = path === '/api/me' ? { user: options.user || null }
      : path === '/api/auth/google' ? { error: 'invite_required', message: 'That invitation has expired. Please enter another code.' }
      : path === '/api/likes' ? { ids: [] } : {};
    if (path === '/api/me') await options.accountGate;
    return route.fulfill({ status: path === '/api/auth/google' ? 400 : 200,
      contentType: 'application/json', body: JSON.stringify(data) });
  });
  if (options.heroFailure) await page.route('**/hero/hero-data.json*', (route) => route.fulfill({ status: 503, body: 'Unavailable' }));
  if (options.storageBlocked) await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('Storage blocked', 'SecurityError'); } });
  });
  return { page, ctx, errors };
}
async function clean(scene) {
  check('no uncaught browser errors', scene.errors.length === 0);
  await scene.ctx.close();
}
try {
  for (const width of [320, 390]) {
    const s = await scene({ viewport: { width, height: 844 } });
    await s.page.addInitScript(() => {
      window.__signinAppearances = 0;
      new MutationObserver(() => {
        const auth = document.getElementById('auth-pop');
        if (auth && !auth.hidden) window.__signinAppearances++;
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
    });
    // Match the actual printed card, without using or consuming its real code.
    await s.page.goto(`${base}/?signin=1&invite=AJW-FIXTURE`);
    await s.page.locator('#invite-introduction[data-step="welcome"]').waitFor();
    check(`${width}: printed signin-plus-invite card opens welcome before signup`,
      !await s.page.locator('#auth-pop').isVisible() && await s.page.evaluate(() => window.__signinAppearances) === 0);
    check(`${width}: printed card removes both transient flags`,
      !new URL(s.page.url()).searchParams.has('signin') && !new URL(s.page.url()).searchParams.has('invite'));
    await s.page.locator('#ii-next').click();
    await s.page.locator('#invite-introduction[data-step="explore"]').waitFor();
    check(`${width}: printed card can start the public tour before signup`, !await s.page.locator('#auth-pop').isVisible());
    await s.page.locator('#ii-skip').click();
    await s.page.locator('#auth-pop.open').waitFor();
    const signInRequest = s.page.waitForRequest((r) => new URL(r.url()).pathname === '/api/auth/google');
    await s.page.locator('#gsi-button').getByRole('button', { name: 'Continue with Google' }).click();
    check(`${width}: choosing signup retains the printed invitation`, (await signInRequest).postDataJSON().inviteCode === 'AJW-FIXTURE');
    await clean(s);
  }
  {
    const s = await scene();
    await s.page.goto(`${base}/?signin=1`);
    await s.page.locator('#auth-pop.open').waitFor();
    check('ordinary direct sign-in still opens sign-in without an invitation tour',
      await s.page.locator('#invite-introduction').count() === 0);
    await clean(s);
  }
  {
    const s = await scene({ heroFailure: true });
    await s.page.goto(`${base}/app?invite=AJW-FIXTURE`);
    await s.page.locator('#ii-title').waitFor();
    check('failed decorative hero does not block the invitation', await s.page.locator('#ii-copy').innerText() === 'You have been invited as an artist.');
    check('hero failure is explained', (await s.page.locator('.hero-note').innerText()).includes('could not load'));
    await s.page.locator('#ii-title').press('Tab');
    check('keyboard reaches the primary tour action', await s.page.locator('#ii-next').evaluate((el) => el === document.activeElement));
    await s.page.locator('#ii-next').press('Escape');
    check('Escape dismisses the non-modal introduction', await s.page.locator('#invite-introduction').count() === 0);
    check('dismissal restores sign-in focus', await s.page.locator('#signin-btn').evaluate((el) => el === document.activeElement));
    await s.page.reload();
    await s.page.locator('#signin-btn').waitFor();
    check('dismissed introduction does not return on refresh', await s.page.locator('#invite-introduction').count() === 0);
    await s.page.locator('#signin-btn').click();
    await s.page.locator('#auth-pop').waitFor();
    check('dismissed introduction retains the invitation for later signup', await s.page.locator('#auth-signin').evaluate((el) => el.classList.contains('invite-ready')));
    await clean(s);
  }
  {
    let release;
    const accountGate = new Promise((resolve) => { release = resolve; });
    const s = await scene({ accountGate });
    // A returning signed-out visitor has a pre-painted sign-in control before
    // /api/me resolves. First-ever visitors intentionally wait for the header.
    await s.page.addInitScript(() => localStorage.setItem('ajw_hdr_v1', JSON.stringify({ mode: 'out' })));
    await s.page.goto(`${base}/?invite=AJW-FIXTURE`, { waitUntil: 'domcontentloaded' });
    await s.page.locator('#signin-btn').click();
    await s.page.locator('#auth-pop').waitFor();
    const meResponse = s.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/me');
    release();
    await meResponse;
    await s.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    check('late account response cannot reopen the intro over sign-in', await s.page.locator('#invite-introduction').count() === 0);
    await clean(s);
  }
  {
    const s = await scene({ user: { id: 'existing-fixture', roles: ['artist'], name: 'Existing Artist', termsAt: 1, prefs: {} } });
    await s.page.goto(`${base}/?signin=1&invite=AJW-FIXTURE`);
    await s.page.locator('#account-name').waitFor();
    check('existing account is not interrupted by another invitation', await s.page.locator('#invite-introduction').count() === 0);
    check('existing account is not sent into signup', !await s.page.locator('#auth-pop').isVisible());
    await clean(s);
  }
  {
    const s = await scene({ storageBlocked: true });
    await s.page.goto(`${base}/?signin=1&invite=AJW-FIXTURE`);
    await s.page.locator('#ii-title').waitFor();
    check('blocked storage still gives the printed card a welcome before sign-in', !await s.page.locator('#auth-pop').isVisible());
    check('blocked storage falls back to same-page signup', await s.page.locator('#ii-next-text').innerText() === 'create my account');
    check('blocked storage still scrubs the invite from the address bar', !s.page.url().includes('invite='));
    await s.page.locator('#ii-next').click();
    await s.page.locator('#gsi-button').getByRole('button', { name: 'Continue with Google' }).click();
    await s.page.locator('#invite-error').filter({ hasText: 'expired' }).waitFor();
    check('expired invitation explains how to recover', await s.page.locator('#invite-input').isVisible());
    await s.page.locator('#invite-input').fill('AJW-RETRY');
    await s.page.locator('#invite-go').click();
    check('invite correction works without storage', !await s.page.locator('#invite-input').isVisible());
    await clean(s);
  }
  {
    const s = await scene({ viewport: { width: 320, height: 400 } });
    await s.page.goto(`${base}/app?invite=AJW-FIXTURE`);
    await s.page.locator('#ii-title').waitFor();
    await s.page.locator('#ii-skip').scrollIntoViewIfNeeded();
    const skip = await s.page.locator('#ii-skip').boundingBox();
    check('short narrow screens keep signup reachable', skip.y >= 0 && skip.y + skip.height <= 400);
    check('short narrow card has no horizontal clipping', await s.page.locator('.ii-card').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await s.page.screenshot({ path: join(output, '320x400-intro-home.png') });
    await clean(s);
  }
  {
    const s = await scene({ motion: 'no-preference' });
    await s.page.goto(`${base}/app?invite=AJW-FIXTURE`);
    await s.page.locator('#stage.on').waitFor();
    await s.page.locator('#ii-title').waitFor();
    await s.page.waitForFunction(() => ['expanded', 'empty', 'matched'].includes(window.__phase));
    const stage = await s.page.locator('#stage').boundingBox(), card = await s.page.locator('.ii-card').boundingBox();
    check('normal-motion phone shows the real room above the welcome', stage.y < card.y && stage.height > 50);
    const photo = await s.page.locator('#photo').boundingBox();
    check('welcome leaves a useful room preview instead of a tiny thumbnail', photo.height >= 150 && photo.y + photo.height <= card.y);
    await s.page.screenshot({ path: join(output, '390-intro-home-motion.png') });
    await clean(s);
  }
  for (const width of [320, 390, 1280]) {
    const s = await scene({ viewport: { width, height: 844 } });
    const page = s.page, requests = [];
    page.on('request', (request) => requests.push(request.url()));
    await page.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await page.goto(`${base}/app?tab=match&invitation=match`);
    await page.locator('#ii-showcase[data-phase="0"]').waitFor();
    await page.locator('.ii-room-base').evaluate((img) => img.decode());
    check(`${width}: measurement uses the homepage room`, (await page.locator('.ii-room-base').getAttribute('src')).includes('room_img5_empty.webp'));
    check(`${width}: the real working room is untouched`, await page.evaluate(() => window.__art.room === null));
    check(`${width}: tour avoids the full room PNG and model`, !requests.some((url) => /brown_example|\.onnx|ort-wasm/.test(url)));
    check(`${width}: cold room preview does not load hidden catalogue data or artwork`, !requests.some((url) => /\/data\/(catalog|profiles)\.json|\/gallery\/photos\.json|\/art\//.test(url)));
    check(`${width}: no horizontal page overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width < 700) {
      const picture = await page.locator('#ii-showcase').boundingBox(), guide = await page.locator('#invite-introduction').boundingBox();
      check(`${width}: guide follows the picture without covering it`, guide.y >= picture.y + picture.height && guide.y - picture.y - picture.height <= 30);
    }
    await page.screenshot({ path: join(output, `${width}-example-measure.png`), fullPage: true });
    await page.locator('#ii-next').click();
    await page.locator('#ii-showcase[data-phase="1"]').waitFor();
    check(`${width}: analysis has the homepage sample colours`, await page.locator('.ii-palette i').evaluateAll((items) => items.length === 5 && items.every((el) => el.style.backgroundColor)));
    check(`${width}: reduced motion does not animate analysis`, await page.locator('.ii-analysis').evaluate((el) => getComputedStyle(el).animationName === 'none'));
    check(`${width}: analysis needs no next click`, !await page.locator('#ii-next').isVisible() && await page.locator('#ii-loading').isVisible());
    const analysingPhoto = await page.locator('.ii-room-photo').boundingBox();
    check(`${width}: automatic analysis brings the room onscreen`, analysingPhoto.y >= -1 && analysingPhoto.y + analysingPhoto.height <= 844);
    await page.reload();
    await page.locator('#ii-showcase[data-phase="1"]').waitFor();
    const started = Date.now();
    await page.locator('#ii-showcase[data-phase="2"]').waitFor();
    check(`${width}: analysis automatically reveals art after about two seconds`, Date.now() - started >= 1700);
    check(`${width}: result uses the same correctly aligned homepage art`, (await page.locator('.ii-hung-art img').getAttribute('src')).includes('overlay_img5_0.webp'));
    check(`${width}: the example is credited and not a fabricated recommendation`,
      (await page.locator('.ii-credit').innerText()).includes('The Modern House') && (await page.locator('#ii-detail').innerText()).includes('not a live recommendation'));
    await page.locator('.ii-compare').click();
    check(`${width}: comparison can hide the painting`, await page.locator('#ii-showcase').evaluate((el) => el.classList.contains('ii-show-empty')));
    await page.locator('.ii-compare').press('Enter');
    check(`${width}: comparison is keyboard operable`, await page.locator('.ii-compare').getAttribute('aria-pressed') === 'false');
    await page.screenshot({ path: join(output, `${width}-example-results.png`), fullPage: true });
    await page.locator('#ii-back').click();
    await page.locator('#ii-showcase[data-phase="0"]').waitFor();
    check(`${width}: Back skips the automatic intermediate state`, (await page.locator('#ii-title').innerText()) === 'Make room for art');
    await page.goBack();
    await page.locator('#ii-showcase[data-phase="2"]').waitFor();
    check(`${width}: browser Back restores the result without replaying analysis`, await page.locator('.ii-result-set').isVisible());
    const tourDocument = await page.evaluate(() => performance.timeOrigin);
    await page.locator('#ii-next').click();
    await page.locator('#av-feat-0 img[data-frame]').waitFor();
    await page.locator('#av-feat-0 img').evaluate((img) => img.decode());
    await page.waitForFunction(() => document.querySelector('#av-feat-0 img').style.borderImageSource.includes('url('));
    check(`${width}: room to storefront retains the same document`, await page.evaluate(() => performance.timeOrigin) === tourDocument);
    check(`${width}: the real visitor gallery replaces the screenshot`, await page.locator('.ii-gallery-picture').count() === 0 && await page.locator('#av-grid-selling .gallery-item').count() > 0);
    check(`${width}: first painting wears a gold display frame`, await page.locator('#av-feat-0 img').getAttribute('data-frame') === 'u_15');
    check(`${width}: gallery uses the actual dressed visitor shell`, await page.evaluate(() => document.body.classList.contains('room-full')));
    check(`${width}: gallery uses live demo data, not the capture`, requests.some((url) => url.includes('/data/vangogh.json')) && !requests.some((url) => /storefront-(phone|wide)\.jpg/.test(url)));
    if (width < 700) {
      const first = await page.locator('#av-feat-0').boundingBox(), guide = await page.locator('#invite-introduction').boundingBox();
      check(`${width}: guide never overlaps the framed painting`, guide.y >= first.y + first.height);
    }
    await page.screenshot({ path: join(output, `${width}-example-storefront.png`), fullPage: true });
    const firstNode = await page.locator('#av-feat-0').evaluateHandle((el) => el);
    await page.locator('#ii-next').click();
    await page.locator('#invite-introduction[data-step="ready"]').waitFor();
    check(`${width}: ready retains the gallery without repainting`, await firstNode.evaluate((el) => el === document.getElementById('av-feat-0')));
    await page.locator('#ii-close').click();
    check(`${width}: dismiss leaves a usable full gallery and retains invite`, await page.locator('#av-feat-0').isVisible()
      && await page.evaluate(() => sessionStorage.getItem('ajw_invite')) === 'AJW-FIXTURE');
    await clean(s);
  }
  {
    const s = await scene({ motion: 'no-preference' });
    const p = s.page, requests = [];
    p.on('request', (request) => requests.push(new URL(request.url()).pathname));
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=gallery&invitation=explore`);
    await p.locator('#ii-title').waitFor();
    await p.waitForFunction(() => window.__art?.catalog.length > 0 && document.querySelectorAll('#gallery-grid .gallery-item').length > 6);
    const origin = await p.evaluate(() => performance.timeOrigin);
    check('Explore defers off-screen invitation art without changing the full catalogue',
      await p.locator('#gallery-grid img[data-tour-src]').count() > 0);
    const nextImage = p.locator('#gallery-grid img[data-tour-src]').last();
    const nextSource = await nextImage.getAttribute('data-tour-src');
    await nextImage.scrollIntoViewIfNeeded();
    await p.waitForFunction((src) => !!document.querySelector(`#gallery-grid img[src="${src}"]`)?.naturalWidth, nextSource);
    check('deferred artwork loads when scrolled into view', true);
    await p.locator('#ii-next').click();
    await p.locator('#ii-showcase[data-phase="0"]').waitFor();
    check('Explore to room does not reload the application', await p.evaluate(() => performance.timeOrigin) === origin);
    await p.locator('#ii-next').click();
    await p.locator('#ii-showcase[data-phase="2"]').waitFor();
    await p.locator('#ii-next').click();
    await p.locator('#av-feat-0').waitFor();
    check('all feature stops use one app document', await p.evaluate(() => performance.timeOrigin) === origin);
    await p.goBack();
    await p.locator('#ii-showcase[data-phase="2"]').waitFor();
    check('browser Back restores the room from the gallery without duplicated scenes', await p.locator('#ii-showcase').count() === 1);
    for (let i = 0; i < 2; i++) await p.locator('#ii-back').click();
    await p.locator('#invite-introduction[data-step="explore"]').waitFor();
    check('Back to Explore restores real filters and removes preview-only layout',
      await p.locator('#discovery-community').isVisible() && await p.locator('#ii-showcase').count() === 0
      && !await p.locator('body').evaluate((el) => el.classList.contains('invitation-showcase')));
    check('rapid Next and Back do not accumulate guide animations', await p.locator('.ii-card').evaluate((el) => el.getAnimations().length <= 1));
    check('feature tour requests the app module only once', requests.filter((path) => path === '/js/app.js').length === 1);
    await p.locator('#ii-skip').click();
    await p.locator('#auth-pop').waitFor();
    check('signup after in-place navigation keeps the invitation', await p.locator('#auth-signin').evaluate((el) => el.classList.contains('invite-ready')));
    await p.goBack();
    await p.locator('#demo-photo').waitFor();
    check('Back after leaving the tour opens the actual requested view, not stale preview content',
      await p.locator('#match-view').isVisible() && await p.locator('#ii-showcase').count() === 0
      && await p.locator('#invite-introduction').count() === 0 && !p.url().includes('invitation='));
    await clean(s);
  }
  {
    const s = await scene({ viewport: { width: 320, height: 400 }, motion: 'no-preference' });
    await s.page.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await s.page.route('**/hero/assets/**', (route) => route.abort());
    await s.page.goto(`${base}/app?tab=match&invitation=match-analysis`);
    await s.page.locator('.ii-image-error').waitFor();
    check('image failure explains recovery and leaves signup usable', await s.page.locator('#ii-skip').isEnabled());
    check('normal motion illustrates analysis without an infinite fake job', await s.page.locator('.ii-palette i').first().evaluate((el) => getComputedStyle(el).animationIterationCount === '1'));
    await s.page.locator('#ii-showcase[data-phase="2"]').waitFor();
    await s.page.locator('#ii-skip').scrollIntoViewIfNeeded();
    const skip = await s.page.locator('#ii-skip').boundingBox();
    check('short phone keeps skip reachable through natural scroll', skip.y >= 0 && skip.y + skip.height <= 400);
    await s.page.locator('#ii-skip').click();
    await s.page.locator('#auth-pop').waitFor();
    check('skip restores the untouched upload workspace and opens signup', await s.page.locator('#ii-showcase').count() === 0 && await s.page.locator('#dropzone').isVisible());
    await clean(s);
  }
  {
    const s = await scene();
    await s.page.goto(`${base}/app?tab=match&invitation=match-results`);
    await s.page.locator('#demo-photo').waitFor();
    check('a step URL without an invitation does not replace the real room', await s.page.locator('#ii-showcase').count() === 0);
    await clean(s);
  }
  {
    const s = await scene();
    await s.page.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await s.page.route('**/demo-art/**', (route) => route.abort());
    await s.page.goto(`${base}/app?tab=artist&artist=demo-vangogh&invitation=storefront`);
    await s.page.locator('#av-feat-0').waitFor();
    check('gallery image failure leaves signup and full gallery content usable', await s.page.locator('#ii-skip').isEnabled() && await s.page.locator('#artist-view #pf-id').isVisible());
    await s.page.locator('#ii-close').click();
    check('dismissing gallery guidance preserves the live page', await s.page.evaluate(() => !document.body.classList.contains('invitation-gallery')) && await s.page.locator('.av-demo').isVisible());
    await s.page.getByRole('button', { name: 'Explore', exact: true }).click();
    check('ordinary navigation after the gallery is not held in the tour', await s.page.locator('#gallery-view').isVisible() && await s.page.locator('#invite-introduction').count() === 0);
    await clean(s);
  }
  for (const action of ['back', 'skip', 'close']) {
    const s = await scene();
    const page = s.page;
    await page.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await page.goto(`${base}/app?tab=match&invitation=match-analysis`);
    await page.locator('.ii-room-base').evaluate((img) => img.decode());
    await page.locator(`#ii-${action}`).click();
    if (action === 'back') await page.locator('#ii-showcase[data-phase="0"]').waitFor();
    if (action === 'skip') await page.locator('#auth-pop.open').waitFor();
    await page.waitForTimeout(2300);
    check(`${action} cancels the automatic analysis transition`, action === 'back'
      ? await page.locator('#ii-showcase').getAttribute('data-phase') === '0'
      : await page.locator('#invite-introduction').count() === 0 && !page.url().includes('invitation='));
    await clean(s);
  }
  {
    const s = await scene();
    const page = s.page;
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/demo-studio', async (route) => { await pending; await route.fulfill({ json: {} }); });
    await page.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await page.goto(`${base}/app?tab=artist&artist=demo-vangogh&invitation=storefront`);
    await page.locator('#ii-back').click();
    await page.locator('#ii-showcase[data-phase="2"]').waitFor();
    release();
    await page.waitForTimeout(500);
    check('late gallery data cannot reopen the gallery after Back', await page.locator('#match-view').isVisible()
      && !await page.locator('body').evaluate((el) => el.classList.contains('room-full')));
    await clean(s);
  }
  console.log(`${passed} public invitation browser checks passed`);
} finally { await browser.close(); }
