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
  if (options.tasteFailure) await page.route('**/assets/invitation/taste/**', route => route.abort());
  if (options.storageBlocked) await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('Storage blocked', 'SecurityError'); } });
  });
  return { page, ctx, errors };
}
async function clean(scene) {
  check('no uncaught browser errors', scene.errors.length === 0);
  await scene.ctx.close();
}
async function roomLayout(page) {
  return page.evaluate(() => ({ scrollY, rects: ['.ii-room-photo', '.ii-card', '#ii-next', '.ii-criteria'].map(selector => {
    const r = document.querySelector(selector).getBoundingClientRect();
    return [r.x, r.y, r.width, r.height];
  }) }));
}
async function chooseTaste(page, choice = 0) {
  await page.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
  await page.locator('.ii-taste-choice').nth(choice).click();
}
async function finishTaste(page) {
  await chooseTaste(page);
  await page.locator('#invite-introduction[data-step="taste-room"]').waitFor();
  await chooseTaste(page, 1);
  await page.locator('#ii-taste-showcase[data-state="complete"]').waitFor();
}
async function demoGalleryFrames(page) {
  const frames = new Map();
  const collect = async () => {
    const entries = await page.locator('#artist-view').evaluate(el => [
      ...[...el.querySelectorAll('.av-entrance img')].map(img => [img.alt, img.dataset.frame]),
      ...[...el.querySelectorAll('.gallery-item')].map(fig => [fig.querySelector('img')?.alt, fig.dataset.frame]),
    ]);
    for (const [title, frame] of entries) frames.set(title, frame);
  };
  await collect();
  // The eyeline hang paginates. Count the works on every page, not only those
  // currently mounted, then restore the arrival view for the guide checks.
  const next = page.locator('.av-pager[data-for="av-grid-selling"] .av-next');
  while (await next.count() && await next.isEnabled()) {
    await next.evaluate(button => button.click());
    await collect();
  }
  const previous = page.locator('.av-pager[data-for="av-grid-selling"] .av-prev');
  while (await previous.count() && await previous.isEnabled()) await previous.evaluate(button => button.click());
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  return [...frames.values()];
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
    check(`${width}: Quick tour replaces the welcome sparkles`, await s.page.locator('#ii-next-text').innerText() === 'Quick tour'
      && await s.page.locator('#ii-next.nudge-wrap, #ii-next .sparkle:not([hidden])').count() === 0);
    check(`${width}: Explore-only filter action stays hidden on welcome`, !await s.page.locator('#ii-filters').isVisible());
    check(`${width}: the alternative explicitly skips to making a gallery`, await s.page.locator('#ii-skip').innerText() === 'skip to making my gallery');
    check(`${width}: welcome no longer says at your own pace`, !(await s.page.locator('#invite-introduction').innerText()).includes('At your own pace'));
    check(`${width}: welcome omits the extra invitation label`, !await s.page.locator('#ii-label').isVisible()
      && !(await s.page.locator('#invite-introduction').innerText()).includes('An invitation for you'));
    check(`${width}: tour removes the redundant account row without losing signup`, !await s.page.locator('#account').isVisible()
      && await s.page.locator('#ii-skip').isVisible());
    check(`${width}: welcome action is cobalt with white text and static in reduced motion`, await s.page.locator('#ii-next').evaluate(button =>
      getComputedStyle(button).backgroundColor === 'rgb(0, 0, 246)' && getComputedStyle(button).color === 'rgb(255, 255, 255)'
      && getComputedStyle(button, '::before').animationName === 'none'));
    await s.page.evaluate(() => document.fonts.ready);
    check(`${width}: larger welcome starts near the top without overlapping close`, await s.page.locator('#ii-title').evaluate(title => {
      const card = title.closest('.ii-card').getBoundingClientRect(), h = title.getBoundingClientRect();
      const close = document.getElementById('ii-close').getBoundingClientRect();
      const text = document.createRange(); text.selectNodeContents(title);
      return parseFloat(getComputedStyle(title).fontSize) >= 30 && h.top - card.top <= 26
        && [...text.getClientRects()].every(r => r.right <= close.left || r.top >= close.bottom || r.bottom <= close.top);
    }));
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
  for (const width of [320, 390, 1280]) {
    const s = await scene({ viewport: { width, height: 844 }, motion: 'no-preference' });
    const requests = [];
    s.page.on('request', (r) => requests.push(r.url()));
    await s.page.goto(`${base}/app?invite=AJW-FIXTURE`);
    await s.page.locator('#ii-title').waitFor();
    await s.page.waitForFunction(() => window.__phase === 'carousel');
    await s.page.evaluate(() => document.fonts.ready);
    await s.page.waitForFunction(() => getComputedStyle(document.querySelector('.tile img')).opacity === '1');
    await s.page.locator('.ii-card').evaluate(card => Promise.all(card.getAnimations().map(animation => animation.finished)));
    check(`${width}: Quick tour pulses only its glow, never its hit target`, await s.page.locator('#ii-next').evaluate(async button => {
      if (getComputedStyle(button, '::before').animationName !== 'ii-tour-pulse') return false;
      const start = button.getBoundingClientRect(), opacity = [];
      // Observe CSS motion, without taking ownership through Animation.play(),
      // which would change the behavior of the later reduced-motion check.
      for (let i = 0; i < 4; i++) {
        opacity.push(+getComputedStyle(button, '::before').opacity);
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      const end = button.getBoundingClientRect();
      return Math.max(...opacity) - Math.min(...opacity) > .05
        && start.x === end.x && start.y === end.y && start.width === end.width && start.height === end.height
        && start.height >= 44 && getComputedStyle(button).opacity === '1';
    }));
    const belt = await s.page.locator('#car-viewport').boundingBox(), card = await s.page.locator('.ii-card').boundingBox();
    const tagline = await s.page.locator('.free-line').boundingBox(), tile = await s.page.locator('.tile').first().boundingBox();
    check(`${width}: caption and visible carousel pause control are gone`, !await s.page.locator('.hero-note').isVisible()
      && await s.page.locator('#invitation-rooms-pause').evaluate(button =>
        getComputedStyle(button).clipPath === 'inset(50%)' && button.getBoundingClientRect().width === 1));
    if (width >= 390) check(`${width}: welcome restores its earlier floating geometry`,
      await s.page.locator('#invite-introduction').evaluate(el => getComputedStyle(el).position === 'fixed')
      && Math.abs(card.width - (width < 700 ? width - 24 : 390)) < 1);
    check(`${width}: finished rooms fill the strip between tagline and welcome`, belt.height >= 160
      && belt.y >= tagline.y + tagline.height && belt.y + belt.height <= card.y && card.y - belt.y - belt.height < 90
      && Math.abs(tile.height - belt.height) < 1);
    check(`${width}: invitation carousel has no horizontal page overflow`, await s.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const offset = () => s.page.locator('#car-track').evaluate(el => getComputedStyle(el).transform);
    const initial = await offset();
    await s.page.waitForTimeout(300);
    check(`${width}: rooms glide automatically`, await offset() !== initial);
    // A skip-link-style motion control is available only to keyboard/AT users.
    await s.page.locator('#ii-next').press('Shift+Tab');
    await s.page.locator('#ii-close').press('Shift+Tab');
    check(`${width}: keyboard focus reveals an accessible motion escape hatch`, await s.page.locator('#invitation-rooms-pause').evaluate(button =>
      document.activeElement === button && getComputedStyle(button).clipPath === 'none' && button.getBoundingClientRect().width >= 44));
    await s.page.getByRole('button', { name: 'Pause room carousel' }).press('Space');
    const paused = await offset();
    await s.page.waitForTimeout(300);
    check(`${width}: pause actually stops the belt`, await offset() === paused);
    await s.page.getByRole('button', { name: 'Play room carousel' }).press('Enter');
    await s.page.waitForTimeout(250);
    check(`${width}: keyboard can resume the belt`, await offset() !== paused);
    await s.page.locator('.tile').first().dispatchEvent('pointerover');
    check(`${width}: hovering never expands a room or loads the analysis`, !await s.page.locator('#stage').isVisible()
      && !requests.some(url => /hero\/assets\/(room_|overlay_|art_|decoy_)/.test(url)));
    check(`${width}: carousel uses only existing finished-room images with credits`, await s.page.locator('.tile img').evaluateAll(imgs =>
      imgs.length > 2 && imgs.every(img => img.naturalWidth > 0 && img.src.includes('/tile_') && img.alt.length > 30)));
    await s.page.screenshot({ path: join(output, `${width}-intro-home-carousel.png`), fullPage: true });
    await s.page.emulateMedia({ reducedMotion: 'reduce' });
    await s.page.locator('#invitation-rooms-pause').waitFor({ state: 'hidden' });
    const still = await offset();
    await s.page.waitForTimeout(250);
    check(`${width}: changing reduced-motion preference stops movement without refresh`, await offset() === still
      && !await s.page.locator('#invitation-rooms-pause').isVisible());
    check(`${width}: reduced motion also removes the button pulse without refresh`, await s.page.locator('#ii-next').evaluate(button =>
      getComputedStyle(button, '::before').animationName === 'none' && +getComputedStyle(button, '::before').opacity === 0));
    await s.page.emulateMedia({ reducedMotion: 'no-preference' });
    await s.page.locator('#ii-skip').click();
    await s.page.locator('#auth-pop.open').waitFor();
    const authOffset = await offset();
    await s.page.waitForTimeout(300);
    check(`${width}: signup keeps the same quiet homepage rather than starting analysis`, await offset() === authOffset
      && !await s.page.locator('#stage').isVisible() && await s.page.locator('#invite-introduction').count() === 0);
    await clean(s);
  }
  // Community participation promotes Next without storing the selected identity,
  // moving the action, auto-advancing, or depending on successful search results.
  for (const width of [320, 390, 1280]) {
    const s = await scene({ viewport: { width, height: 844 }, motion: 'no-preference' }), p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.route('**/api/artworks*', route => route.fulfill({ status: width === 390 ? 503 : 200,
      contentType: 'application/json', body: JSON.stringify(width === 390 ? { error: 'unavailable' } : { artworks: [], hasMore: false }) }));
    await p.goto(`${base}/app?tab=gallery&invitation=explore`);
    await p.locator('#ef-community input[value="new-york"]').waitFor({ state: 'attached' });
    await p.locator('#ii-filters').click();
    const before = await p.locator('#ii-next').boundingBox();
    check(`${width}: Next is usable but quiet before a community choice`, await p.locator('#ii-next').isEnabled()
      && !await p.locator('#ii-next').evaluate(el => el.classList.contains('ii-primary-action')));
    // The guide opened the real filter on Community; a keyboard toggle sends the
    // change through both the discovery and invitation controllers.
    await p.locator('#ef-community input[value="new-york"]').focus();
    await p.keyboard.press('Space');
    check(`${width}: a community choice fades Next into the shared primary action`, await p.locator('#ii-next').evaluate(button => {
      const animation = button.getAnimations().find(a => a instanceof Animation
        && !(a instanceof CSSAnimation) && !(a instanceof CSSTransition) && a.effect?.target === button);
      return button.classList.contains('ii-primary-action') && animation?.effect.getTiming().duration === 500
        && getComputedStyle(button, '::before').animationName === 'ii-tour-pulse';
    }));
    await p.locator('#ii-next').evaluate(button => Promise.all(button.getAnimations().filter(a => !('animationName' in a) && a.effect?.target === button).map(a => a.finished)));
    const after = await p.locator('#ii-next').boundingBox();
    check(`${width}: promotion leaves focus, page and hit target unchanged`, Math.abs(before.x - after.x) < 1
      && Math.abs(before.y - after.y) < 1 && before.width === after.width && before.height === after.height
      && p.url().endsWith('invitation=explore') && await p.locator('#ef-community input[value="new-york"]').evaluate(el => document.activeElement === el));
    check(`${width}: choice is not persisted to browser storage`, await p.evaluate(() =>
      ![...Object.values(sessionStorage), ...Object.values(localStorage)].some(value => value.includes('new-york'))));
    await p.screenshot({ path: join(output, `${width}-community-next.png`) });
    await p.locator('#ii-next').press('Enter');
    await p.locator('#invite-introduction[data-step="match"]').waitFor();
    await p.locator('#ii-back').click();
    await p.locator('#invite-introduction[data-step="explore"]').waitFor();
    check(`${width}: Back retains participation and leaves the actual filter intact`, await p.locator('#ii-next').evaluate(el => el.classList.contains('ii-primary-action'))
      && !await p.locator('#ef-community input[value="new-york"]').isChecked());
    await p.emulateMedia({ reducedMotion: 'reduce' });
    check(`${width}: reduced motion stops the promoted glow`, await p.locator('#ii-next').evaluate(el =>
      getComputedStyle(el, '::before').animationName === 'none'));
    await p.locator('#ii-close').click();
    await p.locator('#ef-community input[value="black"]').evaluate(el => el.click());
    check(`${width}: dismissal removes the promotion listener safely`, await p.locator('#invite-introduction').count() === 0);
    await clean(s);
  }
  {
    const s = await scene(), p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=gallery&invitation=explore`);
    await p.locator('#ef-community input[value="new-york"]').waitFor({ state: 'attached' });
    await p.locator('#ef-community input[value="new-york"]').evaluate(el => el.click());
    check('reduced-motion community selection promotes Next without animation', await p.locator('#ii-next').evaluate(button =>
      button.classList.contains('ii-primary-action') && button.getAnimations().length === 0
      && getComputedStyle(button, '::before').animationName === 'none'));
    await p.locator('#ef-reset').click();
    check('clearing a filter keeps Next available after participation', await p.locator('#ef-community input[value="new-york"]').isChecked()
      && await p.locator('#ii-next').isEnabled() && await p.locator('#ii-next').evaluate(button => button.classList.contains('ii-primary-action')));
    await clean(s);
  }
  // Supporting room notes belong below the first screen, in document flow.
  for (const [width, height] of [[320, 568], [390, 844], [1280, 900]]) {
    const s = await scene({ viewport: { width, height } }), p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=match&invitation=match`);
    await p.locator('.ii-room-base').evaluate(img => img.decode());
    await p.evaluate(() => document.fonts.ready);
    check(`${width}: room attribution requires scrolling and is outside the floating guide`, await p.locator('.ii-room-footnotes').evaluate(notes =>
      notes.getBoundingClientRect().top > innerHeight && !document.getElementById('invite-introduction').contains(notes)));
    const before = await roomLayout(p);
    await p.locator('#ii-next').click();
    await p.locator('#invite-introduction[data-step="match-results"]').waitFor();
    const after = await roomLayout(p);
    check(`${width}: lower footnotes do not scroll the analysis or move the room`, before.scrollY === after.scrollY
      && JSON.stringify(before.rects[0]) === JSON.stringify(after.rects[0]));
    await p.locator('.ii-room-footnotes').scrollIntoViewIfNeeded();
    check(`${width}: both footnotes remain readable after scrolling`, await p.locator('.ii-room-footnotes').evaluate(notes =>
      notes.getBoundingClientRect().top >= 0 && notes.getBoundingClientRect().bottom <= innerHeight
      && notes.textContent.includes('not a live recommendation') && notes.textContent.includes('The Modern House')));
    check(`${width}: footnotes do not introduce horizontal overflow`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.screenshot({ path: join(output, `${width}-room-footnotes.png`) });
    await p.locator('#ii-next').click();
    await p.locator('#invite-introduction[data-step="taste"]').waitFor();
    check(`${width}: leaving the room removes its below-fold footer`, await p.locator('.ii-room-footnotes').count() === 0);
    await clean(s);
  }
  {
    const s = await scene();
    await s.page.goto(`${base}/?invite=AJW-FIXTURE`);
    await s.page.waitForFunction(() => window.__phase === 'carousel');
    const still = await s.page.locator('#car-track').getAttribute('style');
    await s.page.waitForTimeout(300);
    check('reduced-motion arrival starts with static finished rooms', await s.page.locator('#car-track').getAttribute('style') === still
      && !await s.page.locator('#stage').isVisible() && !await s.page.locator('#invitation-rooms-pause').isVisible());
    await clean(s);
  }
  {
    const s = await scene({ motion: 'no-preference' });
    let releaseImages;
    const imagesReady = new Promise(resolve => { releaseImages = resolve; });
    await s.page.route('**/hero/assets/tile_*', async route => { await imagesReady; await route.continue(); });
    await s.page.goto(`${base}/?invite=AJW-FIXTURE`, { waitUntil: 'domcontentloaded' });
    await s.page.locator('#ii-title').waitFor();
    await s.page.evaluate(() => document.fonts.ready);
    const loading = await s.page.locator('#car-viewport').boundingBox();
    check('slow room images reserve space while welcome actions are ready', loading.height >= 160
      && await s.page.locator('#ii-skip').isVisible() && await s.page.locator('#ii-next').isVisible());
    releaseImages();
    await s.page.waitForFunction(() => window.__phase === 'carousel');
    const loaded = await s.page.locator('#car-viewport').boundingBox();
    check('image decoding does not shift the reserved room strip', Math.abs(loading.height - loaded.height) < 1 && Math.abs(loading.y - loaded.y) < 1);
    await s.page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await s.page.waitForFunction(() => document.body.classList.contains('invitation-home-flow'));
    const enlargedRooms = await s.page.locator('#car-viewport').boundingBox();
    const enlargedCard = await s.page.locator('.ii-card').boundingBox();
    check('enlarged text keeps the welcome below the rooms without clipping sideways', enlargedCard.y >= enlargedRooms.y + enlargedRooms.height
      && await s.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await s.page.locator('#ii-skip').scrollIntoViewIfNeeded();
    await s.page.locator('#ii-skip').click();
    await s.page.locator('#auth-pop.open').waitFor();
    check('enlarged text still allows signup', await s.page.locator('#gsi-button').isVisible());
    await clean(s);
  }
  {
    const s = await scene({ motion: 'no-preference' });
    await s.page.route('**/hero/assets/tile_midcentury*', route => route.abort());
    await s.page.goto(`${base}/?invite=AJW-FIXTURE`);
    await s.page.waitForFunction(() => window.__phase === 'carousel');
    check('one failed room leaves the other finished rooms usable', await s.page.locator('.tile img').evaluateAll(imgs =>
      imgs.length > 2 && imgs.every(img => img.naturalWidth > 0 && !img.src.includes('tile_midcentury'))));
    await clean(s);
  }
  {
    const s = await scene({ motion: 'no-preference' });
    await s.page.route('**/hero/assets/tile_*', route => route.abort());
    await s.page.goto(`${base}/?invite=AJW-FIXTURE`);
    await s.page.waitForFunction(() => window.__phase === 'unavailable');
    check('failed room images explain the problem without blocking the welcome', (await s.page.locator('.hero-note').innerText()).includes('could not load')
      && await s.page.locator('#ii-next').isVisible());
    await s.page.emulateMedia({ reducedMotion: 'reduce' });
    await s.page.emulateMedia({ reducedMotion: 'no-preference' });
    check('failed rooms never offer a nonfunctional play control', await s.page.locator('#invitation-rooms-pause').isDisabled()
      && !await s.page.locator('#invitation-rooms-pause').isVisible());
    await s.page.locator('#ii-skip').click();
    await s.page.locator('#auth-pop.open').waitFor();
    check('failed room images still allow signup', await s.page.locator('#gsi-button').isVisible());
    await clean(s);
  }
  {
    const s = await scene({ motion: 'no-preference' });
    await s.page.goto(base);
    await s.page.locator('#stage.on').waitFor();
    check('ordinary homepage keeps its existing room demonstration', !await s.page.locator('body').evaluate(el => el.classList.contains('invitation-rooms')));
    await clean(s);
  }
  for (const [width, height] of [[320, 568], [375, 667], [390, 700], [402, 740], [390, 844]]) {
    const s = await scene({ viewport: { width, height } }), p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=match&invitation=match`);
    await p.locator('.ii-room-base').evaluate(img => img.decode());
    await p.evaluate(() => document.fonts.ready);
    const next = await p.locator('#ii-next').boundingBox();
    check(`${width}×${height}: analyze is fully visible before scrolling`, next.y >= 0 && next.y + next.height <= height
      && await p.evaluate(() => scrollY === 0));
    check(`${width}×${height}: room bubble needs no internal scroll`, await p.locator('.ii-card').evaluate(el =>
      el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1));
    check(`${width}×${height}: room criteria follow the copy inline inside the bubble`, await p.locator('.ii-criteria').evaluate(el =>
      el.parentElement.id === 'ii-copy' && getComputedStyle(el).display === 'inline'
      && el.parentElement.textContent.includes('space. Example criteria:') && !el.parentElement.querySelector('br')));
    check(`${width}×${height}: measurement label stays inside the image`, await p.locator('.ii-space-label').evaluate(el => {
      const label = el.getBoundingClientRect(), image = document.querySelector('.ii-room-photo').getBoundingClientRect();
      return label.left >= image.left && label.right <= image.right && label.top >= image.top && label.bottom <= image.bottom;
    }));
    await p.screenshot({ path: join(output, `${width}x${height}-room-action.png`) });
    // A coordinate click cannot silently scroll the action into view for us.
    const beforeAnalysis = await roomLayout(p);
    const originalCopy = await p.locator('#ii-copy').textContent();
    const imageWidth = beforeAnalysis.rects[0][2];
    if (height >= 667) check(`${width}×${height}: the room uses the freed mobile space`,
      imageWidth >= (width === 375 ? 250 : width === 390 && height === 700 ? 300 : width - 44));
    await p.mouse.click(next.x + next.width / 2, next.y + next.height / 2);
    await p.locator('#ii-showcase[data-phase="1"]').waitFor();
    check(`${width}×${height}: the visible action starts analysis`, true);
    check(`${width}×${height}: starting analysis keeps the page and layout exactly still`,
      JSON.stringify(await roomLayout(p)) === JSON.stringify(beforeAnalysis));
    await p.waitForTimeout(500);
    check(`${width}×${height}: loading keeps the page and layout exactly still`,
      JSON.stringify(await roomLayout(p)) === JSON.stringify(beforeAnalysis));
    await p.locator('#invite-introduction[data-step="match-results"]').waitFor();
    check(`${width}×${height}: results keep the same heading, copy and complete geometry`,
      await p.locator('#ii-title').textContent() === 'Make room for art'
      && await p.locator('#ii-copy').textContent() === originalCopy
      && JSON.stringify(await roomLayout(p)) === JSON.stringify(beforeAnalysis));
    check(`${width}×${height}: the results action still advances to Tastemaker`,
      await p.locator('#ii-next-text').textContent() === 'meet Tastemaker' && await p.locator('#ii-next').isEnabled());
    await p.screenshot({ path: join(output, `${width}x${height}-room-results.png`) });
    await clean(s);
  }
  {
    const s = await scene({ motion: 'no-preference' }), p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=match&invitation=match`);
    await p.locator('.ii-room-base').evaluate(img => img.decode());
    await p.evaluate(() => document.fonts.ready);
    await p.locator('.ii-card').evaluate(card => Promise.all(card.getAnimations().map(animation => animation.finished)));
    await p.evaluate(() => scrollTo(0, 80));
    await p.waitForTimeout(100);
    const before = await roomLayout(p), button = await p.locator('#ii-next').boundingBox();
    check('scrolled-room fixture starts away from the top', before.scrollY === 80);
    await p.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    await p.locator('#ii-showcase[data-phase="1"]').waitFor();
    check('analysis preserves a visitor-chosen scroll position and geometry', JSON.stringify(await roomLayout(p)) === JSON.stringify(before));
    check('loading exposes live status in the same disabled button', await p.locator('#ii-next').isDisabled()
      && await p.locator('#ii-loading').getAttribute('role') === 'status'
      && await p.locator('#ii-loading').evaluate(el => !el.closest('[aria-busy="true"]')));
    await p.waitForTimeout(700);
    check('animated analysis does not move the scrolled page or card', JSON.stringify(await roomLayout(p)) === JSON.stringify(before));
    await p.screenshot({ path: join(output, '390-scrolled-analysis.png') });
    await p.locator('#ii-back').click();
    await p.locator('#ii-showcase[data-phase="0"]').waitFor();
    check('Back restores the analyze action and exact room position', await p.locator('#ii-next').isEnabled()
      && await p.locator('#ii-next-text').innerText() === 'analyze this room'
      && JSON.stringify(await roomLayout(p)) === JSON.stringify(before));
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
    check(`${width}: room heading has no extra example label and keeps its normal styling`, await page.locator('#ii-showcase .ii-scene-heading').evaluate(el =>
      el.textContent.trim() === 'Match My Room' && getComputedStyle(el).fontStyle === 'normal'));
    check(`${width}: the real working room is untouched`, await page.evaluate(() => window.__art.room === null));
    check(`${width}: tour avoids the full room PNG and model`, !requests.some((url) => /brown_example|\.onnx|ort-wasm/.test(url)));
    check(`${width}: cold room preview does not load hidden catalogue data or artwork`, !requests.some((url) => /\/data\/(catalog|profiles)\.json|\/gallery\/photos\.json|\/art\//.test(url)));
    check(`${width}: no horizontal page overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    check(`${width}: analyze action reuses the shared blue button without reduced-motion animation`, await page.locator('#ii-next-text').innerText() === 'analyze this room'
      && await page.locator('#ii-next .sparkle').count() === 0
      && await page.locator('#ii-next').evaluate(el => el.classList.contains('ii-primary-action')
        && getComputedStyle(el).backgroundColor === 'rgb(0, 0, 246)'
        && getComputedStyle(el).color === 'rgb(255, 255, 255)'
        && getComputedStyle(el.querySelector('.ii-next-arrow')).color === 'rgb(255, 255, 255)'
        && getComputedStyle(el, '::before').animationName === 'none'));
    check(`${width}: the exact criteria appear inline in grey after space`, await page.locator('.ii-criteria').evaluate(el =>
      el.textContent === 'Example criteria: size · budget · colour · mood' && el.parentElement.id === 'ii-copy'
      && el.parentElement.textContent.includes('space. Example criteria:') && !el.parentElement.querySelector('br')
      && getComputedStyle(el).display === 'inline' && getComputedStyle(el).color === 'rgb(80, 80, 80)'));
    check(`${width}: room example offers no off-tour room link or comparison button`, await page.locator('#ii-showcase a, .ii-live-link, .ii-compare').count() === 0);
    const measureCard = await page.locator('.ii-card').boundingBox(), measureNotes = await page.locator('.ii-room-notes').boundingBox();
    check(`${width}: photo details sit below the measurement bubble`, measureNotes.y >= measureCard.y + measureCard.height
      && await page.locator('.ii-card .ii-credit').count() === 0);
    if (width < 700) {
      const picture = await page.locator('#ii-showcase').boundingBox(), guide = await page.locator('#invite-introduction').boundingBox();
      check(`${width}: guide follows the picture without covering it`, guide.y >= picture.y + picture.height && guide.y - picture.y - picture.height <= 30);
    }
    await page.screenshot({ path: join(output, `${width}-example-measure.png`), fullPage: true });
    const beforeAnalysis = await roomLayout(page);
    await page.locator('#ii-next').click();
    await page.locator('#ii-showcase[data-phase="1"]').waitFor();
    check(`${width}: analysis has the homepage sample colours`, await page.locator('.ii-palette i').evaluateAll((items) => items.length === 5 && items.every((el) => el.style.backgroundColor)));
    check(`${width}: reduced motion does not animate analysis`, await page.locator('.ii-analysis').evaluate((el) => getComputedStyle(el).animationName === 'none'));
    check(`${width}: analysis needs no next click`, await page.locator('#ii-next').isDisabled() && await page.locator('#ii-loading').isVisible());
    check(`${width}: automatic analysis preserves the existing scroll and layout`, JSON.stringify(await roomLayout(page)) === JSON.stringify(beforeAnalysis));
    await page.reload();
    await page.locator('#ii-showcase[data-phase="1"]').waitFor();
    const started = Date.now();
    await page.locator('#ii-showcase[data-phase="2"]').waitFor();
    check(`${width}: analysis automatically reveals art after about two seconds`, Date.now() - started >= 1700);
    check(`${width}: result uses the same correctly aligned homepage art`, (await page.locator('.ii-hung-art img').getAttribute('src')).includes('overlay_img5_0.webp'));
    check(`${width}: the example is credited and not a fabricated recommendation`,
      (await page.locator('.ii-credit').innerText()).includes('The Modern House') && (await page.locator('.ii-room-notes').innerText()).includes('not a live recommendation'));
    check(`${width}: result omits the redundant caption and orphaned asterisk`, await page.locator('.ii-selection, .ii-result-set').count() === 0
      && (await page.locator('.ii-example-note').innerText()).startsWith('Illustrated before-and-after'));
    const resultCard = await page.locator('.ii-card').boundingBox(), resultNotes = await page.locator('.ii-room-notes').boundingBox();
    await page.mouse.move(0, 0);
    check(`${width}: meet Tastemaker shares the blue action and reduced-motion treatment`,
      await page.locator('#ii-next-text').innerText() === 'meet Tastemaker'
      && await page.locator('#ii-next').evaluate(el => el.classList.contains('ii-primary-action')
        && getComputedStyle(el).backgroundColor === 'rgb(0, 0, 246)'
        && getComputedStyle(el.querySelector('.ii-next-arrow')).color === 'rgb(255, 255, 255)'
        && getComputedStyle(el, '::before').animationName === 'none'));
    check(`${width}: meet Tastemaker retains breathing room around its label and arrow`, await page.locator('#ii-next').evaluate(el => {
      const button = el.getBoundingClientRect(), label = el.querySelector('#ii-next-text').getBoundingClientRect();
      const arrow = el.querySelector('.ii-next-arrow').getBoundingClientRect();
      return label.left >= button.left + 10 && arrow.right <= button.right - 10;
    }));
    check(`${width}: result clarifications and photo credit are below, not inside, the white bubble`, resultNotes.y >= resultCard.y + resultCard.height
      && await page.locator('.ii-card .ii-example-note, .ii-card .ii-credit').count() === 0 && !await page.locator('#ii-detail').isVisible());
    await page.screenshot({ path: join(output, `${width}-example-results.png`), fullPage: true });
    await page.locator('#ii-back').click();
    await page.locator('#ii-showcase[data-phase="0"]').waitFor();
    check(`${width}: Back skips the automatic intermediate state`, (await page.locator('#ii-title').innerText()) === 'Make room for art');
    await page.goBack();
    await page.locator('#ii-showcase[data-phase="2"]').waitFor();
    check(`${width}: browser Back restores the result without replaying analysis`, await page.locator('#ii-showcase').getAttribute('data-phase') === '2'
      && await page.locator('#ii-title').innerText() === 'See the difference art makes');
    const tourDocument = await page.evaluate(() => performance.timeOrigin);
    await page.locator('#ii-next').click();
    await page.locator('#ii-taste-showcase').waitFor();
    check(`${width}: room criteria do not leak into Tastemaker`, await page.locator('.ii-criteria').count() === 0);
    await page.locator('.ii-taste-art img').first().evaluate(img => img.decode());
    check(`${width}: first Tastemaker step explains the two parts and asks for a piece`, await page.locator('#ii-title').innerText() === 'Learn my taste'
      && await page.locator('.ii-taste-art').count() === 2 && await page.locator('.ii-taste-space').count() === 0
      && (await page.locator('#ii-copy').innerText()).includes('two parts')
      && (await page.locator('#ii-detail').innerText()).includes('preferred piece'));
    check(`${width}: Tastemaker choices fit without horizontal overflow`, await page.locator('.ii-taste-choice').count() === 2
      && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: join(output, `${width}-example-tastemaker.png`), fullPage: true });
    await chooseTaste(page);
    await page.locator('#invite-introduction[data-step="taste-room"]').waitFor();
    await page.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
    check(`${width}: choosing a piece automatically opens the room comparison`, await page.locator('#ii-title').innerText() === 'Tune a room'
      && await page.locator('.ii-taste-space').count() === 2 && !await page.locator('#ii-next').isVisible());
    await page.screenshot({ path: join(output, `${width}-example-taste-room.png`), fullPage: true });
    await chooseTaste(page, 1);
    await page.locator('#ii-taste-showcase[data-state="complete"]').waitFor();
    // The action now occupies the old right choice's space, under the pointer.
    // Check its base colour, not the deliberately darkened hover treatment.
    await page.mouse.move(0, 0);
    check(`${width}: room choice unlocks the blue storefront action`, await page.locator('#ii-next').evaluate(el =>
      getComputedStyle(el).backgroundColor === 'rgb(0, 0, 246)' && el.textContent.includes('see an example storefront gallery')));
    await page.locator('#ii-next').click();
    await page.locator('#av-feat-0 img[data-frame]').waitFor();
    await page.locator('#av-feat-0 img').evaluate((img) => img.decode());
    await page.waitForFunction(() => document.querySelector('#av-feat-0 img').style.borderImageSource.includes('url('));
    check(`${width}: room to storefront retains the same document`, await page.evaluate(() => performance.timeOrigin) === tourDocument);
    check(`${width}: the real visitor gallery replaces the screenshot`, await page.locator('.ii-gallery-picture').count() === 0 && await page.locator('#av-grid-selling .gallery-item').count() > 0);
    check(`${width}: first painting wears a gold display frame`, await page.locator('#av-feat-0 img').getAttribute('data-frame') === 'u_15');
    const demoFrames = await demoGalleryFrames(page);
    check(`${width}: every demo work has its own frame, including sold pieces`,
      demoFrames.length === 14 && demoFrames.every(frame => frame && frame !== 'none') && new Set(demoFrames).size === 14);
    check(`${width}: gallery uses the actual dressed visitor shell`, await page.evaluate(() => document.body.classList.contains('room-full')));
    check(`${width}: gallery uses live demo data, not the capture`, requests.some((url) => url.includes('/data/vangogh.json')) && !requests.some((url) => /storefront-(phone|wide)\.jpg/.test(url)));
    check(`${width}: storefront starts as a white circular plus rather than a card over the art`, !await page.locator('.ii-card').isVisible()
      && await page.locator('#ii-guide-toggle').getAttribute('aria-expanded') === 'false'
      && await page.locator('#ii-guide-toggle').evaluate((el) => getComputedStyle(el).backgroundColor === 'rgb(255, 255, 255)'));
    check(`${width}: reduced motion keeps the guide halo still`, await page.locator('#ii-guide-toggle').evaluate((el) =>
      getComputedStyle(el, '::after').animationName === 'none'));
    const handle = await page.locator('#ii-guide-toggle').boundingBox();
    check(`${width}: circular handle is prominent in the upper-right viewport`, handle.x > width / 2
      && handle.x + handle.width <= width - 12 && handle.y >= (width < 700 ? 124 : 180) && handle.y <= 224
      && handle.width === handle.height && handle.width >= 44);
    await page.evaluate(() => window.scrollTo(0, 0));
    check(`${width}: handle clears the header navigation`, await page.locator('#ii-guide-toggle').evaluate((el) => {
      const bubble = el.getBoundingClientRect();
      return [...document.querySelectorAll('.site-header button, .site-header a')].every((control) => {
        const rect = control.getBoundingClientRect();
        return !rect.width || !rect.height || rect.right <= bubble.left || rect.left >= bubble.right
          || rect.bottom <= bubble.top || rect.top >= bubble.bottom;
      });
    }));
    if (width <= 700) {
      const nameRow = await page.locator('.av-name-row').boundingBox();
      check(`${width}: phone handle sits above the artist name`, handle.y + handle.height <= nameRow.y);
    }
    await page.screenshot({ path: join(output, `${width}-example-storefront-arrival.png`) });
    await page.evaluate(() => window.scrollBy(0, 500));
    const scrolled = await page.locator('#ii-guide-toggle').boundingBox();
    check(`${width}: handle follows scrolling without moving its viewport position`, Math.abs(scrolled.y - handle.y) < 1);
    await page.screenshot({ path: join(output, `${width}-example-storefront-collapsed.png`) });
    await page.locator('#ii-guide-toggle').press('Enter');
    check(`${width}: keyboard opens the full guide and focuses its title`, await page.locator('#ii-title').evaluate((el) => el === document.activeElement)
      && await page.locator('#ii-guide-toggle').getAttribute('aria-expanded') === 'true' && await page.locator('#ii-next').isVisible());
    const panel = await page.locator('.ii-card').boundingBox();
    check(`${width}: expanded storefront guide stays in the viewport`, panel.x >= 0 && panel.y >= 0 && panel.x + panel.width <= width && panel.y + panel.height <= 844);
    const openHandle = await page.locator('#ii-guide-toggle').boundingBox();
    check(`${width}: guide expands below without moving its handle`, Math.abs(openHandle.x - handle.x) < 1
      && Math.abs(openHandle.y - handle.y) < 1 && panel.y >= openHandle.y + openHandle.height);
    await page.screenshot({ path: join(output, `${width}-example-storefront.png`) });
    await page.locator('#ii-guide-toggle').click();
    check(`${width}: the same handle collapses the guide and restores focus`, !await page.locator('.ii-card').isVisible()
      && await page.locator('#ii-guide-toggle').evaluate((el) => el === document.activeElement));
    await page.locator('#ii-guide-toggle').press('Enter');
    await page.locator('#ii-title').press('Escape');
    check(`${width}: Escape collapses rather than abandoning the invitation`, !await page.locator('.ii-card').isVisible() && page.url().includes('invitation=storefront'));
    await page.locator('#ii-guide-toggle').click();
    const firstNode = await page.locator('#av-feat-0').evaluateHandle((el) => el);
    await page.locator('#ii-next').click();
    await page.locator('#invite-introduction[data-step="ready"]').waitFor();
    check(`${width}: ready retains the gallery without repainting`, await firstNode.evaluate((el) => el === document.getElementById('av-feat-0')));
    await page.locator('#ii-close').click();
    await page.locator('#ii-guide-toggle').press('Escape');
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
    await p.mouse.move(0, 0);
    await p.locator('#ii-title').focus();
    check('analyze this room uses the shared gentle blue pulse', await p.locator('#ii-next').evaluate(el => {
      const style = getComputedStyle(el, '::before');
      return el.classList.contains('ii-primary-action') && style.animationName === 'ii-tour-pulse' && style.animationDuration === '3.2s';
    }));
    await p.locator('.ii-card').evaluate(card => Promise.all(card.getAnimations().map(animation => animation.finished)));
    const analyzeBefore = await p.locator('#ii-next').boundingBox();
    await p.waitForTimeout(300);
    const analyzeAfter = await p.locator('#ii-next').boundingBox();
    check('analyze pulse keeps the tap target still', Math.abs(analyzeBefore.x - analyzeAfter.x) < 1 && Math.abs(analyzeBefore.y - analyzeAfter.y) < 1);
    await p.locator('#ii-next').hover();
    check('analyze pulse stops on hover', await p.locator('#ii-next').evaluate(el => getComputedStyle(el, '::before').animationName === 'none'));
    await p.locator('#ii-next').click();
    await p.locator('#ii-showcase[data-phase="2"]').waitFor();
    await p.locator('#ii-next').click();
    await p.locator('#ii-taste-showcase').waitFor();
    await finishTaste(p);
    await p.locator('#ii-next').click();
    await p.locator('#av-feat-0').waitFor();
    check('all feature stops use one app document', await p.evaluate(() => performance.timeOrigin) === origin);
    check('collapsed guide draws attention with a slow halo', await p.locator('#ii-guide-toggle').evaluate(el => {
      const style = getComputedStyle(el, '::after');
      return style.animationName === 'ii-guide-pulse' && style.animationDuration === '3.2s';
    }));
    const beforePulse = await p.locator('#ii-guide-toggle').boundingBox();
    await p.waitForTimeout(500);
    const afterPulse = await p.locator('#ii-guide-toggle').boundingBox();
    check('the halo never moves the tap target', Math.abs(beforePulse.x - afterPulse.x) < 1 && Math.abs(beforePulse.y - afterPulse.y) < 1);
    await p.locator('#ii-guide-toggle').click();
    check('opening the guide stops the pulse', await p.locator('#ii-guide-toggle').evaluate(el => getComputedStyle(el, '::after').animationName === 'none'));
    await p.goBack();
    await p.locator('#ii-taste-showcase').waitFor();
    check('browser Back restores Tastemaker without duplicated examples', await p.locator('#ii-taste-showcase').count() === 1);
    await p.locator('#ii-back').click();
    await p.locator('#invite-introduction[data-step="taste"]').waitFor();
    await p.locator('#ii-back').click();
    await p.locator('#ii-showcase[data-phase="2"]').waitFor();
    check('browser Back restores the room from the gallery without duplicated scenes', await p.locator('#ii-showcase').count() === 1);
    check('browser Back restores exactly one room criteria line', await p.locator('.ii-criteria').count() === 1);
    for (let i = 0; i < 2; i++) await p.locator('#ii-back').click();
    await p.locator('#invite-introduction[data-step="explore"]').waitFor();
    check('Back to Explore restores real filters and removes preview-only layout',
      await p.locator('#ef-btn').isVisible() && await p.locator('#ii-showcase').count() === 0
      && await p.locator('.ii-criteria').count() === 0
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
    const p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=artist&artist=demo-vangogh&invitation=storefront`);
    await p.locator('#av-feat-0').waitFor();
    await p.locator('#ii-guide-toggle').click();
    const bounds = await p.locator('#invite-introduction').boundingBox();
    check('short phone expanded guide fits the viewport', bounds.x >= 0 && bounds.y >= 0
      && bounds.x + bounds.width <= 320 && bounds.y + bounds.height <= 400);
    await p.locator('#ii-next').scrollIntoViewIfNeeded();
    const next = await p.locator('#ii-next').boundingBox();
    check('short phone guide scrolls internally to its Next action', next.y >= 0 && next.y + next.height <= 400);
    await p.screenshot({ path: join(output, '320-short-storefront.png') });
    await p.locator('#ii-guide-toggle').click();
    await p.locator('.ii-card').waitFor({ state: 'hidden' });
    check('short phone handle remains available to collapse', !await p.locator('.ii-card').isVisible());
    await p.locator('#ii-guide-toggle').click();
    await p.locator('#ii-next').click();
    await p.locator('#invite-introduction[data-step="ready"]').waitFor();
    await p.locator('#ii-next').click();
    await p.locator('#auth-pop').waitFor();
    check('short phone disclosure can reach signup', await p.locator('#auth-signin').evaluate((el) => el.classList.contains('invite-ready')));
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
    await s.page.locator('#ii-guide-toggle').click();
    check('gallery image failure leaves the signup path and full gallery content usable', await s.page.locator('#ii-next').isEnabled() && await s.page.locator('#artist-view #pf-id').isVisible());
    await s.page.locator('#ii-close').click();
    await s.page.locator('#ii-guide-toggle').press('Escape');
    check('dismissing gallery guidance preserves the live page', await s.page.evaluate(() => !document.body.classList.contains('invitation-gallery')) && await s.page.locator('.av-demo').isVisible());
    await s.page.getByRole('button', { name: 'Explore', exact: true }).click();
    check('ordinary navigation after the gallery is not held in the tour', await s.page.locator('#gallery-view').isVisible() && await s.page.locator('#invite-introduction').count() === 0);
    await clean(s);
  }
  {
    const s = await scene(), p = s.page, requests = [];
    p.on('request', r => requests.push({ path: new URL(r.url()).pathname, method: r.method() }));
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=taste&invitation=taste`);
    await p.locator('.ii-taste-art img').first().evaluate(img => img.decode());
    check('cold Tastemaker preview stays lightweight and never writes taste votes', !requests.some(r =>
      /\/data\/(catalog|profiles)\.json|\/gallery\/photos\.json|\/art\//.test(r.path) || r.path === '/api/taste')
      && await p.evaluate(() => window.__art.catalog.length === 0));
    check('Part 1 shows the two supplied complete paintings without cropping', await p.locator('.ii-taste-art img').evaluateAll(imgs =>
      imgs.length === 2 && imgs[0].src.includes('/cat-still-life.webp') && imgs[1].src.includes('/blue-still-life.webp')
      && imgs.every(img => getComputedStyle(img).objectFit === 'contain' && img.naturalWidth === 800)));
    check('no bedroom image or hero manifest is downloaded before it is needed', !requests.some(r =>
      r.path.includes('/bedroom-') || r.path === '/hero/hero-data.json'));
    await chooseTaste(p);
    await p.locator('#invite-introduction[data-step="taste-room"]').waitFor();
    await p.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
    check('Part 2 shows the original bedroom and floral variation, not overlaid paintings', await p.evaluate(() => {
      const imgs = [...document.querySelectorAll('.ii-taste-space img')];
      return imgs.length === 2 && !document.querySelector('.ii-taste-hung')
        && imgs[0].src.includes('/bedroom-original.webp') && imgs[1].src.includes('/bedroom-floral.webp')
        && imgs.every(img => img.naturalWidth === 800 && img.naturalHeight === 966 && getComputedStyle(img).objectFit === 'contain');
    }));
    check('bedroom attribution and illustration disclosure remain visible',
      (await p.locator('.ii-credit').innerText()).includes('Camila Mae Navas')
      && (await p.locator('.ii-credit').innerText()).includes('Floral variation'));
    await p.screenshot({ path: join(output, '390-taste-bedroom-pair.png'), fullPage: true });
    await chooseTaste(p);
    await p.locator('#ii-taste-showcase[data-state="complete"]').waitFor();
    check('neither preview choice writes a taste vote', !requests.some(r => r.path === '/api/taste'));
    await p.locator('#ii-close').click();
    await p.waitForFunction(() => document.querySelector('#taste-left img').naturalWidth > 0);
    check('dismissal restores the working Tastemaker rather than a blank preview', await p.locator('#taste-tabs').isVisible()
      && await p.locator('#ii-taste-showcase').count() === 0 && !await p.locator('#taste-count').innerText());
    await clean(s);
  }
  {
    const s = await scene({ tasteFailure: true }), p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=taste&invitation=taste`);
    await p.locator('#ii-taste-showcase .ii-image-error').waitFor();
    check('failed Tastemaker examples keep next and signup available', (await p.locator('#ii-copy').innerText()).includes('two parts')
      && await p.locator('#ii-skip').isEnabled() && await p.locator('#ii-next').isVisible());
    await p.locator('#ii-next').click();
    await p.locator('#invite-introduction[data-step="taste-room"]').waitFor();
    await p.locator('#ii-taste-showcase .ii-image-error').waitFor();
    check('the second failed example also allows continuing without a choice', await p.locator('#ii-next').isVisible());
    await p.locator('#ii-skip').click();
    await p.locator('#auth-pop.open').waitFor();
    check('Tastemaker signup needs no example choice', await p.locator('#ii-taste-showcase').count() === 0);
    await clean(s);
  }
  {
    const s = await scene(), p = s.page;
    let release, first = true;
    const gate = new Promise(resolve => { release = resolve; });
    await p.route('**/assets/invitation/taste/cat-still-life.webp*', async route => { if (first) { first = false; await gate; } await route.continue(); });
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=taste&invitation=taste`, { waitUntil: 'domcontentloaded' });
    await p.locator('#ii-taste-showcase').waitFor();
    await p.locator('#ii-back').click();
    await p.locator('#ii-showcase[data-phase="2"]').waitFor();
    release();
    await p.waitForTimeout(300);
    check('a late Tastemaker image response cannot replace the room after Back', await p.locator('#ii-taste-showcase').count() === 0
      && await p.locator('#match-view').isVisible());
    await clean(s);
  }
  {
    const s = await scene({ motion: 'no-preference' }), p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=taste&invitation=taste`);
    await p.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
    await p.mouse.move(0, 0);
    check('choice backgrounds pulse in alternation without moving their targets', await p.locator('.ii-taste-choice').evaluateAll(buttons => {
      const styles = buttons.map(el => getComputedStyle(el, '::before'));
      return styles.every(s => s.animationName === 'ii-choice-pulse' && s.animationDuration === '4.8s')
        && styles[0].animationDelay !== styles[1].animationDelay
        && buttons.every(el => getComputedStyle(el).transform === 'none');
    }));
    await p.locator('.ii-taste-choice').first().focus();
    check('keyboard focus has a visible ring and pauses the choice pulses', await p.locator('.ii-taste-choice').first().evaluate(el =>
      getComputedStyle(el).outlineStyle !== 'none' && getComputedStyle(el, '::before').animationName === 'none'));
    await p.locator('.ii-taste-choice').first().press('Enter');
    await p.waitForFunction(() => {
      const chosen = document.querySelector('.ii-taste-choice[aria-pressed="true"]');
      return chosen && getComputedStyle(chosen).borderColor === 'rgb(213, 247, 139)';
    });
    check('selection keeps a white surface with a green halo, explicit text and no checkmark', await p.locator('.ii-taste-choice[aria-pressed="true"]').evaluate(el =>
      getComputedStyle(el).backgroundColor === 'rgb(255, 255, 255)' && getComputedStyle(el).boxShadow !== 'none'
      && getComputedStyle(el).borderColor === 'rgb(213, 247, 139)' && el.textContent.includes('your choice')
      && !/[✓✔]/.test(document.querySelector('#ii-taste-showcase').textContent + document.querySelector('#ii-detail').textContent)));
    check('selection synchronously disables both choices', await p.locator('.ii-taste-choice:disabled').count() === 2);
    await p.locator('.ii-taste-choice').last().dispatchEvent('click');
    await p.locator('#invite-introduction[data-step="taste-room"]').waitFor();
    await p.waitForTimeout(900);
    check('a rapid second choice cannot skip the room question', p.url().includes('invitation=taste-room')
      && await p.locator('#ii-taste-showcase').getAttribute('data-state') === 'ready');
    await p.emulateMedia({ reducedMotion: 'reduce' });
    check('changing reduced motion stops all choice decoration', await p.locator('.ii-taste-choice').evaluateAll(buttons =>
      buttons.every(el => getComputedStyle(el, '::before').animationName === 'none')));
    await chooseTaste(p);
    await p.locator('#ii-taste-showcase[data-state="complete"]').waitFor();
    check('completion focuses the blue storefront action without checkmarks', await p.locator('#ii-next').evaluate(el => el === document.activeElement)
      && !/[✓✔]/.test(await p.locator('#ii-taste-showcase').innerText())
      && await p.locator('.ii-taste-finish').count() === 0);
    await clean(s);
  }
  for (const action of ['back', 'skip', 'close']) {
    const s = await scene({ motion: 'no-preference' }), p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=taste&invitation=taste-room`);
    await chooseTaste(p);
    await p.locator(`#ii-${action}`).click();
    if (action === 'back') await p.locator('#invite-introduction[data-step="taste"]').waitFor();
    if (action === 'skip') await p.locator('#auth-pop.open').waitFor();
    await p.waitForTimeout(950);
    check(`${action} cancels the pending taste selection exit`, action === 'back'
      ? await p.locator('#ii-taste-showcase').getAttribute('data-example') === 'art' && !await p.locator('#ii-next').isVisible()
      : await p.locator('#invite-introduction').count() === 0 && await p.locator('#ii-taste-showcase').count() === 0);
    await clean(s);
  }
  {
    const s = await scene(), p = s.page;
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await p.route('**/assets/invitation/taste/blue-still-life.webp*', async route => { await pending; await route.continue(); });
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=taste&invitation=taste`, { waitUntil: 'domcontentloaded' });
    await p.locator('.ii-taste-choice').first().waitFor();
    check('both choices stay disabled until both images decode', await p.locator('.ii-taste-choice:disabled').count() === 2
      && await p.locator('.ii-taste-pair').getAttribute('aria-busy') === 'true' && await p.locator('#ii-skip').isEnabled());
    await p.locator('#ii-close').click();
    release();
    await p.waitForTimeout(300);
    check('late image decoding cannot resurrect dismissed choices', await p.locator('#ii-taste-showcase').count() === 0);
    await clean(s);
  }
  {
    const s = await scene({ viewport: { width: 320, height: 400 } }), p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=taste&invitation=taste-room`);
    await p.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
    await p.addStyleTag({ content: ':is(#invite-introduction, .ii-taste-action) :is(p,button,span), .ii-taste-choice-label { font-size: 200% !important; }' });
    check('short phone with enlarged text retains full-width choices and no horizontal overflow', await p.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth));
    await chooseTaste(p);
    await p.locator('#ii-taste-showcase[data-state="complete"]').waitFor();
    check('enlarged storefront action wraps inside the right slot instead of clipping', await p.locator('#ii-next').evaluate(el => {
      const button = el.getBoundingClientRect(), text = el.querySelector('#ii-next-text').getBoundingClientRect();
      const slot = document.querySelector('.ii-taste-action');
      return text.left >= button.left && text.right <= button.right && slot.scrollWidth <= slot.clientWidth;
    }));
    await p.locator('#ii-skip').scrollIntoViewIfNeeded();
    const skip = await p.locator('#ii-skip').boundingBox();
    check('short phone with enlarged text keeps signup reachable by natural scrolling', skip.y >= 0 && skip.y + skip.height <= 400);
    await p.screenshot({ path: join(output, '320-taste-enlarged-text.png'), fullPage: true });
    await p.locator('#ii-skip').click();
    await p.locator('#auth-pop.open').waitFor();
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
    await page.locator('#ii-guide-toggle').click();
    await page.locator('#ii-back').click();
    await page.locator('#ii-taste-showcase').waitFor();
    release();
    await page.waitForTimeout(500);
    check('late gallery data cannot reopen the gallery after Back', await page.locator('#taste-view').isVisible()
      && !await page.locator('body').evaluate((el) => el.classList.contains('room-full')));
    await clean(s);
  }
  {
    const s = await scene();
    const page = s.page;
    await page.addInitScript(() => sessionStorage.setItem('ajw_demo', '1'));
    await page.goto(`${base}/app?tab=studio`);
    await page.locator('.sf-room').click();
    await page.locator('.rw-artwork > summary').click();
    check('mixed demo frames are not labelled as a frameless gallery', await page.locator('#rw-galstrip .rw-sw.on').count() === 0);
    await page.locator('#rw-per-toggle').click();
    await page.locator('#rw-perrows [data-id="vg-sunflowers"] [data-frame=""]').click();
    await page.locator('#rw-featrows [data-frame=""]').first().click();
    await page.locator('#rw-save').click();
    const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('ajw_demo_studio')));
    check('demo editor remembers deliberate gallery and entrance frame removal', saved.frames['vg-sunflowers'] === 'none'
      && saved.featuredList[0].frame === 'none');
    await page.goto(`${base}/app?tab=artist&artist=demo-vangogh`);
    await page.locator('#av-feat-0 img').waitFor();
    check('shared defaults do not put removed frames back after reloading', await page.locator('#av-feat-0 img').getAttribute('data-frame') === 'none'
      && await page.locator('#av-grid-selling .gallery-item').first().getAttribute('data-frame') === 'none');
    await clean(s);
  }
  // Final gallery-to-signup handoff: the circle is visual-only; the action
  // retains a name for assistive technology and Back restores the full label.
  for (const width of [320, 390, 1280]) {
    const s = await scene({ viewport: { width, height: 844 } });
    const page = s.page;
    await page.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await page.goto(`${base}/app?tab=artist&artist=demo-vangogh&invitation=storefront`);
    await page.locator('#ii-guide-toggle').click();
    check(`${width}: storefront asks whether the visitor is ready`, await page.locator('#ii-title').innerText() === 'Make it your own'
      && await page.locator('#ii-next-text').innerText() === 'ready to get started?');
    check(`${width}: storefront omits the skip link and duplicate footer count`,
      await page.locator('#ii-skip').isHidden() && await page.locator('#ii-progress').isHidden()
      && await page.locator('#ii-label').innerText() === 'Your storefront · 4 of 4'
      && await page.locator('#ii-back').isVisible());
    check(`${width}: long storefront action fits inside its bubble`, await page.locator('#ii-next').evaluate(el => {
      const button = el.getBoundingClientRect(), card = el.closest('.ii-card').getBoundingClientRect();
      return button.left >= card.left && button.right <= card.right && button.bottom <= card.bottom
        && el.scrollWidth <= el.clientWidth;
    }));
    await page.screenshot({ path: join(output, `${width}-storefront-compact-guide.png`) });
    await page.locator('#ii-next').click();
    await page.mouse.move(0, 0);
    check(`${width}: final bubble says create my gallery with only an arrow visible`, await page.locator('#ii-title').innerText() === 'create my gallery'
      && await page.locator('#ii-next-text').isHidden() && (await page.locator('#ii-next').innerText()).trim() === '⟶'
      && await page.locator('#ii-next').getAttribute('aria-label') === 'create my gallery');
    check(`${width}: signup arrow shares cobalt and white, with a generous static target`, await page.locator('#ii-next').evaluate(el => {
      const style = getComputedStyle(el), rect = el.getBoundingClientRect();
      return style.backgroundColor === 'rgb(0, 0, 246)' && style.color === 'rgb(255, 255, 255)'
        && rect.width === 48 && rect.height === 48 && rect.right <= innerWidth && rect.bottom <= innerHeight
        && getComputedStyle(el, '::before').animationName === 'none';
    }));
    await page.screenshot({ path: join(output, `${width}-create-gallery-arrow.png`) });
    await page.locator('#ii-back').click();
    await page.locator('#ii-guide-toggle').click();
    check(`${width}: Back restores the text action without a stale accessible name`, await page.locator('#ii-next-text').isVisible()
      && await page.locator('#ii-next-text').innerText() === 'ready to get started?'
      && !await page.locator('#ii-next').getAttribute('aria-label')
      && !await page.locator('#ii-next').evaluate(el => el.classList.contains('ii-icon-action')));
    await page.locator('#ii-next').click();
    await page.locator('#ii-next').focus();
    await page.locator('#ii-next').press('Enter');
    await page.locator('#auth-pop.open').waitFor();
    check(`${width}: keyboard signup retains the invite and finishes the public tour`, await page.locator('#invite-introduction').count() === 0
      && await page.evaluate(() => sessionStorage.getItem('ajw_invite') === 'AJW-FIXTURE' && sessionStorage.getItem('ajw_invite_intro_done') === '1'));
    await clean(s);
  }
  // The compact signup action inherits the same motion and keyboard contract.
  {
    const s = await scene({ motion: 'no-preference' });
    const page = s.page;
    await page.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await page.goto(`${base}/app?tab=artist&artist=demo-vangogh&invitation=ready`);
    await page.locator('#ii-title').waitFor();
    check('signup arrow uses the shared slow glow', await page.locator('#ii-next').evaluate(el => {
      const style = getComputedStyle(el, '::before');
      return style.animationName === 'ii-tour-pulse' && style.animationDuration === '3.2s';
    }));
    await page.locator('#ii-next').focus();
    check('keyboard focus stops the signup pulse and keeps its focus outline', await page.locator('#ii-next').evaluate(el =>
      getComputedStyle(el, '::before').animationName === 'none' && getComputedStyle(el).outlineStyle !== 'none'));
    await page.locator('#ii-title').focus();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    check('reduced motion stops the signup glow without a refresh', await page.locator('#ii-next').evaluate(el =>
      getComputedStyle(el, '::before').animationName === 'none'));
    await clean(s);
  }
  // Bubble motion: real controller and styles, with mid-fade reversals held
  // deterministically. No timer sleeps or pixel guesses decide race outcomes.
  for (const width of [390, 1280]) {
    const s = await scene({ viewport: { width, height: 844 }, motion: 'no-preference' });
    const page = s.page;
    await page.addInitScript(() => {
      sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE');
      const animate = Element.prototype.animate;
      window.__bubbleFades = [];
      Element.prototype.animate = function (frames, timing) {
        if (this.id === 'ii-panel' || this.id === 'ii-guide-toggle') {
          window.__bubbleFades.push({ id: this.id, frames, timing });
        }
        return animate.call(this, frames, timing);
      };
    });
    for (const route of ['/?invitation=welcome', '/app?tab=gallery&invitation=explore', '/app?tab=taste&invitation=taste']) {
      await page.goto(base + route);
      await page.locator('#ii-title').waitFor();
      check(`${width}: ${route} enters with one gentle opacity-only fade`, await page.evaluate(() => {
        const fades = window.__bubbleFades.filter(fade => fade.id === 'ii-panel');
        return fades.length === 1 && fades[0].timing.duration === 500 && fades[0].timing.easing === 'ease-out'
          && JSON.stringify(fades[0].frames) === '[{"opacity":0},{"opacity":1}]'
          && getComputedStyle(document.getElementById('ii-panel')).animationName === 'none';
      }));
      if (route.includes('explore')) {
        await page.locator('#ii-filters').click();
        await page.locator('#ii-filters').click();
        check(`${width}: restoring the full filter guide uses the same entrance`, await page.evaluate(() =>
          window.__bubbleFades.filter(fade => fade.id === 'ii-panel').length === 2
          && window.__bubbleFades.at(-1).timing.duration === 500));
      }
    }
    await page.goto(`${base}/app?tab=artist&artist=demo-vangogh&invitation=storefront`);
    await page.locator('#av-feat-0').waitFor();
    check(`${width}: collapsed storefront handle fades in without exposing the panel`, await page.evaluate(() => {
      const fade = window.__bubbleFades.at(-1), panel = document.getElementById('ii-panel');
      return fade.id === 'ii-guide-toggle' && fade.timing.duration === 500
        && panel.hidden && panel.inert && panel.getAttribute('aria-hidden') === 'true';
    }));
    await page.evaluate(() => window.scrollTo({ top: 350, behavior: 'instant' }));
    const before = await page.locator('#ii-guide-toggle').boundingBox();
    const scrollBefore = await page.evaluate(() => scrollY);
    const reversal = await page.evaluate(() => {
      const panel = document.getElementById('ii-panel'), toggle = document.getElementById('ii-guide-toggle');
      toggle.click();
      const opening = panel.getAnimations()[0];
      opening.pause(); opening.currentTime = 180;
      const openedWidth = panel.getBoundingClientRect().width;
      const openingOpacity = Number(getComputedStyle(panel).opacity);
      const titleFocused = document.activeElement.id === 'ii-title';
      toggle.click();
      const closing = panel.getAnimations()[0];
      closing.pause(); closing.currentTime = 80;
      const closingOpacity = Number(getComputedStyle(panel).opacity);
      const safelyClosing = !panel.hidden && panel.inert && panel.getAttribute('aria-hidden') === 'true'
        && document.activeElement === toggle && !document.getElementById('invite-introduction').classList.contains('ii-collapsed')
        && panel.getBoundingClientRect().width === openedWidth;
      const closeFrom = Number(closing.effect.getKeyframes()[0].opacity);
      toggle.click();
      const reopening = panel.getAnimations()[0];
      reopening.pause(); reopening.currentTime = 0;
      const reopenFrom = Number(reopening.effect.getKeyframes()[0].opacity);
      const result = { titleFocused, safelyClosing, openingOpacity, closingOpacity, closeFrom, reopenFrom,
        onlyOne: panel.getAnimations().length === 1, cancelled: opening.playState === 'idle' && closing.playState === 'idle',
        closeDuration: closing.effect.getTiming().duration, openDuration: reopening.effect.getTiming().duration,
        interactiveAgain: !panel.inert && !panel.hasAttribute('aria-hidden') && toggle.getAttribute('aria-expanded') === 'true' };
      reopening.finish();
      return result;
    });
    check(`${width}: opening moves focus to the title; closing safely disables the fading panel`, reversal.titleFocused && reversal.safelyClosing);
    check(`${width}: rapid reversals continue from current opacity and cancel stale fades`, reversal.onlyOne && reversal.cancelled
      && reversal.interactiveAgain && reversal.closeDuration === 220 && reversal.openDuration === 500
      && reversal.openingOpacity > 0 && reversal.openingOpacity < 1 && reversal.closingOpacity > 0
      && Math.abs(reversal.closeFrom - reversal.openingOpacity) < .001 && Math.abs(reversal.reopenFrom - reversal.closingOpacity) < .001);
    await page.waitForFunction(() => document.getElementById('ii-panel').getAnimations().length === 0);
    const after = await page.locator('#ii-guide-toggle').boundingBox();
    check(`${width}: fades do not move the handle or scroll the gallery`, Math.abs(before.x - after.x) < 1
      && Math.abs(before.y - after.y) < 1 && await page.evaluate(() => scrollY) === scrollBefore);
    await page.screenshot({ path: join(output, `${width}-bubble-fade-open.png`) });
    await page.locator('#ii-close').click();
    await page.locator('#ii-panel').waitFor({ state: 'hidden' });
    check(`${width}: a completed collapse is hidden and leaves focus on the plus`, await page.evaluate(() =>
      document.getElementById('ii-panel').inert && document.getElementById('invite-introduction').classList.contains('ii-collapsed')
      && document.activeElement.id === 'ii-guide-toggle'));
    // Next during an unfinished entrance must not leave a cancelled callback
    // able to hide the new ready panel. Back must restore the collapsed guide.
    await page.evaluate(() => {
      document.getElementById('ii-guide-toggle').click();
      document.getElementById('ii-next').click();
    });
    check(`${width}: ready bubble gets a fresh entrance even during an opening fade`, await page.evaluate(() => {
      const panel = document.getElementById('ii-panel'), fade = window.__bubbleFades.at(-1);
      return document.getElementById('ii-title').textContent === 'create my gallery'
        && !panel.hidden && !panel.inert && panel.getAnimations().length <= 1
        && fade.id === 'ii-panel' && fade.timing.duration === 500 && fade.frames[0].opacity === 0;
    }));
    await page.locator('#ii-back').click();
    await page.locator('#ii-panel').waitFor({ state: 'hidden' });
    // A preference change in flight commits the final hidden state at once.
    await page.evaluate(() => {
      const toggle = document.getElementById('ii-guide-toggle');
      toggle.click(); toggle.click();
      const closing = document.getElementById('ii-panel').getAnimations()[0];
      closing.pause(); closing.currentTime = 80;
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('#ii-panel').waitFor({ state: 'hidden' });
    await page.locator('#ii-guide-toggle').click();
    check(`${width}: reduced motion finishes in-flight fades and opens instantly`, await page.locator('#ii-panel').evaluate(el =>
      !el.hidden && !el.inert && el.getAnimations().length === 0 && getComputedStyle(el).opacity === '1'));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator('#ii-next').click();
    const cleanup = await page.evaluate(async () => {
      const panel = document.getElementById('ii-panel');
      const fades = panel.getAnimations();
      document.getElementById('ii-next').click();
      await new Promise(requestAnimationFrame);
      return !panel.isConnected && fades.every(animation => animation.playState === 'idle')
        && !document.getElementById('invite-introduction');
    });
    check(`${width}: signing up during an entrance cancels animation callbacks and removes the guide`, cleanup);
    await page.locator('#auth-pop.open').waitFor();
    await clean(s);
  }
  // Room-result handoff: hold both phases to prove the companion keeps its
  // footprint, and that interrupted fades cannot resurrect results.
  for (const width of [390, 1280]) {
    const s = await scene({ viewport: { width, height: 844 }, motion: 'no-preference' });
    const p = s.page;
    await p.addInitScript(() => {
      sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE');
      const animate = Element.prototype.animate;
      window.__resultFades = [];
      Element.prototype.animate = function (frames, options) {
        const animation = animate.call(this, frames, options);
        if (this.id === 'invite-introduction') {
          animation.pause(); window.__resultFades.push(animation);
        }
        return animation;
      };
    });
    await p.goto(`${base}/app?tab=match&invitation=match`);
    await p.locator('.ii-room-base').evaluate(img => img.decode());
    await p.locator('#ii-panel').evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    await p.locator('#ii-next').click();
    await p.evaluate(() => window.scrollTo({ top: 60, behavior: 'instant' }));
    const before = await roomLayout(p);
    await p.waitForFunction(() => window.__resultFades.length === 1);
    await p.evaluate(() => { window.__resultFades[0].currentTime = 110; });
    check(`${width}: old guidance fades before any copy or geometry change`, await p.locator('#ii-title').innerText() === 'Make room for art'
      && await p.locator('#invite-introduction').getAttribute('data-step') === 'match-analysis'
      && JSON.stringify(await roomLayout(p)) === JSON.stringify(before));
    check(`${width}: the outgoing phase fades criteria while footer credits stay independent`, await p.evaluate(() => {
      const root = document.getElementById('invite-introduction'), opacity = Number(getComputedStyle(root).opacity);
      return opacity > 0 && opacity < 1 && root.contains(document.querySelector('.ii-criteria'))
        && !root.contains(document.querySelector('.ii-room-notes'))
        && window.__resultFades[0].effect.getTiming().duration === 220;
    }));
    await p.evaluate(() => window.__resultFades[0].finish());
    await p.waitForFunction(() => window.__resultFades.length === 2);
    check(`${width}: results retain the compact heading through the gentle reveal`, await p.evaluate(() => {
      const root = document.getElementById('invite-introduction'), animation = window.__resultFades[1];
      return root.dataset.step === 'match-results' && document.getElementById('ii-title').textContent === 'Make room for art'
        && getComputedStyle(root).opacity === '0' && animation.effect.getTiming().duration === 700
        && animation.effect.getKeyframes().every(frame => !('transform' in frame))
        && document.getElementById('ii-panel').getAnimations().length === 0;
    }));
    await p.evaluate(() => { window.__resultFades[1].currentTime = 350; });
    const mid = await roomLayout(p);
    check(`${width}: room, companion and scroll stay still during the result reveal`,
      JSON.stringify(mid) === JSON.stringify(before));
    await p.screenshot({ path: join(output, `${width}-room-result-mid-fade.png`) });
    await p.evaluate(() => window.__resultFades[1].finish());
    await p.waitForFunction(() => document.getElementById('invite-introduction').getAnimations().length === 0);
    check(`${width}: the new bubble does not move while fading in`, JSON.stringify(await roomLayout(p)) === JSON.stringify(mid));
    await p.screenshot({ path: join(output, `${width}-room-result-finished.png`) });
    // Exercise cancellation at the outgoing phase, then preference changes
    // and signup at the incoming phase without arbitrary sleep-based races.
    await p.locator('#ii-back').click();
    await p.locator('#ii-next').click();
    await p.waitForFunction(() => window.__resultFades.length === 3);
    await p.locator('#ii-back').click();
    check(`${width}: Back cancels a pending result handoff`, await p.evaluate(() =>
      document.getElementById('invite-introduction').dataset.step === 'match'
      && window.__resultFades[2].playState === 'idle'));
    await p.locator('#ii-next').click();
    await p.waitForFunction(() => window.__resultFades.length === 4);
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.locator('#invite-introduction[data-step="match-results"]').waitFor();
    check(`${width}: reduced motion completes the entire pending handoff immediately`, await p.locator('#invite-introduction').evaluate(el =>
      el.getAnimations().length === 0 && getComputedStyle(el).opacity === '1'));
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.locator('#ii-back').click();
    await p.locator('#ii-next').click();
    await p.waitForFunction(() => window.__resultFades.length === 5);
    await p.evaluate(() => window.__resultFades[4].finish());
    await p.waitForFunction(() => window.__resultFades.length === 6);
    await p.evaluate(() => { window.__resultFades[5].currentTime = 350; });
    await p.locator('#ii-skip').click();
    await p.locator('#auth-pop.open').waitFor();
    check(`${width}: signup interrupts the incoming fade without losing the invitation`, await p.evaluate(() =>
      !document.getElementById('invite-introduction') && window.__resultFades[5].playState === 'idle'
      && sessionStorage.getItem('ajw_invite') === 'AJW-FIXTURE'));
    await clean(s);
  }
  // Current room step uses the shared lime without recolouring inactive
  // labels, lowering text contrast or changing the row's geometry.
  for (const width of [320, 390, 1280]) {
    const s = await scene({ viewport: { width, height: 844 } });
    const p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=match&invitation=match`);
    await p.locator('#ii-showcase[data-phase="0"]').waitFor();
    const rowGeometry = () => p.locator('.ii-room-steps li').evaluateAll(items => items.map(el => {
      const rect = el.getBoundingClientRect();
      return [rect.x, rect.y, rect.width, rect.height];
    }));
    const before = await rowGeometry();
    const checkStep = async label => {
      check(`${width}: only ${label} is lime, readable and marked current`, await p.locator('.ii-room-steps li').evaluateAll((items, label) => {
        const current = items.filter(el => el.hasAttribute('aria-current'));
        return current.length === 1 && current[0].textContent === label
          && current[0].getAttribute('aria-current') === 'step'
          && getComputedStyle(current[0]).backgroundColor === 'rgb(213, 247, 139)'
          && getComputedStyle(current[0]).color === 'rgb(26, 26, 26)'
          && getComputedStyle(current[0]).textDecorationLine.includes('underline')
          && items.filter(el => el !== current[0]).every(el => getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)');
      }, label));
      check(`${width}: ${label} keeps every label in place`, JSON.stringify(await rowGeometry()) === JSON.stringify(before));
    };
    await checkStep('Measure');
    await p.locator('#ii-next').click();
    await p.locator('#ii-showcase[data-phase="1"]').waitFor();
    await checkStep('Analyse');
    await p.locator('#ii-showcase[data-phase="2"]').waitFor();
    await checkStep('Find art');
    await p.screenshot({ path: join(output, `${width}-lime-room-step.png`) });
    await p.locator('#ii-back').click();
    await p.locator('#ii-showcase[data-phase="0"]').waitFor();
    await checkStep('Measure');
    check(`${width}: the step highlights do not introduce horizontal overflow`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width === 390) {
      await p.goto(`${base}/app?tab=taste&invitation=taste`);
      await p.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
      check('Tastemaker still uses the shared lime as a halo, not a solid fill', await p.locator('.ii-taste-choice').first().evaluate(el => {
        el.click();
        return getComputedStyle(el).borderColor === 'rgb(213, 247, 139)'
          && getComputedStyle(el).backgroundColor === 'rgb(255, 255, 255)';
      }));
    }
    await clean(s);
  }
  // Clearer taste-choice cues remain stationary, keyboard usable and optional.
  for (const width of [390, 1280]) {
    const s = await scene({ viewport: { width, height: 844 }, motion: 'no-preference' });
    const p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=taste&invitation=taste`);
    await p.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
    await p.evaluate(() => document.fonts.ready);
    check(`${width}: Part 1 heading and cobalt selection instruction are explicit`,
      await p.locator('#ii-taste-showcase .ii-scene-heading').innerText() === 'Tastemaker: Part 1'
      && await p.locator('#ii-detail').evaluate(el => el.textContent === 'Select your preferred piece to continue.'
        && getComputedStyle(el).color === 'rgb(0, 0, 246)'));
    const pulse = await p.locator('.ii-taste-choice').evaluateAll(buttons => {
      const frames = time => buttons.map(el => {
        const animation = el.getAnimations({ subtree: true }).find(a => a.animationName === 'ii-choice-pulse');
        animation.pause(); animation.currentTime = time;
        const rect = el.getBoundingClientRect(), style = getComputedStyle(el, '::before');
        return { opacity: +style.opacity, background: style.backgroundColor,
          rect: [rect.x, rect.y, rect.width, rect.height] };
      });
      return { left: frames(1056), right: frames(3456) };
    });
    check(`${width}: grey pulse is stronger and alternates between choices`,
      pulse.left[0].opacity > .99 && pulse.left[1].opacity === 0
      && pulse.right[0].opacity === 0 && pulse.right[1].opacity > .99
      && pulse.left.every(frame => frame.background === 'rgb(225, 225, 225)'));
    check(`${width}: both hit targets stay still throughout the pulse`,
      JSON.stringify(pulse.left.map(frame => frame.rect)) === JSON.stringify(pulse.right.map(frame => frame.rect)));
    await p.screenshot({ path: join(output, `${width}-taste-choice-cues.png`) });
    check(`${width}: clearer cues do not introduce horizontal overflow`,
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.locator('.ii-taste-choice').first().focus();
    check(`${width}: keyboard focus stops the pulse`, await p.locator('.ii-taste-choice').evaluateAll(buttons =>
      buttons.every(el => getComputedStyle(el, '::before').animationName === 'none')));
    await p.keyboard.press('Enter');
    check(`${width}: selection status returns to dark ink, with a white chosen surface`,
      await p.locator('#ii-detail').evaluate(el => el.textContent === 'Your choice'
        && getComputedStyle(el).color === 'rgb(26, 26, 26)')
      && await p.locator('.ii-taste-choice[aria-pressed="true"]').evaluate(el =>
        getComputedStyle(el).backgroundColor === 'rgb(255, 255, 255)'));
    await p.locator('#invite-introduction[data-step="taste-room"]').waitFor();
    await p.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
    await p.emulateMedia({ reducedMotion: 'reduce' });
    check(`${width}: Part 2 heading, prompt treatment and reduced motion stay consistent`,
      await p.locator('#ii-taste-showcase .ii-scene-heading').innerText() === 'Tastemaker: Part 2'
      && await p.locator('#ii-detail').evaluate(el => el.textContent === 'Select your preferred room to continue.'
        && getComputedStyle(el).color === 'rgb(0, 0, 246)')
      && await p.locator('.ii-taste-choice').evaluateAll(buttons =>
        buttons.every(el => getComputedStyle(el, '::before').animationName === 'none')));
    await p.locator('#ii-back').click();
    await p.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
    check(`${width}: Back restores the blue Part 1 instruction`, await p.locator('#ii-detail').evaluate(el =>
      el.textContent === 'Select your preferred piece to continue.' && getComputedStyle(el).color === 'rgb(0, 0, 246)'));
    await clean(s);
  }
  {
    const s = await scene({ tasteFailure: true });
    await s.page.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await s.page.goto(`${base}/app?tab=taste&invitation=taste`);
    await s.page.locator('#ii-taste-showcase[data-state="error"]').waitFor();
    check('Image failure replaces the blue choice instruction with readable recovery text',
      await s.page.locator('#ii-detail').evaluate(el => el.textContent.includes('could not load')
        && getComputedStyle(el).color === 'rgb(26, 26, 26)') && await s.page.locator('#ii-next').isVisible());
    await clean(s);
  }
  // Supplied comparisons retain full images, aligned rooms and readable copy.
  for (const width of [320, 390, 1280]) {
    const s = await scene({ viewport: { width, height: 844 } }), p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=taste&invitation=taste`);
    await p.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
    check(`${width}: both full paintings fit inside their choice surfaces`, await p.locator('.ii-taste-art img').evaluateAll(imgs =>
      imgs.length === 2 && imgs.every(img => {
        const r = img.getBoundingClientRect(), card = img.closest('button').getBoundingClientRect();
        return getComputedStyle(img).objectFit === 'contain' && img.naturalWidth === 800
          && r.left >= card.left && r.right <= card.right && r.bottom <= card.bottom;
      })));
    await p.screenshot({ path: join(output, `${width}-taste-supplied-art.png`), fullPage: true });
    await chooseTaste(p);
    await p.locator('#ii-taste-showcase[data-state="ready"][data-example="space"]').waitFor();
    check(`${width}: Part 2 explains standalone taste versus a room`, (await p.locator('#ii-copy').innerText())
      .includes('A piece you love on its own might not be the one you’d choose for a room.'));
    check(`${width}: bedroom comparisons keep identical undistorted framing`, await p.locator('.ii-taste-space img').evaluateAll(imgs => {
      const boxes = imgs.map(img => img.getBoundingClientRect());
      return imgs.length === 2 && imgs.every(img => img.naturalWidth === 800 && img.naturalHeight === 966
        && getComputedStyle(img).objectFit === 'contain') && ['y', 'width', 'height'].every(key => Math.abs(boxes[0][key] - boxes[1][key]) < 1)
        && Math.abs(boxes[0].width / boxes[0].height - 800 / 966) < 0.001;
    }));
    check(`${width}: updated room copy does not overflow its guide`, await p.evaluate(() => {
      const copy = document.getElementById('ii-copy').getBoundingClientRect();
      const card = document.getElementById('ii-panel').getBoundingClientRect();
      return copy.left >= card.left && copy.right <= card.right && copy.bottom <= card.bottom
        && document.documentElement.scrollWidth <= innerWidth;
    }));
    await p.screenshot({ path: join(output, `${width}-taste-supplied-bedroom.png`), fullPage: true });
    await clean(s);
  }
  // Room completion retains the chosen picture and reuses Next in the right slot.
  for (const width of [320, 390, 1280]) {
    for (const selected of [0, 1]) {
      const s = await scene({ viewport: { width, height: 844 }, motion: 'no-preference' });
      const p = s.page;
      await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
      await p.goto(`${base}/app?tab=taste&invitation=taste-room`);
      await p.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
      await p.evaluate(() => document.fonts.ready);
      const before = await p.evaluate(selected => {
        const buttons = [...document.querySelectorAll('.ii-taste-choice')];
        const rect = el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
        window.__tasteNext = document.getElementById('ii-next');
        const state = { rooms: buttons.map(rect), card: rect(document.getElementById('ii-panel')), scroll: scrollY };
        buttons[selected].click();
        // Inspect the sequence without overriding CSS playback: manually
        // playing a CSS animation can detach it from its selector's lifecycle.
        const discarded = buttons[1 - selected].getAnimations().find(a => a.animationName === 'ii-room-choice-away');
        state.fade = { frames: discarded.effect.getKeyframes(), duration: discarded.effect.getTiming().duration };
        const slide = buttons[selected].getAnimations().find(a => a.animationName === 'ii-room-choice-left');
        state.waiting = rect(buttons[selected]);
        if (slide) state.slide = { frames: slide.effect.getKeyframes(), timing: slide.effect.getTiming() };
        state.chosenOpacity = getComputedStyle(buttons[selected]).opacity;
        return state;
      }, selected);
      const label = `${width}, ${selected ? 'right' : 'left'} room`;
      check(`${label}: the discarded room fades without moving; chosen room stays opaque`,
        before.fade.duration === 300 && before.fade.frames.at(-1).opacity === '0'
        && before.fade.frames.every(frame => !('transform' in frame))
        && before.chosenOpacity === '1');
      check(`${label}: selected room waits in place while the other fades`,
        before.waiting.every((n, i) => Math.abs(n - before.rooms[selected][i]) < 1));
      if (selected) check(`${label}: right room then slides left without scaling`,
        before.slide.timing.delay === before.fade.duration && before.slide.timing.duration === 450
        && before.slide.frames.every(frame => frame.transform.startsWith('translateX('))
        && before.slide.frames.at(-1).transform.includes('-100%'));
      await p.locator('#ii-taste-showcase[data-state="complete"]').waitFor();
      const after = await p.evaluate(() => {
        const rect = el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
        const chosen = document.querySelector('.ii-taste-choice[aria-pressed="true"]');
        const next = document.getElementById('ii-next'), slot = next.closest('.ii-taste-action');
        return { room: rect(chosen), slot: rect(slot), button: rect(next), card: rect(document.getElementById('ii-panel')),
          scroll: scrollY, sameButton: next === window.__tasteNext, focused: next === document.activeElement,
          count: document.querySelectorAll('#ii-next').length, visibleRooms: [...document.querySelectorAll('.ii-taste-choice')].filter(el => !el.hidden).length,
          blue: getComputedStyle(next).backgroundColor, white: getComputedStyle(next).color,
          text: next.querySelector('#ii-next-text').textContent,
          overflow: document.documentElement.scrollWidth > innerWidth || slot.scrollWidth > slot.clientWidth,
          noSummary: !document.querySelector('.ii-taste-finish') && !document.body.textContent.includes('Art. Space.') };
      });
      check(`${label}: selected room ends in the left slot with its original dimensions`,
        after.room.every((n, i) => Math.abs(n - before.rooms[0][i]) < 1) && after.visibleRooms === 1);
      check(`${label}: exactly the original blue Next button occupies the right slot`,
        after.sameButton && after.count === 1 && after.focused && after.slot[0] >= before.rooms[1][0] - 1
        && after.button[0] >= after.slot[0] && after.button[0] + after.button[2] <= after.slot[0] + after.slot[2] + 1
        && after.blue === 'rgb(0, 0, 246)' && after.white === 'rgb(255, 255, 255)'
        && after.text === 'see an example storefront gallery');
      check(`${label}: no conclusion text, page jump or layout overflow`, after.noSummary && !after.overflow
        && after.scroll === before.scroll && after.card.every((n, i) => Math.abs(n - before.card[i]) < 1));
      await p.waitForFunction(() => document.getElementById('ii-next').getAnimations().length === 0);
      await p.screenshot({ path: join(output, `${width}-room-choice-${selected}-complete.png`), fullPage: true });
      if (!selected) {
        await p.locator('#ii-back').click();
        await p.locator('#ii-taste-showcase[data-state="ready"][data-example="art"]').waitFor();
        check(`${label}: Back restores the same hidden action and both choices`, await p.evaluate(() =>
          document.getElementById('ii-next') === window.__tasteNext && document.getElementById('ii-next').hidden
          && document.getElementById('ii-panel').contains(window.__tasteNext)
          && document.querySelectorAll('.ii-taste-choice:not([hidden])').length === 2));
      } else {
        await p.locator('#ii-next').press('Enter');
        await p.locator('#invite-introduction[data-step="storefront"]').waitFor();
        check(`${label}: the relocated action opens the storefront and returns to its guide`, await p.evaluate(() =>
          document.getElementById('ii-next') === window.__tasteNext && document.getElementById('ii-panel').contains(window.__tasteNext)
          && document.querySelectorAll('#ii-next').length === 1) && p.url().includes('artist=demo-vangogh'));
      }
      await clean(s);
    }
  }
  for (const action of ['reduce', 'back', 'skip', 'escape']) {
    const s = await scene({ motion: 'no-preference' }), p = s.page;
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=taste&invitation=taste-room`);
    await chooseTaste(p, 1);
    if (action === 'reduce') {
      await p.emulateMedia({ reducedMotion: 'reduce' });
      await p.locator('#ii-taste-showcase[data-state="complete"]').waitFor();
      check('Reduced motion finishes the right-room move with no active animation', await p.evaluate(() =>
        document.querySelector('.ii-taste-choice[aria-pressed="true"]').getAnimations().length === 0
        && document.getElementById('ii-next').getAnimations().length === 0));
    } else if (action === 'escape') {
      await p.locator('#ii-taste-showcase[data-state="complete"]').waitFor();
      await p.locator('#ii-next').press('Escape');
      check('Escape from the relocated action dismisses and removes that action', await p.locator('#invite-introduction, #ii-next, #ii-taste-showcase').count() === 0);
    } else {
      await p.locator(`#ii-${action}`).click();
      await p.waitForTimeout(950);
      check(`${action} during a right-room slide cannot revive an obsolete action`, action === 'back'
        ? await p.locator('#invite-introduction[data-step="taste"]').count() === 1 && !await p.locator('#ii-next').isVisible()
        : await p.locator('#auth-pop.open').isVisible() && await p.locator('#ii-next, #ii-taste-showcase').count() === 0);
    }
    await clean(s);
  }
  // Van Gogh arrival: one slow fade per complete object, with the real gallery
  // still interactive and lower paintings genuinely deferred, not flattened.
  for (const width of [320, 390, 1280]) {
    const s = await scene({ viewport: { width, height: 844 }, motion: 'no-preference' });
    const p = s.page, requests = [];
    p.on('request', r => requests.push(new URL(r.url()).pathname));
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=artist&artist=demo-vangogh&invitation=storefront`);
    await p.locator('#av-feat-0[data-reveal="ready"]').waitFor();
    check(`${width}: complete featured painting uses a slow opacity-only fade`, await p.locator('#av-feat-0').evaluate(el => {
      const animation = el.getAnimations().find(a => a.animationName === 'av-soft-arrival');
      const frames = animation?.effect.getKeyframes();
      return animation?.effect.getTiming().duration === 1100 && frames[0].opacity === '0'
        && frames.at(-1).opacity === '1' && frames.every(f => !f.transform)
        && el.querySelector('img').naturalWidth > 0 && el.querySelector('img').style.borderImage.includes('data:image/png');
    }));
    check(`${width}: header and banner share the gentle arrival`, await p.locator('#profile-head.av-soft-reveal, .av-banner-frame.av-soft-reveal').count() === 2);
    check(`${width}: demo photos reserve their recorded proportions`, await p.locator('#av-grid-selling img').evaluateAll(imgs => imgs.every(img => !!img.style.aspectRatio)));
    check(`${width}: deep gallery photographs are not requested on arrival`, !requests.includes('/demo-art/vg-starry-rhone.webp')
      && !requests.includes('/demo-art/vg-wheatfield-crows.webp') && !requests.includes('/demo-art/vg-red-vineyard.webp'));
    console.log(`INFO ${width}: initial demo art/frame bytes`, await p.evaluate(() => performance.getEntriesByType('resource')
      .filter(r => /\/demo-art\/|\/frames\/src\//.test(r.name)).reduce((sum, r) => sum + r.encodedBodySize, 0)));
    check(`${width}: plus guidance remains available during artwork arrival`, await p.locator('#ii-guide-toggle').isEnabled());
    await p.locator('#ii-guide-toggle').click();
    check(`${width}: signup path is not gated on artwork readiness`, await p.locator('#ii-next').isEnabled());
    await p.locator('#ii-guide-toggle').click();
    await p.evaluate(() => document.fonts.ready);
    const first = p.locator('#av-feat-0');
    const before = await first.boundingBox();
    await p.waitForTimeout(1700);
    const after = await first.boundingBox();
    check(`${width}: fade does not change painting geometry`, ['x', 'y', 'width', 'height'].every(k => Math.abs(before[k] - after[k]) < 1));
    check(`${width}: no horizontal gallery overflow`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.screenshot({ path: join(output, `${width}-demo-gallery-faded.png`) });
    const lower = p.locator('#av-grid-selling .gallery-item').last();
    await lower.scrollIntoViewIfNeeded();
    await p.waitForFunction(() => document.querySelector('#av-grid-selling .gallery-item:last-child')?.dataset.reveal === 'ready');
    check(`${width}: approaching a lower work loads both its picture and frame`, await lower.evaluate(el =>
      !!el.querySelector('img').naturalWidth && !!el.querySelector('img').style.borderImage));
    check(`${width}: inner image no longer independently scales or fades`, await lower.locator('img').evaluate(img =>
      getComputedStyle(img).transform === 'none' && getComputedStyle(img).transitionDuration === '0s'));
    await clean(s);
  }
  for (const delayed of ['picture', 'frame']) {
    const s = await scene({ motion: 'no-preference' }), p = s.page;
    const frameRequest = p.waitForRequest('**/frames/src/u_15.png');
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await p.route(delayed === 'picture' ? '**/demo-art/vg-starry-night.webp' : '**/frames/src/u_15.png', async route => {
      await gate; await route.continue();
    });
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=artist&artist=demo-vangogh&invitation=storefront`, { waitUntil: 'domcontentloaded' });
    await p.locator('#av-feat-0').waitFor({ state: 'attached' });
    await frameRequest;
    if (delayed === 'picture') check('featured frame starts loading while its painting is still in flight',
      await p.locator('#av-feat-0 img').evaluate(img => !img.complete));
    await p.waitForTimeout(2200);
    check(`slow ${delayed}: painting stays hidden instead of revealing a bare frame`, await p.locator('#av-feat-0').evaluate(el =>
      el.dataset.reveal === 'waiting' && getComputedStyle(el).opacity === '0'));
    check(`slow ${delayed}: tour navigation remains available`, await p.locator('#ii-guide-toggle').isEnabled());
    release();
    await p.locator('#av-feat-0[data-reveal="ready"]').waitFor();
    check(`slow ${delayed}: picture and frame reveal together after readiness`, await p.locator('#av-feat-0 img').evaluate(img =>
      !!img.naturalWidth && img.style.borderImage.includes('data:image/png')));
    await p.emulateMedia({ reducedMotion: 'reduce' });
    check(`slow ${delayed}: changing to reduced motion finishes the fade immediately`, await p.locator('#av-feat-0').evaluate(el =>
      getComputedStyle(el).opacity === '1' && getComputedStyle(el).animationName === 'none'));
    await clean(s);
  }
  {
    const s = await scene(), p = s.page;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await p.route('**/frames/src/u_15.png', async route => { await gate; await route.continue(); });
    await p.goto(`${base}/app?tab=artist&artist=demo-vangogh`, { waitUntil: 'domcontentloaded' });
    await p.locator('#av-feat-0[data-reveal="ready"]').waitFor();
    check('a stalled frame reaches a usable unframed fallback', await p.locator('#av-feat-0 img').evaluate(img =>
      !!img.naturalWidth && !img.style.borderImage));
    release();
    await p.waitForTimeout(700);
    check('a late frame cannot pop onto the already revealed fallback', await p.locator('#av-feat-0 img').evaluate(img => !img.style.borderImage));
    check('ordinary reduced-motion demo has no arrival animation', await p.locator('#av-feat-0').evaluate(el => getComputedStyle(el).animationName === 'none'));
    await clean(s);
  }
  {
    const s = await scene(), p = s.page;
    await p.route('**/demo-art/vg-starry-night.webp', route => route.fulfill({ status: 503, body: 'Unavailable' }));
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=artist&artist=demo-vangogh&invitation=storefront`);
    await p.locator('#av-feat-0[data-reveal="ready"]').waitFor();
    check('failed painting leaves its caption visible', await p.locator('#av-feat-0 figcaption').isVisible());
    await p.locator('#ii-guide-toggle').click();
    await p.locator('#ii-next').click();
    await p.locator('#ii-next').click();
    check('failed painting never blocks signup', await p.locator('#auth-pop.open').isVisible());
    await clean(s);
  }
  // Cached frame atlases still enter softly on a return visit. The existing
  // navigation remains the owner of routing, not an image-ready callback.
  {
    const s = await scene({ motion: 'no-preference' }), p = s.page;
    let frames = 0;
    p.on('request', request => { if (request.url().includes('/frames/src/u_15.png')) frames++; });
    await p.addInitScript(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=artist&artist=demo-vangogh&invitation=storefront`);
    await p.locator('#av-feat-0[data-reveal="ready"]').waitFor();
    await p.locator('#av-share').focus();
    check('focusing a profile control reveals it without a hidden focus ring', await p.locator('#artist-view #profile-head').evaluate(el =>
      getComputedStyle(el).opacity === '1' && getComputedStyle(el).animationName === 'none'));
    const oldFigure = await p.locator('#av-feat-0').elementHandle();
    await p.locator('#ii-guide-toggle').click();
    await p.locator('#ii-back').click();
    await p.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
    check('Back leaves the gallery while its arrival may still be finishing', await p.locator('#taste-view').isVisible()
      && !await p.locator('#artist-view').isVisible());
    await chooseTaste(p, 0);
    await p.locator('#ii-taste-showcase[data-state="complete"]').waitFor();
    await p.locator('#ii-next').click();
    await p.locator('#av-feat-0[data-reveal="ready"]').waitFor();
    check('return visit creates a fresh figure with a slow fade despite cached atlases', !await oldFigure.evaluate(el => el.isConnected)
      && await p.locator('#av-feat-0').evaluate(el => el.getAnimations().some(a => a.effect.getTiming().duration === 1100)));
    check('return visit reuses its decoded frame rather than downloading it again', frames === 1);
    await clean(s);
  }
  console.log(`${passed} public invitation browser checks passed`);
} finally { await browser.close(); }
